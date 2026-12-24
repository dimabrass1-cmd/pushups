import test from 'node:test';
import assert from 'node:assert/strict';
import { RepEngine } from '../src/pose/engine.mjs';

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
  const cands = [uAng + elbowDeg * D2R, uAng - elbowDeg * D2R].map(a => pt(E.x + L2 * Math.cos(a), E.y + L2 * Math.sin(a)));
  cands.sort((a, b) => b.y - a.y);
  const W = cands[0];

  for (const [idxL, idxR, p] of [[11, 12, S], [13, 14, E], [15, 16, W], [23, 24, H], [27, 28, A], [25, 26, pt((H.x + A.x) / 2, (H.y + A.y) / 2)]]) {
    lm[idxL] = p;
    lm[idxR] = pt(p.x, p.y + 0.01, 0.6);
  }
  return { lm, w: lm.map(p => ({ ...p })), S, E, W, H };
}

function ramp(a, b, n, fn) {
  const out = [];
  for (let i = 1; i <= n; i++) out.push(fn(a + ((b - a) * i) / n));
  return out;
}

const STEP_MS = 33;
const ARM_ANGLES = Array.from({ length: 10 }, () => 170);
const DESCENT_ANGLES = [...ramp(170, 80, 10, a => a), ...Array.from({ length: 4 }, () => 80)];
const UP_ANGLES = [...ramp(80, 170, 10, a => a), ...Array.from({ length: 4 }, () => 170)];

function runAngles(eng, angles, startTs) {
  let t = startTs;
  let last = null;
  for (const a of angles) {
    const f = pushupLm({ elbowDeg: a });
    last = eng.pushFrame(f.lm, f.w, t, 3 / 4);
    t += STEP_MS;
  }
  return { last, endTs: t };
}

// Returns prefix timestamps/angles that bring engine into ready phase === 'down' at last frame.
function reachReadyDown(eng) {
  const arm = runAngles(eng, ARM_ANGLES, 0);
  assert.equal(eng.ready, true, 'engine arms at top');
  const startT = arm.endTs + 70; // 400ms
  let t = startT;
  const downFrames = [];
  let last = null;
  for (const a of DESCENT_ANGLES) {
    const f = pushupLm({ elbowDeg: a });
    last = eng.pushFrame(f.lm, f.w, t, 3 / 4);
    downFrames.push({ angle: a, ts: t });
    if (last.phase === 'down' && last.ready) {
      return { lastPresentTs: t, upStartTs: t + STEP_MS, last };
    }
    t += STEP_MS;
  }
  throw new Error('engine did not enter down phase');
}

function newPushEngine() {
  const eng = new RepEngine('push');
  eng.setViewMode('side');
  return eng;
}

test('push dropout control: same down prefix followed by up sequence credits exactly 1 rep', () => {
  const eng = newPushEngine();
  const { lastPresentTs } = reachReadyDown(eng);
  assert.equal(eng.phase, 'down');
  assert.equal(eng.ready, true);

  // Continue with the remaining bottom hold frames (if any) then the normal ascent.
  const elapsedDownFrames = Math.round((lastPresentTs - 400) / STEP_MS) + 1;
  const remainingBottom = DESCENT_ANGLES.slice(elapsedDownFrames);
  const upAngles = [...remainingBottom, ...UP_ANGLES];
  const res = runAngles(eng, upAngles, lastPresentTs + STEP_MS);
  assert.equal(res.last.reps, 1, 'control sequence counts 1 rep');
  assert.equal(res.last.repEvent, null, 'last hold-top frame has no pending repEvent');
});

test('push null-landmark dropout: missing person > dropoutResetMs resets phase/ready and prevents phantom rep, then recovers', () => {
  const eng = newPushEngine();
  const { lastPresentTs } = reachReadyDown(eng);
  assert.equal(eng.reps, 0);

  let t = lastPresentTs + 50;
  let out = null;
  while (t <= lastPresentTs + 1250) {
    out = eng.pushFrame(null, null, t, 3 / 4);
    t += 50;
  }
  assert.ok(eng.lastFrameTs - lastPresentTs > 900, 'time since last present frame exceeds dropoutResetMs');
  assert.equal(out.hintKey, 'body_not_found');
  assert.equal(out.formOk, false);
  assert.equal(out.ready, false, 'ready cleared after dropout timeout');
  assert.equal(out.phase, 'up', 'phase reset to up after dropout');
  assert.equal(out.reps, 0);

  // Feed the exact up sequence that would have completed the rep in control.
  const shiftedUp = runAngles(eng, [...Array.from({ length: 4 }, () => 80), ...UP_ANGLES], t + 50);
  assert.equal(shiftedUp.last.reps, 0, 'no phantom rep credited from transition never seen');

  // Re-arm normally from up and perform a clean full rep.
  const rearm = runAngles(eng, ARM_ANGLES, shiftedUp.endTs + 200);
  assert.equal(rearm.last.ready, true, 'engine re-arms after dropout');
  const rep = runAngles(eng, [...DESCENT_ANGLES, ...UP_ANGLES], rearm.endTs + 50);
  assert.equal(rep.last.reps, 1, 'subsequent clean rep counts normally');
});

test('push partial/empty landmark dropouts also reset readiness after timeout', () => {
  // Empty arrays hit the !lm || lm.length < 29 branch.
  const engEmpty = newPushEngine();
  const { lastPresentTs } = reachReadyDown(engEmpty);
  let out = null;
  for (let dt = 50; dt <= 1250; dt += 50) {
    out = engEmpty.pushFrame([], [], lastPresentTs + dt, 3 / 4);
  }
  assert.equal(out.ready, false);
  assert.equal(out.phase, 'up');
  assert.equal(out.reps, 0);
  assert.equal(out.hintKey, 'body_not_found');

  // 33 landmarks with low arm visibility produce NaN rawElbow -> _noteMissing partial-dropout branch.
  const engLowVis = newPushEngine();
  const down = reachReadyDown(engLowVis);
  const lowVis = pushupLm({ elbowDeg: 80 });
  for (const i of [11, 12, 13, 14, 15, 16]) {
    lowVis.lm[i] = { ...lowVis.lm[i], visibility: 0.05 };
  }
  for (let dt = 50; dt <= 1250; dt += 50) {
    out = engLowVis.pushFrame(lowVis.lm, lowVis.w, down.lastPresentTs + dt, 3 / 4);
  }
  assert.equal(out.ready, false, 'partial landmark dropout disarms after timeout');
  assert.equal(out.reps, 0);

  // Reappearing at top re-arms cleanly and counts a real rep afterwards.
  const rearm = runAngles(engLowVis, ARM_ANGLES, down.lastPresentTs + 1500);
  assert.equal(rearm.last.ready, true);
  const rep = runAngles(engLowVis, [...DESCENT_ANGLES, ...UP_ANGLES], rearm.endTs + 50);
  assert.equal(rep.last.reps, 1);
});
