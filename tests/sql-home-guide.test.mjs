import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

const ROLLBACK_0015 = path.resolve('supabase/rollback/202612240015_rollback.sql');
const allFiles = fs.readdirSync(path.resolve('supabase/migrations')).filter((f) => f.endsWith('.sql')).sort();

const clients = [];
let db;

async function rowsOn(client, sql, params = []) {
  return (await client.query(sql, params)).rows;
}

function rows(sql, params = []) {
  return rowsOn(db, sql, params);
}

async function callOn(client, fn, args = []) {
  const placeholders = args.map((_, i) => `$${i + 1}`).join(', ');
  const r = await rowsOn(client, `SELECT public.${fn}(${placeholders}) AS result`, args);
  return r[0]?.result;
}

function call(fn, args = []) {
  return callOn(db, fn, args);
}

async function createMigratedDb(files) {
  const client = await PGlite.create();
  clients.push(client);
  await client.exec('CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;');
  for (const f of files) {
    await client.exec(fs.readFileSync(path.resolve('supabase/migrations', f), 'utf8'));
  }
  return client;
}

before(async () => {
  assert.equal(allFiles.at(-1), '202612240016_pvp_timeout_scores.sql');
  db = await createMigratedDb(allFiles);
});

after(async () => {
  for (const c of clients.reverse()) {
    await c.close();
  }
});

test('pb_profile_json still works and new columns start NULL; initial claim with bot_started=false succeeds once', async () => {
  const uid = await call('pb_ensure_profile', [980000001, 'hg_user1', 'Guide User', null, 'Europe/Moscow']);
  await rows('UPDATE public.profiles SET bot_started = false WHERE id = $1', [uid]);
  const pj = await call('pb_profile_json', [uid]);
  assert.equal(pj.id, uid);

  const initial = (await rows('SELECT home_guide_sent_at, home_guide_last_attempt_at FROM public.profiles WHERE id = $1', [uid]))[0];
  assert.equal(initial.home_guide_sent_at, null);
  assert.equal(initial.home_guide_last_attempt_at, null);

  assert.equal(await call('pb_claim_home_guide', [uid]), true);
  assert.equal(await call('pb_claim_home_guide', [uid]), false);
});

test('bot_started=false throttles attempts to once per 6 hours', async () => {
  const uid = await call('pb_ensure_profile', [980000002, 'hg_user2', 'Throttle User', null, 'UTC']);
  await rows('UPDATE public.profiles SET bot_started = false WHERE id = $1', [uid]);
  assert.equal(await call('pb_claim_home_guide', [uid]), true);

  await rows(`UPDATE public.profiles SET home_guide_last_attempt_at = now() - interval '5 hours' WHERE id = $1`, [uid]);
  assert.equal(await call('pb_claim_home_guide', [uid]), false);

  await rows(`UPDATE public.profiles SET home_guide_last_attempt_at = now() - interval '6 hours 10 minutes' WHERE id = $1`, [uid]);
  assert.equal(await call('pb_claim_home_guide', [uid]), true);
});

test('after failed 403 (unsent), bot_started=true shortens throttle window to 30 seconds', async () => {
  const uid = await call('pb_ensure_profile', [980000003, 'hg_user3', 'Started User', null, 'UTC']);
  await rows('UPDATE public.profiles SET bot_started = false WHERE id = $1', [uid]);
  assert.equal(await call('pb_claim_home_guide', [uid]), true);

  await rows(`UPDATE public.profiles SET bot_started = true, home_guide_last_attempt_at = now() - interval '10 seconds' WHERE id = $1`, [uid]);
  assert.equal((await rows('SELECT home_guide_sent_at FROM public.profiles WHERE id = $1', [uid]))[0].home_guide_sent_at, null);
  assert.equal(await call('pb_claim_home_guide', [uid]), false);

  await rows(`UPDATE public.profiles SET home_guide_last_attempt_at = now() - interval '35 seconds' WHERE id = $1`, [uid]);
  assert.equal(await call('pb_claim_home_guide', [uid]), true);
});

