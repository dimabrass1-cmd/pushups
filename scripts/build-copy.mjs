import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

execSync('npx vite build', { stdio: 'inherit' });

const root = process.cwd();
const dist = path.join(root, 'dist');
const builtHtml = fs.readFileSync(path.join(dist, 'app.html'), 'utf8');

fs.rmSync(path.join(root, 'assets'), { recursive: true, force: true });
if (fs.existsSync(path.join(dist, 'img'))) {
  fs.cpSync(path.join(dist, 'img'), path.join(root, 'img'), { recursive: true });
}
for (const f of fs.readdirSync(dist)) {
  if (f.endsWith('.png') && fs.statSync(path.join(dist, f)).isFile()) {
    fs.copyFileSync(path.join(dist, f), path.join(root, f));
  }
}

fs.writeFileSync(path.join(root, 'index1-arena.html'), builtHtml, 'utf8');
fs.writeFileSync(path.join(root, 'index.html'), builtHtml, 'utf8');
console.log('Single-file build written to index1-arena.html and index.html (KB):', Math.round(builtHtml.length / 1024));
