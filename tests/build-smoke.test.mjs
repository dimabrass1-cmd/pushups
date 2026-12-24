import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { smokeBuild } from '../scripts/smoke-build.mjs';

const WASM_FILES = [
  'vision_wasm_internal.js',
  'vision_wasm_internal.wasm',
  'vision_wasm_nosimd_internal.js',
  'vision_wasm_nosimd_internal.wasm',
];

function writeFixture(root) {
  for (const sub of ['dist/img', 'dist/models', 'dist/wasm', 'img', 'models', 'public/wasm', 'wasm']) {
    fs.mkdirSync(path.join(root, sub), { recursive: true });
  }

  const marker = '<div id="root"></div><link rel="icon" type="image/png" href="./img/icon.png"><script>console.log("./wasm","./models/pose_landmarker_full.task")</script>';
  const html = marker + ' '.repeat(120_000 - marker.length);
  fs.writeFileSync(path.join(root, 'dist/app.html'), html);
  fs.writeFileSync(path.join(root, 'index1-arena.html'), html);
  fs.writeFileSync(path.join(root, 'index.html'), '<meta http-equiv="refresh" content="0;url=./index1-arena.html">');

  for (const icon of ['img/icon.png', 'dist/img/icon.png']) {
    fs.writeFileSync(path.join(root, icon), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  }
  const model = Buffer.alloc(9_398_198);
  fs.writeFileSync(path.join(root, 'models/pose_landmarker_full.task'), model);
  fs.writeFileSync(path.join(root, 'dist/models/pose_landmarker_full.task'), model);

  for (const name of WASM_FILES) {
    const size = name.endsWith('.wasm') ? 1_000_100 : 2048;
    const content = Buffer.alloc(size, 7);
    for (const dir of ['public/wasm', 'wasm', 'dist/wasm']) {
      fs.writeFileSync(path.join(root, dir, name), content);
    }
  }
}

test('smokeBuild passes valid fixture and fails on corrupted artifacts', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pb-smoke-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  writeFixture(tmp);
  assert.equal(smokeBuild(tmp), true);

  const pagePath = path.join(tmp, 'index1-arena.html');
  const original = fs.readFileSync(pagePath);
  fs.writeFileSync(pagePath, original.subarray(0, original.length - 1).toString() + 'X');
  assert.throws(() => smokeBuild(tmp), /differs from dist\/app\.html/);
  fs.writeFileSync(pagePath, original);

  const wasmFile = path.join(tmp, 'wasm/vision_wasm_internal.wasm');
  fs.rmSync(wasmFile);
  assert.throws(() => smokeBuild(tmp), /missing file/);
  fs.writeFileSync(wasmFile, Buffer.alloc(500));
  assert.throws(() => smokeBuild(tmp), /too small|differs/);
});
