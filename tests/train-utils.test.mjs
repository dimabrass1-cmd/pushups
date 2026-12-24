import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EXERCISES, MODES, EMOS, MILESTONES, RANKED_BOT_FALLBACK_SEC, INITIAL_HUD,
  isExercise, isMode, normalizeRoom, sanitizeRoomKey, randomRoomCode, getMyElo,
  genUuid, readStoredBotStartAttempt, writeStoredBotStartAttempt,
  duelLikeForCanvas, exerciseEngineMismatch,
} from '../src/game/trainUtils.ts';

function withMockSessionStorage(mock, fn) {
  const desc = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: mock });
  try {
    return fn();
  } finally {
    if (desc) Object.defineProperty(globalThis, 'sessionStorage', desc);
    else delete globalThis.sessionStorage;
  }
}

function createMemorySessionStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    _map: map,
  };
}

test('constants and INITIAL_HUD match expected values', () => {
  assert.deepEqual(EXERCISES, ['push', 'squat', 'situp']);
  assert.deepEqual(MODES, ['free', 'daily', 'duel', 'ranked', 'challenge']);
  assert.deepEqual(EMOS, ['🔥', '💪', '😂', '😈', '👏']);
  assert.deepEqual(MILESTONES, [5, 10, 25, 50]);
  assert.equal(RANKED_BOT_FALLBACK_SEC, 25);
  assert.deepEqual(INITIAL_HUD, {
    reps: 0, bestSet: 0, curSet: 0, qualityPct: 100, depthPct: 0,
    phase: 'up', ready: false, formOk: true, formIssue: null, hintKey: 'start_cam',
  });
});

test('isExercise validates known exercises', () => {
  assert.equal(isExercise('push'), true);
  assert.equal(isExercise('squat'), true);
  assert.equal(isExercise('situp'), true);
  assert.equal(isExercise('pushup'), false);
  assert.equal(isExercise('Push'), false);
  assert.equal(isExercise(''), false);
  assert.equal(isExercise(undefined), false);
});

test('isMode validates known modes', () => {
  for (const m of MODES) assert.equal(isMode(m), true);
  assert.equal(isMode('training'), false);
  assert.equal(isMode('FREE'), false);
  assert.equal(isMode(undefined), false);
});

test('normalizeRoom strips non-alphanumerics, lowercases, enforces length 3..20', () => {
  assert.equal(normalizeRoom(undefined), '');
  assert.equal(normalizeRoom(''), '');
  assert.equal(normalizeRoom('a1'), '');
  assert.equal(normalizeRoom('ab!@#'), '');
  assert.equal(normalizeRoom('Ab-C_12!'), 'abc12');
  assert.equal(normalizeRoom('abc'), 'abc');
  assert.equal(normalizeRoom('ABCDEFGHIJKLMNOPQRSTUVWXYZ012345'), 'abcdefghijklmnopqrst');
  assert.equal(normalizeRoom('  Zz-99_xx  '), 'zz99xx');
});

test('sanitizeRoomKey allows underscore/hyphen, max 40 chars, and pb-room fallback', () => {
  assert.equal(sanitizeRoomKey(''), 'pb-room');
  assert.equal(sanitizeRoomKey('!!!'), 'pb-room');
  assert.equal(sanitizeRoomKey('Room_One-2!'), 'room_one-2');
  assert.equal(sanitizeRoomKey('a'.repeat(60)), 'a'.repeat(40));
  assert.equal(sanitizeRoomKey('КОМНАТА_1'), '_1');
});

test('randomRoomCode returns 6 chars from unambiguous alphabet', () => {
  const allowed = /^[abcdefghjkmnpqrstuvwxyz23456789]{6}$/;
  for (let i = 0; i < 500; i++) {
    const code = randomRoomCode();
    assert.equal(code.length, 6);
    assert.match(code, allowed);
  }
});

