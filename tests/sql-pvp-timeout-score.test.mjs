import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

const MIGRATION_0016 = '202612240016_pvp_timeout_scores.sql';
const ROLLBACK_0016 = path.resolve('supabase/rollback/202612240016_rollback.sql');
const FN_SIG = 'public.pb_report_match_duel(uuid,uuid,integer,integer,numeric,boolean,boolean,boolean)';

let db;
let tgSeq = 700000000;
const clients = [];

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

async function profile(uid) {
  return (await rows('SELECT * FROM public.profiles WHERE id = $1', [uid]))[0];
}

async function econSnapshot(uid) {
  return (await rows(
    'SELECT elo_rating, elo_push, wins, losses, duel_tickets, coins, xp FROM public.profiles WHERE id = $1',
    [uid],
  ))[0];
}

async function newUser(prefix, extra = {}) {
  const id = randomUUID();
  tgSeq += 1;
  await rows(
    `INSERT INTO public.profiles (
       id, username, telegram_id, elo_rating, elo_push, elo_squat, elo_situp,
       duel_tickets, duel_tickets_day, coins, xp, timezone
     ) VALUES (
       $1, $2, $3, $4, $5, $6, $6,
       $7, COALESCE($8::date, (now() AT TIME ZONE 'UTC')::date), $9, $10, $11
     )`,
    [
      id,
      `${prefix}_${id.slice(0, 8)}`,
      extra.tg ?? tgSeq,
      extra.elo ?? 1000,
      extra.push ?? 1000,
      extra.squat ?? 1000,
      extra.tickets ?? 10,
      extra.ticketsDay ?? null,
      extra.coins ?? 500,
      extra.xp ?? 0,
      extra.tz ?? 'Europe/Moscow',
    ],
  );
  return id;
}

async function makeP2P(a, b, stake = true, ex = 'push') {
  const mid = randomUUID();
  const ca = await call('pb_duel_match_create', [a, mid, ex, null, stake]);
  assert.equal(ca.ok, true);
  const jb = await call('pb_duel_match_join', [b, mid, null, stake]);
  assert.equal(jb.ok, true);
  assert.equal(jb.status, 'active');
  return { mid, ca, jb };
}

async function matchRow(mid) {
  return (await rows('SELECT * FROM public.duel_matches WHERE id = $1', [mid]))[0];
}

async function fnHash(client) {
  const r = await rowsOn(client, `SELECT md5(pg_get_functiondef('${FN_SIG}'::regprocedure)) AS h`);
  return r[0].h;
}

before(async () => {
  const dir = path.resolve('supabase/migrations');
  const allFiles = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
  assert.equal(allFiles.at(-1), MIGRATION_0016);
  db = await createMigratedDb(allFiles);
});

after(async () => {
  for (const c of clients.reverse()) {
    await c.close();
  }
});

test('0016 pb_report_match_duel ACL grants service_role EXECUTE and denies PUBLIC/anon/authenticated', async () => {
  const priv = await rows(`SELECT
    has_function_privilege('service_role', '${FN_SIG}', 'EXECUTE') AS sr,
    has_function_privilege('anon', '${FN_SIG}', 'EXECUTE') AS anon,
    has_function_privilege('authenticated', '${FN_SIG}', 'EXECUTE') AS auth,
    has_function_privilege('public', '${FN_SIG}', 'EXECUTE') AS pub`);
  assert.deepEqual(priv[0], { sr: true, anon: false, auth: false, pub: false });

  const sig = (await rows(`SELECT pg_get_function_identity_arguments('${FN_SIG}'::regprocedure) AS a`))[0].a;
  assert.equal(sig, 'p_user uuid, p_match_id uuid, p_my_score integer, p_opp_score integer, p_duration_sec numeric, p_surrender boolean, p_submit boolean, p_settle_timeout boolean');
});

