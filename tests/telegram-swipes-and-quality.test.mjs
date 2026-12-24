import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { RepEngine } from '../src/pose/engine.mjs';

const fixturesDir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
const telegramPath = fileURLToPath(new URL('../src/lib/telegram.ts', import.meta.url));

const esbuildOut = await esbuild.build({
  entryPoints: [telegramPath],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'neutral',
  target: 'es2022',
});
const telegramCode = esbuildOut.outputFiles[0].text;
const { initTelegram, setVerticalSwipesDisabled } = await import(
  `data:text/javascript;base64,${Buffer.from(telegramCode, 'utf8').toString('base64')}`
);

const D2R = Math.PI / 180;
function pt(x, y, visibility = 0.95) { return { x, y, z: 0, visibility }; }

function pushupLm({ elbowDeg = 168, bodyTiltDeg = 8, hipSagM = 0 } = {}) {
  const lm = Array.from({ length: 33 }, () => pt(0.5, 0.5, 0.1));
  const S = pt(0.45, 0.8);
  const tRad = bodyTiltDeg * D2R;
  const H = pt(S.x + 0.40 * Math.cos(tRad), S.y + 0.40 * Math.sin(tRad) + hipSagM);
  const H0 = pt(S.x + 0.40 * Math.cos(tRad), S.y + 0.40 * Math.sin(tRad));
  const A = pt(H0.x + 0.75 * Math.cos(tRad), H0.y + 0.75 * Math.sin(tRad));
  const E = pt(S.x - 0.03, S.y + 0.27);
  const ux = S.x - E.x, uy = S.y - E.y;
  const uAng = Math.atan2(uy, ux);
  const L2 = 0.28;
  const cands = [uAng + elbowDeg * D2R, uAng - elbowDeg * D2R].map((a) => pt(E.x + L2 * Math.cos(a), E.y + L2 * Math.sin(a)));
  cands.sort((a, b) => b.y - a.y);
  const W = cands[0];
  for (const [idxL, idxR, p] of [[11, 12, S], [13, 14, E], [15, 16, W], [23, 24, H], [27, 28, A], [25, 26, pt((H.x + A.x) / 2, (H.y + A.y) / 2)]]) {
    lm[idxL] = p;
    lm[idxR] = pt(p.x, p.y + 0.01, 0.6);
  }
  return { lm, w: lm.map((p) => ({ ...p })) };
}

function bendLegs(base, kneeFlexDeg = 95) {
  const H = base.lm[23], A = base.lm[27];
  const dx = A.x - H.x, dy = A.y - H.y, d = Math.hypot(dx, dy);
  const yOff = (d / 2) / Math.tan((kneeFlexDeg / 2) * D2R);
  const ux = -dy / d, uy = dx / d;
  const kNew = pt((H.x + A.x) / 2 + ux * yOff, (H.y + A.y) / 2 + uy * yOff);
  for (const i of [25, 26]) base.lm[i] = i === 25 ? kNew : pt(kNew.x, kNew.y + 0.01, 0.9);
  return { lm: base.lm, w: base.lm.map((p) => ({ ...p })) };
}

function squatLm({ kneeDeg = 172, hipDrop = 0 } = {}) {
  const lm = Array.from({ length: 33 }, () => pt(0.5, 0.5, 0.1));
  const baseHipY = 0.48 + hipDrop;
  const H = pt(0.5, baseHipY);
  const K = pt(0.54, baseHipY + 0.20);
  const ux = H.x - K.x, uy = H.y - K.y;
  const uAng = Math.atan2(uy, ux);
  const L2 = 0.21;
  const cands = [uAng + kneeDeg * D2R, uAng - kneeDeg * D2R].map((a) => pt(K.x + L2 * Math.cos(a), K.y + L2 * Math.sin(a)));
  cands.sort((a, b) => b.y - a.y);
  const A = cands[0];
  const S = pt(H.x - 0.03, H.y - 0.30);
  const E = pt(S.x + 0.05, S.y + 0.15), W = pt(E.x + 0.05, E.y - 0.1);
  for (const [iL, iR, p] of [[23, 24, H], [25, 26, K], [27, 28, A], [11, 12, S], [13, 14, E], [15, 16, W]]) {
    lm[iL] = p;
    lm[iR] = pt(p.x + 0.03, p.y, 0.5);
  }
  return { lm, w: lm.map((p) => ({ ...p })) };
}

