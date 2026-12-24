import test from 'node:test';
import assert from 'node:assert/strict';
import { computeVideoFitRect } from '../src/pose/drawPose.ts';

test('computeVideoFitRect contain matches legacy letterbox math', () => {
  const r = computeVideoFitRect(400, 600, 960, 1280, 'contain');
  assert.equal(r.scale, 400 / 960);
  assert.ok(Math.abs(r.width - 400) < 1e-9);
  assert.ok(Math.abs(r.height - (400 * 1280 / 960)) < 1e-9);
  assert.equal(r.ox, 0);
  assert.ok(r.oy > 0);
});

test('computeVideoFitRect cover fills portrait screen and centers crop identically to object-fit:cover', () => {
  const cw = 390, ch = 844, vw = 960, vh = 1280;
  const r = computeVideoFitRect(cw, ch, vw, vh, 'cover');
  assert.ok(r.width >= cw - 1e-9 && r.height >= ch - 1e-9, 'covers whole canvas');
  assert.ok(Math.abs(r.scale - ch / vh) < 1e-12);
  assert.equal(r.ox, (cw - vw * r.scale) / 2);
  assert.equal(r.oy, 0);
  const centerX = r.ox + 0.5 * vw * r.scale;
  const centerY = r.oy + 0.5 * vh * r.scale;
  assert.ok(Math.abs(centerX - cw / 2) < 1e-9 && Math.abs(centerY - ch / 2) < 1e-9, 'center point stays centered');
  const coverBox = computeVideoFitRect(390, 844, 960, 1280, 'cover');
  const cssScale = Math.max(cw / vw, ch / vh);
  assert.equal(coverBox.scale, cssScale);
});
