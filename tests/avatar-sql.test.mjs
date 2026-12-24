import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import * as esbuild from 'esbuild';

const PRESET_KEYS = ['spark', 'flame', 'bolt', 'crown', 'shield', 'star', 'gem', 'wave', 'leaf', 'rocket', 'sun', 'moon'];
const UID = 'aaaaaaaa-1111-4111-8111-111111111111';

let db;
let serveHandler;
let rpcCalls = [];
let rpcResults = {};
let bundleCode = '';
let importNonce = 0;

async function rows(sql, params = []) {
  return (await db.query(sql, params)).rows;
}

async function call(fn, args = []) {
  const placeholders = args.map((_, i) => `$${i + 1}`).join(', ');
  const r = await rows(`SELECT public.${fn}(${placeholders}) AS result`, args);
  return r[0]?.result;
}

function makeChain(result) {
  const chain = {
    select() { return chain; },
    insert() { return Promise.resolve(result); },
    update() { return chain; },
    eq() { return chain; },
    is() { return chain; },
    in() { return Promise.resolve(result); },
    or() { return chain; },
    gte() { return chain; },
    lte() { return chain; },
    limit() { return Promise.resolve(result); },
    order() { return chain; },
    maybeSingle() { return Promise.resolve(result); },
    then(resolve, reject) { return Promise.resolve(result).then(resolve, reject); },
  };
  return chain;
}

function req(action, body = {}, headers = {}) {
  return new Request('https://example.test/functions/v1/pb-api', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-dev-key': 'test-dev-key', ...headers },
    body: JSON.stringify({ action, ...body }),
  });
}

before(async () => {
  db = await PGlite.create();
  await db.exec('CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;');
  const dir = path.resolve('supabase/migrations');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
  assert.equal(files[0], '202612150000_baseline_schema.sql');
  for (const file of files) {
    await db.exec(fs.readFileSync(path.join(dir, file), 'utf8'));
  }

  const supabaseStub = 'export function createClient() { return globalThis.__PB_AVATAR_MOCK_DB; }';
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
  globalThis.__PB_AVATAR_MOCK_DB = {
    rpc: async (fn, args) => {
      rpcCalls.push({ fn, args });
      if (fn === 'pb_ensure_profile') return { data: UID, error: null };
      const entry = rpcResults[fn];
      const r = typeof entry === 'function' ? entry(args) : entry;
      return r ?? { data: { ok: true }, error: null };
    },
    from: (table) => {
      if (table === 'app_secrets') {
        return makeChain({ data: [{ key: 'dev_login_key', value: 'test-dev-key' }, { key: 'bot_token', value: 'test-bot-token' }], error: null });
      }
      return makeChain({ data: [], error: null });
    },
  };
  globalThis.Deno = {
    env: { get: () => 'test-value' },
    serve: (fn) => { serveHandler = fn; },
  };
  bundleCode = Buffer.from(out.outputFiles[0].contents).toString('base64');
  await import(`data:text/javascript;base64,${bundleCode}`);
});

after(async () => {
  await db?.close();
  delete globalThis.Deno;
  delete globalThis.__PB_AVATAR_MOCK_DB;
});

test('migration 0010 can be re-applied idempotently and pb_profile_json includes avatarKey plus existing keys', async () => {
  const dir = path.resolve('supabase/migrations');
  await db.exec(fs.readFileSync(path.join(dir, '202612240010_avatar_picker.sql'), 'utf8'));

  const uid = await call('pb_ensure_profile', [880000001, 'avatar_user', 'Avatar', 'https://t.me/i/userpic/orig.jpg']);
  const p = await call('pb_profile_json', [uid]);
  assert.equal(p.avatarKey, null);
  assert.equal(p.avatarUrl, 'https://t.me/i/userpic/orig.jpg');
  assert.ok('lastStreakDay' in p, 'lastStreakDay key preserved');
  assert.ok('weekDuels' in p, 'weekDuels key preserved');

  for (const key of PRESET_KEYS) {
    const res = await call('pb_set_avatar', [uid, key]);
    assert.equal(res.ok, true);
    assert.equal(res.avatarKey, key);
    assert.equal(res.profile.avatarKey, key);
  }
});

