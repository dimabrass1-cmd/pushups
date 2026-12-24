import test from 'node:test';
import assert from 'node:assert/strict';
import {
  sanitizeBotSchedule,
  isPlausibleP2PScore,
  isValidMatchId,
  matchesDuelMid,
  selectReusableBotSession,
  isTransientBotStartFailure,
  isJoinStatusAcceptable,
  isPlausibleScoreDelta,
  BOT_START_ATTEMPT_TTL_MS,
} from '../src/lib/duelProtocol.ts';

test('bot schedule sanitizer accepts finite timestamps in 0..60000 and sorts a copy', () => {
  const input = [3000, 1500.5, 0, 60000];
  const copy = [...input];
  const result = sanitizeBotSchedule(input);
  assert.deepEqual(result, [0, 1500.5, 3000, 60000]);
  assert.deepEqual(input, copy);
  assert.deepEqual(sanitizeBotSchedule([]), []);
});

test('bot schedule sanitizer rejects missing or invalid schedules', () => {
  assert.equal(sanitizeBotSchedule(undefined), null);
  assert.equal(sanitizeBotSchedule(null), null);
  assert.equal(sanitizeBotSchedule('123'), null);
  assert.equal(sanitizeBotSchedule({ 0: 100 }), null);
  assert.equal(sanitizeBotSchedule([NaN]), null);
  assert.equal(sanitizeBotSchedule([Infinity]), null);
  assert.equal(sanitizeBotSchedule([-1]), null);
  assert.equal(sanitizeBotSchedule([60001]), null);
  assert.equal(sanitizeBotSchedule([1000, '2000']), null);
  assert.equal(sanitizeBotSchedule([null]), null);
});

test('P2P score rejects huge, non-integer, negative, and non-number values', () => {
  assert.equal(isPlausibleP2PScore(999999, 60), false);
  assert.equal(isPlausibleP2PScore(251, 1000), false);
  assert.equal(isPlausibleP2PScore(NaN, 30), false);
  assert.equal(isPlausibleP2PScore(Infinity, 30), false);
  assert.equal(isPlausibleP2PScore('5', 30), false);
  assert.equal(isPlausibleP2PScore(null, 30), false);
  assert.equal(isPlausibleP2PScore(undefined, 30), false);
  assert.equal(isPlausibleP2PScore(-1, 30), false);
  assert.equal(isPlausibleP2PScore(4.5, 30), false);
});

test('P2P score bound is floor(elapsedActiveSec * 2 + 6) within integer 0..250', () => {
  assert.equal(isPlausibleP2PScore(0, 0), true);
  assert.equal(isPlausibleP2PScore(6, 0), true);
  assert.equal(isPlausibleP2PScore(7, 0), false);
  assert.equal(isPlausibleP2PScore(8, 1), true);
  assert.equal(isPlausibleP2PScore(9, 1), false);
  assert.equal(isPlausibleP2PScore(26, 10), true);
  assert.equal(isPlausibleP2PScore(27, 10), false);
  assert.equal(isPlausibleP2PScore(36, 15), true);
  assert.equal(isPlausibleP2PScore(37, 15), false);
  assert.equal(isPlausibleP2PScore(126, 60), true);
  assert.equal(isPlausibleP2PScore(127, 60), false);
  assert.equal(isPlausibleP2PScore(250, 1000), true);
  assert.equal(isPlausibleP2PScore(10, -1), false);
  assert.equal(isPlausibleP2PScore(10, NaN), false);
});

