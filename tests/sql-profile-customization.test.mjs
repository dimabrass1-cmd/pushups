import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

const MIGRATION_0014 = '202612240014_profile_customization.sql';
const ROLLBACK_0014 = path.resolve('supabase/rollback/202612240014_rollback.sql');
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

async function functionHashes(client) {
  const out = {};
  for (const n of ['pb_profile_json', 'pb_ensure_profile', 'pb_set_avatar']) {
    const r = await rowsOn(
      client,
      `SELECT md5(pg_get_functiondef(p.oid)) AS h
         FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
        WHERE ns.nspname = 'public' AND p.proname = $1`,
      [n],
    );
    assert.equal(r.length, 1, `one overload for ${n}`);
    out[n] = r[0].h;
  }
  return out;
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

test('pb_set_nickname trims/collapses whitespace and exposes nickname + displayName consistently', async () => {
  const uid = await call('pb_ensure_profile', [970000001, 'nick_user1', 'First Name', 'https://t.me/i/userpic/a.jpg', 'Europe/Moscow']);
  const initial = await call('pb_profile_json', [uid]);
  assert.equal(initial.displayName, 'First Name');
  assert.equal(initial.nickname, null);
  assert.equal(initial.customAvatarUrl, null);

  const res = await call('pb_set_nickname', [uid, '  Iron   Mike  ']);
  assert.equal(res.ok, true);
  assert.equal(res.nickname, 'Iron Mike');
  assert.equal(res.profile.nickname, 'Iron Mike');
  assert.equal(res.profile.displayName, 'Iron Mike');

  const row = (await rows('SELECT nickname, display_name FROM public.profiles WHERE id = $1', [uid]))[0];
  assert.equal(row.nickname, 'Iron Mike');
  assert.equal(row.display_name, 'Iron Mike');

  const p = await call('pb_profile_json', [uid]);
  assert.equal(p.displayName, 'Iron Mike');
  assert.ok('lastStreakDay' in p && 'weekDuels' in p);
});

test('nickname survives pb_ensure_profile re-login while Telegram avatarUrl refreshes; new users still work', async () => {
  const tg = 970000002;
  const uid = await call('pb_ensure_profile', [tg, 'nick_user2', 'Old Name', 'https://t.me/i/userpic/old.jpg', 'Europe/Moscow']);
  await call('pb_set_nickname', [uid, 'Custom Nick']);
  await call('pb_set_avatar', [uid, 'bolt']);

  const again = await call('pb_ensure_profile', [tg, 'nick_user2', 'New First', 'https://t.me/i/userpic/new.jpg', 'UTC']);
  assert.equal(again, uid);
  const p = await call('pb_profile_json', [uid]);
  assert.equal(p.nickname, 'Custom Nick');
  assert.equal(p.displayName, 'Custom Nick');
  assert.equal(p.avatarUrl, 'https://t.me/i/userpic/new.jpg');
  assert.equal(p.avatarKey, 'bolt');

  const freshId = await call('pb_ensure_profile', [970000099, 'fresh_nick_user', 'Fresh First', 'https://t.me/i/userpic/f.jpg', 'Europe/Moscow']);
  const fresh = await call('pb_profile_json', [freshId]);
  assert.equal(fresh.nickname, null);
  assert.equal(fresh.displayName, 'Fresh First');
});

test('pb_set_nickname rejects invalid nicknames with bad nickname and leaves profile untouched', async () => {
  const uid = await call('pb_ensure_profile', [970000003, 'nick_bad', 'Stay Same', null, 'Europe/Moscow']);
  await call('pb_set_nickname', [uid, 'GoodNick']);

  const beforeRow = (await rows('SELECT row_to_json(p)::text AS j FROM public.profiles p WHERE id = $1', [uid]))[0].j;
  const badNicknames = [
    '   ',
    '\n',
    '\t\r\n',
    'a'.repeat(25),
    '<b>',
    '>x',
    `zero${String.fromCharCode(0x200B)}width`,
    `bidi${String.fromCharCode(0x202E)}evil`,
    `bom${String.fromCharCode(0xFEFF)}`,
    '',
    null,
  ];
  for (const bad of badNicknames) {
    await assert.rejects(() => call('pb_set_nickname', [uid, bad]), /bad nickname/, `nickname ${JSON.stringify(bad)}`);
  }
  const afterRow = (await rows('SELECT row_to_json(p)::text AS j FROM public.profiles p WHERE id = $1', [uid]))[0].j;
  assert.equal(afterRow, beforeRow, 'profile row unchanged after failed nickname attempts');

  const twentyFour = 'x'.repeat(24);
  const okRes = await call('pb_set_nickname', [uid, twentyFour]);
  assert.equal(okRes.nickname, twentyFour);

  await assert.rejects(
    () => rows('UPDATE public.profiles SET nickname = $1 WHERE id = $2', ['y'.repeat(25), uid]),
    /profiles_nickname_len_check/,
  );
});

test('pb_set_custom_avatar and pb_set_avatar switch cleanly between custom photo, presets, and Telegram photo', async () => {
  const uid = await call('pb_ensure_profile', [970000004, 'av_custom_u', 'Avatar Guy', 'https://t.me/i/userpic/tg.jpg', 'Europe/Moscow']);
  await call('pb_set_nickname', [uid, 'CustomName']);
  await call('pb_set_avatar', [uid, 'gem']);

  const url1 = `https://jgvzqstclivxjbwjuftp.supabase.co/storage/v1/object/public/avatars/${uid}/123-ab.jpg`;
  const r1 = await call('pb_set_custom_avatar', [uid, url1]);
  assert.equal(r1.ok, true);
  assert.equal(r1.profile.customAvatarUrl, url1);
  assert.equal(r1.profile.avatarKey, null);
  assert.equal(r1.profile.displayName, 'CustomName');
  const row1 = (await rows('SELECT avatar_key, custom_avatar_url FROM public.profiles WHERE id = $1', [uid]))[0];
  assert.equal(row1.avatar_key, null);
  assert.equal(row1.custom_avatar_url, url1);

  const r2 = await call('pb_set_avatar', [uid, 'spark']);
  assert.equal(r2.ok, true);
  assert.equal(r2.avatarKey, 'spark');
  assert.equal(r2.profile.avatarKey, 'spark');
  assert.equal(r2.profile.customAvatarUrl, null);
  // resolveAvatarSrc(avatarKey, avatarUrl, customAvatarUrl) picks preset path when avatarKey set
  assert.ok(r2.profile.avatarKey && !r2.profile.customAvatarUrl);

  const r3 = await call('pb_set_custom_avatar', [uid, url1]);
  assert.equal(r3.profile.customAvatarUrl, url1);
  assert.equal(r3.profile.avatarKey, null);
  // resolveAvatarSrc picks sanitizePeerAvatarUrl(customAvatarUrl) when avatarKey is null
  assert.equal(r3.profile.avatarKey || r3.profile.customAvatarUrl, url1);

  const r4 = await call('pb_set_avatar', [uid, null]);
  assert.equal(r4.avatarKey, null);
  assert.equal(r4.profile.customAvatarUrl, null);
  assert.equal(r4.profile.avatarUrl, 'https://t.me/i/userpic/tg.jpg');

  await assert.rejects(() => call('pb_set_custom_avatar', [randomUUID(), url1]), /bad custom avatar|profile not found/);
});

test('pb_set_custom_avatar rejects malformed, foreign-user, non-https, traversal, nested, and oversized URLs', async () => {
  const uid = await call('pb_ensure_profile', [970000005, 'av_bad_u', 'Bad Av', null, 'Europe/Moscow']);
  const otherUid = randomUUID();
  const base = 'https://jgvzqstclivxjbwjuftp.supabase.co/storage/v1/object/public/avatars';
  const badUrls = [
    `https://evil.com/storage/v1/object/public/avatars/${otherUid}/a.jpg`,
    `https://evil.com/storage/v1/object/public/avatars/not-the-user/a.jpg`,
    `http://jgvzqstclivxjbwjuftp.supabase.co/storage/v1/object/public/avatars/${uid}/a.jpg`,
    `${base}/${otherUid}/123-ab.jpg`,
    `${base}/${uid}/sub/path.jpg`,
    `${base}/${uid}/..%2f..%2fa.jpg`,
    `${base}/${uid}/../123.jpg`,
    `${base}/${uid}/../x`,
    `${base}/${uid}/ab`,
    `${base}/${uid}/`,
    `${base}/${uid}/` + 'a'.repeat(290) + '.jpg',
    null,
    '',
    'not a url',
  ];
  for (const bad of badUrls) {
    await assert.rejects(() => call('pb_set_custom_avatar', [uid, bad]), /bad custom avatar/, `url ${String(bad)}`);
  }
  const row = (await rows('SELECT custom_avatar_url FROM public.profiles WHERE id = $1', [uid]))[0];
  assert.equal(row.custom_avatar_url, null);

  await assert.rejects(
    () => rows('UPDATE public.profiles SET custom_avatar_url = $1 WHERE id = $2', ['http://insecure.test/x.jpg', uid]),
    /profiles_custom_avatar_url_check/,
  );
});

test('ACLs: only service_role can execute new/replaced RPCs; signatures unchanged; anon denied at runtime', async () => {
  const sigs = [
    'public.pb_profile_json(uuid)',
    'public.pb_ensure_profile(bigint,text,text,text,text)',
    'public.pb_set_avatar(uuid,text)',
    'public.pb_set_nickname(uuid,text)',
    'public.pb_set_custom_avatar(uuid,text)',
  ];
  for (const sig of sigs) {
    const r = (await rows(
      `SELECT has_function_privilege('anon', $1, 'EXECUTE') AS anon_ok,
              has_function_privilege('authenticated', $1, 'EXECUTE') AS auth_ok,
              has_function_privilege('service_role', $1, 'EXECUTE') AS svc_ok`,
      [sig],
    ))[0];
    assert.deepEqual(r, { anon_ok: false, auth_ok: false, svc_ok: true }, sig);
  }

  const sigRow = (await rows(
    `SELECT count(*)::int AS n, min(pg_get_function_identity_arguments(p.oid)) AS args
       FROM pg_proc p WHERE p.proname = 'pb_set_avatar' AND p.pronamespace = 'public'::regnamespace`,
  ))[0];
  assert.deepEqual(sigRow, { n: 1, args: 'p_user uuid, p_avatar_key text' });

  const uid = await call('pb_ensure_profile', [970000006, 'acl_cust_u', 'Acl', null, 'Europe/Moscow']);
  try {
    await db.exec('SET ROLE anon');
    await assert.rejects(() => call('pb_set_nickname', [uid, 'Nope']), /permission denied/);
    await assert.rejects(
      () => call('pb_set_custom_avatar', [uid, `https://jgvzqstclivxjbwjuftp.supabase.co/storage/v1/object/public/avatars/${uid}/a1.jpg`]),
      /permission denied/,
    );
  } finally {
    await db.exec('RESET ROLE');
  }

  try {
    await db.exec('SET ROLE service_role');
    const ok = await call('pb_set_nickname', [uid, 'ServiceNick']);
    assert.equal(ok.nickname, 'ServiceNick');
  } finally {
    await db.exec('RESET ROLE');
  }
});

test('rollback restores exact pre-0014 functions, drops columns/functions, is idempotent, and keeps ACLs', async () => {
  const preDb = await createMigratedDb(allFiles.slice(0, allFiles.indexOf(MIGRATION_0014)));
  const rbDb = await createMigratedDb(allFiles);
  const rollbackSql = fs.readFileSync(ROLLBACK_0014, 'utf8');

  const preHashes = await functionHashes(preDb);
  await rbDb.exec(rollbackSql);
  assert.deepEqual(await functionHashes(rbDb), preHashes, 'first rollback restores exact 0010/0011 function bodies');
  await rbDb.exec(rollbackSql);
  assert.deepEqual(await functionHashes(rbDb), preHashes, 'second rollback idempotent');

  const cols = await rowsOn(
    rbDb,
    `SELECT column_name FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'profiles' AND column_name IN ('nickname', 'custom_avatar_url')`,
  );
  assert.deepEqual(cols, []);

  const constraints = await rowsOn(
    rbDb,
    `SELECT conname FROM pg_constraint WHERE conname IN ('profiles_nickname_len_check', 'profiles_custom_avatar_url_check')`,
  );
  assert.deepEqual(constraints, []);

  const fns = await rowsOn(
    rbDb,
    `SELECT proname FROM pg_proc WHERE proname IN ('pb_set_nickname', 'pb_set_custom_avatar') AND pronamespace = 'public'::regnamespace`,
  );
  assert.deepEqual(fns, []);

  const uid = await callOn(rbDb, 'pb_ensure_profile', [970000007, 'rb_cust_u', 'Rb First', 'https://t.me/i/userpic/rb.jpg', 'Europe/Moscow']);
  await callOn(rbDb, 'pb_set_avatar', [uid, 'star']);
  const pj = await callOn(rbDb, 'pb_profile_json', [uid]);
  assert.equal(pj.displayName, 'Rb First');
  assert.equal(pj.avatarKey, 'star');
  assert.equal('nickname' in pj, false);
  assert.equal('customAvatarUrl' in pj, false);
  assert.ok('lastStreakDay' in pj && 'weekDuels' in pj);

  await callOn(rbDb, 'pb_ensure_profile', [970000007, 'rb_cust_u', 'Rb Updated', 'https://t.me/i/userpic/rb2.jpg', 'Europe/Moscow']);
  assert.equal((await callOn(rbDb, 'pb_profile_json', [uid])).displayName, 'Rb Updated');

  for (const sig of ['public.pb_profile_json(uuid)', 'public.pb_ensure_profile(bigint,text,text,text,text)', 'public.pb_set_avatar(uuid,text)']) {
    const r = (await rowsOn(
      rbDb,
      `SELECT has_function_privilege('anon', $1, 'EXECUTE') AS anon_ok,
              has_function_privilege('authenticated', $1, 'EXECUTE') AS auth_ok,
              has_function_privilege('service_role', $1, 'EXECUTE') AS svc_ok`,
      [sig],
    ))[0];
    assert.deepEqual(r, { anon_ok: false, auth_ok: false, svc_ok: true }, sig);
  }
});
