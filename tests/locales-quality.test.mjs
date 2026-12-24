import test from 'node:test';
import assert from 'node:assert/strict';

const LANGS = ['ru', 'en', 'zh', 'pt', 'es', 'ja', 'ko', 'ar'];
const dicts = {};
for (const code of LANGS) {
  const mod = await import(`../src/lib/locales/${code}.ts`);
  dicts[code] = mod[code];
}

const placeholders = (s) => (s.match(/\{[^}]+\}/g) || []).map((p) => p.slice(1, -1)).sort();
const hasCodepointSeq = (str, codes) => {
  for (let i = 0; i + codes.length <= str.length; i++) {
    let ok = true;
    for (let j = 0; j < codes.length; j++) {
      if (str.charCodeAt(i + j) !== codes[j]) { ok = false; break; }
    }
    if (ok) return true;
  }
  return false;
};
const countCodepointSeq = (str, codes) => {
  let count = 0;
  for (let i = 0; i + codes.length <= str.length; i++) {
    if (codes.every((c, j) => str.charCodeAt(i + j) === c)) count++;
  }
  return count;
};

test('locale key counts, exact key sets, and placeholder sets match ru across all 8 locales', () => {
  const baseKeys = Object.keys(dicts.ru).sort();
  assert.ok(baseKeys.length > 0);
  for (const code of LANGS) {
    const keys = Object.keys(dicts[code]).sort();
    assert.equal(keys.length, baseKeys.length, `key count mismatch for ${code}`);
    assert.deepEqual(keys, baseKeys, `key set mismatch for ${code}`);
    for (const k of baseKeys) {
      assert.equal(typeof dicts[code][k], 'string', `non-string ${code}:${k}`);
      assert.deepEqual(placeholders(dicts[code][k]), placeholders(dicts.ru[k]), `placeholder mismatch ${code}:${k}`);
    }
  }
});

test('Korean camera spelling, notification verb, duel loanword, and mascot name are standardized', () => {
  const ko = dicts.ko;
  for (const [k, v] of Object.entries(ko)) {
    assert.equal(countCodepointSeq(v, [0xCE90, 0xBA54, 0xB77C]), 0, `non-standard camera U+CE90.. in ${k}`);
    assert.doesNotMatch(v, /camera/i, `Latin camera in ${k}`);
  }
  const notif = ko['legal.privacyNotifBody'];
  assert.ok(hasCodepointSeq(notif, [0xBCF4, 0xB0BC]), 'privacyNotifBody missing send-verb codepoints [0xBCF4, 0xB0BC]');
  assert.equal([...notif].some((ch) => ch.codePointAt(0) === 0xBCFC), false, 'privacyNotifBody still contains U+BCFC');

  for (const key of ['train.streakPlayDuel', 'train.streakFromDuelsNote']) {
    assert.ok(hasCodepointSeq(ko[key], [0xB4C0, 0xC5BC]), `${key} missing duel loanword codepoints`);
    assert.equal(hasCodepointSeq(ko[key], [0xB4C0, 0xC5D8]), false, `${key} has wrong duel loanword`);
  }

  const mascotKo = String.fromCharCode(0xC624, 0xC774, 0xB3CC, 0xC774);
  assert.ok(ko['celebration.imageAlt'].includes(mascotKo), 'celebration.imageAlt missing canonical ko mascot');
  for (const [k, v] of Object.entries(ko)) {
    assert.ok(!v.includes('피클'), `legacy ko mascot name left in ${k}`);
  }
});

test('Japanese challenge threshold, chest label, clean-rep message, and mascot name are fixed', () => {
  const ja = dicts.ja;
  assert.ok(!ja['train.challengeRule'].includes('以上'), 'challengeRule still says >= n');
  assert.ok(ja['train.challengeRule'].includes('より多く'), 'challengeRule missing strict > phrasing');
  assert.ok(ja['train.challengeRule'].includes('{n}'));
  assert.ok(ja['train.mGood'].includes('{n}'));
  assert.ok(ja['train.mGood'].includes('クリーン'));
  assert.ok(ja['ml.chest'].includes('報酬を受け取ろう'), 'ml.chest reward phrase not fixed');
  for (const [k, v] of Object.entries(ja)) {
    assert.ok(!v.includes('チェスト'), `チェスト left in ja:${k}`);
    assert.ok(!v.includes('ピクルス'), `ピクルス left in ja:${k}`);
  }
  assert.ok(ja['celebration.imageAlt'].includes('キュウリくん'), 'ja imageAlt missing canonical mascot');
});

test('Arabic streak, reps-short labels, and share challenge strings use clean {n} labels and canonical mascot', () => {
  const ar = dicts.ar;
  const nOnlyKeys = [
    'train.ceremonyStreakGrew',
    'train.ceremonyStreakKept',
    'auto.profile.repsShort',
    'auto.duel.repsShort',
    'auto.train.repsShortChip',
    'auto.duel.resultCanBeat',
    'auto.duel.challengeReadyGoal',
  ];
  const badPattern = new RegExp('\\{n\\}\\s+(\\u064A\\u0648\\u0645\\u0627\\u064B|\\u062A\\u0643\\u0631\\u0627\\u0631)');
  for (const k of nOnlyKeys) {
    assert.ok(ar[k].includes('{n}'), `missing {n} in ar:${k}`);
    assert.ok(!badPattern.test(ar[k]), `bad singular-after-numeral pattern in ar:${k}`);
  }
  const share = ar['auto.duel.shareChallengeText'];
  assert.ok(share.includes('{ex}') && share.includes('{n}'), 'shareChallengeText placeholders missing');
  assert.ok(!badPattern.test(share), 'shareChallengeText has singular noun after {n}');

  const mascotAr = String.fromCharCode(0x062E, 0x064A, 0x0627, 0x0631, 0x0648);
  assert.ok(ar['celebration.imageAlt'].includes(mascotAr), 'ar imageAlt missing canonical mascot');
  for (const [k, v] of Object.entries(ar)) {
    assert.ok(!v.includes('بيكل'), `legacy ar mascot name left in ${k}`);
  }
});

test('Portuguese and Spanish exercise names, Brazilian register, round spelling, and mascot names are unified', () => {
  const { pt, es } = dicts;
  assert.equal(pt['common.exCrunch'], 'Abdominais');
  assert.equal(es['common.exCrunch'], 'Abdominales');

  for (const k of ['hints.turn_side_push', 'hints.push_show_legs', 'tickets.botFallbackHint', 'train.botLimitToast']) {
    assert.ok(!pt[k].includes('telemóvel'), `telemóvel left in pt:${k}`);
    assert.ok(!pt[k].includes('câmara'), `câmara left in pt:${k}`);
  }
  assert.ok(pt['train.botLimitToast'].includes('Você'), 'pt botLimitToast should use Você');

  for (const [k, v] of Object.entries(pt)) {
    assert.ok(!/Pickle/.test(v), `Pickle left in pt:${k}`);
    assert.ok(!/round/i.test(v), `English round left in pt:${k}`);
  }
  for (const [k, v] of Object.entries(es)) {
    assert.ok(!/Pepinillo/.test(v), `Pepinillo left in es:${k}`);
    assert.ok(!/Pickle/.test(v), `Pickle left in es:${k}`);
  }
  assert.ok(pt['celebration.imageAlt'].includes('Pepino'));
  assert.ok(es['celebration.imageAlt'].includes('Pepino'));

  assert.equal(dicts.ru['auto.league.marathonMax'], 'Недельный марафон · макс. лига достигнута');
});
