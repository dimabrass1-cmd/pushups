import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PENDING_QUEUE_WARN_THRESHOLD,
  clearRejectedWorkouts,
  clientWorkoutIdFromKey,
  enqueuePendingWorkout,
  flushPendingWorkouts,
  getPendingWorkouts,
  getRejectedWorkouts,
  isPermanentWorkoutRejection,
  recordRejectedWorkout,
  removePendingWorkout,
  subscribePendingWorkouts,
} from '../src/lib/pendingWorkouts.ts';

const LEGACY_KEY = 'pb_pending_workouts_v1';
const ITEM_PREFIX = 'pb_pending_workout_item_v1:';
const LOCK_KEY = 'pb_pending_workouts_lock_v1';
const REJECTED_KEY = 'pb_rejected_workouts_v1';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const V4_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const originalDescriptors = {
  localStorage: Object.getOwnPropertyDescriptor(globalThis, 'localStorage'),
  navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator'),
  window: Object.getOwnPropertyDescriptor(globalThis, 'window'),
};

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

function itemStorageKey(key) {
  return ITEM_PREFIX + encodeURIComponent(key);
}

function restoreGlobals() {
  for (const [k, desc] of Object.entries(originalDescriptors)) {
    if (desc) Object.defineProperty(globalThis, k, desc);
    else delete globalThis[k];
  }
}

function setupEnv({ online = true, locks = undefined } = {}) {
  restoreGlobals();
  const storage = new FakeStorage();
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true });
  Object.defineProperty(globalThis, 'navigator', {
    value: { onLine: online, ...(locks ? { locks } : {}) },
    configurable: true,
  });
  return storage;
}

function sample(key, extra = {}) {
  return {
    key,
    exercise: 'push',
    reps: 10,
    bestSet: 10,
    durationSec: 40,
    context: 'free',
    ...extra,
  };
}

function seedItem(storage, obj) {
  storage.setItem(itemStorageKey(obj.key), JSON.stringify(obj));
}

function assertServerValid(item) {
  assert.ok(Number.isInteger(item.reps) && item.reps >= 1 && item.reps <= 250, `reps bounds: ${item.reps}`);
  assert.ok(Number.isInteger(item.bestSet) && item.bestSet >= 1 && item.bestSet <= item.reps, `bestSet bounds: ${item.bestSet}`);
  const minDur = Math.max(1, Math.ceil(item.reps * (item.exercise === 'squat' ? 0.6 : 0.5)));
  assert.ok(Number.isInteger(item.durationSec) && item.durationSec >= minDur && item.durationSec <= 3600,
    `duration bounds: ${item.durationSec} not in [${minDur}, 3600]`);
}

function deferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

function assertFlushResult(actual, expected) {
  const { sentKeys, rejectedKeys, ...rest } = actual;
  assert.deepEqual(rest, {
    sent: 0,
    remaining: 0,
    dropped: 0,
    quarantined: 0,
    skippedOffline: false,
    ...expected,
  });
  assert.equal(sentKeys.length, actual.sent, "sentKeys tracks delivered items");
  assert.equal(rejectedKeys.length, actual.quarantined, "rejectedKeys tracks quarantined items");
}

test.after(() => restoreGlobals());

test('clientWorkoutIdFromKey passes UUID keys through and derives stable RFC-4122 v4 UUIDs for legacy keys', () => {
  const uuid = '123e4567-e89b-42d3-a456-426614174000';
  assert.equal(clientWorkoutIdFromKey(uuid), uuid);
  assert.equal(clientWorkoutIdFromKey('legacy-key-1'), clientWorkoutIdFromKey('legacy-key-1'));

  const legacyIds = ['legacy-1', `${Date.now()}-abc123`, 'other/legacy:key'].map(clientWorkoutIdFromKey);
  for (const id of legacyIds) {
    assert.match(id, V4_UUID_RE);
    assert.equal(clientWorkoutIdFromKey(id), id);
  }
  assert.equal(new Set(legacyIds).size, legacyIds.length);
  assert.match(clientWorkoutIdFromKey('550e8400-e29b-41d4-a716-446655440000'), UUID_RE);
});