function situpLm({ torsoDeg = 10 } = {}) {
  const lm = Array.from({ length: 33 }, () => pt(0.5, 0.5, 0.1));
  const H = pt(0.55, 0.80);
  const rad = torsoDeg * D2R;
  const S = pt(H.x - 0.42 * Math.cos(rad), H.y - 0.42 * Math.sin(rad));
  const K = pt(H.x + 0.20, H.y - 0.30);
  const ux = H.x - K.x, uy = H.y - K.y;
  const uAng = Math.atan2(uy, ux);
  const L2 = 0.28;
  const cands = [uAng + 85 * D2R, uAng - 85 * D2R].map((a) => pt(K.x + L2 * Math.cos(a), K.y + L2 * Math.sin(a)));
  cands.sort((a, b) => b.y - a.y);
  const A = cands[0];
  for (const [iL, iR, p] of [[23, 24, H], [25, 26, K], [27, 28, A], [11, 12, S], [13, 14, pt(S.x + 0.1, S.y + 0.15)], [15, 16, pt(S.x + 0.2, S.y + 0.1)]]) {
    lm[iL] = p;
    lm[iR] = pt(p.x, p.y + 0.015, 0.4);
  }
  return { lm, w: lm.map((p) => ({ ...p })) };
}

function ramp(a, b, n, fn) {
  const out = [];
  for (let i = 1; i <= n; i++) out.push(fn(a + ((b - a) * i) / n));
  return out;
}
function hold(fn, n) {
  return Array.from({ length: n }, () => fn());
}

const PATTERNS = {
  push: {
    view: 'side',
    warm: () => pushupLm({ elbowDeg: 170 }),
    good: () => [
      ...ramp(170, 80, 10, (a) => pushupLm({ elbowDeg: a })),
      ...hold(() => pushupLm({ elbowDeg: 80 }), 4),
      ...ramp(80, 170, 10, (a) => pushupLm({ elbowDeg: a })),
      ...hold(() => pushupLm({ elbowDeg: 170 }), 8),
    ],
    bad: () => [
      ...ramp(170, 80, 10, (a) => pushupLm({ elbowDeg: a })),
      ...hold(() => bendLegs(pushupLm({ elbowDeg: 80 })), 10),
      ...ramp(80, 170, 10, (a) => pushupLm({ elbowDeg: a })),
      ...hold(() => pushupLm({ elbowDeg: 170 }), 8),
    ],
  },
  squat: {
    view: null,
    warm: () => squatLm({ kneeDeg: 174 }),
    good: () => [
      ...ramp(174, 98, 10, (a) => squatLm({ kneeDeg: a, hipDrop: ((174 - a) / 80) * 0.28 })),
      ...hold(() => squatLm({ kneeDeg: 98, hipDrop: 0.28 }), 5),
      ...ramp(98, 174, 10, (a) => squatLm({ kneeDeg: a, hipDrop: ((174 - a) / 80) * 0.28 })),
      ...hold(() => squatLm({ kneeDeg: 174 }), 8),
    ],
    bad: () => [
      ...ramp(174, 102, 4, (a) => squatLm({ kneeDeg: a, hipDrop: ((174 - a) / 80) * 0.28 })),
      ...ramp(102, 174, 4, (a) => squatLm({ kneeDeg: a, hipDrop: ((174 - a) / 80) * 0.28 })),
      ...hold(() => squatLm({ kneeDeg: 174 }), 10),
    ],
  },
  situp: {
    view: null,
    warm: () => situpLm({ torsoDeg: 8 }),
    good: () => [
      ...ramp(8, 48, 9, (a) => situpLm({ torsoDeg: a })),
      ...hold(() => situpLm({ torsoDeg: 48 }), 5),
      ...ramp(48, 8, 9, (a) => situpLm({ torsoDeg: a })),
      ...hold(() => situpLm({ torsoDeg: 8 }), 8),
    ],
    bad: () => [
      ...ramp(8, 76, 6, (a) => situpLm({ torsoDeg: a })),
      ...hold(() => situpLm({ torsoDeg: 76 }), 6),
      ...ramp(76, 8, 8, (a) => situpLm({ torsoDeg: a })),
      ...hold(() => situpLm({ torsoDeg: 8 }), 10),
    ],
  },
};

function makeMixedTimedFrames(ex) {
  const p = PATTERNS[ex];
  const timed = [];
  let t = 0;
  const pushBatch = (frames, isBadCycle) => {
    for (const f of frames) {
      timed.push({ lm: f.lm, w: f.w, t, isBadCycle });
      t += 33;
    }
    t += 300;
  };
  pushBatch(hold(p.warm, 14), false);
  for (let i = 0; i < 3; i++) {
    pushBatch(p.good(), false);
    pushBatch(p.bad(), true);
  }
  pushBatch(p.bad(), true);
  return timed;
}

