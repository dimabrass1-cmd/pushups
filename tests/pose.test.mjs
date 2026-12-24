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

// Front/axial view: phone on floor in front of athlete's head; body extends away along world Z, shoulders wide in X.
function pushupFrontLm({ elbowDeg = 168 } = {}) {
  const lm = Array.from({ length: 33 }, () => pt(0.5, 0.5, 0.05));
  const build = (sIdx, eIdx, wIdx, hIdx, sx, sign) => {
    const S = { x: sx, y: -0.14, z: 0, visibility: 0.98 };
    const H = { x: sx, y: -0.17, z: -0.55, visibility: 0.85 };
    const E = { x: sx + sign * 0.23, y: 0.08, z: 0.08, visibility: 0.98 };
    // a: elbow->shoulder unit; b: orthogonal unit along desired forearm direction (down/forward)
    let ax = S.x - E.x, ay = S.y - E.y, az = S.z - E.z;
    const al = Math.hypot(ax, ay, az); ax /= al; ay /= al; az /= al;
    const rx = sign * 0.45, ry = 0.85, rz = 0.2;
    const dot = ax * rx + ay * ry + az * rz;
    let bx = rx - ax * dot, by = ry - ay * dot, bz = rz - az * dot;
    const bl = Math.hypot(bx, by, bz); bx /= bl; by /= bl; bz /= bl;
    const th = elbowDeg * D2R;
    const dx = ax * Math.cos(th) + bx * Math.sin(th);
    const dy = ay * Math.cos(th) + by * Math.sin(th);
    const dz = az * Math.cos(th) + bz * Math.sin(th);
    const W = { x: E.x + dx * 0.27, y: E.y + dy * 0.27, z: E.z + dz * 0.27, visibility: 0.98 };
    lm[sIdx] = S; lm[eIdx] = E; lm[wIdx] = W; lm[hIdx] = H;
  };
  build(12, 14, 16, 24, 0.18, 1);
  build(11, 13, 15, 23, -0.18, -1);
  // Legs/knees/ankles out of frame
  for (const i of [25, 26, 27, 28]) lm[i] = pt(0.5, 0.9, 0.05);
  return { lm, w: lm.map(p => ({ ...p })) };
}

test('pushups front view: axial front-facing pose is rejected in favor of side view with legs', () => {
  const eng = new RepEngine('push');
  eng.setViewMode('front');
  const last = runSeq(eng, Array.from({ length: 40 }, () => pushupFrontLm({ elbowDeg: 166 }))).last;
  assert.equal(eng.ready, false, 'front-facing pose with hidden legs must not arm push engine');
  assert.equal(eng.reps, 0);
  assert.ok(last.hintKey === 'turn_side_push' || last.hintKey === 'push_show_legs', `got hint ${last.hintKey}`);
});

function pushupKneelLm({ elbowDeg = 168 } = {}) {
  const base = pushupLm({ elbowDeg });
  const H = base.lm[23];
  const K = pt(H.x - 0.05, H.y + 0.28);
  const A = pt(H.x - 0.33, H.y + 0.29);
  for (const [iL, iR] of [[25, 26], [27, 28]]) {
    base.lm[iL] = iL === 25 ? K : A;
    base.lm[iR] = pt(base.lm[iL].x, base.lm[iL].y + 0.01, 0.7);
  }
  return { lm: base.lm, w: base.lm.map(p => ({ ...p })) };
}

test('pushups anti-cheat: kneeling elbow/head dips with legs visible count 0 reps and show knees_bent', () => {
  const eng = new RepEngine('push');
  runSeq(eng, Array.from({ length: 15 }, () => pushupKneelLm({ elbowDeg: 170 })));
  assert.equal(eng.ready, false);
  let t = 500;
  for (let r = 0; r < 10; r++) {
    const seq = [
      ...ramp(170, 80, 10, a => pushupKneelLm({ elbowDeg: a })),
      ...Array.from({ length: 4 }, () => pushupKneelLm({ elbowDeg: 80 })),
      ...ramp(80, 170, 10, a => pushupKneelLm({ elbowDeg: a })),
    ];
    t = runSeq(eng, seq, t).endTs + 250;
  }
  assert.equal(eng.reps, 0, `kneeling pushups must not count, got ${eng.reps}`);
  const last = eng.pushFrame(pushupKneelLm({ elbowDeg: 170 }).lm, pushupKneelLm({ elbowDeg: 170 }).w, t);
  assert.equal(last.hintKey, 'knees_bent');
  assert.equal(last.formIssue, 'knees_bent');
});

test('pushups anti-cheat: reps do not arm or count when knees/ankles are out of frame', () => {
  const eng = new RepEngine('push');
  const hiddenLegs = () => {
    const f = pushupLm({ elbowDeg: 170 });
    for (const i of [25, 26, 27, 28]) f.lm[i] = pt(0.5, 0.95, 0.05);
    return { lm: f.lm, w: f.lm.map(p => ({ ...p })) };
  };
  let last;
  for (let i = 0; i < 30; i++) last = eng.pushFrame(hiddenLegs().lm, hiddenLegs().w, i * 33);
  assert.equal(eng.ready, false);
  assert.equal(last.hintKey, 'push_show_legs');
  assert.equal(last.formIssue, 'legs_hidden');
});