test('flush sender receives normalized fields and clientId matching exact key mapping for UUID and legacy keys', async () => {
  const storage = setupEnv();
  try {
    const uuid = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    enqueuePendingWorkout(sample(uuid, { exercise: 'push', reps: 10, durationSec: 3 }));
    enqueuePendingWorkout(sample('1700000000000-legacy99', { exercise: 'squat', reps: 40, durationSec: 18 }));

    const calls = [];
    const res = await flushPendingWorkouts(async (args, opts) => {
      calls.push({ args, opts });
      return { ok: true };
    });

    assertFlushResult(res, { sent: 2, remaining: 0, dropped: 0, quarantined: 0 });
    assert.equal(calls.length, 2);
    const pushCall = calls.find((c) => c.args.exercise === 'push');
    const squatCall = calls.find((c) => c.args.exercise === 'squat');
    assert.equal(pushCall.args.clientId, uuid);
    assert.equal(squatCall.args.clientId, clientWorkoutIdFromKey('1700000000000-legacy99'));
    assertServerValid({ ...pushCall.args, bestSet: pushCall.args.bestSet });
    assert.ok(squatCall.args.durationSec >= 24);
    assert.equal(pushCall.opts.silent, true);
    assert.equal(getPendingWorkouts().length, 0);
    assert.equal(storage.getItem(LOCK_KEY), null, 'storage lease released');
  } finally {
    restoreGlobals();
  }
});

test('retry after "server committed but client threw" resends the SAME clientId for idempotency', async () => {
  setupEnv();
  try {
    enqueuePendingWorkout(sample('non-uuid-retry-key', { reps: 12 }));
    const committedClientIds = [];
    const attemptIds = [];

    const first = await flushPendingWorkouts(async (args) => {
      attemptIds.push(args.clientId);
      committedClientIds.push(args.clientId);
      throw new Error('socket closed after server commit');
    });
    assertFlushResult(first, { sent: 0, remaining: 1, dropped: 0, quarantined: 0 });

    const second = await flushPendingWorkouts(async (args) => {
      attemptIds.push(args.clientId);
      committedClientIds.push(args.clientId);
      return { ok: true };
    });

    assertFlushResult(second, { sent: 1, remaining: 0, dropped: 0, quarantined: 0 });
    assert.deepEqual(attemptIds, [attemptIds[0], attemptIds[0]]);
    assert.equal(attemptIds[0], clientWorkoutIdFromKey('non-uuid-retry-key'));
    assert.equal(new Set(committedClientIds).size, 1);
  } finally {
    restoreGlobals();
  }
});

test('cross-tab localStorage lease blocks concurrent flush from a second module instance and is released after throw', async () => {
  const storage = setupEnv();
  try {
    const tabA = await import('../src/lib/pendingWorkouts.ts?tab=A');
    const tabB = await import('../src/lib/pendingWorkouts.ts?tab=B');
    enqueuePendingWorkout(sample('shared-item-1'));
    enqueuePendingWorkout(sample('shared-item-2'));

    const gate = deferred();
    const entered = deferred();
    let tabASends = 0;
    let tabBSends = 0;

    const pA = tabA.flushPendingWorkouts(async () => {
      tabASends += 1;
      entered.resolve();
      await gate.promise;
      return { ok: true };
    });

    await entered.promise;
    const resB = await tabB.flushPendingWorkouts(async () => {
      tabBSends += 1;
      return { ok: true };
    });

    assertFlushResult(resB, { sent: 0, remaining: 2, dropped: 0, quarantined: 0 });
    assert.equal(tabBSends, 0);

    gate.resolve();
    const resA = await pA;
    assertFlushResult(resA, { sent: 2, remaining: 0, dropped: 0, quarantined: 0 });
    assert.equal(tabASends, 2);
    assert.equal(storage.getItem(LOCK_KEY), null);

    tabA.enqueuePendingWorkout(sample('after-throw'));
    const throwRes = await tabA.flushPendingWorkouts(async () => {
      throw new Error('network down');
    });
    assertFlushResult(throwRes, { sent: 0, remaining: 1, dropped: 0, quarantined: 0 });
    assert.equal(storage.getItem(LOCK_KEY), null, 'lease released in finally after sender throw');

    const retryRes = await tabB.flushPendingWorkouts(async () => ({ ok: true }));
    assertFlushResult(retryRes, { sent: 1, remaining: 0, dropped: 0, quarantined: 0 });
  } finally {
    restoreGlobals();
  }
});

