import test from 'node:test';
import assert from 'node:assert/strict';
import { RepEngine, angle3 } from '../src/pose/engine.mjs';

const D2R = Math.PI / 180;
function pt(x, y, visibility = 0.95) { return { x, y, z: 0, visibility }; }

// Build world + image landmarks for side-facing athlete.
// Pushup: shoulder S fixed, hip H placed along body tilt with optional sag offset; wrist computed from exact elbow interior angle.
function pushupLm({ elbowDeg = 168, bodyTiltDeg = 8, hipSagM = 0 } = {}) {
  const lm = Array.from({ length: 33 }, () => pt(0.5, 0.5, 0.1));
  const S = pt(0.45, 0.8);
  const tRad = bodyTiltDeg * D2R;
  const H = pt(S.x + 0.40 * Math.cos(tRad), S.y + 0.40 * Math.sin(tRad) + hipSagM);
  const H0 = pt(S.x + 0.40 * Math.cos(tRad), S.y + 0.40 * Math.sin(tRad));
  const A = pt(H0.x + 0.75 * Math.cos(tRad), H0.y + 0.75 * Math.sin(tRad));
  const E = pt(S.x - 0.03, S.y + 0.27); // elbow hangs down from shoulder
  // Rotate vector E->S around E by +/- elbowDeg; choose forearm direction pointing down toward floor
  const ux = S.x - E.x, uy = S.y - E.y;
  const uAng = Math.atan2(uy, ux);
  const L2 = 0.28;
  const cands = [uAng + elbowDeg * D2R, uAng - elbowDeg * D2R].map(a => pt(E.x + L2 * Math.cos(a), E.y + L2 * Math.sin(a)));
  cands.sort((a, b) => b.y - a.y); // larger y = closer to floor (down)
  const W = cands[0];

  // Mirror same geometry into right-side indices with slight offset so side selector sees one clear side
  for (const [idxL, idxR, p] of [[11, 12, S], [13, 14, E], [15, 16, W], [23, 24, H], [27, 28, A], [25, 26, pt((H.x + A.x) / 2, (H.y + A.y) / 2)]]) {
    lm[idxL] = p;
    lm[idxR] = pt(p.x, p.y + 0.01, 0.6);
  }
  return { lm, w: lm.map(p => ({ ...p })), S, E, W, H };
}

function squatLm({ kneeDeg = 172, hipDrop = 0 } = {}) {
  const lm = Array.from({ length: 33 }, () => pt(0.5, 0.5, 0.1));
  const baseHipY = 0.48 + hipDrop; // normalized image hip y; larger = lower toward floor
  const H = pt(0.5, baseHipY);
  const K = pt(0.54, baseHipY + 0.20);
  // Compute ankle from knee angle: vector K->H rotated by kneeDeg toward downward floor
  const ux = H.x - K.x, uy = H.y - K.y;
  const uAng = Math.atan2(uy, ux);
  const L2 = 0.21;
  const cands = [uAng + kneeDeg * D2R, uAng - kneeDeg * D2R].map(a => pt(K.x + L2 * Math.cos(a), K.y + L2 * Math.sin(a)));
  // For squat ankle should sit on floor below hip (larger y generally, and not crossing knee arbitrarily)
  cands.sort((a, b) => b.y - a.y);
  const A = cands[0];
  const S = pt(H.x - 0.03, H.y - 0.30);
  const E = pt(S.x + 0.05, S.y + 0.15), W = pt(E.x + 0.05, E.y - 0.1);
  for (const [iL, iR, p] of [[23, 24, H], [25, 26, K], [27, 28, A], [11, 12, S], [13, 14, E], [15, 16, W]]) {
    lm[iL] = p;
    lm[iR] = pt(p.x + 0.03, p.y, 0.5);
  }
  return { lm, w: lm.map(p => ({ ...p })) };
}