test('pushups anti-cheat: bending knees mid-rep invalidates that rep without wiping score, clean next rep counts', () => {
  const eng = new RepEngine('push');
  runSeq(eng, Array.from({ length: 10 }, () => pushupLm({ elbowDeg: 170 })));
  assert.equal(eng.ready, true);
  let t = 400;
  const bendLegs = (base, kneeFlexDeg = 95) => {
    const H = base.lm[23], A = base.lm[27];
    const dx = A.x - H.x, dy = A.y - H.y, d = Math.hypot(dx, dy);
    const yOff = (d / 2) / Math.tan((kneeFlexDeg / 2) * D2R);
    const ux = -dy / d, uy = dx / d; // perpendicular direction
    const kNew = pt((H.x + A.x) / 2 + ux * yOff, (H.y + A.y) / 2 + uy * yOff);
    for (const i of [25, 26]) {
      base.lm[i] = i === 25 ? kNew : pt(kNew.x, kNew.y + 0.01, 0.9);
    }
    return { lm: base.lm, w: base.lm.map(p => ({ ...p })) };
  };
  // Clean first rep
  let seq = [
    ...ramp(170, 82, 10, a => pushupLm({ elbowDeg: a })),
    ...Array.from({ length: 4 }, () => pushupLm({ elbowDeg: 82 })),
    ...ramp(82, 170, 10, a => pushupLm({ elbowDeg: a })),
    ...Array.from({ length: 8 }, () => pushupLm({ elbowDeg: 170 })),
  ];
  t = runSeq(eng, seq, t).endTs + 300;
  assert.equal(eng.reps, 1, 'baseline straight-leg pushup should count');

  // Second rep with knees bent at bottom for ~330ms then restored
  const bentSeq = [
    ...ramp(170, 82, 10, a => pushupLm({ elbowDeg: a })),
    ...Array.from({ length: 10 }, () => bendLegs(pushupLm({ elbowDeg: 82 }))),
    ...ramp(82, 170, 10, a => pushupLm({ elbowDeg: a })),
  ];
  const res2 = runSeq(eng, bentSeq, t);
  assert.ok(res2.events.length === 0, `knee-bent rep must be rejected, got events ${res2.events.length}`);
  t = res2.endTs + 500;

  // Third clean rep still counts (score was never reset)
  seq = [
    ...ramp(170, 82, 10, a => pushupLm({ elbowDeg: a })),
    ...Array.from({ length: 4 }, () => pushupLm({ elbowDeg: 82 })),
    ...ramp(82, 170, 10, a => pushupLm({ elbowDeg: a })),
  ];
  runSeq(eng, seq, t);
  assert.equal(eng.reps, 2);
});

// Squat without ankles (feet cropped out) and without wrists/elbows: shoulders, hips, knees only.
function squatUpperLm({ hipFlexDeg = 174, hipDrop = 0 } = {}) {
  const lm = Array.from({ length: 33 }, () => pt(0.5, 0.5, 0.1));
  const hy = 0.45 + hipDrop;
  const H = pt(0.5, hy);
  // torso leans slightly forward with depth, shoulder above hip
  const torsoRad = (8 + hipDrop * 40) * D2R;
  const S = pt(H.x - 0.42 * Math.sin(torsoRad), H.y - 0.42 * Math.cos(torsoRad));
  // thigh direction from hip to knee rotates so angle between H->S and H->K equals hipFlexDeg
  const uS = Math.atan2(S.y - H.y, S.x - H.x);
  const kAng = uS + hipFlexDeg * D2R;
  const K = pt(H.x + 0.28 * Math.cos(kAng), H.y + 0.28 * Math.sin(kAng));
  lm[11] = S; lm[12] = pt(S.x + 0.02, S.y, 0.9);
  lm[23] = H; lm[24] = pt(H.x + 0.02, H.y, 0.9);
  lm[25] = K; lm[26] = pt(K.x + 0.02, K.y, 0.9);
  // ankles, elbows, wrists invisible
  lm[27] = pt(K.x, K.y + 0.2, 0.08); lm[28] = pt(K.x + 0.02, K.y + 0.2, 0.08);
  lm[13] = pt(S.x, S.y + 0.1, 0.1); lm[14] = pt(S.x, S.y + 0.1, 0.1);
  lm[15] = pt(S.x, S.y + 0.15, 0.1); lm[16] = pt(S.x, S.y + 0.15, 0.1);
  return { lm, w: lm.map(p => ({ ...p })) };
}

