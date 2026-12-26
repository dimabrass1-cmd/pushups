import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import * as esbuild from 'esbuild';

import { sanitizeRelayMessage, sanitizeRelayOutbox } from '../supabase/functions/pb-api/validation.mjs';

const BOT_TOKEN = '123456:profile-league-test-bot-token';
const SUPABASE_HOST = 'jgvzqstclivxjbwjuftp.supabase.co';

let serveHandler;
const rpcCalls = [];
const rpcResults = {};
const profileUids = new Map();
const uidCohorts = new Map();
let leagueRows = [];
let profilesRows = [];
let leagueResults = [];
let leagueTableQueries = 0;

const storageCalls = { createBucket: [], upload: [], getPublicUrl: [], list: [], remove: [] };
const uploadedPaths = [];
let storageUploadError = null;
let storagePublicUrlOverride = null;
let storageListOverride = null;
let storageRemoveError = null;

function currentMondayStr() {
  const nowD = new Date();
  const utcDay = nowD.getUTCDay() || 7;
  const monday = new Date(Date.UTC(nowD.getUTCFullYear(), nowD.getUTCMonth(), nowD.getUTCDate() - (utcDay - 1)));
  return monday.toISOString().slice(0, 10);
}

function makeChain(getRows, table) {
  const filters = [];
  const orders = [];
  let limitN = null;
  let inFilter = null;

  function exec() {
    let rows = getRows().map((r) => ({ ...r }));
    for (const [col, val] of filters) rows = rows.filter((r) => r[col] === val);
    if (inFilter) rows = rows.filter((r) => inFilter.values.includes(r[inFilter.col]));
    for (let i = orders.length - 1; i >= 0; i--) {
      const { col, ascending } = orders[i];
      rows.sort((a, b) => {
        const av = a[col];
        const bv = b[col];
        if (av === bv) return 0;
        if (av === null || av === undefined) return 1;
        if (bv === null || bv === undefined) return -1;
        return (av < bv ? -1 : av > bv ? 1 : 0) * (ascending ? 1 : -1);
      });
    }
    if (limitN !== null) rows = rows.slice(0, limitN);
    return { data: rows, error: null };
  }

  const chain = {
    select() { if (table === 'league_members') leagueTableQueries++; return chain; },
    insert() { return Promise.resolve({ data: null, error: null }); },
    update() { return chain; },
    eq(col, val) { filters.push([col, val]); return chain; },
    is() { return chain; },
    in(col, values) { inFilter = { col, values }; return Promise.resolve(exec()); },
    or() { return chain; },
    gte() { return chain; },
    lte() { return chain; },
    limit(n) { limitN = n; return Promise.resolve(exec()); },
    order(col, opts) { orders.push({ col, ascending: opts?.ascending !== false }); return chain; },
    maybeSingle() { const res = exec(); return Promise.resolve({ data: res.data[0] ?? null, error: null }); },
    then(resolve, reject) { return Promise.resolve(exec()).then(resolve, reject); },
  };
  return chain;
}

