import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RepEngine } from '../src/pose/engine.mjs';

const D2R = Math.PI / 180;

function pt(x, y, visibility = 0.95) {
  return { x, y, z: 0, visibility };
}

function squatLm({ kneeDeg = 172, hipDrop = 0 } = {}) {
  const lm = Array.from({ length: 33 }, () => pt(0.5, 0.5, 0.1));
  const H = pt(0.5, 0.48 + hipDrop), K = pt(0.54, 0.48 + hipDrop + 0.20);
  const ux = H.x - K.x, uy = H.y - K.y, uAng = Math.atan2(uy, ux), L2 = 0.21;
  const cands = [uAng + kneeDeg * D2R, uAng - kneeDeg * D2R].map(a => pt(K.x + L2 * Math.cos(a), K.y + L2 * Math.sin(a)));
  cands.sort((a, b) => b.y - a.y);
  const A = cands[0], S = pt(H.x - 0.03, H.y - 0.30);
  for (const [iL, iR, p] of [[23, 24, H], [25, 26, K], [27, 28, A], [11, 12, S]]) {
    lm[iL] = p;
    lm[iR] = pt(p.x + 0.03, p.y, 0.5);
  }
  return { lm, w: lm.map(p => ({ ...p })) };
}

function squatUpperLm({ hipFlexDeg = 174, hipDrop = 0 } = {}) {
  const lm = Array.from({ length: 33 }, () => pt(0.5, 0.5, 0.1));
  const hy = 0.45 + hipDrop, H = pt(0.5, hy);
  const torsoRad = (8 + hipDrop * 40) * D2R;
  const S = pt(H.x - 0.42 * Math.sin(torsoRad), H.y - 0.42 * Math.cos(torsoRad));
  const uS = Math.atan2(S.y - H.y, S.x - H.x), kAng = uS + hipFlexDeg * D2R;
  const K = pt(H.x + 0.28 * Math.cos(kAng), H.y + 0.28 * Math.sin(kAng));
  lm[11] = S; lm[12] = pt(S.x + 0.02, S.y, 0.9);
  lm[23] = H; lm[24] = pt(H.x + 0.02, H.y, 0.9);
  lm[25] = K; lm[26] = pt(K.x + 0.02, K.y, 0.9);
  lm[27] = pt(K.x, K.y + 0.2, 0.08); lm[28] = pt(K.x + 0.02, K.y + 0.2, 0.08);
  return { lm, w: lm.map(p => ({ ...p })) };
}

function trapezoidAngle(top, bottom, cycleMs, relMs) {
  const ph = ((relMs % cycleMs) + cycleMs) % cycleMs / cycleMs;
  if (ph < 0.35) return top - (top - bottom) * (ph / 0.35);
  if (ph < 0.45) return bottom;
  if (ph < 0.80) return bottom + (top - bottom) * ((ph - 0.45) / 0.35);
  return top;
}

function armSquat(eng, makeFrame, stepMs) {
  let t = 0;
  while (t < 600 - 1e-6) {
    const f = makeFrame(174);
    eng.pushFrame(f.lm, f.w, t);
    t += stepMs;
  }
  return t;
}

test('squat depth: proper parallel-depth squats (90-100 deg knee) count 10/10 across 15-30 FPS', () => {
  for (const bottom of [90, 100]) {
    for (const fps of [30, 20, 15]) {
      const eng = new RepEngine('squat');
      const stepMs = 1000 / fps, cycleMs = 1000;
      const t0 = armSquat(eng, (a) => squatLm({ kneeDeg: a }), stepMs);
      for (let t = t0; t <= t0 + cycleMs * 10 + cycleMs * 0.15; t += stepMs) {
        const a = trapezoidAngle(174, bottom, cycleMs, t - t0);
        const f = squatLm({ kneeDeg: a, hipDrop: ((174 - a) / 80) * 0.28 });
        eng.pushFrame(f.lm, f.w, t);
      }
      assert.equal(eng.reps, 10, `bottom=${bottom} fps=${fps} reps=${eng.reps}`);
      assert.equal(eng.rejectedCycles, 0, `bottom=${bottom} fps=${fps} unexpected rejects`);
    }
  }
});