test('pb_set_avatar sets preset, survives Telegram photo refresh, resets on null/empty, and enforces validation + CHECK', async () => {
  const uid = await call('pb_ensure_profile', [880000002, 'avatar_user2', 'Avatar Two', 'https://t.me/i/userpic/first.jpg']);

  const setRes = await call('pb_set_avatar', [uid, 'flame']);
  assert.equal(setRes.ok, true);
  assert.equal(setRes.avatarKey, 'flame');
  assert.equal(setRes.profile.avatarKey, 'flame');
  const dbRow = (await rows('SELECT avatar_key FROM public.profiles WHERE id = $1', [uid]))[0];
  assert.equal(dbRow.avatar_key, 'flame');

  const sameUid = await call('pb_ensure_profile', [880000002, 'avatar_user2', 'Avatar Two', 'https://t.me/i/userpic/1.jpg']);
  assert.equal(sameUid, uid);
  const afterLogin = await call('pb_profile_json', [uid]);
  assert.equal(afterLogin.avatarKey, 'flame');
  assert.equal(afterLogin.avatarUrl, 'https://t.me/i/userpic/1.jpg');

  const resetNull = await call('pb_set_avatar', [uid, null]);
  assert.equal(resetNull.ok, true);
  assert.equal(resetNull.avatarKey, null);
  assert.equal(resetNull.profile.avatarKey, null);

  await call('pb_set_avatar', [uid, 'gem']);
  const resetEmpty = await call('pb_set_avatar', [uid, '']);
  assert.equal(resetEmpty.avatarKey, null);
  assert.equal(resetEmpty.profile.avatarKey, null);

  for (const bad of ['evil.png', '<script>']) {
    await assert.rejects(() => call('pb_set_avatar', [uid, bad]), /bad avatar/);
  }
  await assert.rejects(
    () => rows('UPDATE public.profiles SET avatar_key = $1 WHERE id = $2', ['hacked', uid]),
    /profiles_avatar_key_check|check constraint/i,
  );
});

test('pb_set_avatar ACLs: anon denied, service_role allowed', async () => {
  const uid = await call('pb_ensure_profile', [880000003, 'avatar_acl', 'ACL', null]);
  try {
    await db.exec('SET ROLE anon');
    await assert.rejects(() => call('pb_set_avatar', [uid, 'star']), /permission denied/);
  } finally {
    await db.exec('RESET ROLE');
  }

  try {
    await db.exec('SET ROLE service_role');
    const res = await call('pb_set_avatar', [uid, 'star']);
    assert.equal(res.ok, true);
    assert.equal(res.avatarKey, 'star');
  } finally {
    await db.exec('RESET ROLE');
  }
});