test('an unexpired lease held by another tab is respected, while an expired lease can be taken over', async () => {
  const storage = setupEnv();
  try {
    enqueuePendingWorkout(sample('lease-item'));
    storage.setItem(LOCK_KEY, JSON.stringify({ token: 'other-tab', expiresAt: Date.now() + 20_000 }));
    let calls = 0;
    const blocked = await flushPendingWorkouts(async () => { calls += 1; return { ok: true }; });
    assertFlushResult(blocked, { sent: 0, remaining: 1, dropped: 0, quarantined: 0 });
    assert.equal(calls, 0);

    storage.setItem(LOCK_KEY, JSON.stringify({ token: 'dead-tab', expiresAt: Date.now() - 1 }));
    const takenOver = await flushPendingWorkouts(async () => { calls += 1; return { ok: true }; });
    assertFlushResult(takenOver, { sent: 1, remaining: 0, dropped: 0, quarantined: 0 });
    assert.equal(calls, 1);
    assert.equal(storage.getItem(LOCK_KEY), null);
  } finally {
    restoreGlobals();
  }
});

test('Web Locks API is preferred with exclusive named lock, serializes separate module instances, and shares same-tab inFlight', async () => {
  let currentChain = Promise.resolve();
  const lockRequests = [];
  let activeSenders = 0;
  let maxActiveSenders = 0;

  const locks = {
    request(name, opts, cb) {
      lockRequests.push({ name, opts });
      const run = currentChain.then(() => cb());
      currentChain = run.catch(() => {});
      return run;
    },
  };
  setupEnv({ locks });
  try {
    const tab1 = await import('../src/lib/pendingWorkouts.ts?tab=1');
    const tab2 = await import('../src/lib/pendingWorkouts.ts?tab=2');
    tab1.enqueuePendingWorkout(sample('uuid-1', { exercise: 'push' }));
    tab2.enqueuePendingWorkout(sample('uuid-2', { exercise: 'squat' }));

    const sender = async () => {
      activeSenders += 1;
      maxActiveSenders = Math.max(maxActiveSenders, activeSenders);
      await new Promise((r) => setTimeout(r, 5));
      activeSenders -= 1;
      return { ok: true };
    };

    const p1 = tab1.flushPendingWorkouts(sender);
    const p1Again = tab1.flushPendingWorkouts(sender);
    assert.equal(p1, p1Again, 'nested call in same tab returns shared inFlight promise');
    const p2 = tab2.flushPendingWorkouts(sender);
    const [r1, r2] = await Promise.all([p1, p2]);

    assert.equal(r1.sent + r2.sent, 2);
    assert.equal(getPendingWorkouts().length, 0);
    assert.equal(maxActiveSenders, 1, 'Web Locks prevents overlapping senders');
    assert.ok(lockRequests.length >= 2);
    for (const req of lockRequests) {
      assert.equal(req.name, 'pb-pending-workouts-flush');
      assert.deepEqual(req.opts, { mode: 'exclusive' });
    }
  } finally {
    restoreGlobals();
  }
});

test('isPermanentWorkoutRejection matches 400 status, bad input codes, and permanent flag only when ok === false', () => {
  for (const error of ['bad reps', 'bad duration', 'bad exercise', 'bad bestSet', 'bad clientId', 'bad input']) {
    assert.equal(isPermanentWorkoutRejection({ ok: false, error }), true, error);
  }
  assert.equal(isPermanentWorkoutRejection({ ok: false, status: 400 }), true);
  assert.equal(isPermanentWorkoutRejection({ ok: false, status: 400, error: 'network' }), true);
  assert.equal(isPermanentWorkoutRejection({ ok: false, permanent: true }), true);

  for (const res of [
    null, undefined, 'bad duration', 400,
    { ok: true, status: 400, error: 'bad duration' },
    { ok: false, error: 'network' },
    { ok: false, error: 'server_error' },
    { ok: false, error: 'internal' },
    { ok: false, error: 'rate_limited' },
    { ok: false, error: 'unauthorized' },
    { ok: false, error: 'bad_init_data' },
    { ok: false, error: 'profile_error' },
    { ok: false, status: 401 },
    { ok: false, status: 429 },
    { ok: false, status: 500 },
    { ok: false },
    {},
  ]) {
    assert.equal(isPermanentWorkoutRejection(res), false, JSON.stringify(res));
  }
});

