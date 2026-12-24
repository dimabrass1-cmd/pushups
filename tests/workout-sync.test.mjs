import test from 'node:test';
import assert from 'node:assert/strict';
import {
  WORKOUT_MIN_TEMPO,
  computeWorkoutDurationSec,
  minWorkoutDurationSec,
  saveWorkoutWithFallback,
} from '../src/lib/workoutSync.ts';
import { getPendingWorkouts, getRejectedWorkouts } from '../src/lib/pendingWorkouts.ts';

class FakeStorage {
  constructor() {
    this.map = new Map();
  }
  get length() { return this.map.size; }
  key(i) { return [...this.map.keys()][i] ?? null; }
  getItem(k) { const key = String(k); return this.map.has(key) ? this.map.get(key) : null; }
  setItem(k, v) { this.map.set(String(k), String(v)); }
  removeItem(k) { this.map.delete(String(k)); }
  clear() { this.map.clear(); }
}

const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

function setupStorage() {
  const storage = new FakeStorage();
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true });
  Object.defineProperty(globalThis, 'navigator', { value: { onLine: true }, configurable: true });
  return storage;
}

function restoreStorage() {
  if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage);
  else delete globalThis.localStorage;
  if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
  else delete globalThis.navigator;
}

function args(overrides = {}) {
  return {
    key: 'workout-key-1',
    exercise: 'push',
    reps: 10,
    bestSet: 10,
    durationSec: 30,
    ...overrides,
  };
}

test.after(() => restoreStorage());

test('WORKOUT_MIN_TEMPO and minWorkoutDurationSec apply tempo table with minimum floor of 3', () => {
  assert.deepEqual(WORKOUT_MIN_TEMPO, { push: 0.5, situp: 0.5, squat: 0.6 });
  assert.equal(minWorkoutDurationSec('push', 10), 5);
  assert.equal(minWorkoutDurationSec('push', 1), 3);
  assert.equal(minWorkoutDurationSec('situp', 20), 10);
  assert.equal(minWorkoutDurationSec('squat', 10), 6);
  assert.equal(minWorkoutDurationSec('squat', 5), 3);
  assert.equal(minWorkoutDurationSec('other', 10), 5);
  assert.equal(minWorkoutDurationSec('push', 0), 3);
  assert.equal(minWorkoutDurationSec('push', -5), 3);

  for (const ex of ['push', 'situp', 'squat', 'other']) {
    for (const reps of [1, 2, 3, 4, 10, 50, 250]) {
      const serverMin = Math.max(1, Math.ceil(reps * (ex === 'squat' ? 0.6 : 0.5)));
      assert.ok(minWorkoutDurationSec(ex, reps) >= serverMin);
    }
  }
});

test('computeWorkoutDurationSec clamps to minWorkoutDurationSec, rounds seconds, and caps at 3600', () => {
  assert.equal(computeWorkoutDurationSec('push', 10, 2500), 5);
  assert.equal(computeWorkoutDurationSec('push', 10, 8000), 8);
  assert.equal(computeWorkoutDurationSec('push', 10, 1000), 5);
  assert.equal(computeWorkoutDurationSec('push', 10, -500), 5);
  assert.equal(computeWorkoutDurationSec('push', 1, 2000), 3);
  assert.equal(computeWorkoutDurationSec('squat', 10, 7000), 7);
  assert.equal(computeWorkoutDurationSec('push', 10, 10_000_000), 3600);
});

test('saveWorkoutWithFallback skips network for reps <= 0', async () => {
  setupStorage();
  try {
    let called = 0;
    const out = await saveWorkoutWithFallback(args({ reps: 0 }), async () => { called += 1; return { ok: true }; });
    assert.deepEqual(out, { status: 'ok', result: null });
    assert.equal(called, 0);
    assert.deepEqual(getPendingWorkouts(), []);
  } finally {
    restoreStorage();
  }
});

test('saveWorkoutWithFallback success path sends clamped payload with clientId=key and silent option, and clears pending entry', async () => {
  setupStorage();
  try {
    const { enqueuePendingWorkout } = await import('../src/lib/pendingWorkouts.ts');
    enqueuePendingWorkout({ key: 'workout-key-1', exercise: 'push', reps: 10, bestSet: 10, durationSec: 30, context: 'free' });

    const calls = [];
    const serverRes = { ok: true, workout: { id: 'w1' } };
    const out = await saveWorkoutWithFallback(args({ durationSec: 1 }), async (payload, opts) => {
      calls.push({ payload, opts });
      return serverRes;
    });

    assert.deepEqual(out, { status: 'ok', result: serverRes });
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].opts, { silent: true });
    assert.deepEqual(calls[0].payload, {
      exercise: 'push',
      reps: 10,
      bestSet: 10,
      durationSec: 5,
      context: 'free',
      challengeCode: undefined,
      clientId: 'workout-key-1',
    });
    assert.deepEqual(getPendingWorkouts(), []);
    assert.deepEqual(getRejectedWorkouts(), []);
  } finally {
    restoreStorage();
  }
});