test('Scenario 1: losing reporter 0:5 timeout poll settles 0:5 loss (no fabricated 1:0 win), late polls are idempotent', async () => {
  const a = await newUser('s1a', { tickets: 10, push: 1000 });
  const b = await newUser('s1b', { tickets: 10, push: 1000 });
  const { mid } = await makeP2P(a, b, true);

  await rows(`UPDATE public.duel_matches SET started_at = now() - interval '70 seconds' WHERE id = $1`, [mid]);
  const sub = await call('pb_report_match_duel', [a, mid, 0, 5, 60, false, true, false]);
  assert.equal(sub.waiting, true);
  assert.equal(sub.applied, false);

  const res = await call('pb_report_match_duel', [a, mid, 0, 5, 60, false, false, true]);
  assert.equal(res.applied, true);
  assert.equal(res.myResult, 'lose');
  assert.equal(Number(res.myScore), 0);
  assert.equal(Number(res.oppScore), 5);
  assert.equal(res.forfeit, true);
  assert.notEqual(res.cancelled, true);

  const m = await matchRow(mid);
  assert.equal(m.status, 'finished');
  assert.equal(Number(m.score1), 0);
  assert.equal(Number(m.score2), 5);
  assert.equal(m.winner_id, b);
  assert.equal(m.elo_applied, true);
  assert.equal(Number(m.p1_self), 0);
  assert.equal(Number(m.p1_opp), 5);

  const pubMatches = await rows('SELECT score1, score2, winner_id FROM public.matches WHERE room = $1', [`m_${mid}`]);
  assert.equal(pubMatches.length, 1);
  assert.equal(Number(pubMatches[0].score1), 0);
  assert.equal(Number(pubMatches[0].score2), 5);
  assert.equal(pubMatches[0].winner_id, b);

  const pa = await profile(a);
  const pb = await profile(b);
  assert.ok(Number(pa.elo_push) < 1000, `A elo_push should drop below 1000, got ${pa.elo_push}`);
  assert.ok(Number(pb.elo_push) > 1000, `B elo_push should rise above 1000, got ${pb.elo_push}`);
  assert.equal(Number(pa.wins), 0);
  assert.equal(Number(pa.losses), 1);
  assert.equal(Number(pb.wins), 1);

  const snapA = await econSnapshot(a);
  const snapB = await econSnapshot(b);
  const lateA = await call('pb_report_match_duel', [a, mid, 0, 5, 60, false, false, true]);
  assert.equal(lateA.myScore, 0);
  assert.equal(lateA.oppScore, 5);
  assert.equal(lateA.myResult, 'lose');
  assert.equal(lateA.forfeit, true);

  const lateB = await call('pb_report_match_duel', [b, mid, 5, 0, 60, false, true, true]);
  assert.equal(lateB.myScore, 5);
  assert.equal(lateB.oppScore, 0);
  assert.equal(lateB.myResult, 'win');
  assert.equal(lateB.forfeit, true);

  assert.deepEqual(await econSnapshot(a), snapA);
  assert.deepEqual(await econSnapshot(b), snapB);
  assert.equal(Number((await rows('SELECT count(*)::int AS n FROM public.matches WHERE room = $1', [`m_${mid}`]))[0].n), 1);
});

test('Scenario 2: cron pb_cleanup_stale_duels settles slot-2 reporter pair and late polls carry forfeit: true', async () => {
  const a = await newUser('s2a', { tickets: 10, push: 1000 });
  const b = await newUser('s2b', { tickets: 10, push: 1000 });
  const { mid } = await makeP2P(a, b, true);
  await rows(`UPDATE public.duel_matches SET started_at = now() - interval '80 seconds' WHERE id = $1`, [mid]);

  const sub = await call('pb_report_match_duel', [b, mid, 0, 5, 60, false, true, false]);
  assert.equal(sub.waiting, true);

  const clean = await call('pb_cleanup_stale_duels', []);
  assert.ok(clean.matchesFinalized >= 1);

  const m = await matchRow(mid);
  assert.equal(m.status, 'finished');
  assert.equal(Number(m.score1), 5);
  assert.equal(Number(m.score2), 0);
  assert.equal(m.winner_id, a);
  assert.equal(m.elo_applied, true);

  const lateB = await call('pb_report_match_duel', [b, mid, 0, 5, 60, false, false, true]);
  assert.equal(lateB.applied, true);
  assert.equal(lateB.myResult, 'lose');
  assert.equal(Number(lateB.myScore), 0);
  assert.equal(Number(lateB.oppScore), 5);
  assert.equal(lateB.forfeit, true);

  const lateA = await call('pb_report_match_duel', [a, mid, 5, 0, 60, false, false, true]);
  assert.equal(lateA.myResult, 'win');
  assert.equal(Number(lateA.myScore), 5);
  assert.equal(Number(lateA.oppScore), 0);
  assert.equal(lateA.forfeit, true);

  assert.ok(Number((await profile(b)).elo_push) < 1000);
  assert.ok(Number((await profile(a)).elo_push) > 1000);
});

