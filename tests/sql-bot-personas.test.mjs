import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

const MIGRATION_0013 = '202612240013_bot_personas.sql';
const MIGRATION_0012 = '202612240012_release_blockers.sql';
const ROLLBACK_0013 = path.resolve('supabase/rollback/202612240013_rollback.sql');
const PERSONAS = ['chloe', 'david', 'moisha'];
const FN_NAMES = ['pb_duel_start', 'pb_daily_bot_start'];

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

async function newUser(client, prefix, extra = {}) {
  const id = randomUUID();
  const tg = Math.floor(100000000 + Math.random() * 800000000);
  await rowsOn(
    client,
    `INSERT INTO public.profiles (id, username, telegram_id, elo_rating, elo_push, elo_squat, elo_situp, duel_tickets, duel_tickets_day)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, public.pb_local_today($1))`,
    [id, `${prefix}_${id.slice(0, 8)}`, tg, extra.elo ?? 1000, extra.push ?? 1000, extra.squat ?? 1000, extra.situp ?? 1000, extra.tickets ?? 500],
  );
  return id;
}

function assertValidSchedule(schedule, minLen = 10) {
  assert.ok(Array.isArray(schedule), 'schedule is an array');
  assert.ok(schedule.length >= minLen, `schedule length ${schedule.length} >= ${minLen}`);
  assert.ok(schedule[0] <= 3000, `first ts ${schedule[0]} <= 3000`);
  for (let i = 1; i < schedule.length; i += 1) {
    assert.ok(schedule[i] - schedule[i - 1] >= 900, `gap at ${i} >= 900 (${schedule[i] - schedule[i - 1]})`);
  }
  assert.ok(schedule.at(-1) <= 57500, `last ts ${schedule.at(-1)} <= 57500`);
}

function statsOf(schedules) {
  let totalLen = 0;
  let totalGap = 0;
  let gaps = 0;
  for (const s of schedules) {
    assertValidSchedule(s);
    totalLen += s.length;
    for (let i = 1; i < s.length; i += 1) {
      totalGap += s[i] - s[i - 1];
      gaps += 1;
    }
  }
  return { avgLen: totalLen / schedules.length, meanGap: totalGap / gaps };
}

async function sampleSchedules(client, ex, botElo, level, persona, n = 300) {
  const r = await rowsOn(
    client,
    persona === 'BASELINE'
      ? 'SELECT public.pb_generate_bot_schedule($1, $2, $3) AS s FROM generate_series(1, $4)'
      : 'SELECT public.pb_bot_persona_schedule($1, $2, $3, $4) AS s FROM generate_series(1, $5)',
    persona === 'BASELINE' ? [ex, botElo, level, n] : [ex, botElo, level, persona, n],
  );
  return r.map((x) => x.s);
}

async function functionHashes(client) {
  const out = {};
  for (const n of FN_NAMES) {
    const r = await rowsOn(
      client,
      `SELECT md5(rtrim(btrim(pg_get_functiondef(p.oid)), ';')) AS h
         FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
        WHERE ns.nspname = 'public' AND p.proname = $1`,
      [n],
    );
    assert.equal(r.length, 1, `one overload for ${n}`);
    out[n] = r[0].h;
  }
  return out;
}

async function applyMigrations(client, files) {
  const dir = path.resolve('supabase/migrations');
  for (const f of files) {
    await client.exec(fs.readFileSync(path.join(dir, f), 'utf8'));
  }
}

const allFiles = fs.readdirSync(path.resolve('supabase/migrations')).filter((f) => f.endsWith('.sql')).sort();

before(async () => {
  db = await PGlite.create();
  await db.exec('CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;');
  assert.equal(allFiles[0], '202612150000_baseline_schema.sql');
  assert.equal(allFiles.at(-1), '202612240014_profile_customization.sql');
  await applyMigrations(db, allFiles);
});

after(async () => {
  await db?.close();
});