test('squats: count reps when ankles and arms are out of frame (hips and knees visible)', () => {
  const eng = new RepEngine('squat');
  runSeq(eng, Array.from({ length: 12 }, () => squatUpperLm({ hipFlexDeg: 172, hipDrop: 0 })));
  assert.equal(eng.ready, true, 'hip+knee visible must be enough to arm squat');
  let t = 500;
  for (let r = 0; r < 5; r++) {
    const seq = [
      ...ramp(172, 95, 10, a => squatUpperLm({ hipFlexDeg: a, hipDrop: ((172 - a) / 80) * 0.24 })),
      ...Array.from({ length: 3 }, () => squatUpperLm({ hipFlexDeg: 95, hipDrop: 0.24 })),
      ...ramp(95, 172, 10, a => squatUpperLm({ hipFlexDeg: a, hipDrop: ((172 - a) / 80) * 0.24 })),
      ...Array.from({ length: 5 }, () => squatUpperLm({ hipFlexDeg: 172, hipDrop: 0 })),
    ];
    const res = runSeq(eng, seq, t);
    assert.notEqual(res.last.hintKey, 'step_back_full');
    assert.notEqual(res.last.hintKey, 'squat_show_legs');
    t = res.endTs + 300;
  }
  assert.equal(eng.reps, 5, `expected 5 squats without ankles, got ${eng.reps}`);
});

function crunchOnlyTorsoLm({ torsoDeg = 5 } = {}) {
  const f = situpLm({ torsoDeg });
  // hide knees and ankles completely
  for (const i of [25, 26, 27, 28]) f.lm[i] = pt(f.lm[i].x, f.lm[i].y, 0.05);
  return f;
}

test('crunches (abs): partial curl-ups returning short of full floor contact are counted, without knees/feet in frame', () => {
  const eng = new RepEngine('situp');
  runSeq(eng, Array.from({ length: 14 }, () => crunchOnlyTorsoLm({ torsoDeg: 4 })));
  assert.equal(eng.ready, true);
  let t = 500;
  for (let r = 0; r < 6; r++) {
    const seq = [
      ...ramp(4, 22, 10, a => crunchOnlyTorsoLm({ torsoDeg: a })), // lift ~18 deg above lying, NOT a full sit-up
      ...Array.from({ length: 3 }, () => crunchOnlyTorsoLm({ torsoDeg: 22 })),
      ...ramp(22, 7, 10, a => crunchOnlyTorsoLm({ torsoDeg: a })), // lower back down toward baseline (7 deg, not 0)
      ...Array.from({ length: 8 }, () => crunchOnlyTorsoLm({ torsoDeg: 5 })),
    ];
    t = runSeq(eng, seq, t).endTs + 250;
  }
  assert.equal(eng.reps, 6, `expected 6 partial crunches, got ${eng.reps}`);
});

test('crunches: raised angle threshold rejects 12-deg twitches, counts 20-deg crunches and blocks sit-down from upright sitting', () => {
  const eng = new RepEngine('situp');
  let t = runSeq(eng, Array.from({ length: 14 }, () => crunchOnlyTorsoLm({ torsoDeg: 3 }))).endTs + 300;
  // weak 12-deg shoulder lifts
  for (let r = 0; r < 4; r++) {
    const seq = [
      ...ramp(3, 15, 8, a => crunchOnlyTorsoLm({ torsoDeg: a })),
      ...Array.from({ length: 3 }, () => crunchOnlyTorsoLm({ torsoDeg: 15 })),
      ...ramp(15, 3, 8, a => crunchOnlyTorsoLm({ torsoDeg: a })),
    ];
    t = runSeq(eng, seq, t).endTs + 300;
  }
  assert.equal(eng.reps, 0, `weak 12-deg lifts must not count, got ${eng.reps}`);

  // sit upright (82 deg) then lie back down: must NOT count
  t = runSeq(eng, Array.from({ length: 10 }, () => crunchOnlyTorsoLm({ torsoDeg: 82 })), t).endTs;
  t = runSeq(eng, ramp(82, 4, 16, a => crunchOnlyTorsoLm({ torsoDeg: a })), t).endTs;
  t = runSeq(eng, Array.from({ length: 10 }, () => crunchOnlyTorsoLm({ torsoDeg: 4 })), t).endTs + 300;
  assert.equal(eng.reps, 0, `sitting down from upright must not count, got ${eng.reps}`);

  // real 22-deg partial crunches returning to ~8 deg (not full floor)
  for (let r = 0; r < 5; r++) {
    const seq = [
      ...ramp(5, 26, 10, a => crunchOnlyTorsoLm({ torsoDeg: a })),
      ...Array.from({ length: 3 }, () => crunchOnlyTorsoLm({ torsoDeg: 26 })),
      ...ramp(26, 7, 10, a => crunchOnlyTorsoLm({ torsoDeg: a })),
      ...Array.from({ length: 6 }, () => crunchOnlyTorsoLm({ torsoDeg: 6 })),
    ];
    t = runSeq(eng, seq, t).endTs + 300;
  }
  assert.equal(eng.reps, 5, `expected 5 real crunches, got ${eng.reps}`);
});
