import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const MODEL_SIZE_BYTES = 9_398_198;
const WASM_FILES = [
  'vision_wasm_internal.js',
  'vision_wasm_internal.wasm',
  'vision_wasm_nosimd_internal.js',
  'vision_wasm_nosimd_internal.wasm',
];

function assert(condition, message) {
  if (!condition) throw new Error(`smoke-build failed: ${message}`);
}

function readRequired(filePath) {
  assert(fs.existsSync(filePath), `missing file ${filePath}`);
  return fs.readFileSync(filePath);
}

function checkNonEmptyFile(filePath) {
  const content = readRequired(filePath);
  assert(content.byteLength > 0, `empty file ${filePath}`);
}

export function smokeBuild(rootDir = process.cwd()) {
  const budgetKb = Number(process.env.PB_MAX_BUNDLE_KB) > 0 ? Number(process.env.PB_MAX_BUNDLE_KB) : 1200;

  const distHtmlPath = path.join(rootDir, 'dist', 'app.html');
  const pageHtmlPath = path.join(rootDir, 'index1-arena.html');
  const distHtml = readRequired(distHtmlPath);
  const pageHtml = readRequired(pageHtmlPath);
  assert(pageHtml.byteLength > 100_000, `index1-arena.html too small (${pageHtml.byteLength} bytes)`);
  assert(pageHtml.byteLength <= budgetKb * 1024, `index1-arena.html size ${pageHtml.byteLength} exceeds budget ${budgetKb} KB`);
  assert(Buffer.compare(pageHtml, distHtml) === 0, 'index1-arena.html differs from dist/app.html');

  const html = pageHtml.toString('utf8');
  assert(html.includes('<div id="root">'), 'index1-arena.html missing <div id="root">');
  assert(html.includes('<script'), 'index1-arena.html missing <script');
  assert(html.includes('<link rel="icon" type="image/png" href="./img/icon.png"'), 'index1-arena.html missing local icon link');
  assert(html.includes('./wasm'), 'index1-arena.html missing ./wasm reference');
  assert(html.includes('./models/pose_landmarker_full.task'), 'index1-arena.html missing local model reference');

  const indexHtmlPath = path.join(rootDir, 'index.html');
  const indexHtml = readRequired(indexHtmlPath).toString('utf8');
  assert(Buffer.byteLength(indexHtml) < 10_000, 'index.html must be lightweight (< 10000 bytes)');
  assert(indexHtml.includes('./index1-arena.html'), 'index.html must reference ./index1-arena.html');

  checkNonEmptyFile(path.join(rootDir, 'img', 'icon.png'));
  checkNonEmptyFile(path.join(rootDir, 'dist', 'img', 'icon.png'));

  const modelPath = path.join(rootDir, 'models', 'pose_landmarker_full.task');
  const modelBuf = readRequired(modelPath);
  assert(modelBuf.byteLength === MODEL_SIZE_BYTES, `unexpected model size ${modelBuf.byteLength}`);
  const distModelBuf = readRequired(path.join(rootDir, 'dist', 'models', 'pose_landmarker_full.task'));
  assert(distModelBuf.byteLength === MODEL_SIZE_BYTES, `unexpected dist model size ${distModelBuf.byteLength}`);

  for (const fileName of WASM_FILES) {
    const publicBuf = readRequired(path.join(rootDir, 'public', 'wasm', fileName));
    assert(publicBuf.byteLength > 0, `empty public/wasm/${fileName}`);
    const rootBuf = readRequired(path.join(rootDir, 'wasm', fileName));
    const distBuf = readRequired(path.join(rootDir, 'dist', 'wasm', fileName));
    const minSize = fileName.endsWith('.wasm') ? 1_000_000 : 0;
    assert(rootBuf.byteLength > minSize, `wasm/${fileName} too small (${rootBuf.byteLength})`);
    assert(Buffer.compare(rootBuf, publicBuf) === 0, `wasm/${fileName} differs from public/wasm/${fileName}`);
    assert(Buffer.compare(rootBuf, distBuf) === 0, `wasm/${fileName} differs from dist/wasm/${fileName}`);
  }

  return true;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    smokeBuild(process.cwd());
    console.log('smoke-build OK');
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
}