test('paid bot starts pick all 3 personas stored in duel_sessions, P2P stores NULL, retries never re-roll', async () => {
  const u = await newUser(db, 'personas', { tickets: 200 });
  const seen = new Set();
  for (let i = 0; i < 60; i += 1) {
    const sid = randomUUID();
    const r = await call('pb_duel_start', [u, sid, 'push', true, 1000]);
    assert.equal(r.ok, true);
    assert.ok(PERSONAS.includes(r.botPersona), `valid botPersona ${r.botPersona}`);
    seen.add(r.botPersona);
    const dbRow = (await rows('SELECT bot_persona, bot_schedule FROM duel_sessions WHERE id = $1', [sid]))[0];
    assert.equal(dbRow.bot_persona, r.botPersona);
    assert.deepEqual(r.schedule, dbRow.bot_schedule);
    assertValidSchedule(r.schedule);

    for (let k = 0; k < 10; k += 1) {
      const retry = await call('pb_duel_start', [u, sid, 'push', true, 1000]);
      assert.equal(retry.ok, true);
      assert.equal(retry.botPersona, r.botPersona);
      assert.deepEqual(retry.schedule, r.schedule);
    }
  }
  assert.deepEqual([...seen].sort(), [...PERSONAS].sort());

  const pvp = await call('pb_duel_start', [u, randomUUID(), 'push', false, 1200]);
  assert.equal(pvp.ok, true);
  assert.equal(pvp.botPersona, null);
  assert.deepEqual(pvp.schedule, []);
  const pvpRow = (await rows('SELECT bot_persona FROM duel_sessions WHERE id = $1', [pvp.sessionId]))[0];
  assert.equal(pvpRow.bot_persona, null);

  const legacySid = randomUUID();
  await rows(
    `INSERT INTO duel_sessions (id, user_id, ex, is_bot, bot_elo, bot_schedule)
     VALUES ($1, $2, 'push', true, 1000, '[2000, 5000]'::jsonb)`,
    [legacySid, u],
  );
  const legacyRetry = await call('pb_duel_start', [u, legacySid, 'push', true, 1000]);
  assert.equal(legacyRetry.ok, true);
  assert.equal(legacyRetry.botPersona, null);
  assert.deepEqual(legacyRetry.schedule, [2000, 5000]);
});

test('pb_daily_bot_start returns persona schedule and preserves exact 5/day limit error shape', async () => {
  const u = await newUser(db, 'daily', { tickets: 7 });
  const ids = [];
  for (let i = 0; i < 5; i += 1) {
    const sid = randomUUID();
    ids.push(sid);
    const r = await call('pb_daily_bot_start', [u, sid, 'push', 1]);
    assert.equal(r.ok, true);
    assert.equal(r.dailyFree, true);
    assert.equal(r.duelTickets, 7);
    assert.ok(PERSONAS.includes(r.botPersona), `daily botPersona ${r.botPersona}`);
    assertValidSchedule(r.schedule);
    const dbRow = (await rows('SELECT bot_persona FROM duel_sessions WHERE id = $1', [sid]))[0];
    assert.equal(dbRow.bot_persona, r.botPersona);

    const retry = await call('pb_daily_bot_start', [u, sid, 'push', 1]);
    assert.equal(retry.botPersona, r.botPersona);
    assert.deepEqual(retry.schedule, r.schedule);
  }
  const sixth = await call('pb_daily_bot_start', [u, randomUUID(), 'push', 1]);
  assert.deepEqual(sixth, { ok: false, error: 'daily_bot_limit', duelTickets: 7 });
});

