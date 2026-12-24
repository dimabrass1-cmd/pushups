import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RepEngine, angle3 } from '../src/pose/engine.mjs';

const D2R = Math.PI / 180;

function rotZ(v, ang) {
  const c = Math.cos(ang), s = Math.sin(ang);
  return { x: v.x * c - v.y * s, y: v.x * s + v.y * c, z: v.z || 0 };
}

function rotY(v, yaw) {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  return { x: v.x * c + v.z * s, y: v.y, z: -v.x * s + v.z * c };
}

// Project 3D world points (meters, y-down) into pinhole camera image landmarks `lm` and world landmarks `w`.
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

function build3D({
  elbowDeg = 170, torsoPitchDeg = 12, hipInteriorDeg = 172, kneeDeg = 176,
  kneeBendSign = 1, yawDeg = 15, widthHalf = 0.17, visL = 0.95, visR = 0.82,
} = {}) {
  const T = torsoPitchDeg * D2R;
  const hipRad = hipInteriorDeg * D2R;
  const kneeRad = kneeDeg * D2R;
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
  const pUse = kneeBendSign >= 0
    ? (perp.y >= 0 ? perp : { x: -perp.x, y: -perp.y })
    : (perp.y <= 0 ? perp : { x: -perp.x, y: -perp.y });
  const K = { x: H.x + uA.x * xProj + pUse.x * hPerp, y: H.y + uA.y * xProj + pUse.y * hPerp };
  const S = { x: H.x + uHS.x * 0.45, y: H.y + uHS.y * 0.45 };
  const E = { x: S.x - 0.02, y: S.y + 0.26 };
  const uAng = Math.atan2(S.y - E.y, S.x - E.x);
  const wc = [uAng + elbowDeg * D2R, uAng - elbowDeg * D2R]
    .map(a => ({ x: E.x + 0.27 * Math.cos(a), y: E.y + 0.27 * Math.sin(a) }));
  wc.sort((a, b) => b.y - a.y);
  const W = wc[0];

  const local = {};
  const putPair = (iL, iR, p, vL, vR) => {
    local[iL] = { ...p, z: widthHalf, vis: vL };
    local[iR] = { ...p, z: -widthHalf, vis: vR };
  };
  putPair(11, 12, S, visL, visR);
  putPair(13, 14, E, visL, visR);
  putPair(15, 16, W, visL, visR);
  putPair(23, 24, H, visL, visR);
  putPair(25, 26, K, visL, visR);
  putPair(27, 28, A, visL, visR);
  return projectPts(local, yawDeg);
}

// Sitting back on heels: hips low near heels, knees forward on the floor, ankles tucked behind hips on the floor.
function kneelPose(elbowDeg, yawDeg = 15) {
  const S = { x: 0.38, y: -0.14 };
  const H = { x: 0, y: 0 };
  const K = { x: 0.34, y: 0.32 };
  const A = { x: -0.18, y: 0.34 };
  const E = { x: S.x - 0.03, y: S.y + 0.26 };
  const uAng = Math.atan2(S.y - E.y, S.x - E.x);
  const wc = [uAng + elbowDeg * D2R, uAng - elbowDeg * D2R]
    .map(a => ({ x: E.x + 0.27 * Math.cos(a), y: E.y + 0.27 * Math.sin(a) }));
  wc.sort((a, b) => b.y - a.y);
  const W = wc[0];
  const local = {};
  for (const [iL, iR, p] of [[11, 12, S], [13, 14, E], [15, 16, W], [23, 24, H], [25, 26, K], [27, 28, A]]) {
    local[iL] = { ...p, z: 0.17, vis: 0.95 };
    local[iR] = { ...p, z: -0.17, vis: 0.82 };
  }
  return projectPts(local, yawDeg);
}

