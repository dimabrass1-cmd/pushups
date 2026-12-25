import test from 'node:test';
import assert from 'node:assert/strict';
import { BOT_PERSONA_IDS, BOT_PERSONAS, botPersonaNameKey, isBotPersonaId } from '../src/lib/botPersonas.ts';
import { allowedAvatarImgSrc } from '../src/lib/avatarUrl.ts';

const LANGS = ['ru', 'en', 'zh', 'pt', 'es', 'ja', 'ko', 'ar'];

const EXPECTED_NAMES = {
  'bot.name.chloe': { ru: 'Хлоя', en: 'Chloe', zh: '克洛伊', pt: 'Chloe', es: 'Chloe', ja: 'クロエ', ko: '클로이', ar: 'كلوي' },
  'bot.name.david': { ru: 'Дэвид', en: 'David', zh: '大卫', pt: 'David', es: 'David', ja: 'デイヴィッド', ko: '데이비드', ar: 'ديفيد' },
  'bot.name.moisha': { ru: 'Мойша', en: 'Moisha', zh: '莫伊沙', pt: 'Moisha', es: 'Moisha', ja: 'モイシャ', ko: '모이샤', ar: 'مويشا' },
};

test('BOT_PERSONA_IDS and isBotPersonaId validate only exact persona ids', () => {
  assert.deepEqual([...BOT_PERSONA_IDS], ['chloe', 'david', 'moisha']);
  for (const id of BOT_PERSONA_IDS) assert.equal(isBotPersonaId(id), true);
  for (const bad of ['evil', '', null, undefined, 1, true, {}, [], 'toString', 'constructor', '__proto__', 'hasOwnProperty']) {
    assert.equal(isBotPersonaId(bad), false, `expected false for ${String(bad)}`);
    assert.equal(botPersonaNameKey(bad), null);
  }
});

test('BOT_PERSONAS maps each id to nameKey and runtime relative avatar path', () => {
  assert.deepEqual(Object.keys(BOT_PERSONAS).sort(), ['chloe', 'david', 'moisha']);
  for (const id of BOT_PERSONA_IDS) {
    assert.equal(BOT_PERSONAS[id].nameKey, `bot.name.${id}`);
    assert.equal(BOT_PERSONAS[id].avatarSrc, `./img/bots/${id}.jpg`);
    assert.equal(botPersonaNameKey(id), `bot.name.${id}`);
  }
});

test('all 8 locales define exact localized persona names and bot-free daily opponentSub', async () => {
  for (const lang of LANGS) {
    const mod = await import(`../src/lib/locales/${lang}.ts`);
    const dict = mod[lang];
    for (const [key, names] of Object.entries(EXPECTED_NAMES)) {
      assert.equal(dict[key], names[lang], `${lang}:${key}`);
      assert.ok(typeof dict[key] === 'string' && dict[key].trim().length > 0);
    }
    assert.ok(typeof dict['daily.opponentSub'] === 'string' && dict['daily.opponentSub'].length > 0);
    assert.doesNotMatch(dict['daily.opponentSub'], /Pickle|Pepino|Огурчик|小黄瓜|キュウリ|오이|بيكل/i);
  }
});

test('allowedAvatarImgSrc allows all bot persona paths and rejects non-exact paths', () => {
  for (const p of Object.values(BOT_PERSONAS)) {
    assert.equal(allowedAvatarImgSrc(p.avatarSrc), p.avatarSrc);
  }
  for (const bad of ['./img/bots/evil.jpg', 'img/bots/chloe.jpg', 'javascript:alert(1)', 'https://evil.example/chloe.jpg', 'https://t.me.evil.example/chloe.jpg']) {
    assert.equal(allowedAvatarImgSrc(bad), null);
  }
});