test('Scenario 3: winning reporter 15:8 timeout keeps exact reported score (not 15:0)', async () => {
  const a = await newUser('s3a', { tickets: 10, push: 1000 });
  const b = await newUser('s3b', { tickets: 10, push: 1000 });
  const { mid } = await makeP2P(a, b, true);
  await rows(`UPDATE public.duel_matches SET started_at = now() - interval '70 seconds' WHERE id = $1`, [mid]);

  const sub = await call('pb_report_match_duel', [a, mid, 15, 8, 60, false, true, false]);
  assert.equal(sub.waiting, true);

  const res = await call('pb_report_match_duel', [a, mid, 15, 8, 60, false, false, true]);
  assert.equal(res.applied, true);
  assert.equal(res.myResult, 'win');
  assert.equal(Number(res.myScore), 15);
  assert.equal(Number(res.oppScore), 8);
  assert.equal(res.forfeit, true);

  const m = await matchRow(mid);
  assert.equal(Number(m.score1), 15);
  assert.equal(Number(m.score2), 8);
  assert.equal(m.winner_id, a);

  const lateB = await call('pb_report_match_duel', [b, mid, 8, 15, 60, false, false, true]);
  assert.equal(lateB.myResult, 'lose');
  assert.equal(Number(lateB.myScore), 8);
  assert.equal(Number(lateB.oppScore), 15);
  assert.equal(lateB.forfeit, true);
});

test('Scenario 4: inflated score is still rejected with bad result at timeout and never stored', async () => {
  const a = await newUser('s4a', { tickets: 10, push: 1000 });
  const b = await newUser('s4b', { tickets: 10, push: 1000 });
  const { mid } = await makeP2P(a, b, true);
  await rows(`UPDATE public.duel_matches SET started_at = now() - interval '70 seconds' WHERE id = $1`, [mid]);

  await assert.rejects(
    () => call('pb_report_match_duel', [a, mid, 150, 0, 60, false, true, true]),
    /bad result/,
  );

  const m = await matchRow(mid);
  assert.equal(m.p1_self, null);
  assert.equal(m.p1_opp, null);
  assert.equal(m.status, 'active');
});

test('rollback restores exact pre-0016 pg_get_functiondef hash and is idempotent', async () => {
  const dir = path.resolve('supabase/migrations');
  const allFiles = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
  const preFiles = allFiles.filter((f) => f !== MIGRATION_0016);
  const rdb = await createMigratedDb(preFiles);

  const preHash = await fnHash(rdb);
  await rdb.exec(fs.readFileSync(path.resolve('supabase/migrations', MIGRATION_0016), 'utf8'));
  const postHash = await fnHash(rdb);
  assert.notEqual(postHash, preHash);

  const rollbackSql = fs.readFileSync(ROLLBACK_0016, 'utf8');
  await rdb.exec(rollbackSql);
  assert.equal(await fnHash(rdb), preHash);

  await rdb.exec(rollbackSql);
  assert.equal(await fnHash(rdb), preHash);

  const priv = await rowsOn(rdb, `SELECT
    has_function_privilege('service_role', '${FN_SIG}', 'EXECUTE') AS sr,
    has_function_privilege('anon', '${FN_SIG}', 'EXECUTE') AS anon`);
  assert.deepEqual(priv[0], { sr: true, anon: false });
});
