import test from 'node:test';
import assert from 'node:assert/strict';
import { RepEngine } from '../src/pose/engine.mjs';

const D2R = Math.PI / 180;

function rotZ(v, ang) {
  const c = Math.cos(ang), s = Math.sin(ang);
  return { x: v.x * c - v.y * s, y: v.x * s + v.y * c, z: v.z || 0 };
}

function rotY(v, yaw) {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  return { x: v.x * c + v.z * s, y: v.y, z: -v.x * s + v.z * c };
}

function projectPts(localMap, yawDeg = 15, dist = 2.4, f = 1.5) {
  const yaw = yawDeg * D2R;
  const lm = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, z: 0, visibility: 0.1 }));
  const w = Array.from({ length: 33 }, () => ({ x: 0, y: 0, z: 0, visibility: 0.1 }));
  for (const [idxStr, p] of Object.entries(localMap)) {
    const idx = +idxStr;
    const vis = p.vis ?? 0.95;
    const wp = rotY(p, yaw);
    w[idx] = { x: wp.x, y: wp.y, z: wp.z };
    const d = wp.z + dist;
    lm[idx] = { x: 0.5 + f * wp.x / d, y: 0.6 + f * wp.y / d, visibility: vis };
  }
  return { lm, w };
}

function wristFor(S, E, elbowDeg) {
  const uAng = Math.atan2(S.y - E.y, S.x - E.x);
  const wc = [uAng + elbowDeg * D2R, uAng - elbowDeg * D2R]
    .map(a => ({ x: E.x + 0.27 * Math.cos(a), y: E.y + 0.27 * Math.sin(a) }));
  wc.sort((a, b) => b.y - a.y);
  return wc[0];
}

function build3D({
  elbowDeg = 170, farElbowDeg = null, torsoPitchDeg = 12, hipInteriorDeg = 172, kneeDeg = 176,
  yawDeg = 15, widthHalf = 0.17, visL = 0.95, visR = 0.82,
} = {}) {
  const T = torsoPitchDeg * D2R, hipRad = hipInteriorDeg * D2R, kneeRad = kneeDeg * D2R;
  const uHS = { x: -Math.cos(T), y: -Math.sin(T), z: 0 };
  const uA = [rotZ(uHS, hipRad), rotZ(uHS, -hipRad)]
    .sort((a, b) => (b.x + b.y * 0.4) - (a.x + a.y * 0.4))[0];
  const thigh = 0.40, shin = 0.40;
  const HA = Math.sqrt(thigh * thigh + shin * shin - 2 * thigh * shin * Math.cos(kneeRad));
  const xProj = (thigh * thigh + HA * HA - shin * shin) / (2 * HA);
  const hPerp = Math.sqrt(Math.max(0, thigh * thigh - xProj * xProj));
  const H = { x: 0, y: 0 };
  const A = { x: H.x + uA.x * HA, y: H.y + uA.y * HA };
  const perp = { x: -uA.y, y: uA.x };
  const pUse = perp.y >= 0 ? perp : { x: -perp.x, y: -perp.y };
  const K = { x: H.x + uA.x * xProj + pUse.x * hPerp, y: H.y + uA.y * xProj + pUse.y * hPerp };
  const S = { x: H.x + uHS.x * 0.45, y: H.y + uHS.y * 0.45 };
  const E = { x: S.x - 0.02, y: S.y + 0.26 };
  const WL = wristFor(S, E, elbowDeg), WR = wristFor(S, E, farElbowDeg ?? elbowDeg);
  const local = {};
  const put = (iL, iR, p, vL, vR) => {
    local[iL] = { ...p, z: widthHalf, vis: vL };
    local[iR] = { ...p, z: -widthHalf, vis: vR };
  };
  put(11, 12, S, visL, visR);
  put(13, 14, E, visL, visR);
  put(23, 24, H, visL, visR);
  put(25, 26, K, visL, visR);
  put(27, 28, A, visL, visR);
  local[15] = { ...WL, z: widthHalf, vis: visL };
  local[16] = { ...WR, z: -widthHalf, vis: visR };
  return projectPts(local, yawDeg);
}

function cosineAngleAt(top, bottom, cycleMs, relMs) {
  const mid = (top + bottom) / 2, amp = (top - bottom) / 2;
  const ph = ((relMs % cycleMs) + cycleMs) % cycleMs / cycleMs;
  return mid + amp * Math.cos(2 * Math.PI * ph);
}

function trapezoidAngleAt(top, bottom, cycleMs, relMs) {
  const ph = ((relMs % cycleMs) + cycleMs) % cycleMs / cycleMs;
  if (ph < 0.35) return top - (top - bottom) * (ph / 0.35);
  if (ph < 0.45) return bottom;
  if (ph < 0.80) return bottom + (top - bottom) * ((ph - 0.45) / 0.35);
  return top;
}

