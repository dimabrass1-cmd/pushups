import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const LANGS = ['en', 'ru', 'zh', 'pt', 'es', 'ja', 'ko', 'ar'];

const dicts = {};
for (const code of LANGS) {
  const mod = await import(`../src/lib/locales/${code}.ts`);
  dicts[code] = mod[code];
}

const pm = await import('../supabase/functions/_shared/pushMessages.ts');

test('parsePushLocale distinguishes missing/unsupported language from valid locale for safe persistence', () => {
  assert.equal(pm.parsePushLocale(undefined), null);
  assert.equal(pm.parsePushLocale(''), null);
  assert.equal(pm.parsePushLocale('fr'), null);
  assert.equal(pm.parsePushLocale('en-US'), 'en');
  assert.equal(pm.parsePushLocale('ru_RU'), 'ru');
  assert.equal(pm.validLocale(undefined), 'ru');
});

test('locale dictionaries have exact key parity across all 8 languages', () => {
  const base = Object.keys(dicts.ru).sort();
  assert.ok(base.length > 0);
  for (const code of LANGS) {
    const keys = Object.keys(dicts[code]).sort();
    assert.deepEqual(keys, base, `key mismatch for ${code}`);
    for (const k of keys) {
      assert.equal(typeof dicts[code][k], 'string', `non-string value ${code}:${k}`);
      assert.ok(dicts[code][k].length > 0, `empty value ${code}:${k}`);
    }
  }
});

test('legal keys exist in all locales with real translations and accurate analytics disclosure', () => {
  const legalKeys = Object.keys(dicts.ru).filter((k) => k.startsWith('legal.'));
  assert.ok(legalKeys.length >= 17, 'expected legal keys to be present');
  for (const code of LANGS) {
    for (const key of legalKeys) {
      assert.ok(dicts[code][key], `missing ${key} in ${code}`);
      if (code !== 'ru') {
        assert.notEqual(dicts[code][key], dicts.ru[key], `${key} in ${code} is still Russian`);
      }
    }
  }
  assert.match(dicts.ru['legal.privacyAnalyticsBody'], /тренировк/i);
  assert.match(dicts.en['legal.privacyAnalyticsBody'], /home screen/i);
  assert.match(dicts.en['legal.privacyAnalyticsBody'], /completing a workout/i);
  assert.doesNotMatch(dicts.en['legal.privacyAnalyticsBody'], /no background/i);
  assert.match(dicts.en['legal.privacyAnalyticsBody'], /advertising trackers/i);
});