test('permanently rejected items are quarantined with reason and never block later valid items', async () => {
  setupEnv();
  try {
    const storage = globalThis.localStorage;
    seedItem(storage, sample('01-poison-duration', { savedAt: 1 }));
    seedItem(storage, sample('02-poison-400', { savedAt: 2, exercise: 'squat' }));
    seedItem(storage, sample('03-poison-flag', { savedAt: 3, exercise: 'situp' }));
    seedItem(storage, sample('04-valid-1', { savedAt: 4 }));
    seedItem(storage, sample('05-valid-2', { savedAt: 5 }));

    const seen = [];
    const res = await flushPendingWorkouts(async (args) => {
      seen.push(args);
      if (args.clientId === clientWorkoutIdFromKey('01-poison-duration')) {
        return { ok: false, error: 'bad duration' };
      }
      if (args.clientId === clientWorkoutIdFromKey('02-poison-400')) {
        return { ok: false, status: 400, error: 'unprocessable' };
      }
      if (args.clientId === clientWorkoutIdFromKey('03-poison-flag')) {
        return { ok: false, error: 'custom', permanent: true };
      }
      return { ok: true };
    });

    assertFlushResult(res, { sent: 2, remaining: 0, dropped: 3, quarantined: 3 });
    assert.equal(seen.length, 5, 'all items attempted, flush continued past poison');
    assert.equal(getPendingWorkouts().length, 0);
    assert.equal(getRejectedWorkouts().length, 3);

    const rejected = getRejectedWorkouts();
    assert.deepEqual(rejected.map((r) => r.reason), ['bad duration', 'unprocessable', 'custom']);
    for (const r of rejected) {
      assert.equal(typeof r.rejectedAt, 'number');
      assert.ok(r.rejectedAt > 0);
    }

    rejected[0].reason = 'mutated-copy';
    assert.equal(getRejectedWorkouts()[0].reason, 'bad duration', 'getRejectedWorkouts returns copies');
  } finally {
    restoreGlobals();
  }
});

test('permanent rejection on item #1 quarantines it and still sends item #2 in the same flush', async () => {
  setupEnv();
  try {
    seedItem(globalThis.localStorage, sample('01-bad', { savedAt: 1 }));
    seedItem(globalThis.localStorage, sample('02-good', { savedAt: 2 }));
    const res = await flushPendingWorkouts(async (args) => {
      if (args.clientId === clientWorkoutIdFromKey('01-bad')) return { ok: false, error: 'bad reps' };
      return { ok: true };
    });
    assertFlushResult(res, { sent: 1, remaining: 0, dropped: 1, quarantined: 1 });
    assert.deepEqual(getPendingWorkouts(), []);
    const rej = getRejectedWorkouts();
    assert.equal(rej.length, 1);
    assert.equal(rej[0].key, '01-bad');
    assert.equal(rej[0].reason, 'bad reps');
  } finally {
    restoreGlobals();
  }
});

