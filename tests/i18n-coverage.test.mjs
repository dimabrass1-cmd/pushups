import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const LANGS = ['ru', 'en', 'zh', 'pt', 'es', 'ja', 'ko', 'ar'];
const dicts = {};
for (const code of LANGS) {
  const mod = await import(`../src/lib/locales/${code}.ts`);
  dicts[code] = mod[code];
}

const srcRoot = path.resolve('src');
const sourceFiles = [];
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) sourceFiles.push(full);
  }
}
walk(srcRoot);

const calleeNames = new Set(['t', 'tr', 'translate']);
function isTranslationCall(expr) {
  if (ts.isIdentifier(expr)) return calleeNames.has(expr.text);
  if (ts.isPropertyAccessExpression(expr)) {
    if (calleeNames.has(expr.name.text)) return true;
    const text = expr.getText();
    return text.endsWith('trRef.current');
  }
  return false;
}

const keyRefs = new Map();
for (const file of sourceFiles) {
  const text = fs.readFileSync(file, 'utf8');
  const sf = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const visit = (node) => {
    if (ts.isCallExpression(node) && isTranslationCall(node.expression) && node.arguments.length > 0) {
      const arg = node.arguments[0];
      if (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg)) {
        if (!keyRefs.has(arg.text)) keyRefs.set(arg.text, new Set());
        const rel = path.relative(process.cwd(), file);
        const line = sf.getLineAndCharacterOfPosition(arg.getStart(sf)).line + 1;
        keyRefs.get(arg.text).add(`${rel}:${line}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
}

test('every literal translation key referenced in src/ exists in all 8 locale dictionaries', () => {
  assert.ok(keyRefs.size > 300, `expected substantial literal key coverage, got ${keyRefs.size}`);
  const missingByLang = [];
  for (const code of LANGS) {
    const missing = [];
    for (const [key, refs] of [...keyRefs.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      if (!Object.prototype.hasOwnProperty.call(dicts[code], key)) {
        missing.push(`${key} (referenced in ${[...refs].join(', ')})`);
      }
    }
    if (missing.length) missingByLang.push(`${code}:\n  ${missing.join('\n  ')}`);
  }
  assert.equal(missingByLang.length, 0, `Missing i18n keys (${keyRefs.size} literal keys checked):\n${missingByLang.join('\n')}`);
});

test('opponent confirmation status keys exist with neutral timeout wording in all 8 locales', () => {
  for (const code of LANGS) {
    for (const key of ['auto.train.oppConfirmingMatch', 'auto.train.oppConfirmTimeout']) {
      const v = dicts[code][key];
      assert.equal(typeof v, 'string', `missing ${code}:${key}`);
      assert.ok(v.trim().length > 0, `empty ${code}:${key}`);
    }
    assert.doesNotMatch(dicts[code]['auto.train.oppConfirmTimeout'], /refund|возврат|возвращ|환불|返金|退款|rembours|reembols/i, `timeout string promises refund in ${code}`);
  }
});

test('Russian streak and rep-count strings stay grammatical for n=1 and n=21', () => {
  const ru = dicts.ru;
  for (const n of [1, 21]) {
    for (const key of [
      'train.ceremonyStreakGrew',
      'train.camRepsSaved',
      'train.challengeRule',
      'auto.train.challengeMissingReps',
      'auto.duel.shareChallengeText',
      'auto.duel.shareCreatedChText',
    ]) {
      const rendered = ru[key].replaceAll('{n}', String(n));
      assert.ok(!/\b(1|21)\s+дней\b/.test(rendered), `${key} has wrong day form for n=${n}: ${rendered}`);
      assert.ok(!/\b(1|21)\s+повторений\b/.test(rendered), `${key} has wrong rep form for n=${n}: ${rendered}`);
    }
  }
});