function runTimed(eng, angleFn, fromMs, toMs, stepMs) {
  let t = fromMs;
  const events = [];
  let last = null;
  while (t <= toMs) {
    const f = build3D({ elbowDeg: angleFn(t - fromMs), kneeDeg: 176 });
    last = eng.pushFrame(f.lm, f.w, t);
    if (last.repEvent) events.push(last.repEvent);
    t += stepMs;
  }
  return { endMs: t, events, last };
}

function armEngine(eng, stepMs = 33) {
  let t = 0;
  while (t < 450 - 1e-6) {
    const f = build3D({ elbowDeg: 170 });
    eng.pushFrame(f.lm, f.w, t);
    t += stepMs;
  }
  return t;
}

test('fast proper pushups count 10/10 across tempos (400-1200 ms), FPS (12-30) and profiles', () => {
  for (const bottom of [85, 92]) {
    for (const angleFn of [cosineAngleAt, trapezoidAngleAt]) {
      for (const cycleMs of [1200, 800, 600, 500, 400]) {
        for (const fps of [30, 20, 15, 12]) {
          const eng = new RepEngine('push');
          eng.setViewMode('side');
          const stepMs = 1000 / fps;
          const t0 = armEngine(eng, stepMs);
          runTimed(eng, (rel) => angleFn(168, bottom, cycleMs, rel), t0, t0 + cycleMs * 10 + Math.min(80, cycleMs * 0.16), stepMs);
          assert.equal(eng.reps, 10, `bottom=${bottom} cycle=${cycleMs}ms fps=${fps} reps=${eng.reps}`);
          assert.equal(eng.rejectedCycles, 0, `bottom=${bottom} cycle=${cycleMs}ms fps=${fps} unexpected rejects`);
        }
      }
    }
  }
});

test('fast proper pushups count under irregular inference intervals simulating main-thread stalls', () => {
  for (const cycleMs of [800, 600, 500]) {
    const eng = new RepEngine('push');
    const pats = [33, 67, 50, 100, 40, 80];
    let idx = 0, t = 0;
    while (t < 450) {
      const f = build3D({ elbowDeg: 170 });
      eng.pushFrame(f.lm, f.w, t);
      t += pats[idx++ % pats.length];
    }
    const t0 = t;
    while (t - t0 < cycleMs * 10) {
      const a = cosineAngleAt(168, 88, cycleMs, t - t0);
      const f = build3D({ elbowDeg: a });
      eng.pushFrame(f.lm, f.w, t);
      t += pats[idx++ % pats.length];
    }
    assert.equal(eng.reps, 10, `irregular cycle=${cycleMs}ms reps=${eng.reps}`);
  }
});

test('working lockout lower than initial stretch (154 deg after 176 deg stretch) still counts fast reps', () => {
  const eng = new RepEngine('push');
  let t = 0;
  while (t < 600) {
    const f = build3D({ elbowDeg: 176 });
    eng.pushFrame(f.lm, f.w, t);
    t += 33.33;
  }
  const t0 = t, cycleMs = 500;
  while (t - t0 < cycleMs * 10) {
    const a = cosineAngleAt(154, 86, cycleMs, t - t0);
    const f = build3D({ elbowDeg: a });
    eng.pushFrame(f.lm, f.w, t);
    t += 33.33;
  }
  assert.equal(eng.reps, 10);
  assert.equal(eng.phase, 'up');
});

test('side view stays forced for pushups even if caller requests front or auto', () => {
  const eng = new RepEngine('push');
  for (const m of ['front', 'auto', 'side']) {
    eng.setViewMode(m);
    assert.equal(eng.viewMode, 'side');
  }
  const t0 = armEngine(eng, 33.33);
  runTimed(eng, (rel) => cosineAngleAt(168, 88, 500, rel), t0, t0 + 500 * 10 + 50, 33.33);
  assert.equal(eng.reps, 10, 'fast reps count in forced side view');
});

test('anti-cheat: partial pushups (min 114/116/118 deg) and head-bob never count at fast tempo', () => {
  for (const minA of [114, 116, 118]) {
    for (const fps of [30, 20, 15, 12]) {
      for (const cycleMs of [500, 800]) {
        const eng = new RepEngine('push');
        const stepMs = 1000 / fps;
        const t0 = armEngine(eng, stepMs);
        runTimed(eng, (rel) => cosineAngleAt(170, minA, cycleMs, rel), t0, t0 + cycleMs * 8 - stepMs / 2, stepMs);
        assert.equal(eng.reps, 0, `partial min=${minA} fps=${fps} cycle=${cycleMs} counted ${eng.reps}`);
      }
    }
  }
  for (const bob of [[168, 150], [122, 85], [138, 85]]) {
    const eng = new RepEngine('push');
    const t0 = armEngine(eng, 33);
    runTimed(eng, (rel) => cosineAngleAt(bob[0], bob[1], 240, rel), t0, 4000, 33);
    assert.equal(eng.reps, 0, `oscillation ${bob[0]}<->${bob[1]} must count 0`);
  }
});

