import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RepEngine } from '../src/pose/engine.mjs';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');

function runFile(file, ex, viewMode) {
  const rows = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
  const eng = new RepEngine(ex);
  if (viewMode) eng.setViewMode(viewMode);
  const times = [];
  for (const r of rows) {
    if (!r.lm || !r.w) continue;
    const lm = r.lm.map(([x, y, visibility]) => ({ x, y, visibility }));
    const w = r.w.map(([x, y, z]) => ({ x, y, z }));
    const out = eng.pushFrame(lm, w, Math.round(r.t * 1000), 820 / 618);
    if (out.repEvent) times.push(r.t);
  }
  return { reps: eng.reps, bestSet: eng.bestSet, times };
}

// Real MediaPipe VIDEO-mode landmarks captured from Dmitry's live Telegram Mini App test recording.
test('replay real test video: pushups count the 2 performed reps in auto/side/front views with no knee-rest false positives', () => {
  for (const view of ['auto', 'side', 'front']) {
    const r = runFile('replay_push.json', 'push', view);
    assert.equal(r.reps, 2, `push view=${view} expected 2, got ${r.reps} at ${r.times}`);
  }
});

test('replay real test video: squats count all 3 deep squats despite previous misses', () => {
  const r = runFile('replay_squat.json', 'squat');
  assert.equal(r.reps, 3, `squat expected 3, got ${r.reps} at ${r.times}`);
});

test('replay real test video: counts the 2 real crunches, rejects sitting-up transition and tiny twitch', () => {
  // Manual angle trace: real crunch peaks at ~52.4s and ~54.3s; 10.8 deg twitch at 49.1s is too weak,
  // and the rise to 82 deg at 56.8s followed by lying back down at 58.4s is sitting up, not a crunch.
  const r = runFile('replay_situp.json', 'situp');
  assert.equal(r.reps, 2, `situp expected 2 real crunches, got ${r.reps} at ${r.times}`);
});