function runTimed(eng, timed) {
  const events = [];
  const badFrameEvents = [];
  for (const f of timed) {
    const out = eng.pushFrame(f.lm, f.w, f.t, 820 / 618);
    assert.equal(out.qualityPct, eng.qualityPct());
    assert.ok(out.qualityPct >= 0 && out.qualityPct <= 100);
    if (out.repEvent) {
      events.push({ ...out.repEvent });
      if (f.isBadCycle) badFrameEvents.push(out.repEvent);
    }
  }
  return { events, badFrameEvents };
}

test('qualityPct defaults to 100 on a fresh engine and after reset with no attempts', () => {
  const eng = new RepEngine('push');
  eng.setViewMode('side');
  assert.equal(eng.reps, 0);
  assert.equal(eng.rejectedCycles, 0);
  assert.equal(eng.qualityPct(), 100);
  assert.equal(eng.summary().qualityPct, 100);
  eng.rejectedCycles = 3;
  assert.ok(eng.qualityPct() < 100);
  eng.reset(false);
  assert.equal(eng.rejectedCycles, 0);
  assert.equal(eng.qualityPct(), 100);
});

test('replays keep exact baseline rep counts (push=2, squat=3, situp=2), no double counting, consistent qualityPct', () => {
  const cases = [
    { file: 'replay_push.json', ex: 'push', view: 'side', expectedReps: 2 },
    { file: 'replay_squat.json', ex: 'squat', view: null, expectedReps: 3 },
    { file: 'replay_situp.json', ex: 'situp', view: null, expectedReps: 2 },
  ];
  for (const c of cases) {
    const rows = JSON.parse(fs.readFileSync(path.join(fixturesDir, c.file), 'utf8'));
    const eng = new RepEngine(c.ex);
    if (c.view) eng.setViewMode(c.view);
    let eventCount = 0;
    let prevReps = 0;
    for (const r of rows) {
      if (!r.lm || !r.w) continue;
      const lm = r.lm.map(([x, y, visibility]) => ({ x, y, visibility }));
      const w = r.w.map(([x, y, z]) => ({ x, y, z }));
      const out = eng.pushFrame(lm, w, Math.round(r.t * 1000), 820 / 618);
      assert.equal(out.qualityPct, eng.qualityPct(), `${c.file} out.qualityPct sync`);
      assert.ok(out.qualityPct >= 0 && out.qualityPct <= 100, `${c.file} qualityPct range`);
      assert.ok(out.reps >= prevReps, `${c.file} reps monotonic`);
      prevReps = out.reps;
      if (out.repEvent) {
        eventCount += 1;
        assert.equal(out.repEvent.reps, eventCount, `${c.file} sequential repEvent.reps`);
      }
    }
    assert.equal(eng.reps, c.expectedReps, `${c.file} final reps`);
    assert.equal(eventCount, c.expectedReps, `${c.file} repEvent count matches reps`);
    assert.equal(eng.summary().reps, c.expectedReps);
  }
});

for (const ex of ['push', 'squat', 'situp']) {
  test(`synthetic ${ex}: rejected cycles lower qualityPct without changing credited repEvents`, () => {
    const timed = makeMixedTimedFrames(ex);
    const eng = new RepEngine(ex);
    const view = PATTERNS[ex].view;
    if (view) eng.setViewMode(view);
    const { events, badFrameEvents } = runTimed(eng, timed);

    assert.equal(eng.reps, 3, `${ex} only good cycles credited`);
    assert.equal(eng.rejectedCycles, 4, `${ex} 4 bad cycles rejected`);
    assert.equal(badFrameEvents.length, 0, `${ex} no repEvent emitted by rejected cycles`);
    assert.deepEqual(events.map((e) => e.reps), [1, 2, 3]);
    for (let i = 1; i < events.length; i++) {
      assert.ok(events[i].ts > events[i - 1].ts, 'repEvent timestamps strictly increasing');
    }
    assert.equal(eng.qualityPct(), Math.round((eng.reps / (eng.reps + eng.rejectedCycles)) * 100));
    assert.ok(eng.qualityPct() < 100);
    assert.equal(eng.summary().qualityPct, eng.qualityPct());

    const eng2 = new RepEngine(ex);
    if (view) eng2.setViewMode(view);
    const second = runTimed(eng2, timed);
    assert.deepEqual(second.events, events, 'identical inputs produce identical repEvent sequence and timestamps');
    assert.deepEqual(eng2.summary(), eng.summary());
  });
}

function memoryStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
  };
}

