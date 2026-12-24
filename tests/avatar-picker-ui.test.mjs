import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AVATAR_PRESETS,
  isAvatarPresetKey,
  presetAvatarPath,
  isPresetAvatarSrc,
  resolveAvatarSrc,
  allowedAvatarImgSrc,
} from '../src/lib/avatarUrl.ts';
import { ru } from '../src/lib/locales/ru.ts';
import { en } from '../src/lib/locales/en.ts';
import { zh } from '../src/lib/locales/zh.ts';
import { pt } from '../src/lib/locales/pt.ts';
import { es } from '../src/lib/locales/es.ts';
import { ja } from '../src/lib/locales/ja.ts';
import { ko } from '../src/lib/locales/ko.ts';
import { ar } from '../src/lib/locales/ar.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXPECTED_KEYS = ['spark', 'flame', 'bolt', 'crown', 'shield', 'star', 'gem', 'wave', 'leaf', 'rocket', 'sun', 'moon'];

function assertBalancedTags(svg) {
  const stack = [];
  const re = /<\/?([a-zA-Z][a-zA-Z0-9:-]*)(\s[^>]*?)?(\/?)>/g;
  let m;
  while ((m = re.exec(svg))) {
    if (m[0].startsWith('</')) {
      assert.equal(stack.pop(), m[1], `unbalanced closing tag ${m[1]}`);
    } else if (!m[3] && !m[0].endsWith('/>')) {
      stack.push(m[1]);
    }
  }
  assert.deepEqual(stack, [], 'unclosed tags remain');
}

test('AVATAR_PRESETS matches exact 12 preset keys in order', () => {
  assert.deepEqual([...AVATAR_PRESETS], EXPECTED_KEYS);
  assert.ok(Object.isFrozen(AVATAR_PRESETS) || Array.isArray(AVATAR_PRESETS));
});

test('all 12 preset SVG files exist, are well-formed vector art, and have no scripts/text', () => {
  const dir = path.join(root, 'public', 'img', 'avatars');
  const entries = fs.readdirSync(dir).filter((f) => f.endsWith('.svg')).sort();
  assert.deepEqual(entries, EXPECTED_KEYS.map((k) => `p_${k}.svg`).sort());
  for (const k of AVATAR_PRESETS) {
    const file = path.join(dir, `p_${k}.svg`);
    const buf = fs.readFileSync(file);
    assert.ok(buf.byteLength > 500, `${k} svg too small`);
    const svg = buf.toString('utf8');
    assert.ok(svg.includes('<svg'), `${k} missing <svg`);
    assert.ok(svg.includes('</svg>'), `${k} missing </svg>`);
    assert.ok(svg.includes('xmlns="http://www.w3.org/2000/svg"'));
    assert.ok(svg.includes('viewBox="0 0 256 256"'));
    assert.ok(svg.includes('<linearGradient'));
    assert.ok(!svg.toLowerCase().includes('<script'));
    assert.ok(!svg.toLowerCase().includes('<text'));
    assertBalancedTags(svg);
  }
});

test('presetAvatarPath and isAvatarPresetKey validate exact keys only', () => {
  for (const k of EXPECTED_KEYS) {
    assert.equal(presetAvatarPath(k), `./img/avatars/p_${k}.svg`);
    assert.equal(isAvatarPresetKey(k), true);
  }
  for (const bad of ['SPARK', 'not_a_key', '', '../spark', 'spark?x=1', null, undefined, 1, {}]) {
    assert.equal(isAvatarPresetKey(bad), false);
    assert.equal(presetAvatarPath(bad), null);
  }
});

test('isPresetAvatarSrc accepts only exact preset paths', () => {
  for (const k of EXPECTED_KEYS) {
    assert.equal(isPresetAvatarSrc(`./img/avatars/p_${k}.svg`), true);
  }
  for (const bad of [
    './img/avatars/../avatars/p_spark.svg',
    './img/avatars/p_spark.svg?x=1',
    './img/avatars/p_spark.svg#hash',
    './img/avatars/p_unknown.svg',
    'img/avatars/p_spark.svg',
    '/img/avatars/p_spark.svg',
    'https://evil.example/img/avatars/p_spark.svg',
    '',
    null,
    undefined,
  ]) {
    assert.equal(isPresetAvatarSrc(bad), false, `should reject ${String(bad)}`);
  }
});

test('resolveAvatarSrc prioritizes valid preset, falls back to sanitized URL or null', () => {
  const tg = 'https://t.me/i/userpic/1.jpg';
  assert.equal(resolveAvatarSrc('flame', tg), './img/avatars/p_flame.svg');
  assert.equal(resolveAvatarSrc(null, tg), tg);
  assert.equal(resolveAvatarSrc(undefined, tg), tg);
  assert.equal(resolveAvatarSrc('not_a_key', tg), tg);
  assert.equal(resolveAvatarSrc('not_a_key', 'https://evil.example/x.png'), null);
  assert.equal(resolveAvatarSrc('not_a_key', 'http://t.me/i/userpic/1.jpg'), null);
  assert.equal(resolveAvatarSrc(undefined, undefined), null);
  assert.equal(resolveAvatarSrc(null, null), null);
});

test('allowedAvatarImgSrc allows preset paths and sanitized https URLs only', () => {
  const tg = 'https://t.me/i/userpic/320/abc.jpg';
  assert.equal(allowedAvatarImgSrc('./img/avatars/p_gem.svg'), './img/avatars/p_gem.svg');
  assert.equal(allowedAvatarImgSrc(tg), tg);
  assert.equal(allowedAvatarImgSrc('https://evil.example/a.png'), null);
  assert.equal(allowedAvatarImgSrc('/evil/path.png'), null);
  assert.equal(allowedAvatarImgSrc('./img/avatars/p_gem.svg?x=1'), null);
  assert.equal(allowedAvatarImgSrc(null), null);
});

test('all 8 locales include the 4 avatar keys with Russian strings matching spec', () => {
  const dicts = { ru, en, zh, pt, es, ja, ko, ar };
  const keys = ['profile.avatarTitle', 'profile.avatarEdit', 'profile.avatarSaved', 'profile.avatarTelegram'];
  for (const [code, dict] of Object.entries(dicts)) {
    for (const k of keys) {
      assert.equal(typeof dict[k], 'string', `${code} missing ${k}`);
      assert.ok(dict[k].trim().length > 0, `${code} empty ${k}`);
    }
  }
  assert.equal(ru['profile.avatarTitle'], 'Аватар');
  assert.equal(ru['profile.avatarEdit'], 'Выбрать аватар');
  assert.equal(ru['profile.avatarSaved'], 'Аватар обновлён');
  assert.equal(ru['profile.avatarTelegram'], 'Фото из Telegram');
});
