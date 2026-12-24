import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { smokeBuild } from './smoke-build.mjs';

const root = process.cwd();
const dist = path.join(root, 'dist');
const MAX_BUNDLE_KB = Number(process.env.PB_MAX_BUNDLE_KB) > 0 ? Number(process.env.PB_MAX_BUNDLE_KB) : 1200;

const viteBin = path.join(root, 'node_modules', 'vite', 'bin', 'vite.js');
execFileSync(process.execPath, [viteBin, 'build'], { stdio: 'inherit' });

const builtHtml = fs.readFileSync(path.join(dist, 'app.html'), 'utf8');
const builtKb = Buffer.byteLength(builtHtml) / 1024;
if (builtKb > MAX_BUNDLE_KB) {
  console.error(`Bundle size ${builtKb.toFixed(1)} KB exceeds budget of ${MAX_BUNDLE_KB} KB.`);
  process.exit(1);
}

for (const dirName of ['assets', 'img', 'models', 'wasm']) {
  fs.rmSync(path.join(root, dirName), { recursive: true, force: true });
  const builtDir = path.join(dist, dirName);
  if (fs.existsSync(builtDir)) {
    fs.cpSync(builtDir, path.join(root, dirName), { recursive: true });
  }
}
fs.rmSync(path.join(root, 'icon.png'), { force: true });
for (const f of fs.readdirSync(root)) {
  if (/^icon-.*\.png$/.test(f)) fs.rmSync(path.join(root, f), { force: true });
}

const legacyEntry = `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta http-equiv="refresh" content="0;url=./index1-arena.html" />
  <link rel="canonical" href="./index1-arena.html" />
  <title>Pushup Battle</title>
  <script>
    location.replace('./index1-arena.html' + location.search + location.hash);
  </script>
</head>
<body>
  <p><a href="./index1-arena.html">Open Pushup Battle</a></p>
</body>
</html>
`;

fs.writeFileSync(path.join(root, 'index1-arena.html'), builtHtml, 'utf8');
fs.writeFileSync(path.join(root, 'index.html'), legacyEntry, 'utf8');
console.log('Built index1-arena.html (KB):', Math.round(Buffer.byteLength(builtHtml) / 1024), '+ lightweight index.html entry, img/, models/ and wasm/');
smokeBuild(root);