test('pushMessages exposes helpers and covers all 8 locales for every template', () => {
  assert.deepEqual([...pm.PUSH_LOCALES].sort(), [...LANGS].sort());
  assert.equal(pm.validLocale('en'), 'en');
  assert.equal(pm.validLocale('ko'), 'ko');
  assert.equal(pm.validLocale('fr'), 'ru');
  assert.equal(pm.validLocale(undefined), 'ru');
  assert.equal(pm.validLocale(''), 'ru');

  assert.equal(pm.escHtml('<b>&'), '&lt;b&gt;&amp;');

  for (const locale of LANGS) {
    const openBtn = pm.openLeagueButton(locale);
    const playBtn = pm.playDuelButton(locale);
    assert.ok(openBtn && typeof openBtn === 'string');
    assert.ok(playBtn && typeof playBtn === 'string');
    if (locale !== 'ru') {
      assert.notEqual(openBtn, pm.openLeagueButton('ru'));
      assert.notEqual(playBtn, pm.playDuelButton('ru'));
    }

    const tiers = pm.leagueTierNames(locale);
    assert.equal(tiers.length, 5);
    for (let i = 0; i < 5; i++) {
      const t = pm.getLeagueTier(locale, i);
      assert.ok(t.name && t.short && t.icon);
      if (locale !== 'ru') assert.notEqual(t.name, pm.getLeagueTier('ru', i).name);
    }

    const branches = [
      { rank: 5, cohortSize: 30, coins: 50, tierBefore: 1, tierAfter: 2 },
      { rank: 1, cohortSize: 30, coins: 80, tierBefore: 2, tierAfter: 2 },
      { rank: 25, cohortSize: 30, coins: 10, tierBefore: 3, tierAfter: 2 },
      { rank: 12, cohortSize: 30, coins: 20, tierBefore: 1, tierAfter: 1 },
    ];
    for (const b of branches) {
      const msg = pm.weeklyLeagueNotification(locale, b);
      if (!(b.rank === 1 && b.tierAfter === b.tierBefore)) {
        assert.ok(msg.text.includes(String(b.rank)), `weekly text missing rank for ${locale}`);
      }
      assert.ok(msg.text.includes(String(b.coins)), `weekly text missing coins for ${locale}`);
      assert.equal(msg.button, openBtn);
    }
    assert.ok(pm.weeklyLeagueNotification(locale, branches[0]).text.includes('<b>'));
    assert.ok(pm.weeklyLeagueNotification(locale, branches[0]).text.includes(tiers[2].name));
    if (locale !== 'ru') {
      assert.notEqual(
        pm.weeklyLeagueNotification(locale, branches[3]).text,
        pm.weeklyLeagueNotification('ru', branches[3]).text,
      );
    }

    const risk = pm.streakRiskMessage(locale, 7);
    assert.ok(risk.includes('7'));
    assert.ok(risk.includes('<b>'));
    if (locale !== 'ru') assert.notEqual(risk, pm.streakRiskMessage('ru', 7));

    const habits = pm.habitMessages(locale, 7);
    assert.equal(habits.length, 3);
    for (const h of habits) {
      assert.ok(typeof h === 'string' && h.length > 10);
      assert.ok(!h.includes('{'), `unfilled placeholder in ${locale} habit: ${h}`);
    }
    if (locale !== 'ru') assert.notEqual(habits[0], pm.habitMessages('ru', 7)[0]);

    const names = pm.challengeFallbackNames(locale);
    assert.ok(names.friend && names.rival && names.mascot);

    for (const type of ['opponent_win', 'attempt']) {
      const ch = pm.challengeNotification(locale, type, { oppReps: 31, creatorReps: 30, exercise: 'push' });
      assert.ok(ch.text.includes('31') && ch.text.includes('30'));
      assert.ok(ch.button.length > 0);
      assert.ok(!ch.text.includes('{'));
      const win = pm.challengeWin(locale, { oppReps: 12, creatorReps: 10, exercise: 'squat', opponentName: '<img src=x>&' });
      assert.ok(!win.text.includes('<img'), `unescaped name in ${locale}`);
      assert.ok(win.text.includes('&lt;img src=x&gt;&amp;'));
      const att = pm.challengeAttempt(locale, { oppReps: 4, creatorReps: 10, exercise: 'situp' });
      assert.ok(att.text.length > 10);
      if (locale !== 'ru') assert.notEqual(ch.text, pm.challengeNotification('ru', type, { oppReps: 31, creatorReps: 30, exercise: 'push' }).text);
    }

    const drawOpts = { oppReps: 30, creatorReps: 30, exercise: 'push', opponentName: 'Bob' };
    const draw = pm.challengeNotification(locale, 'draw', drawOpts);
    assert.equal(draw.text, pm.challengeDraw(locale, drawOpts).text);
    assert.ok(draw.text.includes('30') && !draw.text.includes('{'));
    assert.notEqual(draw.text, pm.challengeNotification(locale, 'attempt', drawOpts).text);
    assert.notEqual(draw.text, pm.challengeNotification(locale, 'opponent_win', drawOpts).text);
    if (locale !== 'ru') assert.notEqual(draw.text, pm.challengeNotification('ru', 'draw', drawOpts).text);
  }

  assert.match(pm.streakRiskMessage('ru', 21), /21 день под/);
  assert.match(pm.streakRiskMessage('ru', 22), /22 дня под/);
  assert.match(pm.streakRiskMessage('ru', 25), /25 дней под/);
  assert.match(pm.streakRiskMessage('ru', 11), /11 дней под/);
});

test('all locales share exact placeholder sets and localized celebration strings; App.tsx has no hardcoded celebration copy', () => {
  const placeholders = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
  const celebKeys = [
    'celebration.chestOpened', 'celebration.newAchievement', 'celebration.coinsReward',
    'celebration.continueBtn', 'celebration.imageAlt',
  ];
  for (const k of Object.keys(dicts.ru)) {
    const expected = placeholders(dicts.ru[k]);
    for (const code of LANGS) {
      assert.equal(placeholders(dicts[code][k]), expected, `placeholder mismatch ${code}:${k}`);
    }
  }
  for (const k of celebKeys) {
    for (const code of LANGS) {
      assert.ok(typeof dicts[code][k] === 'string' && dicts[code][k].length > 1, `${code} missing ${k}`);
      if (code !== 'ru') assert.notEqual(dicts[code][k], dicts.ru[k], `${code}:${k} untranslated`);
    }
  }
  const app = fs.readFileSync('src/App.tsx', 'utf8');
  for (const s of ['Сундук открыт!', 'Новое достижение!', 'монет</span>', 'Супер, продолжаем!']) {
    assert.ok(!app.includes(s), `hardcoded Russian string in App.tsx: ${s}`);
  }
});

test('pushMessages challenge templates share exact placeholder parity across all 8 locales', () => {
  const ph = (s) => [...String(s).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
  for (const key of ['challengeWin', 'challengeAttempt', 'challengeDraw']) {
    const base = ph(pm.pushCopy('en')[key]);
    assert.ok(base.length > 0);
    for (const locale of LANGS) {
      assert.equal(ph(pm.pushCopy(locale)[key]), base, `${locale}.${key} placeholder mismatch`);
    }
  }
});

test('MediaPipe model is bundled locally and posePreload has WASM/model fallbacks', () => {
  assert.equal(fs.statSync('public/models/pose_landmarker_full.task').size, 9398198);
  const src = fs.readFileSync('src/lib/posePreload.ts', 'utf8');
  assert.match(src, /\.\/models\/pose_landmarker_full\.task/);
  assert.match(src, /storage\.googleapis\.com/);
  assert.match(src, /cdn\.jsdelivr\.net/);
  assert.match(src, /unpkg\.com/);
});
