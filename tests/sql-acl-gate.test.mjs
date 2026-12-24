import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';

const TABLE_PRIVS = ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'];
const SEQ_PRIVS = ['USAGE', 'SELECT', 'UPDATE'];

let db;

async function rows(sql, params = []) {
  return (await db.query(sql, params)).rows;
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
});

after(async () => {
  await db?.close();
});

test('ACL gate: every public table has RLS enabled and public schema has zero policies', async () => {
  const missingRls = await rows(`
    SELECT c.relname
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'r' AND NOT c.relrowsecurity`);
  assert.deepEqual(missingRls, []);

  const tableCount = await rows(`
    SELECT count(*)::int AS count
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'r'`);
  assert.ok(tableCount[0].count > 0);

  const policies = await rows(`SELECT policyname FROM pg_policies WHERE schemaname = 'public'`);
  assert.deepEqual(policies, []);
});

test('ACL gate: zero anon/authenticated/PUBLIC table and sequence privileges', async () => {
  const grants = await rows(`
    SELECT grantee, table_name, privilege_type
    FROM information_schema.role_table_grants
    WHERE table_schema = 'public' AND grantee IN ('anon', 'authenticated', 'PUBLIC')`);
  assert.deepEqual(grants, []);

  const tables = await rows(`
    SELECT c.oid, c.relname
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'r'`);
  for (const t of tables) {
    for (const priv of TABLE_PRIVS) {
      const r = await rows(
        `SELECT has_table_privilege('anon', $1::oid, $2) AS anon_p, has_table_privilege('authenticated', $1::oid, $2) AS auth_p`,
        [t.oid, priv],
      );
      assert.equal(r[0].anon_p, false, `anon has ${priv} on ${t.relname}`);
      assert.equal(r[0].auth_p, false, `authenticated has ${priv} on ${t.relname}`);
    }
    const pubAcl = await rows(`
      SELECT count(*)::int AS count
      FROM pg_class c, LATERAL aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) acl
      WHERE c.oid = $1 AND acl.grantee = 0`, [t.oid]);
    assert.equal(pubAcl[0].count, 0, `PUBLIC ACL entry on ${t.relname}`);
  }

  const seqs = await rows(`
    SELECT c.oid, c.relname
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'S'`);
  for (const s of seqs) {
    for (const priv of SEQ_PRIVS) {
      const r = await rows(
        `SELECT has_sequence_privilege('anon', $1::oid, $2) AS anon_p, has_sequence_privilege('authenticated', $1::oid, $2) AS auth_p`,
        [s.oid, priv],
      );
      assert.equal(r[0].anon_p, false, `anon has ${priv} on sequence ${s.relname}`);
      assert.equal(r[0].auth_p, false, `authenticated has ${priv} on sequence ${s.relname}`);
    }
  }
});

test('ACL gate: zero PUBLIC/anon/authenticated function EXECUTE and full service_role EXECUTE', async () => {
  const fns = await rows(`
    SELECT p.oid, p.proname, p.proowner,
      EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl WHERE acl.grantee = 0 AND acl.privilege_type = 'EXECUTE') AS public_exec
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'`);
  assert.ok(fns.length > 0);
  for (const fn of fns) {
    assert.equal(fn.public_exec, false, `PUBLIC has EXECUTE on ${fn.proname}`);
    const priv = await rows(
      `SELECT has_function_privilege('anon', $1::oid, 'EXECUTE') AS anon_p,
              has_function_privilege('authenticated', $1::oid, 'EXECUTE') AS auth_p,
              has_function_privilege('service_role', $1::oid, 'EXECUTE') AS sr_p`,
      [fn.oid],
    );
    assert.equal(priv[0].anon_p, false, `anon has EXECUTE on ${fn.proname}`);
    assert.equal(priv[0].auth_p, false, `authenticated has EXECUTE on ${fn.proname}`);
    assert.equal(priv[0].sr_p, true, `service_role missing EXECUTE on ${fn.proname}`);
  }
});

test('ACL gate: service_role can upsert/select cron_state, anon is denied', async () => {
  await db.exec('SET ROLE service_role');
  try {
    await db.query(`INSERT INTO public.cron_state (key, value) VALUES ('acl_gate_probe', '1')`);
    await db.query(`INSERT INTO public.cron_state (key, value) VALUES ('acl_gate_probe', '2') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`);
    const r = await rows(`SELECT value FROM public.cron_state WHERE key = 'acl_gate_probe'`);
    assert.deepEqual(r, [{ value: '2' }]);
    const tbl = await rows(`SELECT count(*)::int AS count FROM public.profiles`);
    assert.ok(tbl[0].count >= 0);
  } finally {
    await db.exec('RESET ROLE');
  }
  await db.query(`DELETE FROM public.cron_state WHERE key = 'acl_gate_probe'`);

  await db.exec('SET ROLE anon');
  try {
    await assert.rejects(() => rows('SELECT * FROM public.cron_state LIMIT 1'), /permission denied/i);
  } finally {
    await db.exec('RESET ROLE');
  }
});

test('ACL gate: no public views/materialized views accessible to anon or PUBLIC', async () => {
  const views = await rows(`
    SELECT c.oid, c.relname
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('v', 'm')`);
  assert.deepEqual(views, []);
});