before(async () => {
  const supabaseStub = `
    export function createClient() { return globalThis.__PB_TEST_MOCK_DB; }
  `;
  const out = await esbuild.build({
    entryPoints: ['supabase/functions/pb-api/index.ts'],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'neutral',
    target: 'node22',
    plugins: [{
      name: 'supabase-client-stub',
      setup(build) {
        build.onResolve({ filter: /^https:\/\/esm\.sh\// }, (args) => ({ path: args.path, namespace: 'stub' }));
        build.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: supabaseStub, loader: 'js' }));
      },
    }],
    logLevel: 'silent',
  });

  globalThis.__PB_TEST_MOCK_DB = {
    rpc: async (fn, args) => {
      rpcCalls.push({ fn, args });
      if (fn === 'pb_ensure_profile') {
        const key = String(args.p_tg_id);
        if (!profileUids.has(key)) profileUids.set(key, crypto.randomUUID());
        return { data: profileUids.get(key), error: null };
      }
      if (fn === 'pb_ensure_league') {
        return { data: uidCohorts.get(args.p_uid) || 'c0', error: null };
      }
      const entry = rpcResults[fn];
      const r = typeof entry === 'function' ? entry(args) : entry;
      if (fn === 'pb_set_nickname' && r === undefined) {
        return { data: { ok: true, nickname: args.p_nickname }, error: null };
      }
      if (fn === 'pb_set_custom_avatar' && r === undefined) {
        return { data: { ok: true, customAvatarUrl: args.p_url }, error: null };
      }
      return r ?? { data: { ok: true }, error: null };
    },
    from: (table) => {
      if (table === 'app_secrets') {
        return makeChain(() => [
          { key: 'bot_token', value: BOT_TOKEN },
          { key: 'dev_login_key', value: 'test-dev-key' },
        ], table);
      }
      if (table === 'league_members') return makeChain(() => leagueRows, table);
      if (table === 'profiles') return makeChain(() => profilesRows, table);
      if (table === 'league_results') return makeChain(() => leagueResults, table);
      return makeChain(() => [], table);
    },
    storage: {
      createBucket: async (name, opts) => {
        storageCalls.createBucket.push({ name, opts });
        return { data: { name }, error: null };
      },
      from: (bucket) => ({
        upload: async (path, blob, opts) => {
          storageCalls.upload.push({ bucket, path, size: blob.size, type: blob.type, opts });
          if (storageUploadError) return { data: null, error: storageUploadError };
          uploadedPaths.push(path);
          return { data: { path }, error: null };
        },
        getPublicUrl: (path) => {
          storageCalls.getPublicUrl.push({ bucket, path });
          const publicUrl = storagePublicUrlOverride ||
            `https://${SUPABASE_HOST}/storage/v1/object/public/avatars/${path}`;
          return { data: { publicUrl } };
        },
        list: async (prefix, opts) => {
          storageCalls.list.push({ bucket, prefix, opts });
          if (storageListOverride) return { data: storageListOverride, error: null };
          const names = uploadedPaths
            .filter((p) => p.startsWith(prefix + '/'))
            .map((p) => ({ name: p.slice(prefix.length + 1) }))
            .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
          return { data: names, error: null };
        },
        remove: async (paths) => {
          storageCalls.remove.push({ bucket, paths });
          if (storageRemoveError) throw storageRemoveError;
          for (const p of paths) {
            const idx = uploadedPaths.indexOf(p);
            if (idx >= 0) uploadedPaths.splice(idx, 1);
          }
          return { data: [], error: null };
        },
      }),
    },
  };

  globalThis.Deno = {
    env: {
      get: (k) => (k === 'SUPABASE_URL' ? `https://${SUPABASE_HOST}` : 'test-service-role-key'),
    },
    serve: (fn) => { serveHandler = fn; },
  };
  const code = Buffer.from(out.outputFiles[0].contents).toString('base64');
  await import(`data:text/javascript;base64,${code}`);
});