test('pb_mark_home_guide_sent sets sent marker idempotently and blocks all future claims', async () => {
  const uid = await call('pb_ensure_profile', [980000004, 'hg_user4', 'Sent User', null, 'UTC']);
  await rows('UPDATE public.profiles SET bot_started = true WHERE id = $1', [uid]);

  assert.equal(await call('pb_mark_home_guide_sent', [uid]), true);
  const first = (await rows('SELECT home_guide_sent_at FROM public.profiles WHERE id = $1', [uid]))[0];
  assert.ok(first.home_guide_sent_at !== null);

  await rows(`UPDATE public.profiles SET home_guide_last_attempt_at = now() - interval '1 day' WHERE id = $1`, [uid]);
  assert.equal(await call('pb_claim_home_guide', [uid]), false);

  assert.equal(await call('pb_mark_home_guide_sent', [uid]), true);
  const second = (await rows('SELECT home_guide_sent_at FROM public.profiles WHERE id = $1', [uid]))[0];
  assert.equal(String(second.home_guide_sent_at), String(first.home_guide_sent_at));
});

test('nonexistent user UUID returns false from both functions', async () => {
  const missing = randomUUID();
  assert.equal(await call('pb_claim_home_guide', [missing]), false);
  assert.equal(await call('pb_mark_home_guide_sent', [missing]), false);
});

test('ACLs: only service_role can execute guide functions; anon denied at runtime', async () => {
  const sigs = ['public.pb_claim_home_guide(uuid)', 'public.pb_mark_home_guide_sent(uuid)'];
  for (const sig of sigs) {
    const r = (await rows(
      `SELECT has_function_privilege('anon', $1, 'EXECUTE') AS anon_ok,
              has_function_privilege('authenticated', $1, 'EXECUTE') AS auth_ok,
              has_function_privilege('service_role', $1, 'EXECUTE') AS svc_ok`,
      [sig],
    ))[0];
    assert.deepEqual(r, { anon_ok: false, auth_ok: false, svc_ok: true }, sig);

    const pub = await rows(
      `SELECT count(*)::int AS n
         FROM pg_proc p, LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl
        WHERE p.oid = $1::regprocedure AND acl.grantee = 0 AND acl.privilege_type = 'EXECUTE'`,
      [sig],
    );
    assert.equal(pub[0].n, 0, `PUBLIC grant absent on ${sig}`);
  }

  const uid = await call('pb_ensure_profile', [980000006, 'hg_acl_u', 'Acl User', null, 'UTC']);
  try {
    await db.exec('SET ROLE anon');
    await assert.rejects(() => call('pb_claim_home_guide', [uid]), /permission denied/);
    await assert.rejects(() => call('pb_mark_home_guide_sent', [uid]), /permission denied/);
  } finally {
    await db.exec('RESET ROLE');
  }

  try {
    await db.exec('SET ROLE service_role');
    assert.equal(await call('pb_claim_home_guide', [uid]), true);
    assert.equal(await call('pb_mark_home_guide_sent', [uid]), true);
  } finally {
    await db.exec('RESET ROLE');
  }
});

test('rollback is idempotent, drops columns/functions, and keeps pb_profile_json working', async () => {
  const rbDb = await createMigratedDb(allFiles);
  const uid = await callOn(rbDb, 'pb_ensure_profile', [980000007, 'hg_rb_u', 'Rollback User', null, 'UTC']);
  const rollbackSql = fs.readFileSync(ROLLBACK_0015, 'utf8');

  await rbDb.exec(rollbackSql);
  await rbDb.exec(rollbackSql);

  const cols = await rowsOn(
    rbDb,
    `SELECT column_name FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'profiles' AND column_name IN ('home_guide_sent_at', 'home_guide_last_attempt_at')`,
  );
  assert.deepEqual(cols, []);

  const fns = await rowsOn(
    rbDb,
    `SELECT proname FROM pg_proc WHERE proname IN ('pb_claim_home_guide', 'pb_mark_home_guide_sent') AND pronamespace = 'public'::regnamespace`,
  );
  assert.deepEqual(fns, []);

  const pj = await callOn(rbDb, 'pb_profile_json', [uid]);
  assert.equal(pj.id, uid);
  assert.equal(pj.displayName, 'Rollback User');
});