test('transient server_error on item #1 records attempts and continues to send item #2 with stable clientId', async () => {
  setupEnv();
  try {
    seedItem(globalThis.localStorage, sample('01-transient', { savedAt: 1 }));
    seedItem(globalThis.localStorage, sample('02-after-transient', { savedAt: 2 }));

    const firstIds = [];
    const first = await flushPendingWorkouts(async (args) => {
      firstIds.push(args.clientId);
      if (args.clientId === clientWorkoutIdFromKey('01-transient')) {
        return { ok: false, error: 'server_error' };
      }
      return { ok: true };
    });

    assertFlushResult(first, { sent: 1, remaining: 1, dropped: 0, quarantined: 0 });
    assert.deepEqual(firstIds, [
      clientWorkoutIdFromKey('01-transient'),
      clientWorkoutIdFromKey('02-after-transient'),
    ]);
    const pending = getPendingWorkouts();
    assert.equal(pending.length, 1);
    assert.equal(pending[0].key, '01-transient');
    assert.ok(pending[0].attempts >= 1);
    assert.equal(pending[0].lastError, 'server_error');
    assert.equal(typeof pending[0].lastAttemptAt, 'number');

    const secondIds = [];
    const second = await flushPendingWorkouts(async (args) => {
      secondIds.push(args.clientId);
      return { ok: true };
    });
    assertFlushResult(second, { sent: 1, remaining: 0, dropped: 0, quarantined: 0 });
    assert.equal(secondIds[0], firstIds[0], 'retry uses identical deterministic clientId');
    assert.equal(getRejectedWorkouts().length, 0);
  } finally {
    restoreGlobals();
  }
});

test('network failures on item #1 continue to item #2 until 3 consecutive transport failures break the loop', async (t) => {
  for (const sc of [
    { label: 'network error string', makeFail: () => ({ ok: false, error: 'network' }) },
    { label: 'null response', makeFail: () => null },
    { label: 'thrown error', makeFail: () => { throw new Error('offline'); } },
  ]) {
    await t.test(`${sc.label}: 1 failure then success continues`, async () => {
      setupEnv();
      try {
        seedItem(globalThis.localStorage, sample('01-first', { savedAt: 1 }));
        seedItem(globalThis.localStorage, sample('02-second', { savedAt: 2 }));
        let calls = 0;
        const res = await flushPendingWorkouts(async (args) => {
          calls += 1;
          if (args.clientId === clientWorkoutIdFromKey('01-first')) return sc.makeFail();
          return { ok: true };
        });
        assertFlushResult(res, { sent: 1, remaining: 1, dropped: 0, quarantined: 0 });
        assert.equal(calls, 2);
        assert.equal(getPendingWorkouts()[0].attempts, 1);
        assert.equal(getPendingWorkouts()[0].key, '01-first');
      } finally {
        restoreGlobals();
      }
    });

    await t.test(`${sc.label}: 3 consecutive failures stop loop and leave all items pending`, async () => {
      setupEnv();
      try {
        for (let i = 1; i <= 5; i += 1) seedItem(globalThis.localStorage, sample(`0${i}-item`, { savedAt: i }));
        let calls = 0;
        const res = await flushPendingWorkouts(async () => {
          calls += 1;
          return sc.makeFail();
        });
        assertFlushResult(res, { sent: 0, remaining: 5, dropped: 0, quarantined: 0 });
        assert.equal(calls, 3, 'stopped after exactly 3 consecutive network failures');
        const pending = getPendingWorkouts();
        assert.equal(pending.length, 5);
        for (const p of pending.slice(0, 3)) assert.equal(p.attempts, 1);
        for (const p of pending.slice(3)) assert.equal(p.attempts, undefined);
      } finally {
        restoreGlobals();
      }
    });
  }

  await t.test('structured server_error resets consecutive network error counter', async () => {
    setupEnv();
    try {
      for (let i = 1; i <= 6; i += 1) seedItem(globalThis.localStorage, sample(`0${i}-item`, { savedAt: i }));
      const plan = [
        { ok: false, error: 'network' },
        { ok: false, error: 'network' },
        { ok: false, error: 'server_error' },
        { ok: false, error: 'network' },
        { ok: false, error: 'network' },
        { ok: true },
      ];
      let idx = 0;
      const res = await flushPendingWorkouts(async () => plan[idx++]);
      assertFlushResult(res, { sent: 1, remaining: 5, dropped: 0, quarantined: 0 });
      assert.equal(idx, 6, 'loop was not cut early by non-consecutive network errors');
    } finally {
      restoreGlobals();
    }
  });
});

