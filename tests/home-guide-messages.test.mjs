import test from 'node:test';
import assert from 'node:assert/strict';

import {
  HOME_GUIDE_COPY,
  homeGuideMessage,
  resolveGuideLocale,
} from '../supabase/functions/_shared/homeGuideMessages.ts';

const LOCALES = ['ru', 'en', 'zh', 'pt', 'es', 'ja', 'ko', 'ar'];
const FIELDS = ['title', 'intro', 'ios', 'android', 'desktop', 'outro', 'openBtn'];
const APP_URL = 'https://dimabrass1-cmd.github.io/pushups/index1-arena.html';

test('HOME_GUIDE_COPY has exactly the 8 guide locales and complete, clean fields', () => {
  assert.deepEqual(Object.keys(HOME_GUIDE_COPY).sort(), [...LOCALES].sort());
  for (const loc of LOCALES) {
    const copy = HOME_GUIDE_COPY[loc];
    for (const field of FIELDS) {
      const val = copy[field];
      assert.equal(typeof val, 'string', `${loc}.${field} must be a string`);
      assert.ok(val.trim().length > 0, `${loc}.${field} must be non-empty`);
      const opens = (val.match(/<b>/g) || []).length;
      const closes = (val.match(/<\/b>/g) || []).length;
      assert.equal(opens, closes, `${loc}.${field} must have balanced <b> tags`);
      const stripped = val.replace(/<b>|<\/b>/g, '');
      assert.ok(!/[<>]/.test(stripped), `${loc}.${field} has disallowed angle brackets`);
      assert.ok(!/[{}]/.test(val), `${loc}.${field} must not contain braces`);
      if (loc !== 'ru') {
        assert.notEqual(val, HOME_GUIDE_COPY.ru[field], `${loc}.${field} must differ from ru`);
      }
    }
    assert.ok(copy.openBtn.length <= 32, `${loc}.openBtn too long`);
  }
});

test('homeGuideMessage composes valid, length-safe messages with all OS blocks and keyboard', () => {
  for (const loc of LOCALES) {
    const copy = HOME_GUIDE_COPY[loc];
    for (const platform of ['ios', 'android_x', 'tdesktop', undefined]) {
      const { text, keyboard } = homeGuideMessage(loc, platform, APP_URL);
      assert.ok(text.length > 500 && text.length < 3500, `${loc}/${platform} length ${text.length}`);
      assert.ok(text.length <= 3600, `${loc}/${platform} exceeds safety ceiling`);
      assert.equal((text.match(/<b>/g) || []).length, (text.match(/<\/b>/g) || []).length);
      assert.ok(text.includes('Android'), `${loc} missing Android`);
      assert.ok(text.includes('iOS') || text.includes('iPhone'), `${loc} missing iOS/iPhone`);
      assert.ok(text.includes('Safari'), `${loc} missing Safari`);
      assert.ok(text.includes('Chrome'), `${loc} missing Chrome`);
      assert.ok(text.includes('@pushupbattleapp_bot'), `${loc} missing bot handle`);
      assert.ok(!text.includes('http://') && !text.includes('https://'), `${loc} contains raw URL`);
      assert.ok(!text.includes(APP_URL), `${loc} must not embed URL in message text`);
      assert.ok(text.includes(copy.ios) && text.includes(copy.android) && text.includes(copy.desktop));

      assert.equal(keyboard.length, 1);
      assert.equal(keyboard[0].length, 1);
      const btn = keyboard[0][0];
      assert.equal(btn.text, copy.openBtn);
      assert.ok(btn.text.length > 0);
      assert.deepEqual(btn.web_app, { url: APP_URL });
    }
  }
});

test('homeGuideMessage orders matching OS section first while keeping every block', () => {
  const copy = HOME_GUIDE_COPY.en;
  for (const p of ['android', 'android_x', 'Android']) {
    const { text } = homeGuideMessage('en', p, APP_URL);
    assert.ok(text.indexOf(copy.android) < text.indexOf(copy.ios), `android first for ${p}`);
  }
  for (const p of ['ios', 'iphone', 'iOS']) {
    const { text } = homeGuideMessage('en', p, APP_URL);
    assert.ok(text.indexOf(copy.ios) < text.indexOf(copy.android), `ios first for ${p}`);
  }
  for (const p of ['tdesktop', undefined, null, '']) {
    const { text } = homeGuideMessage('en', p, APP_URL);
    assert.ok(text.indexOf(copy.ios) < text.indexOf(copy.android), `default mobile-first order for ${p}`);
    assert.ok(text.includes(copy.desktop));
  }
});

test('homeGuideMessage uses passed appUrl in keyboard and never a hardcoded URL', () => {
  const customUrl = 'https://example.invalid/custom-app?x=1';
  const { text, keyboard } = homeGuideMessage('ru', 'android', customUrl);
  assert.deepEqual(keyboard, [[{ text: HOME_GUIDE_COPY.ru.openBtn, web_app: { url: customUrl } }]]);
  assert.ok(!text.includes('example.invalid'));
});

test('resolveGuideLocale normalizes tags, tries fallbacks and defaults to ru', () => {
  assert.equal(resolveGuideLocale('pt-BR'), 'pt');
  assert.equal(resolveGuideLocale('zh-CN'), 'zh');
  assert.equal(resolveGuideLocale(undefined, 'ar'), 'ar');
  assert.equal(resolveGuideLocale(null, '', 123, 'ja-JP'), 'ja');
  assert.equal(resolveGuideLocale('xx'), 'ru');
  assert.equal(resolveGuideLocale(), 'ru');
});