test('squat anti-cheat: half-squats above 105 deg knee (112-130 deg) are rejected with squat_deeper hint', () => {
  for (const bottom of [112, 115, 120, 130]) {
    for (const fps of [30, 20, 15]) {
      const eng = new RepEngine('squat');
      const stepMs = 1000 / fps, cycleMs = 1000;
      const t0 = armSquat(eng, (a) => squatLm({ kneeDeg: a }), stepMs);
      let sawDeeperHint = false;
      for (let t = t0; t <= t0 + cycleMs * 10 + cycleMs * 0.15; t += stepMs) {
        const a = trapezoidAngle(174, bottom, cycleMs, t - t0);
        const f = squatLm({ kneeDeg: a, hipDrop: ((174 - a) / 80) * 0.28 });
        const out = eng.pushFrame(f.lm, f.w, t);
        if (out.hintKey === 'squat_deeper') sawDeeperHint = true;
      }
      assert.equal(eng.reps, 0, `half-squat bottom=${bottom} fps=${fps} must count 0, got ${eng.reps}`);
      assert.equal(eng.rejectedCycles, 10, `half-squat bottom=${bottom} fps=${fps} rejectedCycles`);
      assert.equal(sawDeeperHint, true, 'user is told to squat deeper');
    }
  }
});

test('squat anti-cheat: mixed deep and half-squats credit only the deep ones', () => {
  const eng = new RepEngine('squat');
  const stepMs = 33.33, cycleMs = 1000;
  let t = 0;
  while (t < 600 - 1e-6) {
    const f = squatLm({ kneeDeg: 174 });
    eng.pushFrame(f.lm, f.w, t);
    t += stepMs;
  }
  const t0 = t;
  for (let cyc = 0; cyc < 10; cyc++) {
    const bottom = cyc % 2 === 0 ? 95 : 122;
    const start = t0 + cyc * cycleMs;
    for (let tt = start; tt < start + cycleMs - stepMs / 2; tt += stepMs) {
      const a = trapezoidAngle(174, bottom, cycleMs, tt - start);
      const f = squatLm({ kneeDeg: a, hipDrop: ((174 - a) / 80) * 0.28 });
      eng.pushFrame(f.lm, f.w, tt);
    }
    t = start + cycleMs;
  }
  for (let tt = t; tt < t + 600; tt += stepMs) {
    const f = squatLm({ kneeDeg: 174 });
    eng.pushFrame(f.lm, f.w, tt);
  }
  assert.equal(eng.reps, 5, `only 5 deep squats credited, got ${eng.reps}`);
  assert.equal(eng.rejectedCycles, 5, `5 half-squats rejected, got ${eng.rejectedCycles}`);
});

test('squat hip-only fallback (ankles out of frame): deep hip flexion counts, shallow hip dip rejected', () => {
  for (const [hipBottom, expected] of [[95, 8], [105, 8], [120, 0], [130, 0]]) {
    const eng = new RepEngine('squat');
    const stepMs = 33.33, cycleMs = 1000;
    let t = 0;
    while (t < 600 - 1e-6) {
      const f = squatUpperLm({ hipFlexDeg: 172 });
      eng.pushFrame(f.lm, f.w, t);
      t += stepMs;
    }
    const t0 = t;
    while (t - t0 < cycleMs * 8 + 100) {
      const a = trapezoidAngle(172, hipBottom, cycleMs, t - t0);
      const f = squatUpperLm({ hipFlexDeg: a, hipDrop: ((172 - a) / 80) * 0.24 });
      eng.pushFrame(f.lm, f.w, t);
      t += stepMs;
    }
    assert.equal(eng.reps, expected, `hip-only bottom=${hipBottom} reps=${eng.reps}`);
  }
});

test('squat real replay fixture still counts exact 3 deep squats', () => {
  const file = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'replay_squat.json');
  const rows = JSON.parse(fs.readFileSync(file, 'utf8'));
  const eng = new RepEngine('squat');
  for (const r of rows) {
    if (!r.lm || !r.w) continue;
    const lm = r.lm.map(([x, y, visibility]) => ({ x, y, visibility }));
    const w = r.w.map(([x, y, z]) => ({ x, y, z }));
    eng.pushFrame(lm, w, Math.round(r.t * 1000));
  }
  assert.equal(eng.reps, 3);
});