test('rate_limited or HTTP 429 stops loop immediately without removing any items', async (t) => {
  for (const failRes of [{ ok: false, error: 'rate_limited' }, { ok: false, status: 429 }]) {
    await t.test(JSON.stringify(failRes), async () => {
      setupEnv();
      try {
        seedItem(globalThis.localStorage, sample('01-rate', { savedAt: 1 }));
        seedItem(globalThis.localStorage, sample('02-next', { savedAt: 2 }));
        const called = [];
        const res = await flushPendingWorkouts(async (args) => {
          called.push(args.key || args.clientId);
          return failRes;
        });
        assertFlushResult(res, { sent: 0, remaining: 2, dropped: 0, quarantined: 0 });
        assert.equal(called.length, 1, 'item #2 not attempted after rate limit');
        assert.equal(getPendingWorkouts().length, 2);
        assert.equal(getRejectedWorkouts().length, 0);
      } finally {
        restoreGlobals();
      }
    });
  }
});

test('global auth/profile errors stop loop immediately and keep all items pending', async (t) => {
  for (const failRes of [
    { ok: false, error: 'unauthorized' },
    { ok: false, error: 'bad_init_data' },
    { ok: false, error: 'profile_error' },
    { ok: false, status: 401 },
  ]) {
    await t.test(JSON.stringify(failRes), async () => {
      setupEnv();
      try {
        seedItem(globalThis.localStorage, sample('01-auth', { savedAt: 1 }));
        seedItem(globalThis.localStorage, sample('02-next', { savedAt: 2 }));
        let calls = 0;
        const res = await flushPendingWorkouts(async () => {
          calls += 1;
          return failRes;
        });
        assertFlushResult(res, { sent: 0, remaining: 2, dropped: 0, quarantined: 0 });
        assert.equal(calls, 1, 'loop aborted before item #2');
        assert.equal(getPendingWorkouts().length, 2);
        assert.equal(getRejectedWorkouts().length, 0);
      } finally {
        restoreGlobals();
      }
    });
  }
});

test('quarantine persists in localStorage, caps at newest 50, notifies subscribers, and clearRejectedWorkouts clears it', () => {
  const storage = setupEnv();
  try {
    enqueuePendingWorkout(sample('q-item-0', { savedAt: 10 }));
    let notifications = 0;
    const unsub = subscribePendingWorkouts(() => { notifications += 1; });

    recordRejectedWorkout(getPendingWorkouts()[0], 'bad reps');
    assert.equal(getPendingWorkouts().length, 0, 'recordRejectedWorkout removes item from pending');
    assert.equal(getRejectedWorkouts().length, 1);
    assert.equal(notifications, 1, 'quarantine change notifies pending subscribers');
    assert.notEqual(storage.getItem(REJECTED_KEY), null, 'quarantine persisted under dedicated key');

    for (let i = 1; i < 60; i += 1) {
      recordRejectedWorkout(sample(`q-item-${i}`), `reason-${i}`);
    }
    const all = getRejectedWorkouts();
    assert.equal(all.length, 50, 'quarantine capped at 50 entries');
    assert.ok(all.every((r) => r.key !== 'q-item-0'), 'oldest quarantine entries evicted in favor of newest');
    assert.equal(all.at(-1).key, 'q-item-59');

    assert.doesNotThrow(() => {
      storage.setItem(REJECTED_KEY, '{not valid json');
      assert.deepEqual(getRejectedWorkouts(), []);
    });
    recordRejectedWorkout(sample('after-corrupt'), 'bad input');
    assert.equal(getRejectedWorkouts().length, 1);

    clearRejectedWorkouts();
    assert.deepEqual(getRejectedWorkouts(), []);
    assert.equal(storage.getItem(REJECTED_KEY), null);
    assert.equal(notifications, 62);

    unsub();
  } finally {
    restoreGlobals();
  }
});