test('anti-cheat: one-arm curl in plank (other arm locked at 168 deg) is not counted', () => {
  const eng = new RepEngine('push');
  let t = 0;
  while (t < 450) {
    const f = build3D({ elbowDeg: 170 });
    eng.pushFrame(f.lm, f.w, t);
    t += 33.33;
  }
  const t0 = t, cycleMs = 700;
  while (t - t0 <= cycleMs * 10) {
    const a = cosineAngleAt(168, 84, cycleMs, t - t0);
    const f = build3D({ elbowDeg: a, farElbowDeg: 168 });
    eng.pushFrame(f.lm, f.w, t);
    t += 33.33;
  }
  assert.equal(eng.reps, 0);
});

test('anti-cheat: sustained knee bend at bottom invalidates only the bent cycle; 1-frame flicker is forgiven', () => {
  const eng = new RepEngine('push');
  const T = 600, step = 33.333;
  let t = 0;
  while (t < 450) {
    const f = build3D({ elbowDeg: 170 });
    eng.pushFrame(f.lm, f.w, t);
    t += step;
  }
  const t0 = t;
  while (t - t0 < T * 6) {
    const rel = t - t0, cyc = Math.floor(rel / T), ph = (rel % T) / T;
    const a = cosineAngleAt(168, 88, T, rel);
    const bend = cyc === 3 && ph >= 0.40 && ph <= 0.60;
    const f = build3D({ elbowDeg: a, kneeDeg: bend ? 95 : 176 });
    eng.pushFrame(f.lm, f.w, t);
    t += step;
  }
  assert.equal(eng.reps, 5, '5 clean cycles counted');
  assert.equal(eng.rejectedCycles, 1, 'bent cycle rejected and counted in rejectedCycles');

  const eng2 = new RepEngine('push');
  t = 0;
  while (t < 450) {
    const f = build3D({ elbowDeg: 170 });
    eng2.pushFrame(f.lm, f.w, t);
    t += step;
  }
  const t1 = t;
  const flicked = new Set();
  while (t - t1 < T * 10) {
    const rel = t - t1, cyc = Math.floor(rel / T);
    const a = cosineAngleAt(168, 88, T, rel);
    const f = build3D({ elbowDeg: a });
    if (a < 100 && !flicked.has(cyc)) {
      flicked.add(cyc);
      for (const i of [25, 26]) f.lm[i] = { ...f.lm[i], visibility: 0.15 };
    }
    eng2.pushFrame(f.lm, f.w, t);
    t += step;
  }
  assert.equal(eng2.reps, 10, 'single-frame knee landmark dropout per bottom does not eat real reps');
  assert.equal(eng2.rejectedCycles, 0);
});

test('camera stall >600 ms mid-bottom cannot emit a phantom rep and recovers after clean top', () => {
  const eng = new RepEngine('push');
  let t = armEngine(eng, 33);
  for (const a of [150, 130, 115, 95, 85, 85]) {
    const f = build3D({ elbowDeg: a });
    eng.pushFrame(f.lm, f.w, t);
    t += 33;
  }
  assert.equal(eng.phase, 'down');
  assert.equal(eng.reps, 0);
  t += 5000;
  for (let i = 0; i < 12; i++) {
    const f = build3D({ elbowDeg: 172 });
    eng.pushFrame(f.lm, f.w, t);
    t += 33;
  }
  for (const a of [150, 130, 115, 95, 85, 85, 95, 115, 130, 150, 170, 170, 170]) {
    const f = build3D({ elbowDeg: a });
    eng.pushFrame(f.lm, f.w, t);
    t += 33;
  }
  assert.equal(eng.reps, 1);
});

test('standing arm curls at fast tempo are rejected by body tilt anti-cheat', () => {
  const eng = new RepEngine('push');
  let t = 0;
  for (let i = 0; i < 30; i++) {
    const f = build3D({ elbowDeg: i % 2 ? 95 : 170, torsoPitchDeg: 78, hipInteriorDeg: 175, kneeDeg: 178 });
    eng.pushFrame(f.lm, f.w, t);
    t += 33;
  }
  assert.equal(eng.reps, 0);
  assert.equal(eng.ready, false);
});