function situpLm({ torsoDeg = 10 } = {}) {
  const lm = Array.from({ length: 33 }, () => pt(0.5, 0.5, 0.1));
  const H = pt(0.55, 0.80);
  // Shoulder placed at exact torso elevation above floor (up-left of hip)
  const rad = torsoDeg * D2R;
  const S = pt(H.x - 0.42 * Math.cos(rad), H.y - 0.42 * Math.sin(rad));
  // Knees bent upward: hip->knee up-right so knee interior angle ~ 85 deg
  const K = pt(H.x + 0.20, H.y - 0.30);
  // Ankle computed at knee angle ~85 deg pointing down toward floor on feet side
  const ux = H.x - K.x, uy = H.y - K.y;
  const uAng = Math.atan2(uy, ux);
  const L2 = 0.28;
  const cands = [uAng + 85 * D2R, uAng - 85 * D2R].map(a => pt(K.x + L2 * Math.cos(a), K.y + L2 * Math.sin(a)));
  cands.sort((a, b) => b.y - a.y);
  const A = cands[0];
  for (const [iL, iR, p] of [[23, 24, H], [25, 26, K], [27, 28, A], [11, 12, S], [13, 14, pt(S.x + 0.1, S.y + 0.15)], [15, 16, pt(S.x + 0.2, S.y + 0.1)]]) {
    lm[iL] = p;
    lm[iR] = pt(p.x, p.y + 0.015, 0.4);
  }
  return { lm, w: lm.map(p => ({ ...p })) };
}

function runSeq(engine, frames, startTs = 0, stepMs = 33) {
  let t = startTs;
  const events = [];
  let last = null;
  for (const f of frames) {
    last = engine.pushFrame(f.lm, f.w, t);
    if (last.repEvent) events.push(last.repEvent);
    t += stepMs;
  }
  return { last, events, endTs: t };
}

// Ease between angles over N frames
function ramp(a, b, n, fn) {
  const out = [];
  for (let i = 1; i <= n; i++) out.push(fn(a + ((b - a) * i) / n));
  return out;
}

test('angle3 computes exact 90 and 180 degree angles', () => {
  assert.ok(Math.abs(angle3(pt(-1, 0), pt(0, 0), pt(0, 1)) - 90) < 1e-6);
  assert.ok(Math.abs(angle3(pt(-1, 0), pt(0, 0), pt(1, 0)) - 180) < 1e-6);
});

test('pushups: counts 10 full reps accurately without double counting on jitter', () => {
  const eng = new RepEngine('push');
  const holdTop = Array.from({ length: 10 }, () => pushupLm({ elbowDeg: 170 }));
  runSeq(eng, holdTop);
  assert.equal(eng.ready, true);
  let t = 400;
  let seed = 1;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return (seed / 2147483647 - 0.5) * 3; };
  for (let r = 0; r < 10; r++) {
    const down = [
      ...ramp(170, 80, 10, a => pushupLm({ elbowDeg: a + rnd() })),
      ...Array.from({ length: 4 }, () => pushupLm({ elbowDeg: 80 + rnd() })),
      ...ramp(80, 170, 10, a => pushupLm({ elbowDeg: a + rnd() })),
      ...Array.from({ length: 4 }, () => pushupLm({ elbowDeg: 170 })),
    ];
    const res = runSeq(eng, down, t);
    t = res.endTs + 250; // natural breather between reps
  }
  assert.equal(eng.reps, 10);
  assert.equal(eng.bestSet, 10);
});

test('pushups: standing elbow curls are NOT counted (plank check)', () => {
  const eng = new RepEngine('push');
  const res = runSeq(eng, Array.from({ length: 12 }, () => pushupLm({ elbowDeg: 170, bodyTiltDeg: 78 })).concat(
    Array.from({ length: 60 }, (_, i) => pushupLm({ elbowDeg: i % 20 < 10 ? 170 : 75, bodyTiltDeg: 78 }))
  ));
  assert.equal(eng.reps, 0);
  assert.equal(res.last.formIssue, 'body_vertical');
  assert.equal(res.last.hintKey, 'lie_plank');
});

test('pushups: half reps above depth threshold are NOT counted', () => {
  const eng = new RepEngine('push');
  runSeq(eng, Array.from({ length: 10 }, () => pushupLm({ elbowDeg: 170 })));
  let t = 400;
  for (let r = 0; r < 6; r++) {
    // Down only to 118 deg (never <= 94)
    const seq = [...ramp(170, 118, 6, a => pushupLm({ elbowDeg: a })), ...Array.from({ length: 4 }, () => pushupLm({ elbowDeg: 118 })), ...ramp(118, 170, 6, a => pushupLm({ elbowDeg: a }))];
    t = runSeq(eng, seq, t).endTs + 250;
  }
  assert.equal(eng.reps, 0);
});