test('isPlausibleScoreDelta enforces per-update rate, monotonicity, non-negative integers, and finite numbers', () => {
  assert.equal(isPlausibleScoreDelta(0, 2, 100), true);
  assert.equal(isPlausibleScoreDelta(10, 12, 100), true);
  assert.equal(isPlausibleScoreDelta(0, 20, 100), false);
  assert.equal(isPlausibleScoreDelta(0, 4, 100), true);
  assert.equal(isPlausibleScoreDelta(0, 5, 100), false);
  assert.equal(isPlausibleScoreDelta(0, 3, 0), true);
  assert.equal(isPlausibleScoreDelta(0, 4, 0), false);
  assert.equal(isPlausibleScoreDelta(0, 50, 100), false);
  assert.equal(isPlausibleScoreDelta(50, 100, 100), false);

  assert.equal(isPlausibleScoreDelta(0, 1, 100.5), true);
  assert.equal(isPlausibleScoreDelta(0, 9, 3000), true);
  assert.equal(isPlausibleScoreDelta(0, 10, 3000), false);
  assert.equal(isPlausibleScoreDelta(0, 10, 3200), true);
  assert.equal(isPlausibleScoreDelta(240, 250, 5000), true);

  assert.equal(isPlausibleScoreDelta(0, 1, -1), false);
  assert.equal(isPlausibleScoreDelta(0, -1, 100), false);
  assert.equal(isPlausibleScoreDelta(-1, 0, 100), false);
  assert.equal(isPlausibleScoreDelta(10, 9, 100), false);

  for (const [prev, next, dt] of [
    [NaN, 1, 100],
    [0, NaN, 100],
    [0, 1, NaN],
    [0, 1, Infinity],
    [Infinity, 2, 100],
    ['0', 1, 100],
    [0, '1', 100],
    [0, 1, '100'],
    [null, 1, 100],
    [0, null, 100],
    [undefined, 1, 100],
    [0, 1.5, 100],
    [0.5, 2, 100],
  ]) {
    assert.equal(isPlausibleScoreDelta(prev, next, dt), false, JSON.stringify([prev, next, dt]));
  }
});

test('match id validation and binding checks', () => {
  assert.equal(isValidMatchId('match-1'), true);
  assert.equal(isValidMatchId(''), false);
  assert.equal(isValidMatchId('   '), false);
  assert.equal(isValidMatchId(123), false);
  assert.equal(matchesDuelMid('m1', 'm1', true), true);
  assert.equal(matchesDuelMid('m2', 'm1', false), false);
  assert.equal(matchesDuelMid('m2', 'm1', true), false);
  assert.equal(matchesDuelMid(undefined, 'm1', true), false);
  assert.equal(matchesDuelMid(undefined, 'm1', false), true);
  assert.equal(matchesDuelMid('m2', null, true), true);
});

test('reusable bot session selection matches ex/daily and TTL only', () => {
  const now = 1_700_000_000_000;
  const saved = { sessionId: '9b0e8f4a-1234-4cde-8f01-1234567890ab', ex: 'push', daily: false, savedAt: now - 60_000 };
  assert.deepEqual(selectReusableBotSession(saved, 'push', false, now), saved);
  assert.equal(selectReusableBotSession(saved, 'squat', false, now), null);
  assert.equal(selectReusableBotSession(saved, 'push', true, now), null);
  assert.equal(selectReusableBotSession(saved, 'push', false, now + (BOT_START_ATTEMPT_TTL_MS - 60_000)), null);
  assert.equal(selectReusableBotSession({ ...saved, savedAt: now - BOT_START_ATTEMPT_TTL_MS - 1 }, 'push', false, now), null);
  assert.equal(selectReusableBotSession({ ...saved, sessionId: '' }, 'push', false, now), null);
  assert.equal(selectReusableBotSession(null, 'push', false, now), null);
});

test('bot start failure classification keeps only transient/unconfirmed attempts', () => {
  assert.equal(isTransientBotStartFailure({ ok: false, error: 'network' }), true);
  assert.equal(isTransientBotStartFailure(null), true);
  assert.equal(isTransientBotStartFailure(undefined), true);
  assert.equal(isTransientBotStartFailure({ ok: false, error: 'no_duel_tickets' }), false);
  assert.equal(isTransientBotStartFailure({ ok: false, error: 'daily_bot_limit' }), false);
  assert.equal(isTransientBotStartFailure({ ok: false, error: 'session_settled' }), false);
});

test('join status acceptance requires ok and non-terminal match status', () => {
  assert.equal(isJoinStatusAcceptable({ ok: true }), true);
  assert.equal(isJoinStatusAcceptable({ ok: true, status: 'active' }), true);
  assert.equal(isJoinStatusAcceptable({ ok: true, status: 'waiting' }), true);
  assert.equal(isJoinStatusAcceptable({ ok: true, status: 'finished' }), false);
  assert.equal(isJoinStatusAcceptable({ ok: true, status: 'cancelled' }), false);
  assert.equal(isJoinStatusAcceptable({ ok: false, status: 'active' }), false);
  assert.equal(isJoinStatusAcceptable(null), false);
});