function initDataFor(tgId, lang = 'en') {
  const params = new URLSearchParams();
  params.set('auth_date', String(Math.floor(Date.now() / 1000)));
  params.set('user', JSON.stringify({ id: tgId, first_name: 'Test', language_code: lang }));
  const pairs = [...params.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const dcs = pairs.map(([k, v]) => `${k}=${v}`).join('\n');
  const secretKey = crypto.createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
  const hash = crypto.createHmac('sha256', secretKey).update(dcs).digest('hex');
  params.set('hash', hash);
  return params.toString();
}

let nextTgId = 810000000;
function reqFor(tgId, action, body = {}, withAuth = true) {
  const headers = { 'Content-Type': 'application/json' };
  if (withAuth) headers['x-telegram-init-data'] = initDataFor(tgId);
  return new Request('https://example.test/functions/v1/pb-api', {
    method: 'POST',
    headers,
    body: JSON.stringify({ action, ...body }),
  });
}

async function callAction(tgId, action, body = {}) {
  const res = await serveHandler(reqFor(tgId, action, body));
  return { status: res.status, json: await res.json() };
}

function jpegBytes(size = 128) {
  const b = new Uint8Array(size);
  for (let i = 0; i < size; i++) b[i] = (i * 7) & 0xFF;
  b[0] = 0xFF; b[1] = 0xD8; b[2] = 0xFF;
  return b;
}

function pngBytes(size = 128) {
  const b = new Uint8Array(size).fill(0x33);
  b[0] = 0x89; b[1] = 0x50; b[2] = 0x4E; b[3] = 0x47;
  return b;
}

function webpBytes(size = 128) {
  const b = new Uint8Array(size).fill(0x44);
  b[0] = 0x52; b[1] = 0x49; b[2] = 0x46; b[3] = 0x46;
  b[8] = 0x57; b[9] = 0x45; b[10] = 0x42; b[11] = 0x50;
  return b;
}

function dataUrl(mime, bytes) {
  return `data:image/${mime};base64,${Buffer.from(bytes).toString('base64')}`;
}

test('set_nickname and upload_avatar require authentication (401)', async () => {
  const nickRes = await serveHandler(reqFor(0, 'set_nickname', { nickname: 'Bob' }, false));
  assert.equal(nickRes.status, 401);
  assert.equal((await nickRes.json()).ok, false);

  const avRes = await serveHandler(reqFor(0, 'upload_avatar', { dataUrl: dataUrl('jpeg', jpegBytes()) }, false));
  assert.equal(avRes.status, 401);
  assert.equal((await avRes.json()).ok, false);
});

test('set_nickname trims/collapses spaces, validates input before rate limit, maps SQL error, and limits at 15/10min', async (t) => {
  const tgId = nextTgId++;
  const okRes = await callAction(tgId, 'set_nickname', { nickname: '  Мой   Огурец  ' });
  assert.equal(okRes.status, 200);
  assert.deepEqual(okRes.json, { ok: true, nickname: 'Мой Огурец' });
  const uid = profileUids.get(String(tgId));
  assert.ok(uid);
  const firstCall = rpcCalls.filter((c) => c.fn === 'pb_set_nickname' && c.args.p_user === uid).at(-1);
  assert.deepEqual(firstCall.args, { p_user: uid, p_nickname: 'Мой Огурец' });

  const invalidNicknames = [
    '', '   ', 123, null, undefined,
    'a'.repeat(25), '😀'.repeat(25),
    'bad<name', 'bad>name', '<>',
    'bad\u0000name', 'bad\u0007name', 'bad\u007Fname', 'bad\u009Fname',
    'ab\u200Bc', 'ab\u202E', 'ab\u200Ec', 'ab\u2060c', 'ab\u200Fc', 'ab\u202Bc', 'ab\u206Fc',
  ];
  const beforeBad = rpcCalls.filter((c) => c.fn === 'pb_set_nickname' && c.args.p_user === uid).length;
  for (const nickname of invalidNicknames) {
    const r = await callAction(tgId, 'set_nickname', { nickname });
    assert.equal(r.status, 400, `nickname=${JSON.stringify(nickname)}`);
    assert.deepEqual(r.json, { ok: false, error: 'bad nickname' });
  }
  assert.equal(rpcCalls.filter((c) => c.fn === 'pb_set_nickname' && c.args.p_user === uid).length, beforeBad,
    'invalid nicknames must not reach pb_set_nickname RPC');

  const boundary = await callAction(tgId, 'set_nickname', { nickname: '😀'.repeat(24) });
  assert.equal(boundary.status, 200);

  const tgSqlErr = nextTgId++;
  rpcResults.pb_set_nickname = { data: null, error: { message: 'new row for relation "profiles" violates check constraint: bad nickname' } };
  const errRes = await callAction(tgSqlErr, 'set_nickname', { nickname: 'Valid Name' });
  assert.equal(errRes.status, 200);
  assert.deepEqual(errRes.json, { ok: false, error: 'bad nickname' });
  delete rpcResults.pb_set_nickname;

  const tgLimit = nextTgId++;
  for (let i = 0; i < 3; i++) {
    const r = await callAction(tgLimit, 'set_nickname', { nickname: '' });
    assert.equal(r.status, 400);
  }
  for (let i = 0; i < 15; i++) {
    const r = await callAction(tgLimit, 'set_nickname', { nickname: `Player ${i}` });
    assert.equal(r.status, 200, `valid call #${i + 1} should pass even after invalid calls`);
    assert.equal(r.json.ok, true);
  }
  const r16 = await callAction(tgLimit, 'set_nickname', { nickname: 'Player 16' });
  assert.equal(r16.status, 429);
  assert.deepEqual(r16.json, { ok: false, error: 'rate_limited' });
  const uidLimit = profileUids.get(String(tgLimit));
  assert.equal(rpcCalls.filter((c) => c.fn === 'pb_set_nickname' && c.args.p_user === uidLimit).length, 15);
});

test('upload_avatar uploads JPEG/PNG/WebP by magic bytes, handles spoofed mime, cleanup, and storage/RPC failures', async () => {
  const tgId = nextTgId++;
  const jpegB64 = dataUrl('jpeg', jpegBytes(256));
  const r1 = await callAction(tgId, 'upload_avatar', { dataUrl: jpegB64 });
  assert.equal(r1.status, 200);
  assert.equal(r1.json.ok, true);
  const uid = profileUids.get(String(tgId));

  assert.equal(storageCalls.createBucket.length, 1);
  assert.equal(storageCalls.createBucket[0].name, 'avatars');
  assert.deepEqual(storageCalls.createBucket[0].opts, {
    public: true, fileSizeLimit: 524288, allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp'],
  });

  const up1 = storageCalls.upload.at(-1);
  assert.ok(up1.path.startsWith(`${uid}/`), `path ${up1.path} starts with uid`);
  assert.match(up1.path, new RegExp(`^${uid}/\\d+-[0-9a-f]{8}\\.jpg$`));
  assert.equal(up1.type, 'image/jpeg');
  assert.equal(up1.opts.contentType, 'image/jpeg');
  assert.equal(up1.opts.upsert, false);
  assert.equal(up1.size, 256);

  const pubUrl1 = `https://${SUPABASE_HOST}/storage/v1/object/public/avatars/${up1.path}`;
  const rpcAvatar1 = rpcCalls.filter((c) => c.fn === 'pb_set_custom_avatar' && c.args.p_user === uid).at(-1);
  assert.deepEqual(rpcAvatar1.args, { p_user: uid, p_url: pubUrl1 });

  const rSpoof = await callAction(tgId, 'upload_avatar', { dataUrl: dataUrl('png', jpegBytes(128)) });
  assert.equal(rSpoof.status, 200);
  assert.equal(rSpoof.json.ok, true);
  assert.match(storageCalls.upload.at(-1).path, /\.jpg$/);
  assert.equal(storageCalls.upload.at(-1).opts.contentType, 'image/jpeg');
  assert.equal(storageCalls.createBucket.length, 1, 'bucket created once per isolate');

  const rPng = await callAction(tgId, 'upload_avatar', { dataUrl: dataUrl('webp', pngBytes(128)) });
  assert.equal(rPng.status, 200);
  assert.match(storageCalls.upload.at(-1).path, /\.png$/);

  const rWebp = await callAction(tgId, 'upload_avatar', { dataUrl: dataUrl('jpeg', webpBytes(128)) });
  assert.equal(rWebp.status, 200);
  assert.match(storageCalls.upload.at(-1).path, /\.webp$/);

  const rListCleanup = await callAction(tgId, 'upload_avatar', { dataUrl: jpegB64 });
  assert.equal(rListCleanup.json.ok, true);
  const uidRemoved = storageCalls.remove.at(-1);
  assert.ok(uidRemoved.paths.every((p) => p.startsWith(`${uid}/`)));

  storageListOverride = [
    { name: '100-a.jpg' }, { name: '200-b.jpg' }, { name: '300-c.jpg' },
    { name: '400-d.jpg' }, { name: '500-e.jpg' },
  ];
  storageCalls.remove.length = 0;
  const rKeep3 = await callAction(tgId, 'upload_avatar', { dataUrl: jpegB64 });
  assert.equal(rKeep3.json.ok, true);
  assert.deepEqual(storageCalls.remove.at(-1).paths, [`${uid}/100-a.jpg`, `${uid}/200-b.jpg`]);

  storageRemoveError = new Error('cleanup storage down');
  const rCleanupFails = await callAction(tgId, 'upload_avatar', { dataUrl: jpegB64 });
  assert.equal(rCleanupFails.json.ok, true, 'cleanup failure must not fail upload');
  storageRemoveError = null;
  storageListOverride = null;

  const rpcBeforeErr = rpcCalls.filter((c) => c.fn === 'pb_set_custom_avatar' && c.args.p_user === uid).length;
  storageUploadError = { message: 'boom' };
  const rUpFail = await callAction(tgId, 'upload_avatar', { dataUrl: jpegB64 });
  assert.deepEqual(rUpFail.json, { ok: false, error: 'avatar_upload_failed' });
  storageUploadError = null;
  assert.equal(rpcCalls.filter((c) => c.fn === 'pb_set_custom_avatar' && c.args.p_user === uid).length, rpcBeforeErr);

  storagePublicUrlOverride = 'https://evil.example.com/storage/v1/object/public/avatars/x.jpg';
  const rBadUrl = await callAction(tgId, 'upload_avatar', { dataUrl: jpegB64 });
  assert.deepEqual(rBadUrl.json, { ok: false, error: 'avatar_upload_failed' });
  storagePublicUrlOverride = `http://${SUPABASE_HOST}/storage/v1/object/public/avatars/${uid}/a.jpg`;
  const rHttpUrl = await callAction(tgId, 'upload_avatar', { dataUrl: jpegB64 });
  assert.deepEqual(rHttpUrl.json, { ok: false, error: 'avatar_upload_failed' });
  storagePublicUrlOverride = null;
  assert.equal(rpcCalls.filter((c) => c.fn === 'pb_set_custom_avatar' && c.args.p_user === uid).length, rpcBeforeErr);
});

test('upload_avatar rejects bad dataUrl, non-image magic bytes, and oversize decoded bytes with 400', async () => {
  const gif = new Uint8Array(128);
  Buffer.from('GIF89a').forEach((v, i) => { gif[i] = v; });
  const textBytes = new TextEncoder().encode('this is definitely not an image at all, just plain text bytes....');
  const bigBytes = new Uint8Array(524289);
  bigBytes[0] = 0xFF; bigBytes[1] = 0xD8; bigBytes[2] = 0xFF;

  const badPayloads = [
    { dataUrl: 'not a data url' },
    { dataUrl: 'data:image/gif;base64,' + Buffer.from(gif).toString('base64') },
    { dataUrl: 'data:image/jpeg;base64,@@not-base64@@' },
    { dataUrl: dataUrl('jpeg', gif) },
    { dataUrl: dataUrl('png', textBytes) },
    { dataUrl: dataUrl('jpeg', jpegBytes(63)) },
    { dataUrl: dataUrl('jpeg', bigBytes) },
    { dataUrl: 'data:image/jpeg;base64,' + 'A'.repeat(750001) },
    { dataUrl: 12345 },
    {},
  ];
  for (const body of badPayloads) {
    const tg = nextTgId++;
    const r = await callAction(tg, 'upload_avatar', body);
    assert.equal(r.status, 400, JSON.stringify(body).slice(0, 60));
    assert.deepEqual(r.json, { ok: false, error: 'bad avatar image' });
    assert.equal(rpcCalls.filter((c) => c.fn === 'pb_set_custom_avatar' && c.args.p_url && c.args.p_user === profileUids.get(String(tg))).length, 0);
  }
});

test('upload_avatar enforces 15 uploads per 10 minutes per uid', async () => {
  const tgId = nextTgId++;
  const smallJpeg = dataUrl('jpeg', jpegBytes(64));
  for (let i = 0; i < 15; i++) {
    const r = await callAction(tgId, 'upload_avatar', { dataUrl: smallJpeg });
    assert.equal(r.status, 200, `upload #${i + 1}`);
    assert.equal(r.json.ok, true);
  }
  const r16 = await callAction(tgId, 'upload_avatar', { dataUrl: smallJpeg });
  assert.equal(r16.status, 429);
  assert.deepEqual(r16.json, { ok: false, error: 'rate_limited' });
});

test('get_league supports default own cohort and browsing other tiers/cohorts safely with avatar fields', async () => {
  const tgId = nextTgId++;
  await callAction(tgId, 'set_avatar', { avatarKey: 'spark' });
  const uid = profileUids.get(String(tgId));
  uidCohorts.set(uid, 'c0');
  const ws = currentMondayStr();
  const ts = '2026-12-01T00:00:00.000Z';

  const u2 = crypto.randomUUID();
  const u3 = crypto.randomUUID();
  const g3aUsers = Array.from({ length: 5 }, () => crypto.randomUUID());
  const g3bUsers = Array.from({ length: 3 }, () => crypto.randomUUID());
  const otherCohortUsers = Array.from({ length: 4 }, () => crypto.randomUUID());

  leagueRows = [
    { cohort_id: 'c0', user_id: uid, points: 50, tier: 0, updated_at: ts, week_start: ws },
    { cohort_id: 'c0', user_id: u2, points: 120, tier: 0, updated_at: ts, week_start: ws },
    { cohort_id: 'c0', user_id: u3, points: 80, tier: 0, updated_at: ts, week_start: ws },
    ...g3aUsers.map((id, i) => ({ cohort_id: 'g3a', user_id: id, points: 300 - i * 10, tier: 3, updated_at: ts, week_start: ws })),
    ...g3bUsers.map((id, i) => ({ cohort_id: 'g3b', user_id: id, points: 200 - i * 10, tier: 3, updated_at: ts, week_start: ws })),
    { cohort_id: 'c0-from-tier0', user_id: otherCohortUsers[0], points: 999, tier: 0, updated_at: ts, week_start: ws },
    { cohort_id: 'c0-from-tier0', user_id: otherCohortUsers[1], points: 998, tier: 0, updated_at: ts, week_start: ws },
    { cohort_id: 'old-week-g3', user_id: otherCohortUsers[2], points: 888, tier: 3, updated_at: ts, week_start: '2020-01-06' },
  ];
  profilesRows = [
    { id: uid, display_name: null, username: 'pickle', level: 2, avatar_key: 'spark', avatar_url: 'https://t.me/me.jpg', custom_avatar_url: null },
    { id: u2, display_name: 'Alice', username: 'alice', level: 5, avatar_key: 'flame', avatar_url: 'https://t.me/alice.jpg', custom_avatar_url: `https://${SUPABASE_HOST}/storage/v1/object/public/avatars/${u2}/1.jpg` },
    { id: u3, display_name: 'Bob', username: 'bob', level: 3, avatar_key: null, avatar_url: 'https://t.me/bob.jpg', custom_avatar_url: null },
    ...g3aUsers.map((id, i) => ({ id, display_name: `G3A ${i + 1}`, username: `g3a${i}`, level: 10, avatar_key: 'crown', avatar_url: null, custom_avatar_url: null })),
    ...g3bUsers.map((id, i) => ({ id, display_name: `G3B ${i + 1}`, username: `g3b${i}`, level: 8, avatar_key: null, avatar_url: null, custom_avatar_url: null })),
  ];
  leagueResults = [];

  const def = await callAction(tgId, 'get_league', {});
  assert.equal(def.status, 200);
  const j = def.json;
  assert.equal(j.ok, true);
  assert.equal(j.cohortId, 'c0');
  assert.equal(j.tier, 0);
  assert.equal(j.myCohortId, 'c0');
  assert.equal(j.myTier, 0);
  assert.equal(j.isMyCohort, true);
  assert.equal(j.isOwnTier, true);
  assert.equal(j.size, 3);
  assert.equal(j.promotionSlots, 7);
  assert.equal(j.demotionSlots, 0);
  assert.equal(typeof j.nextResetAt, 'string');
  assert.ok(Array.isArray(j.cohorts));
  assert.equal(j.cohorts[0].cohortId, 'c0');
  assert.equal(j.cohorts[0].isMine, true);
  assert.deepEqual(j.rows.map((r) => [r.userId, r.rank, r.points, r.isMe]), [
    [u2, 1, 120, false], [u3, 2, 80, false], [uid, 3, 50, true],
  ]);
  assert.equal(j.rows[0].avatarKey, 'flame');
  assert.equal(j.rows[0].avatarUrl, `https://${SUPABASE_HOST}/storage/v1/object/public/avatars/${u2}/1.jpg`, 'custom avatar URL preferred');
  assert.equal(j.rows[1].avatarKey, null);
  assert.equal(j.rows[1].avatarUrl, 'https://t.me/bob.jpg', 'falls back to Telegram avatar_url');
  assert.equal(j.rows[2].name, 'pickle');

  const t3 = await callAction(tgId, 'get_league', { tier: 3 });
  assert.equal(t3.status, 200);
  const j3 = t3.json;
  assert.equal(j3.tier, 3);
  assert.equal(j3.cohortId, 'g3a', 'own cohort from another tier cannot be selected for tier 3');
  assert.equal(j3.isMyCohort, false);
  assert.equal(j3.isOwnTier, false);
  assert.equal(j3.myCohortId, 'c0');
  assert.equal(j3.myTier, 0);
  assert.equal(j3.size, 5);
  assert.deepEqual(j3.rows.map((r) => r.userId), g3aUsers);
  assert.deepEqual(j3.rows.map((r) => r.rank), [1, 2, 3, 4, 5]);
  assert.deepEqual(j3.cohorts.map((c) => c.cohortId).sort(), ['g3a', 'g3b']);
  assert.ok(j3.cohorts.every((c) => c.isMine === false));

  const t3b = await callAction(tgId, 'get_league', { tier: 3, cohortId: 'g3b' });
  assert.equal(t3b.status, 200);
  assert.equal(t3b.json.cohortId, 'g3b');
  assert.equal(t3b.json.tier, 3);
  assert.equal(t3b.json.size, 3);
  assert.deepEqual(t3b.json.rows.map((r) => r.userId), g3bUsers);
  assert.deepEqual(t3b.json.rows.map((r) => r.rank), [1, 2, 3]);

  for (const badCohort of ['c0', 'c0-from-tier0', 'old-week-g3']) {
    const rb = await callAction(tgId, 'get_league', { tier: 3, cohortId: badCohort });
    assert.equal(rb.status, 200);
    assert.equal(rb.json.cohortId, 'g3a', `cohort ${badCohort} must not leak into tier 3 view`);
    assert.deepEqual(rb.json.rows.map((r) => r.userId), g3aUsers);
  }

  const emptyTierRes = await callAction(tgId, 'get_league', { tier: 4, cohortId: 'c0' });
  assert.equal(emptyTierRes.status, 200);
  assert.equal(emptyTierRes.json.cohortId, '', 'forged cohortId rejected when target tier has no verified cohorts');
  assert.deepEqual(emptyTierRes.json.rows, [], 'no foreign cohort rows returned when tier has zero cohorts');

  for (const badTier of [99, -1, '3', 1.5, 5]) {
    const beforeLeagueQ = leagueTableQueries;
    const beforeRefresh = rpcCalls.filter((c) => c.fn === 'pb_refresh_league_points').length;
    const beforeEnsure = rpcCalls.filter((c) => c.fn === 'pb_ensure_league').length;
    const r = await callAction(tgId, 'get_league', { tier: badTier, refreshPoints: true });
    assert.equal(r.status, 400, `tier=${String(badTier)}`);
    assert.deepEqual(r.json, { ok: false, error: 'bad league tier' });
    assert.equal(leagueTableQueries, beforeLeagueQ, `no league_members query for tier=${String(badTier)}`);
    assert.equal(rpcCalls.filter((c) => c.fn === 'pb_refresh_league_points').length, beforeRefresh);
    assert.equal(rpcCalls.filter((c) => c.fn === 'pb_ensure_league').length, beforeEnsure);
  }

  const tgThrottle = nextTgId++;
  await callAction(tgThrottle, 'get_league', { tier: 0 });
  const uidT = profileUids.get(String(tgThrottle));
  uidCohorts.set(uidT, 'c0');
  const refreshFor = () => rpcCalls.filter((c) => c.fn === 'pb_refresh_league_points' && c.args.p_uid === uidT).length;
  assert.equal(refreshFor(), 1);
  const view1 = await callAction(tgThrottle, 'get_league', { tier: 3, refreshPoints: true });
  assert.equal(view1.status, 200);
  assert.equal(refreshFor(), 1, 'within 20s window refreshPoints must not re-run even when browsing other tier');
  const view2 = await callAction(tgThrottle, 'get_league', { tier: 3, cohortId: 'g3b' });
  assert.equal(view2.status, 200);
  assert.equal(refreshFor(), 1, 'default non-refresh view within 60s window does not refresh');
});

test('hi relay sanitizer keeps allowlisted preset avk and drops bogus avk', () => {
  const presets = ['spark', 'flame', 'bolt', 'crown', 'shield', 'star', 'gem', 'wave', 'leaf', 'rocket', 'sun', 'moon'];
  for (const avk of presets) {
    const clean = sanitizeRelayMessage({ t: 'hi', _rid: 'abcd:1', name: 'Nick', avk });
    assert.equal(clean.avk, avk);
  }
  const bad = sanitizeRelayMessage({ t: 'hi', _rid: 'abcd:1', name: 'Nick', avk: 'custom-https-preset', av: 'https://x.test/a.png' });
  assert.equal(bad.avk, null);
  assert.equal(bad.av, 'https://x.test/a.png');
  const missing = sanitizeRelayMessage({ t: 'hi', _rid: 'abcd:1', name: 'Nick' });
  assert.equal(missing.avk, null);
  const outbox = sanitizeRelayOutbox([{ t: 'hi', _rid: 'abcd:2', name: 'P', avk: 'moon' }], 5);
  assert.equal(outbox[0].avk, 'moon');
});