test('pushups: heavy hip sagging blocks counting and reports hip_sag', () => {
  const eng = new RepEngine('push');
  runSeq(eng, Array.from({ length: 10 }, () => pushupLm({ elbowDeg: 170 })));
  const sag = pushupLm({ elbowDeg: 80, bodyTiltDeg: 5, hipSagM: 0.22 });
  const res = runSeq(eng, Array.from({ length: 15 }, () => sag), 500);
  assert.equal(eng.reps, 0);
  assert.equal(res.last.formIssue, 'hip_sag');
});

test('pushups: quick bounce above/below bottom band without top extension does not farm reps', () => {
  const eng = new RepEngine('push');
  runSeq(eng, Array.from({ length: 10 }, () => pushupLm({ elbowDeg: 170 })));
  // Oscillate between 85 and 120 (never returns to 154+)
  const frames = [];
  for (let i = 0; i < 40; i++) frames.push(pushupLm({ elbowDeg: i % 2 === 0 ? 85 : 122 }));
  const res = runSeq(eng, frames, 400, 35);
  assert.equal(res.last.reps, 0);
});

test('squats: full squats counted, shallow knee dips rejected', () => {
  const eng = new RepEngine('squat');
  const t0 = runSeq(eng, Array.from({ length: 12 }, () => squatLm({ kneeDeg: 174 })), 0);
  assert.equal(eng.ready, true);
  let t = t0.endTs + 200;
  for (let r = 0; r < 6; r++) {
    const seq = [
      ...ramp(174, 98, 10, (a, i) => squatLm({ kneeDeg: a, hipDrop: ((174 - a) / 80) * 0.28 })),
      ...Array.from({ length: 5 }, () => squatLm({ kneeDeg: 98, hipDrop: 0.28 })),
      ...ramp(98, 174, 10, a => squatLm({ kneeDeg: a, hipDrop: ((174 - a) / 80) * 0.28 })),
    ];
    t = runSeq(eng, seq, t).endTs + 300;
  }
  assert.equal(eng.reps, 6, 'expected 6 full squats');

  const eng2 = new RepEngine('squat');
  const s2 = runSeq(eng2, Array.from({ length: 12 }, () => squatLm({ kneeDeg: 174 })), 0);
  let t2 = s2.endTs + 200;
  for (let r = 0; r < 6; r++) {
    const seq = [
      ...ramp(174, 150, 6, a => squatLm({ kneeDeg: a, hipDrop: ((174 - a) / 80) * 0.3 })),
      ...Array.from({ length: 4 }, () => squatLm({ kneeDeg: 150, hipDrop: 0.05 })),
      ...ramp(150, 174, 6, a => squatLm({ kneeDeg: a, hipDrop: ((174 - a) / 80) * 0.3 })),
    ];
    t2 = runSeq(eng2, seq, t2).endTs + 300;
  }
  assert.equal(eng2.reps, 0, 'shallow 150deg knee dips must not count');
});

test('situps: real trunk lifts counted, tiny 18-degree shoulder lifts rejected', () => {
  const eng = new RepEngine('situp');
  const s0 = runSeq(eng, Array.from({ length: 12 }, () => situpLm({ torsoDeg: 8 })), 0);
  assert.equal(eng.ready, true);
  let t = s0.endTs + 300;
  for (let r = 0; r < 6; r++) {
    const seq = [
      ...ramp(8, 48, 9, a => situpLm({ torsoDeg: a })),
      ...Array.from({ length: 5 }, () => situpLm({ torsoDeg: 48 })),
      ...ramp(48, 8, 9, a => situpLm({ torsoDeg: a })),
    ];
    t = runSeq(eng, seq, t).endTs + 300;
  }
  assert.equal(eng.reps, 6, `expected 6 situps, got ${eng.reps}`);

  const eng2 = new RepEngine('situp');
  const s2 = runSeq(eng2, Array.from({ length: 12 }, () => situpLm({ torsoDeg: 10 })), 0);
  let t2 = s2.endTs + 300;
  for (let r = 0; r < 6; r++) {
    const seq = [
      ...ramp(10, 19, 5, a => situpLm({ torsoDeg: a })),
      ...Array.from({ length: 4 }, () => situpLm({ torsoDeg: 19 })),
      ...ramp(19, 10, 5, a => situpLm({ torsoDeg: a })),
    ];
    t2 = runSeq(eng2, seq, t2).endTs + 300;
  }
  assert.equal(eng2.reps, 0, 'tiny 19deg shoulder lifts must not count');
});
