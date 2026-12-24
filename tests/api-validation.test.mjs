import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createEventRateLimiter,
  isValidEventName,
  isValidUuid,
  parseBotFinishRequest,
  parseWorkoutRequest,
  sanitizeEventProps,
  validateDuelScores,
} from '../supabase/functions/pb-api/validation.mjs';

const validWorkout = {
  reps: 20,
  exercise: 'push',
  durationSec: 30,
  bestSet: 12,
  context: 'free',
};

test('parseWorkoutRequest rejects invalid reps with bad reps', () => {
  for (const reps of [0, -1, NaN, Infinity, 1.5, '5', undefined, null, true, 251]) {
    const res = parseWorkoutRequest({ ...validWorkout, reps });
    assert.equal(res.ok, false, `expected reps=${String(reps)} to fail`);
    assert.equal(res.error, 'bad reps');
  }
  const missing = { ...validWorkout };
  delete missing.reps;
  assert.deepEqual(parseWorkoutRequest(missing), { ok: false, error: 'bad reps' });
});

test('parseWorkoutRequest accepts valid integer reps and keeps server-controlled fields out', () => {
  const res = parseWorkoutRequest({ ...validWorkout, reps: 1, durationSec: 1, bestSet: 1, source: 'manual', clientId: '123e4567-e89b-42d3-a456-426614174000' });
  assert.equal(res.ok, true);
  assert.deepEqual(res.value, {
    reps: 1,
    exercise: 'push',
    durationSec: 1,
    bestSet: 1,
    context: 'free',
    challengeCode: null,
    clientId: '123e4567-e89b-42d3-a456-426614174000',
  });
});

test('parseWorkoutRequest validates exercise, duration tempo, and bestSet', () => {
  assert.equal(parseWorkoutRequest({ ...validWorkout, exercise: 'pullup' }).ok, false);
  for (const durationSec of [0, -1, NaN, Infinity, '30', null, undefined, true, 3601, 9.9]) {
    assert.equal(parseWorkoutRequest({ ...validWorkout, reps: 20, durationSec }).ok, false, `duration=${String(durationSec)}`);
  }
  assert.equal(parseWorkoutRequest({ ...validWorkout, exercise: 'push', reps: 20, durationSec: 10 }).ok, true);
  assert.equal(parseWorkoutRequest({ ...validWorkout, exercise: 'situp', reps: 20, durationSec: 10 }).ok, true);
  assert.equal(parseWorkoutRequest({ ...validWorkout, exercise: 'squat', reps: 20, durationSec: 12 }).ok, true);
  assert.equal(parseWorkoutRequest({ ...validWorkout, exercise: 'squat', reps: 20, durationSec: 11.9 }).ok, false);

  for (const bestSet of [0, -2, 1.5, NaN, '5', 21, undefined]) {
    assert.equal(parseWorkoutRequest({ ...validWorkout, bestSet }).ok, false, `bestSet=${String(bestSet)}`);
  }
  assert.equal(parseWorkoutRequest({ ...validWorkout, context: 'unknown' }).value.context, 'free');
  assert.equal(parseWorkoutRequest({ ...validWorkout, context: 'ranked' }).value.context, 'ranked');
});

test('clientId and UUID validation', () => {
  assert.equal(isValidUuid('123e4567-e89b-42d3-a456-426614174000'), true);
  assert.equal(isValidUuid('not-a-uuid'), false);
  assert.equal(isValidUuid(null), false);
  assert.equal(parseWorkoutRequest({ ...validWorkout, clientId: 'bad' }).ok, false);
  assert.equal(parseWorkoutRequest({ ...validWorkout, clientId: '' }).ok, false);
  assert.equal(parseWorkoutRequest({ ...validWorkout, clientId: null }).value.clientId, null);
});

test('duel score and bot finish validation reject NaN, non-numbers, negatives, and out-of-range values', () => {
  assert.deepEqual(validateDuelScores(10, 12), { ok: true, myScore: 10, oppScore: 12 });
  for (const bad of [-1, NaN, Infinity, '5', null, undefined, 251, 1.5]) {
    assert.equal(validateDuelScores(bad, 10).ok, false);
    assert.equal(validateDuelScores(10, bad).ok, false);
  }
  assert.equal(parseBotFinishRequest({ myScore: 12, durationSec: 45 }).ok, true);
  for (const myScore of [-1, NaN, '12', 1.5, 251]) {
    assert.equal(parseBotFinishRequest({ myScore, durationSec: 45 }).ok, false);
  }
  for (const durationSec of [-1, NaN, Infinity, '45', undefined]) {
    assert.equal(parseBotFinishRequest({ myScore: 10, durationSec }).ok, false);
  }
});

test('event name and props sanitizer enforce scalar bounds and JSON size', () => {
  assert.equal(isValidEventName('a1'), true);
  assert.equal(isValidEventName('screen_view'), true);
  for (const name of ['a', '1abc', 'Abc', 'ab-c', 'ab cd', '', null, 'a'.repeat(41)]) {
    assert.equal(isValidEventName(name), false, `name=${String(name)}`);
  }

  const props = {
    s: 'x'.repeat(200),
    n: 42,
    b: true,
    badNum: NaN,
    inf: Infinity,
    obj: { nested: 1 },
    arr: [1],
    nil: null,
  };
  for (let i = 0; i < 15; i++) props['k' + i] = i;
  const clean = sanitizeEventProps(props);
  assert.equal(clean.s.length, 120);
  assert.equal(clean.n, 42);
  assert.equal(clean.b, true);
  assert.equal('badNum' in clean, false);
  assert.equal('inf' in clean, false);
  assert.equal('obj' in clean, false);
  assert.equal('arr' in clean, false);
  assert.equal('nil' in clean, false);
  assert.ok(Object.keys(clean).length <= 10);
  assert.ok(JSON.stringify(clean).length <= 1500);

  const manyLongKeys = {};
  for (let i = 0; i < 10; i++) manyLongKeys['key_' + i] = 'й'.repeat(120);
  assert.ok(JSON.stringify(sanitizeEventProps(manyLongKeys)).length <= 1500);
  assert.deepEqual(sanitizeEventProps(null), {});
  assert.deepEqual(sanitizeEventProps([1, 2]), {});
});

test('event rate limiter allows 30 events per 60s per user', () => {
  const allow = createEventRateLimiter({ limit: 30, windowMs: 60000 });
  for (let i = 0; i < 30; i++) assert.equal(allow('u1', 1000), true);
  assert.equal(allow('u1', 1000), false);
  assert.equal(allow('u2', 1000), true);
  assert.equal(allow('u1', 62000), true);
});