test('two tabs interleaving distinct enqueues never lose either item (per-item setItem only)', async () => {
  const storage = setupEnv();
  try {
    const tabA = await import('../src/lib/pendingWorkouts.ts?tab=interleave-A');
    const tabB = await import('../src/lib/pendingWorkouts.ts?tab=interleave-B');

    let triggered = false;
    const origSetItem = storage.setItem.bind(storage);
    storage.setItem = (k, v) => {
      if (!triggered && String(k).startsWith(ITEM_PREFIX)) {
        triggered = true;
        tabB.enqueuePendingWorkout(sample('from-tab-B', { exercise: 'squat' }));
      }
      origSetItem(k, v);
    };

    tabA.enqueuePendingWorkout(sample('from-tab-A', { exercise: 'push' }));

    assert.equal(triggered, true);
    const keys = getPendingWorkouts().map((p) => p.key).sort();
    assert.deepEqual(keys, ['from-tab-A', 'from-tab-B']);
    assert.equal(storage.getItem(LEGACY_KEY), null, 'never writes shared legacy array');
  } finally {
    restoreGlobals();
  }
});

test('one tab removePendingWorkout concurrent with another tab enqueue never drops or resurrects items', async () => {
  const storage = setupEnv();
  try {
    const tabA = await import('../src/lib/pendingWorkouts.ts?tab=rm-A');
    const tabB = await import('../src/lib/pendingWorkouts.ts?tab=rm-B');
    tabA.enqueuePendingWorkout(sample('remove-me'));
    tabA.enqueuePendingWorkout(sample('keep-existing'));

    let triggered = false;
    const origRemoveItem = storage.removeItem.bind(storage);
    storage.removeItem = (k) => {
      if (!triggered && k === itemStorageKey('remove-me')) {
        triggered = true;
        tabB.enqueuePendingWorkout(sample('concurrent-enqueue'));
        tabA.removePendingWorkout('already-gone-by-other-tab');
      }
      origRemoveItem(k);
    };

    tabA.removePendingWorkout('remove-me');

    assert.equal(triggered, true);
    assert.deepEqual(getPendingWorkouts().map((p) => p.key).sort(), ['concurrent-enqueue', 'keep-existing']);
  } finally {
    restoreGlobals();
  }
});

test('removePendingWorkout removes by deterministic per-item storage key even without prior list read', () => {
  const storage = setupEnv();
  try {
    const key = 'key/with spaces & unicode-ё';
    enqueuePendingWorkout(sample(key));
    assert.equal(storage.getItem(itemStorageKey(key)) !== null, true);
    removePendingWorkout(key);
    assert.equal(storage.getItem(itemStorageKey(key)), null);
    assert.equal(getPendingWorkouts().length, 0);
  } finally {
    restoreGlobals();
  }
});

test('legacy shared-array migration preserves items, normalizes poison numbers, and never overwrites newer per-item writes', async () => {
  const storage = setupEnv();
  try {
    seedItem(storage, sample('already-newer', { reps: 77, bestSet: 30, durationSec: 50, savedAt: 999 }));
    storage.setItem(LEGACY_KEY, JSON.stringify([
      sample('legacy-squat', { exercise: 'squat', reps: 40, bestSet: 0, durationSec: 18, savedAt: 100 }),
      sample('legacy-frac', { exercise: 'push', reps: 12.6, bestSet: 20.2, durationSec: 3.2, savedAt: 200 }),
      sample('legacy-huge', { exercise: 'squat', reps: 300, bestSet: 999, durationSec: 99999, savedAt: 300 }),
      sample('already-newer', { reps: 5, bestSet: 5, durationSec: 5, savedAt: 50 }),
      sample('bad-zero-reps', { reps: 0 }),
      { exercise: 'push', reps: 10, bestSet: 10, durationSec: 20, savedAt: 1 },
      sample('bad-null-reps', { reps: null }),
      { broken: true },
    ]));

    const list = getPendingWorkouts();
    assert.equal(storage.getItem(LEGACY_KEY), null, 'legacy key removed after migration');

    const byKey = new Map(list.map((p) => [p.key, p]));
    assert.deepEqual([...byKey.keys()].sort(), ['already-newer', 'legacy-frac', 'legacy-huge', 'legacy-squat']);

    for (const item of list) assertServerValid(item);
    assert.ok(byKey.get('legacy-squat').durationSec >= 24, '40 squats requires duration >= ceil(40*0.6)=24');
    assert.equal(byKey.get('legacy-squat').reps, 40);
    assert.equal(byKey.get('already-newer').reps, 77, 'newer per-item version not overwritten by legacy array');

    const sentSquat = [];
    await flushPendingWorkouts(async (args) => {
      if (args.exercise === 'squat' && args.reps === 40) sentSquat.push(args);
      return { ok: true };
    });
    assert.equal(sentSquat.length, 1);
    assert.ok(sentSquat[0].durationSec >= 24);
    assertServerValid(sentSquat[0]);
  } finally {
    restoreGlobals();
  }
});

