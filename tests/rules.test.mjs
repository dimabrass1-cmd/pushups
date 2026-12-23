import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  levelForXp,
  xpProgress,
  eloTier,
  LEAGUE_TIERS,
  ACHIEVEMENTS,
  getAchievementProgress,
  HINT_TEXTS,
  hintText,
} from '../src/game/config.mjs';
import { LINES, pickLine } from '../src/game/mascotLines.mjs';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('levelForXp: boundaries and max level', () => {
  assert.equal(levelForXp(0), 1);
  assert.equal(levelForXp(99), 1);
  assert.equal(levelForXp(100), 2);
  assert.equal(levelForXp(234), 2); // L2 costs 135, 134 left after L1
  assert.equal(levelForXp(235), 3); // 100 + 135 = 235
  assert.equal(levelForXp(235), levelForXp(236 - 1));
  assert.equal(levelForXp(1e9), 100);
  assert.equal(Number.isInteger(levelForXp(1234.7)), true);
});

test('levelForXp and xpProgress: non-decreasing and consistent on 1000 random xp', () => {
  let prevLevel = 1;
  const randomXps = Array.from({ length: 1000 }, () => Math.floor(Math.random() * 250000)).sort((a, b) => a - b);
  for (const xp of randomXps) {
    const level = levelForXp(xp);
    assert.ok(level >= 1 && level <= 100);
    assert.ok(level >= prevLevel, `level should not decrease for xp=${xp}`);
    prevLevel = level;

    const p = xpProgress(xp);
    assert.equal(p.level, level);
    assert.ok(Number.isInteger(p.pct) && p.pct >= 0 && p.pct <= 100);
    if (level < 100) {
      const cost = 100 + (level - 1) * 35;
      assert.equal(p.needed, cost);
      assert.ok(p.intoLevel >= 0 && p.intoLevel < cost);
    } else {
      assert.equal(p.pct, 100);
    }
  }

  for (let xp = 0; xp < 5000; xp += 1) {
    assert.ok(levelForXp(xp) >= levelForXp(xp - 1), `non-decreasing at ${xp}`);
  }
});

test('eloTier boundaries use unified 5-tier league scale', () => {
  assert.equal(eloTier(999).name, 'Бронза');
  assert.equal(eloTier(1000).name, 'Бронза');
  assert.equal(eloTier(1199).name, 'Бронза');
  assert.equal(eloTier(1200).name, 'Серебро');
  assert.equal(eloTier(1400).name, 'Золото');
  assert.equal(eloTier(1600).name, 'Алмаз');
  assert.equal(eloTier(1900).name, 'Легенда');
  assert.equal(eloTier(500).name, 'Бронза');
  for (const r of [999, 1200, 1400, 1600, 1900]) {
    const t = eloTier(r);
    const l = LEAGUE_TIERS.find((x) => x.short === t.name);
    assert.ok(l && l.icon === t.icon && l.color === t.color);
  }
});

test('LEAGUE_TIERS and ACHIEVEMENTS shape', () => {
  assert.equal(LEAGUE_TIERS.length, 5);
  assert.equal(ACHIEVEMENTS.length, 14);
  assert.equal(new Set(ACHIEVEMENTS.map((a) => a.code)).size, 14);
  for (const a of ACHIEVEMENTS) {
    assert.ok(a.title && a.desc);
    assert.equal(typeof a.coins, 'number');
    assert.ok(!('rewardItemId' in a));
  }
});

test('getAchievementProgress for key codes', () => {
  const p1 = getAchievementProgress('first_workout', { workoutsCount: 0 });
  assert.deepEqual(p1, { cur: 0, target: 1, done: false });
  assert.deepEqual(getAchievementProgress('first_workout', { workoutsCount: 1 }), { cur: 1, target: 1, done: true });
  assert.deepEqual(getAchievementProgress('reps_1000', { totalReps: 1200 }), { cur: 1200, target: 1000, done: true });
  assert.deepEqual(getAchievementProgress('reps_5000', { totalReps: 4999 }).done, false);
  assert.deepEqual(getAchievementProgress('streak_14', { streakBest: 14 }), { cur: 14, target: 14, done: true });
  assert.deepEqual(getAchievementProgress('workouts_30', { workoutsCount: 30 }), { cur: 30, target: 30, done: true });
  assert.deepEqual(getAchievementProgress('wins_5', { wins: 6 }), { cur: 6, target: 5, done: true });
  assert.deepEqual(getAchievementProgress('level_10', { level: 9 }).done, false);
  assert.deepEqual(getAchievementProgress('level_10', { level: 10 }), { cur: 10, target: 10, done: true });
  assert.deepEqual(getAchievementProgress('league_win', {}, { leagueWins: 1 }), { cur: 1, target: 1, done: true });
  assert.deepEqual(getAchievementProgress('league_win', { wins: 10 }, {}), { cur: 0, target: 1, done: false });
  assert.deepEqual(getAchievementProgress('league_top3', {}, { leagueTop3: 2 }), { cur: 2, target: 1, done: true });
  assert.deepEqual(getAchievementProgress('challenger', {}, { challengeWins: 1 }), { cur: 1, target: 1, done: true });
  assert.deepEqual(getAchievementProgress('challenger'), { cur: 0, target: 1, done: false });
});

