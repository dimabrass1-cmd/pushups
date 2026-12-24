import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('Edge Functions share one common.ts module with a single secret cache TTL', () => {
  for (const dir of fs.readdirSync('supabase/functions', { withFileTypes: true })) {
    if (dir.isDirectory() && dir.name !== '_shared') {
      assert.equal(fs.existsSync(`supabase/functions/${dir.name}/common.ts`), false, `${dir.name}/common.ts must not be a duplicate`);
    }
  }
  const shared = fs.readFileSync('supabase/functions/_shared/common.ts', 'utf8');
  assert.match(shared, /60 \* 1000/);
  assert.doesNotMatch(shared, /30 \* 60 \* 1000/);
});

test('generated HTML and icon artifacts do not duplicate the single-file bundle', () => {
  assert.equal(fs.existsSync('icon.png'), false);
  assert.equal(fs.existsSync('icon-B9opCGMs.png'), false);
  assert.ok(fs.statSync('index.html').size < 10_000);
  assert.ok(fs.statSync('index1-arena.html').size > 100_000);
  const html = fs.readFileSync('index1-arena.html', 'utf8');
  assert.match(html, /<link rel="icon" type="image\/png" href="\.\/img\/icon\.png"/);
  assert.ok(fs.existsSync('img/icon.png'));
});

test('bot messages and webhook contain no base64-obfuscated translations', () => {
  const bot = fs.readFileSync('supabase/functions/pb-bot/webhook.ts', 'utf8');
  assert.doesNotMatch(bot, /\batob\s*\(|\bb64\s*\(/);
});

test('build script runs full quality gate and cleans icons in a single pass', () => {
  const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
  assert.match(pkg.scripts.build, /npm run lint/);
  assert.match(pkg.scripts.build, /npm run typecheck/);
  assert.match(pkg.scripts.build, /npm test/);
  const b = fs.readFileSync('scripts/build-copy.mjs', 'utf8');
  const iconLoops = b.match(/icon-.*\.png/g) || [];
  assert.ok(iconLoops.length <= 1, 'duplicate icon cleanup loops');
  assert.ok(fs.existsSync('models/pose_landmarker_full.task'), 'root models copied for Pages');
});