test('pb_cleanup_stale_duels cancels never-scored active match after 10 min and refunds ticket, leaves 5 min match active', async () => {
  const u1 = await call('pb_ensure_profile', [880000004, 'stale_u1', 'Stale1', null]);
  const u2 = await call('pb_ensure_profile', [880000005, 'stale_u2', 'Stale2', null]);
  await rows('UPDATE public.profiles SET duel_tickets = 10 WHERE id IN ($1, $2)', [u1, u2]);

  const mid11 = randomUUID();
  const c11 = await call('pb_duel_match_create', [u1, mid11, 'push', null, true]);
  assert.equal(c11.ok, true);
  await rows(`UPDATE public.duel_matches SET status = 'active', created_at = now() - interval '11 minutes', score1 = NULL, score2 = NULL WHERE id = $1`, [mid11]);

  const mid5 = randomUUID();
  const c5 = await call('pb_duel_match_create', [u2, mid5, 'push', null, true]);
  assert.equal(c5.ok, true);
  await rows(`UPDATE public.duel_matches SET status = 'active', created_at = now() - interval '5 minutes', score1 = NULL, score2 = NULL WHERE id = $1`, [mid5]);

  const before11 = await rows('SELECT duel_tickets FROM public.profiles WHERE id = $1', [u1]);
  assert.equal(before11[0].duel_tickets, 9);
  const before5 = await rows('SELECT duel_tickets FROM public.profiles WHERE id = $1', [u2]);
  assert.equal(before5[0].duel_tickets, 9);

  const res = await call('pb_cleanup_stale_duels', []);
  assert.equal(res.ok, true);
  assert.ok(res.matchesCancelled >= 1);

  const m11 = (await rows('SELECT status, finished_at FROM public.duel_matches WHERE id = $1', [mid11]))[0];
  assert.equal(m11.status, 'cancelled');
  assert.ok(m11.finished_at);
  const s11 = (await rows('SELECT settled_at, result, ticket_delta FROM public.duel_sessions WHERE id = $1', [c11.sessionId]))[0];
  assert.ok(s11.settled_at);
  assert.equal(s11.result, 'refund');
  assert.equal(s11.ticket_delta, 1);
  assert.equal((await rows('SELECT duel_tickets FROM public.profiles WHERE id = $1', [u1]))[0].duel_tickets, 10);

  const m5 = (await rows('SELECT status FROM public.duel_matches WHERE id = $1', [mid5]))[0];
  assert.equal(m5.status, 'active');
  assert.equal((await rows('SELECT settled_at FROM public.duel_sessions WHERE id = $1', [c5.sessionId]))[0].settled_at, null);
  assert.equal((await rows('SELECT duel_tickets FROM public.profiles WHERE id = $1', [u2]))[0].duel_tickets, 9);
});

test('pb-api set_avatar handler validates avatarKey and forwards to pb_set_avatar RPC', async () => {
  const profile = { avatarKey: 'flame' };
  rpcResults.pb_set_avatar = (args) => ({ data: { ok: true, avatarKey: args.p_avatar_key, profile }, error: null });
  const avatarCalls = () => rpcCalls.filter((c) => c.fn === 'pb_set_avatar');

  rpcCalls = [];
  const okRes = await serveHandler(req('set_avatar', { avatarKey: 'flame' }));
  assert.equal(okRes.status, 200);
  const okBody = await okRes.json();
  assert.equal(okBody.ok, true);
  assert.equal(okBody.avatarKey, 'flame');
  assert.equal(okBody.profile.avatarKey, 'flame');
  assert.deepEqual(avatarCalls(), [{ fn: 'pb_set_avatar', args: { p_user: UID, p_avatar_key: 'flame' } }]);

  for (const bad of ['bad_key', 42, { key: 'flame' }, 'HACKED']) {
    rpcCalls = [];
    const badRes = await serveHandler(req('set_avatar', { avatarKey: bad }));
    assert.equal(badRes.status, 400, `avatarKey=${JSON.stringify(bad)}`);
    assert.equal((await badRes.json()).error, 'bad avatar');
    assert.equal(avatarCalls().length, 0);
  }

  for (const reset of [null, '', undefined]) {
    rpcCalls = [];
    const resetRes = await serveHandler(req('set_avatar', reset === undefined ? {} : { avatarKey: reset }));
    assert.equal(resetRes.status, 200);
    assert.equal((await resetRes.json()).avatarKey, null);
    assert.deepEqual(avatarCalls(), [{ fn: 'pb_set_avatar', args: { p_user: UID, p_avatar_key: null } }]);
  }

  rpcCalls = [];
  const unauthRes = await serveHandler(new Request('https://example.test/functions/v1/pb-api', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-telegram-init-data': 'query_id=bad&user=%7B%22id%22%3A1%7D&hash=deadbeef' },
    body: JSON.stringify({ action: 'set_avatar', avatarKey: 'flame' }),
  }));
  assert.equal(unauthRes.status, 401);
  assert.equal(avatarCalls().length, 0);
});