test('HINT_TEXTS covers every hintKey emitted by pose engine', () => {
  const src = fs.readFileSync(path.join(rootDir, 'src/pose/engine.mjs'), 'utf8');
  const keys = new Set();
  for (const m of src.matchAll(/hintKey\s*=\s*'([^']+)'/g)) keys.add(m[1]);
  for (const m of src.matchAll(/hintKey\s*===\s*'([^']+)'/g)) keys.add(m[1]);
  for (const m of src.matchAll(/failForm\(\s*'([^']+)'\s*,\s*'([^']+)'\s*\)/g)) keys.add(m[2]);

  // Ternary RHS assignments like this.hintKey = a < x ? 'foo' : 'bar'
  for (const m of src.matchAll(/hintKey\s*=\s*[^;\n]+/g)) {
    for (const s of m[0].matchAll(/'([^']+)'/g)) {
      if (!['push', 'squat', 'situp', 'hip_sag'].includes(s[1])) keys.add(s[1]);
    }
  }

  const EXPECTED_HINT_KEYS = [
    'start_cam', 'body_not_found', 'push_show_upper', 'squat_show_legs', 'situp_show_body',
    'move_closer', 'turn_side_push', 'lie_plank', 'hip_sag', 'hip_pike', 'ready', 'extend_top',
    'hold_still', 'push_up_now', 'lower_more', 'down', 'counted', 'slow_bottom', 'too_fast',
    'squat_lower', 'squat_down', 'stand_up_now', 'squat_deeper', 'squat_drop_more', 'stand_straight',
    'step_back_full', 'situp_show_legs', 'bend_knees_situp', 'lie_back_down', 'situp_lift',
    'situp_higher', 'lower_back_down', 'situp_hold_top',
    'push_front_hint', 'push_halfway', 'situp_partial_hint',
  ];
  for (const key of EXPECTED_HINT_KEYS) keys.add(key);

  assert.ok(keys.size >= 30, `expected many hint keys, got ${keys.size}`);
  for (const key of keys) {
    assert.ok(typeof HINT_TEXTS[key] === 'string' && HINT_TEXTS[key].length > 0, `missing hint text for ${key}`);
    assert.equal(hintText(key), HINT_TEXTS[key]);
  }
  assert.equal(hintText('nonexistent_key_xyz'), 'Держи темп и технику');
});

const EXPECTED_EVENTS = [
  'first_launch', 'calibrated', 'welcome_back', 'idle_home', 'goal_half', 'goal_done',
  'workout_start', 'rep_milestone', 'win', 'lose', 'draw', 'pr', 'streak_7', 'streak_14',
  'streak_30', 'freeze_saved', 'recovery_day', 'chest_ready', 'chest_open', 'buy_item',
  'level_up', 'challenge_sent', 'challenge_incoming', 'league_promoted', 'league_demoted',
  'comeback', 'achievement', 'quest_claim',
];

test('LINES has all required events and enough distinct phrases', () => {
  for (const ev of EXPECTED_EVENTS) {
    assert.ok(Array.isArray(LINES[ev]), `missing event ${ev}`);
    assert.ok(new Set(LINES[ev]).size === LINES[ev].length, `duplicate lines in ${ev}`);
    const min = ev === 'idle_home' ? 16 : 6;
    assert.ok(LINES[ev].length >= min, `too few lines for ${ev}`);
  }
});

test('pickLine: 60 consecutive calls per event, no consecutive repeats, placeholders filled', () => {
  for (const ev of [...EXPECTED_EVENTS, 'totally_unknown_event']) {
    let prev = null;
    for (let i = 0; i < 60; i += 1) {
      const s = pickLine(ev);
      assert.equal(typeof s, 'string');
      assert.ok(s.trim().length > 0);
      assert.ok(!/\{[^}]*\}/.test(s), `leftover placeholder in "${s}" for ${ev}`);
      assert.notEqual(s, prev, `repeated line back-to-back for ${ev}: ${s}`);
      prev = s;
    }
  }

  const withCtx = pickLine('rep_milestone', { n: 25 });
  assert.ok(withCtx.includes('25') && !withCtx.includes('{n}'));
  for (const ev of EXPECTED_EVENTS) {
    for (let i = 0; i < 40; i += 1) {
      const s = pickLine(ev, {});
      assert.ok(!/\{[^}]*\}/.test(s), `unfilled placeholder in ${ev}: ${s}`);
    }
  }

  for (let i = 0; i < 20; i += 1) {
    assert.ok(LINES.idle_home.includes(pickLine('unknown_fallback_check')));
  }
});