function setupBrowserMock(t, tg) {
  const saved = {};
  for (const key of ['window', 'document', 'localStorage', 'sessionStorage', 'location', 'history', 'setTimeout', 'clearTimeout']) {
    saved[key] = Object.prototype.hasOwnProperty.call(globalThis, key) ? globalThis[key] : undefined;
  }
  const timers = [];
  const fakeSetTimeout = (fn, ms) => {
    timers.push({ fn, ms });
    return timers.length;
  };
  const fakeClearTimeout = () => {};
  const styleCalls = [];
  globalThis.setTimeout = fakeSetTimeout;
  globalThis.clearTimeout = fakeClearTimeout;
  globalThis.window = {
    Telegram: tg ? { WebApp: tg } : undefined,
    addEventListener() {},
    removeEventListener() {},
    open() {},
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
  };
  globalThis.document = {
    documentElement: { style: { setProperty: (...args) => styleCalls.push(args) } },
    body: { classList: { toggle() {} } },
  };
  globalThis.localStorage = memoryStorage();
  globalThis.sessionStorage = memoryStorage();
  globalThis.location = { hash: '', search: '', pathname: '/', href: 'https://example.test/' };
  globalThis.history = { replaceState() {} };

  t.after(() => {
    for (const [key, val] of Object.entries(saved)) {
      if (val === undefined) delete globalThis[key];
      else globalThis[key] = val;
    }
  });

  return {
    styleCalls,
    runAllTimers() {
      while (timers.length) {
        const batch = timers.splice(0, timers.length);
        for (const item of batch) item.fn();
      }
    },
  };
}

function makeTgMock() {
  const calls = { disable: 0, enable: 0, nonexistent: 0 };
  const handlers = new Map();
  const tg = {
    platform: 'ios',
    isFullscreen: false,
    safeAreaInset: { top: 20, bottom: 0, left: 0, right: 0 },
    contentSafeAreaInset: { top: 0, bottom: 0 },
    ready() {},
    expand() {},
    disableVerticalSwipes() { calls.disable += 1; },
    enableVerticalSwipes() { calls.enable += 1; },
    disableVerticalSwiping() { calls.nonexistent += 1; },
    onEvent(name, cb) {
      if (!handlers.has(name)) handlers.set(name, []);
      handlers.get(name).push(cb);
    },
    emit(name) {
      for (const cb of handlers.get(name) || []) cb();
    },
  };
  return { tg, calls };
}

test('initTelegram never disables vertical swipes globally or on fullscreenChanged/activated/timers, insets still sync', (t) => {
  const { tg, calls } = makeTgMock();
  const env = setupBrowserMock(t, tg);
  initTelegram();
  assert.equal(calls.disable, 0);
  assert.equal(calls.enable, 0);
  assert.equal(calls.nonexistent, 0);
  assert.ok(env.styleCalls.length > 0, 'initial syncTelegramInsets set root CSS vars');

  for (const event of ['fullscreenChanged', 'activated']) {
    const before = env.styleCalls.length;
    tg.emit(event);
    assert.ok(env.styleCalls.length > before, `${event} still runs syncTelegramInsets`);
    env.runAllTimers();
    assert.equal(calls.disable, 0, `${event} must not disable vertical swipes`);
    assert.equal(calls.nonexistent, 0);
  }
  assert.equal(calls.enable, 0);
});

test('setVerticalSwipesDisabled toggles disable/enable exactly once and is safe without Telegram or unsupported methods', (t) => {
  const { tg, calls } = makeTgMock();
  setupBrowserMock(t, tg);
  setVerticalSwipesDisabled(true);
  assert.equal(calls.disable, 1);
  assert.equal(calls.enable, 0);

  setVerticalSwipesDisabled(false);
  assert.equal(calls.enable, 1);
  assert.equal(calls.disable, 1);

  const noMethods = setupBrowserMock(t, { ready() {}, expand() {} });
  assert.doesNotThrow(() => setVerticalSwipesDisabled(true));
  assert.doesNotThrow(() => setVerticalSwipesDisabled(false));
  assert.doesNotThrow(() => initTelegram());
  assert.equal(noMethods.styleCalls.length > 0, true);

  const throwing = setupBrowserMock(t, {
    disableVerticalSwipes() { throw new Error('unsupported'); },
    enableVerticalSwipes() { throw new Error('unsupported'); },
  });
  assert.doesNotThrow(() => setVerticalSwipesDisabled(true));
  assert.doesNotThrow(() => setVerticalSwipesDisabled(false));
  assert.equal(throwing.styleCalls.length, 0);

  setupBrowserMock(t, null);
  assert.doesNotThrow(() => setVerticalSwipesDisabled(true));
  assert.doesNotThrow(() => setVerticalSwipesDisabled(false));
});

test('telegram.ts source has no disableVerticalSwiping and exports setVerticalSwipesDisabled', () => {
  const src = fs.readFileSync(telegramPath, 'utf8');
  assert.equal(src.includes('disableVerticalSwiping'), false);
  assert.equal(typeof setVerticalSwipesDisabled, 'function');
});