function staggerPose(elbowDeg, bentSideVis = 0.80, straightSideVis = 0.96, bendLeftLeg = false) {
  const base = build3D({ elbowDeg, yawDeg: 15, hipInteriorDeg: 174, kneeDeg: 178, visL: straightSideVis, visR: straightSideVis });
  const Kb = { x: 0.26, y: 0.30 }, Ab = { x: -0.14, y: 0.32 }, Hb = { x: 0, y: 0 };
  const [hB, kB, aB, zB] = bendLeftLeg ? [23, 25, 27, 0.17] : [24, 26, 28, -0.17];
  const sub = projectPts({
    [hB]: { ...Hb, z: zB, vis: bentSideVis },
    [kB]: { ...Kb, z: zB, vis: bentSideVis },
    [aB]: { ...Ab, z: zB, vis: bentSideVis },
  }, 15);
  for (const i of [hB, kB, aB]) { base.lm[i] = sub.lm[i]; base.w[i] = sub.w[i]; }
  return base;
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

function ramp(a, b, n, fn) {
  const out = [];
  for (let i = 1; i <= n; i++) out.push(fn(a + ((b - a) * i) / n));
  return out;
}

function farmReps(eng, frameFn, nReps = 5, startTs = 0) {
  runSeq(eng, Array.from({ length: 12 }, () => frameFn(170)), startTs);
  let t = Math.max(startTs + 12 * 33, 500);
  for (let r = 0; r < nReps; r++) {
    const seq = [
      ...ramp(170, 80, 10, a => frameFn(a)),
      ...Array.from({ length: 4 }, () => frameFn(80)),
      ...ramp(80, 170, 10, a => frameFn(a)),
      ...Array.from({ length: 4 }, () => frameFn(170)),
    ];
    t = runSeq(eng, seq, t).endTs + 250;
  }
  return t;
}

function shSepTorsoOf(f) {
  const shSep = Math.hypot(f.lm[11].x - f.lm[12].x, f.lm[11].y - f.lm[12].y);
  const tLen = Math.hypot(
    (f.lm[11].x + f.lm[12].x) / 2 - (f.lm[23].x + f.lm[24].x) / 2,
    (f.lm[11].y + f.lm[12].y) / 2 - (f.lm[23].y + f.lm[24].y) / 2,
  );
  return shSep / tLen;
}

test('push anti-cheat: clean straight-leg side-view pushups count and viewMode stays forced to side', () => {
  const eng = new RepEngine('push');
  eng.setViewMode('front');
  assert.equal(eng.viewMode, 'side');
  eng.setViewMode('auto');
  assert.equal(eng.viewMode, 'side');
  const t = farmReps(eng, a => build3D({ elbowDeg: a, yawDeg: 15 }), 5);
  assert.equal(eng.reps, 5, `expected 5 clean side pushups, got ${eng.reps}`);
  assert.ok(eng.bestSet >= 1);
  assert.ok(t > 0);
});

test('push anti-cheat: semi-side ~45-degree pushups with visible straight legs still count', () => {
  const sample = build3D({ elbowDeg: 170, yawDeg: 45 });
  const ratio = shSepTorsoOf(sample);
  assert.ok(ratio > 0.6 && ratio < 0.86, `expected semi-side ratio in (0.6, 0.86), got ${ratio.toFixed(3)}`);
  const eng = new RepEngine('push');
  farmReps(eng, a => build3D({ elbowDeg: a, yawDeg: 45 }), 5);
  assert.equal(eng.reps, 5, `expected 5 semi-side pushups, got ${eng.reps}`);
});

test('push anti-cheat: sitting on knees / heels bowing head and arms with feet visible counts 0', () => {
  const eng = new RepEngine('push');
  farmReps(eng, a => kneelPose(a), 6);
  assert.equal(eng.reps, 0);
  assert.equal(eng.ready, false);
  const f = kneelPose(80);
  const out = eng.pushFrame(f.lm, f.w, 99999);
  assert.ok(['knees_bent', 'hip_sag', 'hip_pike'].includes(out.formIssue), `unexpected formIssue ${out.formIssue}`);
  assert.ok(['knees_bent', 'hip_sag', 'hip_pike'].includes(out.hintKey), `unexpected hintKey ${out.hintKey}`);
});

test('push anti-cheat: head/neck bob with almost straight arms while kneeling never arms or counts', () => {
  const eng = new RepEngine('push');
  farmReps(eng, a => kneelPose(158 + (a - 170) * 0.25), 6);
  assert.equal(eng.reps, 0);
  assert.equal(eng.ready, false);
});

test('push anti-cheat: kneeling 2D folded legs are rejected even if world landmarks hallucinate straight legs', () => {
  // Regression: GIVEN engine only computed knee/hip angles on world `w` and counted 5/5 reps here.
  const eng = new RepEngine('push');
  farmReps(eng, (a) => {
    const straightW = build3D({ elbowDeg: a, yawDeg: 15, hipInteriorDeg: 174, kneeDeg: 178 });
    const foldedLm = kneelPose(a);
    for (const i of [25, 26, 27, 28]) straightW.lm[i] = foldedLm.lm[i];
    return straightW;
  }, 5);
  assert.equal(eng.reps, 0, `folded 2D legs with straight 3D legs must not count, got ${eng.reps}`);
  assert.equal(eng.ready, false);
  const clean = build3D({ elbowDeg: 170, yawDeg: 15, hipInteriorDeg: 174, kneeDeg: 178 });
  const folded = kneelPose(170);
  for (const i of [25, 26, 27, 28]) clean.lm[i] = folded.lm[i];
  assert.ok(angle3(clean.w[23], clean.w[25], clean.w[27]) >= 160, 'world knee angle is straight in this exploit setup');
  assert.ok(angle3(clean.lm[23], clean.lm[25], clean.lm[27]) < 110, 'image knee angle is folded in this exploit setup');
  const out = eng.pushFrame(clean.lm, clean.w, 50000);
  assert.equal(out.formIssue, 'knees_bent');
  assert.equal(out.hintKey, 'knees_bent');
});

test('push anti-cheat: staggered kneeling (one knee on floor, other leg straight) counts 0 even when straight leg scores higher', () => {
  for (const bendLeftLeg of [false, true]) {
    const eng = new RepEngine('push');
    farmReps(eng, a => staggerPose(a, 0.80, 0.96, bendLeftLeg), 5);
    assert.equal(eng.reps, 0, `staggered kneel bendLeftLeg=${bendLeftLeg} must count 0, got ${eng.reps}`);
    assert.equal(eng.ready, false);
    assert.equal(eng.hintKey, 'knees_bent');
  }
});

test('push anti-cheat: alternating legSide visibility flips mid-rep cannot wash out a tainted bottom', () => {
  const eng = new RepEngine('push');
  farmReps(eng, a => build3D({ elbowDeg: a }), 0); // warm up smoothing only
  runSeq(eng, Array.from({ length: 12 }, () => build3D({ elbowDeg: 170 })), 0);
  assert.equal(eng.ready, true);
  // Clean descent into 'down' reaching 82 deg and holding long enough for bottomBelowMs
  let t = 500;
  t = runSeq(eng, [...ramp(170, 82, 10, a => build3D({ elbowDeg: a })), ...Array.from({ length: 4 }, () => build3D({ elbowDeg: 82 }))], t).endTs;
  assert.equal(eng.phase, 'down');

  // Inject brief knee bend frames while forcing legSide to flip between left and right via visibility
  const badFrames = [];
  for (let i = 0; i < 6; i++) {
    const bendLeft = i % 2 === 0;
    const f = build3D({ elbowDeg: 82, kneeDeg: 95 });
    // Only one side's knee is bent on each bad frame; alternate so both legSide choices get tainted and swapped
    if (bendLeft) {
      const fClean = build3D({ elbowDeg: 82 });
      f.lm[25].visibility = 0.95; f.lm[27].visibility = 0.95;
      f.lm[26] = fClean.lm[26]; f.lm[26].visibility = 0.37; f.lm[28] = fClean.lm[28]; f.lm[28].visibility = 0.31;
      f.w[26] = fClean.w[26]; f.w[28] = fClean.w[28];
    } else {
      const fClean = build3D({ elbowDeg: 82 });
      f.lm[26].visibility = 0.95; f.lm[28].visibility = 0.95;
      f.lm[25] = fClean.lm[25]; f.lm[25].visibility = 0.37; f.lm[27] = fClean.lm[27]; f.lm[27].visibility = 0.31;
      f.w[25] = fClean.w[25]; f.w[27] = fClean.w[27];
    }
    badFrames.push(f);
  }
  t = runSeq(eng, badFrames, t).endTs;
  t = runSeq(eng, [...ramp(82, 170, 10, a => build3D({ elbowDeg: a })), ...Array.from({ length: 8 }, () => build3D({ elbowDeg: 170 }))], t).endTs + 300;
  assert.equal(eng.reps, 0, `mid-down legSide switching with bent knees must reject rep, got ${eng.reps}`);

  // Next fully clean rep still counts (score/form state recovers cleanly)
  runSeq(eng, [
    ...ramp(170, 82, 10, a => build3D({ elbowDeg: a })),
    ...Array.from({ length: 4 }, () => build3D({ elbowDeg: 82 })),
    ...ramp(82, 170, 10, a => build3D({ elbowDeg: a })),
    ...Array.from({ length: 8 }, () => build3D({ elbowDeg: 170 })),
  ], t);
  assert.equal(eng.reps, 1);
});

test('push anti-cheat: hidden legs or very low ankle visibility (phone far away) block arming and taint mid-rep', () => {
  for (const mode of ['hidden_knees', 'low_ankle_vis']) {
    const eng = new RepEngine('push');
    const makeFrame = (a) => {
      const f = build3D({ elbowDeg: a });
      if (mode === 'hidden_knees') {
        for (const i of [25, 26]) f.lm[i] = { ...f.lm[i], visibility: 0.1 };
      } else {
        for (const i of [27, 28]) f.lm[i] = { ...f.lm[i], visibility: 0.22 };
      }
      return f;
    };
    let last;
    for (let i = 0; i < 40; i++) {
      const f = makeFrame(170);
      last = eng.pushFrame(f.lm, f.w, i * 33);
    }
    assert.equal(eng.ready, false, `${mode} must not arm`);
    assert.equal(eng.reps, 0);
    assert.equal(last.formIssue, 'legs_hidden');
    assert.equal(last.hintKey, 'push_show_legs');
  }

  // Brief leg occlusion during an otherwise clean bottom must taint formOkAtBottom
  const eng = new RepEngine('push');
  runSeq(eng, Array.from({ length: 12 }, () => build3D({ elbowDeg: 170 })), 0);
  assert.equal(eng.ready, true);
  let t = 500;
  t = runSeq(eng, [...ramp(170, 82, 10, a => build3D({ elbowDeg: a })), ...Array.from({ length: 4 }, () => build3D({ elbowDeg: 82 }))], t).endTs;
  const occ = Array.from({ length: 5 }, () => {
    const f = build3D({ elbowDeg: 82 });
    for (const i of [25, 26]) f.lm[i] = { ...f.lm[i], visibility: 0.15 };
    return f;
  });
  t = runSeq(eng, occ, t).endTs; // 5 * 33 = 165ms (< 380ms disarm), still invalidates rep
  t = runSeq(eng, [...ramp(82, 170, 10, a => build3D({ elbowDeg: a })), ...Array.from({ length: 6 }, () => build3D({ elbowDeg: 170 }))], t).endTs;
  assert.equal(eng.reps, 0, `occluded knees during bottom must invalidate rep, got ${eng.reps}`);
});

test('push anti-cheat: front-facing and near-frontal (shSepTorso 0.86-0.92) planks are rejected', () => {
  const front = build3D({ elbowDeg: 170, yawDeg: 85 });
  assert.ok(shSepTorsoOf(front) > 1.5);
  const engFront = new RepEngine('push');
  farmReps(engFront, a => build3D({ elbowDeg: a, yawDeg: 85 }), 5);
  assert.equal(engFront.reps, 0);
  assert.equal(engFront.ready, false);

  // These two yaws produced shSepTorso ~0.88 and ~0.90 which slipped under the old 0.92 cap (5 reps each on GIVEN engine).
  for (const yaw of [47, 48]) {
    const sample = build3D({ elbowDeg: 170, yawDeg: yaw });
    const ratio = shSepTorsoOf(sample);
    assert.ok(ratio > 0.86 && ratio < 0.92, `yaw ${yaw} test setup expected ratio in (0.86, 0.92), got ${ratio.toFixed(3)}`);
    const eng = new RepEngine('push');
    farmReps(eng, a => build3D({ elbowDeg: a, yawDeg: yaw }), 5);
    assert.equal(eng.reps, 0, `near-frontal yaw=${yaw} must count 0, got ${eng.reps}`);
    assert.equal(eng.ready, false);
    assert.equal(eng.hintKey, 'turn_side_push');
    assert.equal(eng.pushFrame(sample.lm, sample.w, 60000).formIssue, 'not_side');
  }
});

test('push anti-cheat: NaN world bodyTilt cannot bypass upright disarm or arming gate', () => {
  const eng = new RepEngine('push');
  farmReps(eng, (a) => {
    const f = build3D({ elbowDeg: a, torsoPitchDeg: 82, hipInteriorDeg: 174, kneeDeg: 178 });
    f.w[12] = { ...f.w[12], y: NaN }; // corrupts averaged shoulder midpoint -> bodyTilt NaN while elbows stay finite
    return f;
  }, 5);
  assert.equal(eng.reps, 0);
  assert.equal(eng.ready, false, 'NaN bodyTilt must not arm in standing vertical posture');
  assert.equal(eng.hintKey, 'lie_plank');
});

test('push anti-cheat: non-finite or missing world landmarks never crash or arm pushups', () => {
  const corruptions = [
    (f) => { f.w[12] = undefined; },
    (f) => { f.w[12] = null; },
    (f) => { f.w[23].x = NaN; },
    (f) => { f.w[11].z = NaN; },
    (f) => { f.w[27] = { ...f.w[27], y: Infinity }; },
    (f) => { f.w[25] = null; },
  ];
  for (const corrupt of corruptions) {
    const eng = new RepEngine('push');
    let last;
    for (let i = 0; i < 20; i++) {
      const f = build3D({ elbowDeg: i % 4 < 2 ? 170 : 80 });
      corrupt(f);
      last = eng.pushFrame(f.lm, f.w, i * 40);
    }
    assert.equal(eng.reps, 0);
    assert.equal(eng.ready, false);
    assert.ok(last.hintKey && typeof last.hintKey === 'string');
  }
});

test('push anti-cheat: collapsed leg segment lengths (phantom collinear knee/ankle) are rejected', () => {
  // Regression: GIVEN engine counted 5/5 reps when world knee sat 6% of the way from hip to ankle.
  const eng = new RepEngine('push');
  farmReps(eng, (a) => {
    const f = build3D({ elbowDeg: a, yawDeg: 15, hipInteriorDeg: 174, kneeDeg: 178 });
    const H = f.lm[23], A = f.lm[27];
    f.lm[25] = { x: H.x + (A.x - H.x) * 0.06, y: H.y + (A.y - H.y) * 0.06, visibility: 0.95 };
    f.lm[26] = { ...f.lm[25], x: f.lm[25].x + 0.002, visibility: 0.85 };
    f.w[25] = {
      x: f.w[23].x + (f.w[27].x - f.w[23].x) * 0.06,
      y: f.w[23].y + (f.w[27].y - f.w[23].y) * 0.06,
      z: f.w[23].z + (f.w[27].z - f.w[23].z) * 0.06,
    };
    f.w[26] = { ...f.w[25] };
    return f;
  }, 5);
  assert.equal(eng.reps, 0);
  assert.equal(eng.ready, false);
});

test('push anti-cheat: standing upright mid-down aborts the rep while later clean pushups still count', () => {
  // Regression: GIVEN engine kept phase='down' and formOkAtBottom=true during body_vertical frames and counted this cycle.
  const eng = new RepEngine('push');
  let t = runSeq(eng, Array.from({ length: 12 }, () => build3D({ elbowDeg: 170 })), 0).endTs;
  assert.equal(eng.ready, true);

  const cleanRep = () => {
    const seq = [
      ...ramp(170, 82, 10, a => build3D({ elbowDeg: a })),
      ...Array.from({ length: 4 }, () => build3D({ elbowDeg: 82 })),
      ...ramp(82, 170, 10, a => build3D({ elbowDeg: a })),
      ...Array.from({ length: 8 }, () => build3D({ elbowDeg: 170 })),
    ];
    t = runSeq(eng, seq, t).endTs + 300;
  };
  cleanRep();
  assert.equal(eng.reps, 1, 'first clean pushup should count');

  t = runSeq(eng, [...ramp(170, 85, 10, a => build3D({ elbowDeg: a })), ...Array.from({ length: 4 }, () => build3D({ elbowDeg: 85 }))], t).endTs;
  assert.equal(eng.phase, 'down');
  t = runSeq(eng, Array.from({ length: 8 }, () => build3D({ elbowDeg: 92, torsoPitchDeg: 78, hipInteriorDeg: 174, kneeDeg: 178 })), t).endTs;
  t = runSeq(eng, [...ramp(92, 170, 8, a => build3D({ elbowDeg: a })), ...Array.from({ length: 6 }, () => build3D({ elbowDeg: 170 }))], t).endTs + 300;
  assert.equal(eng.reps, 1, `vertical standing excursion mid-down must not count, got ${eng.reps}`);

  cleanRep();
  assert.equal(eng.reps, 2, 'clean pushup after rejected excursion should still count');
});

test('push anti-cheat: real replay fixture keeps 2 real pushups, ignores knee rest, and stays well inside maxShSepTorso', () => {
  const fixturePath = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'replay_push.json');
  const rows = JSON.parse(fs.readFileSync(fixturePath, 'utf8')).filter(r => r.lm && r.w);
  for (const view of ['auto', 'side', 'front']) {
    const eng = new RepEngine('push');
    eng.setViewMode(view);
    const repTimes = [];
    let maxShSepTorso = 0;
    for (const r of rows) {
      const lm = r.lm.map(([x, y, visibility]) => ({ x, y, visibility }));
      const w = r.w.map(([x, y, z]) => ({ x, y, z }));
      const out = eng.pushFrame(lm, w, Math.round(r.t * 1000), 820 / 618);
      if (out.repEvent) repTimes.push(r.t);
      if (r.t >= 4.5 && r.t <= 9.6) {
        const ratio = shSepTorsoOf({ lm });
        if (Number.isFinite(ratio)) maxShSepTorso = Math.max(maxShSepTorso, ratio);
      }
    }
    assert.equal(eng.reps, 2, `replay view=${view} expected 2 reps, got ${eng.reps} at ${repTimes}`);
    assert.ok(repTimes.every(t => t > 4.5 && t < 9.5), `reps must be real pushups before kneeling rest, got ${repTimes}`);
    assert.ok(maxShSepTorso < eng.cfg.maxShSepTorso - 0.15, `real max shSepTorso ${maxShSepTorso.toFixed(3)} must be well below ${eng.cfg.maxShSepTorso}`);
  }
});