test('getMyElo resolves per-exercise rating, fallbacks, and non-finite values', () => {
  assert.equal(getMyElo(null, 'push'), 1000);
  assert.equal(getMyElo(undefined, 'squat'), 1000);
  const profile = { elo: 1200, eloPush: 1300, eloSquat: 1400, eloSitup: 1500 };
  assert.equal(getMyElo(profile, 'push'), 1300);
  assert.equal(getMyElo(profile, 'squat'), 1400);
  assert.equal(getMyElo(profile, 'situp'), 1500);
  const partial = { elo: 1150, eloPush: undefined, eloSquat: null, eloSitup: NaN };
  assert.equal(getMyElo(partial, 'push'), 1150);
  assert.equal(getMyElo(partial, 'squat'), 1150);
  assert.equal(getMyElo(partial, 'situp'), 1000);
  assert.equal(getMyElo({ elo: Infinity, eloPush: Infinity, eloSquat: undefined, eloSitup: undefined }, 'push'), 1000);
  assert.equal(getMyElo({ elo: 0, eloPush: 0, eloSquat: 0, eloSitup: 0 }, 'push'), 0);
});

test('genUuid produces RFC 4122 v4 UUIDs (native and fallback)', () => {
  const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  for (let i = 0; i < 20; i++) assert.match(genUuid(), uuidRe);

  const desc = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  try {
    Object.defineProperty(globalThis, 'crypto', { configurable: true, value: undefined });
    assert.match(genUuid(), uuidRe);
  } finally {
    if (desc) Object.defineProperty(globalThis, 'crypto', desc);
  }
});

test('duelLikeForCanvas is true only for duel and ranked', () => {
  assert.equal(duelLikeForCanvas('duel'), true);
  assert.equal(duelLikeForCanvas('ranked'), true);
  assert.equal(duelLikeForCanvas('free'), false);
  assert.equal(duelLikeForCanvas('daily'), false);
  assert.equal(duelLikeForCanvas('challenge'), false);
});

test('exerciseEngineMismatch checks engine.exercise against current exercise', () => {
  assert.equal(exerciseEngineMismatch(null, 'push'), false);
  assert.equal(exerciseEngineMismatch(undefined, 'push'), false);
  assert.equal(exerciseEngineMismatch({ exercise: 'push' }, 'push'), false);
  assert.equal(exerciseEngineMismatch({ exercise: 'squat' }, 'push'), true);
  assert.equal(exerciseEngineMismatch({}, 'push'), true);
});

test('read/writeStoredBotStartAttempt round-trip and validate stored attempts', () => {
  const storage = createMemorySessionStorage();
  withMockSessionStorage(storage, () => {
    assert.equal(readStoredBotStartAttempt(), null);
    const attempt = { sessionId: 'sess-1', ex: 'push', daily: true, savedAt: Date.now() };
    writeStoredBotStartAttempt(attempt);
    assert.deepEqual(readStoredBotStartAttempt(), attempt);

    storage.setItem('pb_bot_start_attempt_v1', '{bad json');
    assert.equal(readStoredBotStartAttempt(), null);

    storage.setItem('pb_bot_start_attempt_v1', JSON.stringify({ ...attempt, daily: 'yes' }));
    assert.equal(readStoredBotStartAttempt(), null);

    storage.setItem('pb_bot_start_attempt_v1', JSON.stringify({ ...attempt, sessionId: '   ' }));
    assert.equal(readStoredBotStartAttempt(), null);

    storage.setItem('pb_bot_start_attempt_v1', JSON.stringify({ ...attempt, savedAt: Date.now() - 11 * 60 * 1000 }));
    assert.equal(readStoredBotStartAttempt(), null);

    storage.setItem('pb_bot_start_attempt_v1', JSON.stringify({ ...attempt, savedAt: Date.now() + 120_000 }));
    assert.equal(readStoredBotStartAttempt(), null);

    writeStoredBotStartAttempt(null);
    assert.equal(storage.getItem('pb_bot_start_attempt_v1'), null);
  });
});

test('bot start attempt helpers survive unavailable storage', () => {
  const throwingStorage = {
    getItem() { throw new Error('denied'); },
    setItem() { throw new Error('denied'); },
    removeItem() { throw new Error('denied'); },
  };
  withMockSessionStorage(throwingStorage, () => {
    assert.equal(readStoredBotStartAttempt(), null);
    assert.doesNotThrow(() => writeStoredBotStartAttempt({ sessionId: 's', ex: 'push', daily: false, savedAt: Date.now() }));
    assert.doesNotThrow(() => writeStoredBotStartAttempt(null));
  });
});