test('enqueue never evicts items beyond warn threshold: 25+ enqueued items are all retained', () => {
  setupEnv();
  const realNow = Date.now;
  let clock = 1_700_000_000_000;
  Date.now = () => clock++;
  try {
    assert.equal(PENDING_QUEUE_WARN_THRESHOLD, 20);
    for (let i = 0; i < 25; i += 1) {
      enqueuePendingWorkout(sample(`cap-${String(i).padStart(2, '0')}`));
    }
  } finally {
    Date.now = realNow;
  }
  try {
    const keys = getPendingWorkouts().map((p) => p.key).sort();
    assert.equal(keys.length, 25);
    assert.equal(keys[0], 'cap-00');
    assert.equal(keys.at(-1), 'cap-24');
  } finally {
    restoreGlobals();
  }
});

test('flush skips items removed by another tab mid-run and preserves items enqueued by another tab mid-run', async () => {
  const storage = setupEnv();
  try {
    seedItem(storage, sample('01-first', { savedAt: 1 }));
    seedItem(storage, sample('02-second', { savedAt: 2 }));

    const sent = [];
    const res = await flushPendingWorkouts(async (args) => {
      sent.push(args.clientId);
      removePendingWorkout('02-second');
      enqueuePendingWorkout(sample('03-concurrently-added'));
      return { ok: true };
    });

    assertFlushResult(res, { sent: 1, remaining: 1, dropped: 0, quarantined: 0 });
    assert.equal(sent.length, 1);
    assert.deepEqual(getPendingWorkouts().map((p) => p.key), ['03-concurrently-added']);
  } finally {
    restoreGlobals();
  }
});

test('flushPendingWorkouts never rejects and respects navigator.onLine === false', async () => {
  setupEnv({ online: false });
  try {
    enqueuePendingWorkout(sample('offline-item'));
    let calls = 0;
    const res = await flushPendingWorkouts(async () => { calls += 1; return { ok: true }; });
    assertFlushResult(res, { sent: 0, remaining: 1, dropped: 0, quarantined: 0, skippedOffline: true });
    assert.equal(calls, 0);

    globalThis.navigator.onLine = true;
    const rejectRes = await flushPendingWorkouts(async () => { throw 'string failure'; });
    assertFlushResult(rejectRes, { sent: 0, remaining: 1, dropped: 0, quarantined: 0 });
  } finally {
    restoreGlobals();
  }
});

test('subscribePendingWorkouts reacts to per-item, legacy, rejected-quarantine, and clear events but ignores unrelated keys', async () => {
  setupEnv();
  let handler = null;
  const fakeWindow = {
    addEventListener(type, cb) { if (type === 'storage') handler = cb; },
  };
  Object.defineProperty(globalThis, 'window', { value: fakeWindow, configurable: true });
  try {
    const mod = await import('../src/lib/pendingWorkouts.ts?tab=subscribe-test');
    let notifications = 0;
    const unsub = mod.subscribePendingWorkouts(() => { notifications += 1; });

    assert.equal(typeof handler, 'function');
    handler({ key: itemStorageKey('abc') });
    handler({ key: LEGACY_KEY });
    handler({ key: REJECTED_KEY });
    handler({ key: null });
    assert.equal(notifications, 4);

    handler({ key: LOCK_KEY });
    handler({ key: 'unrelated' });
    assert.equal(notifications, 4);

    unsub();
    handler({ key: itemStorageKey('abc') });
    assert.equal(notifications, 4, 'unsubscribed listener not notified');
  } finally {
    restoreGlobals();
  }
});
