import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const EDGE_SLUGS = ['pb-api', 'pb-bot', 'pb-cron'];

export async function buildEdgeBundle(slug) {
  if (!EDGE_SLUGS.includes(slug)) throw new Error(`unsupported edge slug: ${slug}`);
  const out = await esbuild.build({
    absWorkingDir: ROOT,
    entryPoints: [`supabase/functions/${slug}/index.ts`],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'neutral',
    target: 'es2022',
    charset: 'ascii',
    external: ['https://*'],
    logLevel: 'silent',
  });
  const text = Buffer.from(out.outputFiles[0].contents).toString('utf8');
  return {
    slug,
    bytes: Buffer.byteLength(text),
    sha256: crypto.createHash('sha256').update(text, 'utf8').digest('hex'),
    text,
  };
}

export function extractRemoteBundleSha256(remoteJsonText) {
  const data = JSON.parse(remoteJsonText);
  const files = Array.isArray(data.files) ? data.files : [];
  const entry = files.find((f) => f && f.name === 'index.ts') || (files.length === 1 ? files[0] : null);
  if (!entry || typeof entry.content !== 'string') {
    throw new Error('remote get_edge_function JSON has no single index.ts file content');
  }
  return {
    sha256: crypto.createHash('sha256').update(entry.content, 'utf8').digest('hex'),
    bytes: Buffer.byteLength(entry.content),
    content: entry.content,
  };
}

async function main() {
  const args = process.argv.slice(2);
  const outIdx = args.indexOf('--out');
  const outDir = outIdx >= 0 ? path.resolve(args[outIdx + 1]) : null;
  if (outDir) fs.mkdirSync(outDir, { recursive: true });

  const verifyIdx = args.indexOf('--verify');
  if (verifyIdx >= 0) {
    const slug = args[verifyIdx + 1];
    const jsonFile = args[verifyIdx + 2];
    const local = await buildEdgeBundle(slug);
    const remote = extractRemoteBundleSha256(fs.readFileSync(jsonFile, 'utf8'));
    const match = remote.sha256 === local.sha256 && remote.bytes === local.bytes;
    console.log(JSON.stringify({ slug, match, localSha256: local.sha256, localBytes: local.bytes, remoteSha256: remote.sha256, remoteBytes: remote.bytes }, null, 2));
    if (!match) process.exit(1);
    return;
  }

  for (const slug of EDGE_SLUGS) {
    const b = await buildEdgeBundle(slug);
    const outFile = outDir ? path.join(outDir, `${slug}.bundle.js`) : null;
    if (outFile) fs.writeFileSync(outFile, b.text, 'utf8');
    console.log(JSON.stringify({ slug: b.slug, bytes: b.bytes, sha256: b.sha256, ...(outFile ? { outFile } : {}) }));
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