test('persona schedule distribution: chloe push slower than david and chloe squat/situp, moisha slower than baseline, invariants hold', async () => {
  const chloePush = statsOf(await sampleSchedules(db, 'push', 1000, 1, 'chloe', 300));
  const chloeSquat = statsOf(await sampleSchedules(db, 'squat', 1000, 1, 'chloe', 300));
  const chloeSitup = statsOf(await sampleSchedules(db, 'situp', 1000, 1, 'chloe', 300));
  const davidPush = statsOf(await sampleSchedules(db, 'push', 1000, 1, 'david', 300));
  const moishaPush = statsOf(await sampleSchedules(db, 'push', 1000, 1, 'moisha', 300));
  const baselinePush = statsOf(await sampleSchedules(db, 'push', 1000, 1, 'BASELINE', 300));

  assert.ok(chloePush.meanGap > davidPush.meanGap, `chloe push gap ${chloePush.meanGap} > david ${davidPush.meanGap}`);
  assert.ok(chloePush.avgLen < davidPush.avgLen, `chloe push len ${chloePush.avgLen} < david ${davidPush.avgLen}`);
  assert.ok(chloePush.meanGap > chloeSquat.meanGap, `chloe push gap ${chloePush.meanGap} > chloe squat ${chloeSquat.meanGap}`);
  assert.ok(chloePush.meanGap > chloeSitup.meanGap, `chloe push gap ${chloePush.meanGap} > chloe situp ${chloeSitup.meanGap}`);
  assert.ok(moishaPush.meanGap > baselinePush.meanGap, `moisha gap ${moishaPush.meanGap} > baseline ${baselinePush.meanGap}`);
  assert.ok(moishaPush.avgLen < baselinePush.avgLen, `moisha len ${moishaPush.avgLen} < baseline ${baselinePush.avgLen}`);

  for (const ex of ['push', 'squat', 'situp']) {
    for (const elo of [400, 2600]) {
      for (const persona of [...PERSONAS, null, 'bogus']) {
        const scheds = await sampleSchedules(db, ex, elo, 1, persona, 30);
        for (const s of scheds) assertValidSchedule(s);
      }
    }
  }
  const fallbackNull = statsOf(await sampleSchedules(db, 'push', 1000, 1, null, 200));
  const fallbackBogus = statsOf(await sampleSchedules(db, 'push', 1000, 1, 'bogus', 200));
  assert.ok(Math.abs(fallbackNull.meanGap - baselinePush.meanGap) < 100);
  assert.ok(Math.abs(fallbackBogus.meanGap - baselinePush.meanGap) < 100);
  await assert.rejects(() => call('pb_bot_persona_schedule', ['bad', 1000, 1, 'chloe']), /bad ex/);
  await assert.rejects(() => call('pb_bot_persona_schedule', ['bad', 1000, 1, null]), /bad ex/);

  console.log('persona avg schedule stats:', {
    chloePushAvgLen: chloePush.avgLen.toFixed(2),
    chloeSquatAvgLen: chloeSquat.avgLen.toFixed(2),
    chloeSitupAvgLen: chloeSitup.avgLen.toFixed(2),
    davidPushAvgLen: davidPush.avgLen.toFixed(2),
    moishaPushAvgLen: moishaPush.avgLen.toFixed(2),
    baselinePushAvgLen: baselinePush.avgLen.toFixed(2),
  });
});

test('CHECK constraint rejects unknown persona and ACLs restrict execution to service_role with single overloads', async () => {
  const sid = (await rows('SELECT id FROM duel_sessions LIMIT 1'))[0].id;
  await assert.rejects(
    () => rows("UPDATE duel_sessions SET bot_persona = 'hacker' WHERE id = $1", [sid]),
    /duel_sessions_bot_persona_check/,
  );

  for (const sig of [
    'public.pb_bot_persona_schedule(text, integer, integer, text)',
    'public.pb_duel_start(uuid, uuid, text, boolean, integer)',
    'public.pb_daily_bot_start(uuid, uuid, text, integer)',
  ]) {
    const r = (await rows(
      `SELECT has_function_privilege('service_role', $1, 'EXECUTE') AS svc,
              has_function_privilege('anon', $1, 'EXECUTE') AS anon_ok,
              has_function_privilege('authenticated', $1, 'EXECUTE') AS auth_ok`,
      [sig],
    ))[0];
    assert.deepEqual(r, { svc: true, anon_ok: false, auth_ok: false }, sig);
  }
  const pubExec = await rows(
    `SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public'
        AND p.proname IN ('pb_bot_persona_schedule', 'pb_duel_start', 'pb_daily_bot_start')
        AND EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl
                    WHERE acl.grantee = 0 AND acl.privilege_type = 'EXECUTE')`,
  );
  assert.deepEqual(pubExec, []);

  for (const fn of ['pb_bot_persona_schedule', 'pb_duel_start', 'pb_daily_bot_start', 'pb_generate_bot_schedule']) {
    const r = await rows(
      `SELECT count(*)::int AS n FROM pg_proc WHERE proname = $1 AND pronamespace = 'public'::regnamespace`,
      [fn],
    );
    assert.equal(r[0].n, 1, `exactly 1 overload for ${fn}`);
  }
  await assert.rejects(() => db.exec('SET ROLE anon; SELECT public.pb_bot_persona_schedule(\'push\', 1000, 1, \'david\');'), /permission denied/);
  await db.exec('RESET ROLE');
});