test('saveWorkoutWithFallback treats duplicate ok response as success without queuing', async () => {
  setupStorage();
  try {
    const dup = { ok: true, duplicate: true };
    const out = await saveWorkoutWithFallback(args(), async () => dup);
    assert.deepEqual(out, { status: 'ok', result: dup });
    assert.equal(getPendingWorkouts().length, 0);
    assert.equal(getRejectedWorkouts().length, 0);
  } finally {
    restoreStorage();
  }
});

test('saveWorkoutWithFallback quarantines permanent rejections (and removes any prior pending copy) instead of requeuing', async () => {
  setupStorage();
  try {
    const { enqueuePendingWorkout } = await import('../src/lib/pendingWorkouts.ts');
    enqueuePendingWorkout({ key: 'workout-key-1', exercise: 'push', reps: 10, bestSet: 10, durationSec: 30, context: 'free' });

    const out = await saveWorkoutWithFallback(
      args({ reps: 0, bestSet: 0, durationSec: 1 }),
      async () => ({ ok: true }),
    );
    assert.deepEqual(out, { status: 'ok', result: null });

    const badOut = await saveWorkoutWithFallback(
      args({ bestSet: 0, durationSec: 2 }),
      async () => ({ ok: false, error: 'bad duration' }),
    );
    assert.deepEqual(badOut, { status: 'rejected', error: 'bad duration' });
    assert.equal(getPendingWorkouts().length, 0, 'not left in pending queue');

    const rejected = getRejectedWorkouts();
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].key, 'workout-key-1');
    assert.equal(rejected[0].reason, 'bad duration');
    assert.equal(rejected[0].bestSet, 1, 'bestSet clamped to >= 1 in quarantine item');
    assert.ok(rejected[0].durationSec >= 5);
    assert.equal(rejected[0].context, 'free');

    const statusOut = await saveWorkoutWithFallback(
      args({ key: 'workout-key-2' }),
      async () => ({ ok: false, status: 400 }),
    );
    assert.deepEqual(statusOut, { status: 'rejected', error: 'rejected' });
    assert.equal(getRejectedWorkouts().length, 2);
    assert.equal(getPendingWorkouts().length, 0);
  } finally {
    restoreStorage();
  }
});

test('saveWorkoutWithFallback enqueues transient failures, null responses, and thrown exceptions with clamped duration', async () => {
  for (const mode of ['server_error', 'null', 'throw', 'offline-null']) {
    setupStorage();
    try {
      const out = await saveWorkoutWithFallback(
        args({ durationSec: 1, context: 'challenge', challengeCode: 'CHAL1' }),
        async () => {
          if (mode === 'throw') throw new Error('socket lost');
          if (mode === 'server_error') return { ok: false, error: 'server_error' };
          return null;
        },
      );
      assert.deepEqual(out, { status: 'queued', key: 'workout-key-1' });
      const pending = getPendingWorkouts();
      assert.equal(pending.length, 1);
      assert.equal(pending[0].key, 'workout-key-1');
      assert.equal(pending[0].durationSec, 5, 'duration clamped to min tempo before enqueue');
      assert.equal(pending[0].context, 'challenge');
      assert.equal(pending[0].challengeCode, 'CHAL1');
      assert.equal(getRejectedWorkouts().length, 0);
    } finally {
      restoreStorage();
    }
  }
});

test('saveWorkoutWithFallback returns failed (not queued) when localStorage write throws or is unavailable', async () => {
  const quotaStorage = new FakeStorage();
  quotaStorage.setItem = () => { throw new Error('QuotaExceededError'); };
  Object.defineProperty(globalThis, 'localStorage', { value: quotaStorage, configurable: true });
  try {
    const out = await saveWorkoutWithFallback(args(), async () => null);
    assert.deepEqual(out, { status: 'failed' });
    assert.equal(quotaStorage.map.size, 0);
  } finally {
    restoreStorage();
  }

  Object.defineProperty(globalThis, 'localStorage', {
    get() { throw new Error('SecurityError: storage disabled'); },
    configurable: true,
  });
  try {
    const out = await saveWorkoutWithFallback(args(), async () => ({ ok: false, error: 'network' }));
    assert.deepEqual(out, { status: 'failed' });
  } finally {
    restoreStorage();
  }
});

test('saveWorkoutWithFallback returns failed when setItem silently drops the write', async () => {
  const droppingStorage = new FakeStorage();
  droppingStorage.setItem = () => {};
  Object.defineProperty(globalThis, 'localStorage', { value: droppingStorage, configurable: true });
  try {
    const out = await saveWorkoutWithFallback(args(), async () => null);
    assert.deepEqual(out, { status: 'failed' });
    assert.deepEqual(getPendingWorkouts(), []);
  } finally {
    restoreStorage();
  }
});