test('0013 is idempotent and rollback restores exact pre-0013 functions/columns/data across two runs', async (t) => {
  const sql13 = fs.readFileSync(path.resolve('supabase/migrations', MIGRATION_0013), 'utf8');
  await db.exec(sql13);
  await db.exec(sql13);

  const hashesMid = await functionHashes(db);
  await db.exec(sql13);
  assert.deepEqual(await functionHashes(db), hashesMid, 're-applying 0013 keeps identical function bodies');

  const u = await newUser(db, 'rbuser', { tickets: 50 });
  await call('pb_duel_start', [u, randomUUID(), 'push', true, 1000]);
  const dataBefore = await rows(
    `SELECT
       (SELECT md5(coalesce(string_agg(md5(row_to_json(p)::text), ',' ORDER BY md5(row_to_json(p)::text)), '')) FROM profiles p) AS profiles_h,
       (SELECT md5(coalesce(string_agg(md5(row_to_json(s)::text), ',' ORDER BY md5(row_to_json(s)::text)), '')) FROM (
          SELECT id, user_id, ex, is_bot, bot_elo, bot_schedule, settled_at, result FROM duel_sessions
        ) s) AS sessions_h`,
  );

  const preDb = await PGlite.create();
  try {
    await preDb.exec('CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;');
    const idx12 = allFiles.indexOf(MIGRATION_0012);
    assert.ok(idx12 > 0);
    await applyMigrations(preDb, allFiles.slice(0, idx12 + 1));
    const preHashes = await functionHashes(preDb);

    const rollbackSql = fs.readFileSync(ROLLBACK_0013, 'utf8');
    await db.exec(rollbackSql);
    assert.deepEqual(await functionHashes(db), preHashes, 'rollback restores exact pre-0013 function MD5s');

    const colGone = await rows(
      `SELECT count(*)::int AS n FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'duel_sessions' AND column_name = 'bot_persona'`,
    );
    assert.equal(colGone[0].n, 0, 'bot_persona column dropped');
    const fnGone = await rows(
      `SELECT count(*)::int AS n FROM pg_proc WHERE proname = 'pb_bot_persona_schedule' AND pronamespace = 'public'::regnamespace`,
    );
    assert.equal(fnGone[0].n, 0, 'helper function dropped');

    const dataAfter = await rows(
      `SELECT
         (SELECT md5(coalesce(string_agg(md5(row_to_json(p)::text), ',' ORDER BY md5(row_to_json(p)::text)), '')) FROM profiles p) AS profiles_h,
         (SELECT md5(coalesce(string_agg(md5(row_to_json(s)::text), ',' ORDER BY md5(row_to_json(s)::text)), '')) FROM (
            SELECT id, user_id, ex, is_bot, bot_elo, bot_schedule, settled_at, result FROM duel_sessions
          ) s) AS sessions_h`,
    );
    assert.deepEqual(dataAfter, dataBefore, 'stable profile and session data unchanged');

    await db.exec(rollbackSql);
    assert.deepEqual(await functionHashes(db), preHashes, 'second rollback keeps exact pre-0013 function MD5s');

    const postBot = await call('pb_duel_start', [u, randomUUID(), 'push', true, 1000]);
    assert.equal(postBot.ok, true);
    assert.equal('botPersona' in postBot, false, 'legacy start shape restored');
    assertValidSchedule(postBot.schedule);
  } finally {
    await preDb.close();
  }
});
