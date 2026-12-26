import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

const MIGRATION_0012 = '202612240012_release_blockers.sql';
const ROLLBACK_0012 = 'supabase/rollback/202612240012_rollback.sql';
const REPLACE_SIGS = [
  'public.pb_finish_bot_duel(uuid, uuid, text, integer, integer, numeric, boolean)',
  'public.pb_report_match_duel(uuid, uuid, integer, integer, numeric, boolean, boolean, boolean)',
  'public.pb_duel_match_create(uuid, uuid, text, uuid, boolean)',
  'public.pb_duel_match_join(uuid, uuid, uuid, boolean)',
  'public.pb_cleanup_stale_duels()',
  'public.pb_room_relay_sync(uuid, text, bigint, jsonb)',
  'public.pb_credit_duel_payment(text, text, bigint)',
];
const NEW_SIGS = [
  'public.pb_claim_bot_update(bigint, integer)',
  'public.pb_finish_bot_update(bigint, uuid, boolean, text)',
];
const REPLACED_NAMES = [
  'pb_finish_bot_duel', 'pb_report_match_duel', 'pb_duel_match_create', 'pb_duel_match_join',
  'pb_cleanup_stale_duels', 'pb_room_relay_sync', 'pb_credit_duel_payment',
];

let db;
let tgSeq = 995000000;
let updateIdSeq = 710000000;

function nextUpdateId() {
  updateIdSeq += 1;
  return updateIdSeq;
}

async function rows(sql, params = []) {
  return (await db.query(sql, params)).rows;
}

async function call(fn, args = []) {
  const placeholders = args.map((_, i) => `$${i + 1}`).join(', ');
  const r = await rows(`SELECT public.${fn}(${placeholders}) AS result`, args);
  return r[0]?.result;
}

async function profile(uid) {
  return (await rows('SELECT * FROM public.profiles WHERE id = $1', [uid]))[0];
}

async function econProfile(uid) {
  return (await rows(
    `SELECT coins::int, xp::int, elo_rating::int, elo_push::int, elo_squat::int, elo_situp::int,
            streak_current::int, wins::int, losses::int, games_played::int, duel_tickets::int
       FROM public.profiles WHERE id = $1`,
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
       $1, $2, $3, $4, $5, $6, $7,
       $8, (now() AT TIME ZONE 'UTC')::date, $9, $10, 'Europe/Moscow'
     )`,
    [
      id,
      `${prefix}_${id.slice(0, 8)}`,
      extra.tg ?? tgSeq,
      extra.elo ?? 1000,
      extra.push ?? 1000,
      extra.squat ?? 1000,
      extra.situp ?? 1000,
      extra.tickets ?? 20,
      extra.coins ?? 500,
      extra.xp ?? 0,
    ],
  );
  return id;
}

async function startBot(u, { ageSec = 0, botElo = 400, schedule = null, daily = false, ex = 'push' } = {}) {
  const sid = randomUUID();
  const st = daily
    ? await call('pb_daily_bot_start', [u, sid, ex, botElo])
    : await call('pb_duel_start', [u, sid, ex, true, botElo]);
  assert.equal(st.ok, true, 'bot session start');
  if (schedule) {
    await rows('UPDATE public.duel_sessions SET bot_schedule = $2::jsonb WHERE id = $1', [sid, JSON.stringify(schedule)]);
  }
  if (ageSec > 0) {
    await rows(`UPDATE public.duel_sessions SET created_at = now() - ($2::numeric * interval '1 second') WHERE id = $1`, [sid, ageSec]);
  }
  return sid;
}

async function makeP2P(a, b, stake = true) {
  const mid = randomUUID();
  const ca = await call('pb_duel_match_create', [a, mid, 'push', null, stake]);
  assert.equal(ca.ok, true, 'match create');
  const jb = await call('pb_duel_match_join', [b, mid, null, stake]);
  assert.equal(jb.ok, true, 'match join');
  return { mid, ca, jb };
}

async function syncRelay(user, room, since = 0, outbox = []) {
  const r = await rows(
    'SELECT public.pb_room_relay_sync($1::uuid, $2::text, $3::bigint, $4::jsonb) AS result',
    [user, room, since, JSON.stringify(outbox)],
  );
  return r[0].result;
}

function newRoom() {
  return 'b' + randomUUID().replace(/-/g, '').slice(0, 15);
}

async function assertCleanAcl(targetDb) {
  const q = async (sql, params = []) => (await targetDb.query(sql, params)).rows;
  const missingRls = await q(`
    SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'r' AND NOT c.relrowsecurity`);
  assert.deepEqual(missingRls, []);
  assert.deepEqual(await q(`SELECT policyname FROM pg_policies WHERE schemaname = 'public'`), []);
  assert.deepEqual(await q(`
    SELECT grantee, table_name, privilege_type FROM information_schema.role_table_grants
    WHERE table_schema = 'public' AND grantee IN ('anon', 'authenticated', 'PUBLIC')`), []);
  const fns = await q(`
    SELECT p.oid, p.proname,
      EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl
              WHERE acl.grantee = 0 AND acl.privilege_type = 'EXECUTE') AS public_exec
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public'`);
  for (const fn of fns) {
    assert.equal(fn.public_exec, false, `PUBLIC EXECUTE on ${fn.proname}`);
    const priv = await q(
      `SELECT has_function_privilege('anon', $1::oid, 'EXECUTE') AS a,
              has_function_privilege('authenticated', $1::oid, 'EXECUTE') AS au,
              has_function_privilege('service_role', $1::oid, 'EXECUTE') AS s`,
      [fn.oid],
    );
    assert.deepEqual(priv[0], { a: false, au: false, s: true }, fn.proname);
  }
}

before(async () => {
  db = await PGlite.create();
  await db.exec('CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;');
  const dir = path.resolve('supabase/migrations');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
  assert.equal(files.at(-1), '202612240016_pvp_timeout_scores.sql');
  for (const file of files) {
    await db.exec(fs.readFileSync(path.join(dir, file), 'utf8'));
  }
});

after(async () => {
  await db?.close();
});

test('bot surrender matrix at ages 0/39/41/45/60s gives ELO-only loss, zero coins/XP/streak, one match row and idempotent replay', async () => {
  for (const age of [0, 39, 41, 45, 60]) {
    const u = await newUser(`sur${age}`, { tickets: 10, push: 1200, elo: 1100, coins: 500, xp: 40 });
    const sid = await startBot(u, { ageSec: age, botElo: 400 });
    const beforeP = await econProfile(u);
    const ticketsAfterStart = beforeP.duel_tickets;
    const dur = age === 0 ? 0 : age;

    const fin = await call('pb_finish_bot_duel', [u, sid, 'push', 0, 0, dur, true]);
    assert.equal(fin.ok, true, `age ${age}`);
    assert.equal(fin.applied, true);
    assert.equal(fin.myResult, 'lose');
    assert.equal(fin.myScore, 0);
    assert.ok(fin.oppScore > 0);
    assert.ok(fin.delta < 0, `negative ELO delta at age ${age}`);
    assert.equal(fin.ticketsDelta, 0);
    assert.equal(Number(fin.duelTickets), ticketsAfterStart);

    const p = await econProfile(u);
    assert.equal(p.coins, beforeP.coins, `coins age ${age}`);
    assert.equal(p.xp, beforeP.xp, `xp age ${age}`);
    assert.equal(p.streak_current, beforeP.streak_current, `streak age ${age}`);
    assert.equal(p.elo_push, beforeP.elo_push + fin.delta);
    assert.equal(p.losses, beforeP.losses + 1);
    assert.equal(p.games_played, beforeP.games_played + 1);
    assert.equal(p.wins, beforeP.wins);
    assert.equal(p.duel_tickets, ticketsAfterStart);

    assert.equal((await rows('SELECT count(*)::int AS n FROM public.streak_days WHERE user_id = $1', [u]))[0].n, 0);
    assert.equal((await rows('SELECT count(*)::int AS n FROM public.user_achievements WHERE user_id = $1', [u]))[0].n, 0);
    const mRows = await rows(`SELECT score1, score2, status, elo_applied FROM public.matches WHERE room = $1`, [`bot_${sid}`]);
    assert.equal(mRows.length, 1);
    assert.equal(Number(mRows[0].score1), 0);
    assert.ok(Number(mRows[0].score2) > Number(mRows[0].score1));
    assert.equal(mRows[0].status, 'finished');
    const sRow = (await rows('SELECT settled_at, result, ticket_delta FROM public.duel_sessions WHERE id = $1', [sid]))[0];
    assert.ok(sRow.settled_at);
    assert.equal(sRow.result, 'lose');
    assert.equal(Number(sRow.ticket_delta), 0);

    const econSnap = await econProfile(u);
    for (const replayArgs of [
      [u, sid, 'push', 200, 0, 60, false],
      [u, sid, 'push', 250, 0, 1, true],
    ]) {
      const again = await call('pb_finish_bot_duel', replayArgs);
      assert.equal(again.alreadySettled, true);
      assert.equal(again.myScore, fin.myScore);
      assert.equal(again.oppScore, fin.oppScore);
      assert.equal(again.myResult, fin.myResult);
      assert.equal(again.ticketsDelta, 0);
      assert.deepEqual(await econProfile(u), econSnap);
      assert.equal((await rows('SELECT count(*)::int AS n FROM public.matches WHERE room = $1', [`bot_${sid}`]))[0].n, 1);
    }
  }

  const uf = await newUser('surfree', { tickets: 7, push: 1000, coins: 200, xp: 5 });
  const sidF = await startBot(uf, { ageSec: 55, daily: true, botElo: 400 });
  const finF = await call('pb_finish_bot_duel', [uf, sidF, 'push', 0, 0, 50, true]);
  assert.equal(finF.ok, true);
  assert.equal(finF.ticketsDelta, 0);
  assert.equal((await profile(uf)).duel_tickets, 7);
  assert.equal(Number((await profile(uf)).coins), 200);
});

test('bot surrender 45s with 250 caps score by server tempo, 45s normal finish with 0 gives no rewards, honest 60s finish rewards once', async () => {
  const uCap = await newUser('cap250', { tickets: 10, push: 1300, elo: 1200, coins: 500, xp: 0 });
  const sidCap = await startBot(uCap, { ageSec: 45, botElo: 400 });
  const finCap = await call('pb_finish_bot_duel', [uCap, sidCap, 'push', 250, 0, 45, true]);
  assert.equal(finCap.ok, true);
  assert.equal(finCap.myResult, 'lose');
  assert.ok(finCap.myScore >= 12 && finCap.myScore <= 85, `capped score ${finCap.myScore}`);
  assert.ok(finCap.oppScore > finCap.myScore);
  const mCap = (await rows(`SELECT score1, score2 FROM public.matches WHERE room = $1`, [`bot_${sidCap}`]))[0];
  assert.equal(Number(mCap.score1), finCap.myScore);
  assert.ok(Number(mCap.score1) <= 85);
  const pCap = await econProfile(uCap);
  assert.equal(pCap.coins, 500);
  assert.equal(pCap.xp, 0);
  assert.equal(pCap.streak_current, 0);
  assert.equal(pCap.losses, 1);

  const uZeroAge = await newUser('cap0', { tickets: 10, push: 1200, coins: 500, xp: 0 });
  const sidZeroAge = await startBot(uZeroAge, { ageSec: 0, botElo: 400 });
  const finZeroAge = await call('pb_finish_bot_duel', [uZeroAge, sidZeroAge, 'push', 250, 0, 0, true]);
  assert.equal(finZeroAge.myScore, 12);
  assert.equal(finZeroAge.myResult, 'lose');
  assert.equal(finZeroAge.oppScore, 13);

  const u0 = await newUser('fin0', { tickets: 10, push: 1200, coins: 500, xp: 0 });
  const sid0 = await startBot(u0, { ageSec: 45, botElo: 400 });
  const fin0 = await call('pb_finish_bot_duel', [u0, sid0, 'push', 0, 0, 45, false]);
  assert.equal(fin0.ok, true);
  assert.equal(fin0.myResult, 'lose');
  assert.equal(fin0.myScore, 0);
  const p0 = await econProfile(u0);
  assert.equal(p0.coins, 500);
  assert.equal(p0.xp, 0);
  assert.equal(p0.streak_current, 0);
  assert.equal(p0.duel_tickets, 9);
  assert.equal((await rows('SELECT count(*)::int AS n FROM public.streak_days WHERE user_id = $1', [u0]))[0].n, 0);

  const uHonest = await newUser('honest', { tickets: 10, push: 1000, elo: 1000, coins: 500, xp: 0 });
  const sched10 = [2000, 5000, 8000, 11000, 14000, 17000, 20000, 23000, 26000, 29000];
  const sidH = await startBot(uHonest, { ageSec: 65, botElo: 400, schedule: sched10 });
  const beforeH = await econProfile(uHonest);
  const finH = await call('pb_finish_bot_duel', [uHonest, sidH, 'push', 50, 0, 60, false]);
  assert.equal(finH.ok, true);
  assert.equal(finH.myResult, 'win');
  assert.equal(finH.myScore, 50);
  assert.equal(finH.oppScore, 10);
  const afterH = await econProfile(uHonest);
  assert.ok(afterH.coins >= beforeH.coins + 25, `coins ${beforeH.coins} -> ${afterH.coins}`);
  assert.ok(afterH.xp > beforeH.xp, `xp ${beforeH.xp} -> ${afterH.xp}`);
  assert.ok(afterH.streak_current > beforeH.streak_current);
  assert.equal((await rows('SELECT count(*)::int AS n FROM public.streak_days WHERE user_id = $1', [uHonest]))[0].n, 1);
});

test('bot finish rejects invalid score/duration with full rollback and handles 5 parallel identical finishes once', async () => {
  const cases = [
    { label: 'score -1', age: 10, args: (u, sid) => [u, sid, 'push', -1, 0, 10, true], err: /bad result/ },
    { label: 'score NULL', age: 10, args: (u, sid) => [u, sid, 'push', null, 0, 10, true], err: /bad result/ },
    { label: 'score 251', age: 10, args: (u, sid) => [u, sid, 'push', 251, 0, 10, true], err: /bad result/ },
    { label: 'duration -1', age: 10, args: (u, sid) => [u, sid, 'push', 1, 0, -1, true], err: /bad duration/ },
    { label: 'duration NULL', age: 10, args: (u, sid) => [u, sid, 'push', 1, 0, null, true], err: /bad duration/ },
    { label: 'duration > age+15 surrender', age: 15, args: (u, sid) => [u, sid, 'push', 2, 0, 40, true], err: /bad duration/ },
    { label: 'duration > 3600 surrender', age: 10, args: (u, sid) => [u, sid, 'push', 2, 0, 3601, true], err: /bad duration/ },
    { label: 'normal duration 20s at age 10s', age: 10, args: (u, sid) => [u, sid, 'push', 2, 0, 20, false], err: /bad duration/ },
  ];
  for (const c of cases) {
    const u = await newUser('badbot', { tickets: 10, push: 1100, coins: 500, xp: 0 });
    const sid = await startBot(u, { ageSec: c.age, botElo: 400 });
    const beforeP = await econProfile(u);
    await assert.rejects(() => call('pb_finish_bot_duel', c.args(u, sid)), c.err, c.label);
    assert.deepEqual(await econProfile(u), beforeP, `profile rollback for ${c.label}`);
    assert.equal((await rows('SELECT settled_at FROM public.duel_sessions WHERE id = $1', [sid]))[0].settled_at, null);
    assert.equal((await rows(`SELECT count(*)::int AS n FROM public.matches WHERE room = $1`, [`bot_${sid}`]))[0].n, 0);
  }

  const uNaN = await newUser('badnan', { tickets: 10 });
  const sidNaN = await startBot(uNaN, { ageSec: 10, botElo: 400 });
  await assert.rejects(
    () => rows('SELECT public.pb_finish_bot_duel($1::uuid, $2::uuid, \'push\', 2, 0, \'NaN\'::numeric, true)', [uNaN, sidNaN]),
    /bad duration/,
  );
  assert.equal((await rows('SELECT settled_at FROM public.duel_sessions WHERE id = $1', [sidNaN]))[0].settled_at, null);

  const uPar = await newUser('par5', { tickets: 10, push: 1000, elo: 1000, coins: 500, xp: 0 });
  const sched10 = [2000, 5000, 8000, 11000, 14000, 17000, 20000, 23000, 26000, 29000];
  const sidPar = await startBot(uPar, { ageSec: 65, botElo: 400, schedule: sched10 });
  const beforeP = await econProfile(uPar);
  const results = await Promise.all(Array.from({ length: 5 }, () => call('pb_finish_bot_duel', [uPar, sidPar, 'push', 50, 0, 60, false])));
  assert.ok(results.every((r) => r.ok === true && r.myScore === 50));
  assert.equal(results.filter((r) => r.alreadySettled !== true).length, 1);
  const afterP = await econProfile(uPar);
  assert.equal(afterP.games_played, beforeP.games_played + 1);
  assert.equal(afterP.wins, beforeP.wins + 1);
  assert.ok(afterP.coins >= beforeP.coins + 25 && afterP.coins < beforeP.coins + 60);
  assert.equal((await rows(`SELECT count(*)::int AS n FROM public.matches WHERE room = $1`, [`bot_${sidPar}`]))[0].n, 1);
});

test('pb_claim_bot_update and pb_finish_bot_update implement atomic lease, failure retry, stale-token guard, and strict ACL', async () => {
  const uidUpd = nextUpdateId();
  assert.deepEqual(await rows('SELECT public.pb_claim_bot_update(NULL::bigint) AS r').then((r) => r[0].r), { outcome: 'invalid' });
  assert.deepEqual(await call('pb_claim_bot_update', [-5, 60]), { outcome: 'invalid' });

  const c1 = await call('pb_claim_bot_update', [uidUpd, 60]);
  assert.equal(c1.outcome, 'process');
  assert.match(c1.token, /^[0-9a-f-]{36}$/);
  assert.deepEqual(await call('pb_claim_bot_update', [uidUpd, 60]), { outcome: 'busy' });
  assert.equal(await call('pb_finish_bot_update', [uidUpd, randomUUID(), true, null]), false);

  assert.equal(await call('pb_finish_bot_update', [uidUpd, c1.token, false, 'x'.repeat(250)]), true);
  const failedRow = (await rows('SELECT status, last_error, length(last_error) AS err_len FROM public.bot_webhook_updates WHERE update_id = $1', [uidUpd]))[0];
  assert.equal(failedRow.status, 'failed');
  assert.equal(Number(failedRow.err_len), 200);

  const c2 = await call('pb_claim_bot_update', [uidUpd, 60]);
  assert.equal(c2.outcome, 'process');
  assert.notEqual(c2.token, c1.token);
  assert.equal(await call('pb_finish_bot_update', [uidUpd, c1.token, true, null]), false);
  const stillProcessing = (await rows('SELECT status, claim_token::text AS tok FROM public.bot_webhook_updates WHERE update_id = $1', [uidUpd]))[0];
  assert.equal(stillProcessing.status, 'processing');
  assert.equal(stillProcessing.tok, c2.token);

  await rows(`UPDATE public.bot_webhook_updates SET lease_until = now() - interval '1 second' WHERE update_id = $1`, [uidUpd]);
  const c3 = await call('pb_claim_bot_update', [uidUpd, 99999]);
  assert.equal(c3.outcome, 'process');
  assert.notEqual(c3.token, c2.token);
  assert.equal(await call('pb_finish_bot_update', [uidUpd, c2.token, true, null]), false);

  const leaseInfo = (await rows(`SELECT extract(epoch FROM (lease_until - now()))::int AS lease_s, attempts::int FROM public.bot_webhook_updates WHERE update_id = $1`, [uidUpd]))[0];
  assert.ok(Number(leaseInfo.lease_s) >= 290 && Number(leaseInfo.lease_s) <= 301, `lease clamp upper ${leaseInfo.lease_s}`);
  assert.ok(Number(leaseInfo.attempts) >= 3);

  assert.equal(await call('pb_finish_bot_update', [uidUpd, c3.token, true, null]), true);
  assert.deepEqual(await call('pb_claim_bot_update', [uidUpd, 60]), { outcome: 'done' });

  const shortLeaseId = nextUpdateId();
  await call('pb_claim_bot_update', [shortLeaseId, 1]);
  const shortLease = (await rows(`SELECT extract(epoch FROM (lease_until - now()))::int AS s FROM public.bot_webhook_updates WHERE update_id = $1`, [shortLeaseId]))[0];
  assert.ok(Number(shortLease.s) >= 14 && Number(shortLease.s) <= 16, `lease clamp lower ${shortLease.s}`);

  const rls = (await rows(`SELECT relrowsecurity FROM pg_class WHERE oid = 'public.bot_webhook_updates'::regclass`))[0];
  assert.equal(rls.relrowsecurity, true);
  assert.deepEqual(await rows(`SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = 'bot_webhook_updates'`), []);

  for (const sig of [...NEW_SIGS]) {
    const p = (await rows(
      `SELECT has_function_privilege('service_role', $1, 'EXECUTE') AS s,
              has_function_privilege('anon', $1, 'EXECUTE') AS a,
              has_function_privilege('authenticated', $1, 'EXECUTE') AS au`,
      [sig],
    ))[0];
    assert.deepEqual(p, { s: true, a: false, au: false }, sig);
  }

  for (const role of ['anon', 'authenticated']) {
    await db.exec(`SET ROLE ${role}`);
    try {
      await assert.rejects(() => rows('SELECT * FROM public.bot_webhook_updates LIMIT 1'), /permission denied/i);
      await assert.rejects(() => call('pb_claim_bot_update', [nextUpdateId(), 60]), /permission denied/i);
      await assert.rejects(() => call('pb_finish_bot_update', [uidUpd, c3.token, true, null]), /permission denied/i);
    } finally {
      await db.exec('RESET ROLE');
    }
  }
});

test('pb_credit_duel_payment checks ledger charge_id before paid_at while keeping legacy unknown-charge replay and payer guards', async () => {
  const u = await newUser('payord', { tickets: 3, tg: 981234567 });
  const tg = Number((await profile(u)).telegram_id);
  const payA = 'duel_payord_a_' + u.slice(0, 8);
  const payB = 'duel_payord_b_' + u.slice(0, 8);
  await rows('INSERT INTO public.duel_invoices (payload, user_id, tickets, stars) VALUES ($1, $3, 5, 50), ($2, $3, 15, 120)', [payA, payB, u]);
  const chgA = 'chg_ord_a_' + u.slice(0, 8);
  const chgB = 'chg_ord_b_' + u.slice(0, 8);

  const rA = await call('pb_credit_duel_payment', [payA, chgA, tg]);
  assert.equal(rA.ok, true);
  assert.equal(rA.duelTickets, 8);
  const rB = await call('pb_credit_duel_payment', [payB, chgB, tg]);
  assert.equal(rB.ok, true);
  assert.equal(rB.duelTickets, 23);

  const cross = await call('pb_credit_duel_payment', [payA, chgB, tg]);
  assert.deepEqual(cross, { ok: false, error: 'charge_used' });
  assert.equal(Number((await profile(u)).duel_tickets), 23);
  assert.equal((await rows('SELECT count(*)::int AS n FROM public.duel_payment_credits WHERE charge_id IN ($1, $2)', [chgA, chgB]))[0].n, 2);

  const sameA = await call('pb_credit_duel_payment', [payA, chgA, tg]);
  assert.equal(sameA.ok, true);
  assert.equal(sameA.already, true);
  assert.equal(Number(sameA.tickets), 5);
  assert.equal(Number(sameA.duelTickets), 23);

  const newOnPaid = await call('pb_credit_duel_payment', [payA, 'chg_ord_unknown_' + u.slice(0, 8), tg]);
  assert.deepEqual(newOnPaid, { ok: true, already: true, tickets: 5, duelTickets: 23 });
  assert.equal(Number((await profile(u)).duel_tickets), 23);

  assert.deepEqual(await call('pb_credit_duel_payment', [payA, chgB, tg + 1]), { ok: false, error: 'wrong_payer' });
  assert.deepEqual(await call('pb_credit_duel_payment', [payA, 'abc', tg]), { ok: false, error: 'bad_charge' });
  assert.deepEqual(await call('pb_credit_duel_payment', [payA, chgB, null]), { ok: false, error: 'wrong_payer' });
  assert.equal(Number((await profile(u)).duel_tickets), 23);
});

test('relay: live member never receives >2m messages, pre-SELECT prune works, other room old rows untouched', async () => {
  const room = newRoom();
  const otherRoom = newRoom();
  const a = randomUUID();
  const b = randomUUID();
  await syncRelay(a, room, 0, []);
  await syncRelay(b, room, 0, []);

  await rows(
    `INSERT INTO public.room_relay_messages (room_key, user_id, msg, created_at) VALUES
      ($1, $3, '{"t":"n","_rid":"old:1","n":1}'::jsonb, now() - interval '5 minutes'),
      ($1, $3, '{"t":"n","_rid":"fresh:1","n":2}'::jsonb, now()),
      ($2, $3, '{"t":"n","_rid":"otherold:1","n":3}'::jsonb, now() - interval '5 minutes')`,
    [room, otherRoom, b],
  );
  const freshId = Number((await rows(`SELECT id::int AS id FROM public.room_relay_messages WHERE room_key = $1 AND msg->>'_rid' = 'fresh:1'`, [room]))[0].id);
  assert.ok(freshId > 1);

  const r = await syncRelay(a, room, freshId - 1, []);
  assert.equal(r.ok, true);
  assert.deepEqual(r.messages.map((m) => m.msg._rid), ['fresh:1']);
  const left = await rows('SELECT msg->>\'_rid\' AS rid FROM public.room_relay_messages WHERE room_key IN ($1, $2) ORDER BY id', [room, otherRoom]);
  assert.deepEqual(left.map((x) => x.rid), ['fresh:1', 'otherold:1']);
});

test('relay: eviction and rejoin with old since gets rejoined=true and no backlog, live member still receives fresh peer messages', async () => {
  const room = newRoom();
  const a = randomUUID();
  const b = randomUUID();
  const c = randomUUID();

  const aInit = await syncRelay(a, room, 0, [{ t: 'hi', _rid: 'a:hi0' }]);
  assert.equal(aInit.ok, true);
  const aCursor = Number(aInit.lastId);
  assert.ok(aCursor > 0);
  const bInit = await syncRelay(b, room, 0, [{ t: 'hi', _rid: 'b:hi0' }]);
  assert.equal(bInit.ok, true);
  const bOldSince = Number(bInit.lastId);
  assert.ok(bOldSince > 0);

  await rows(`UPDATE public.room_relay_participants SET last_seen_at = now() - interval '2 minutes' WHERE room_key = $1 AND user_id = $2`, [room, b]);
  const cJoin = await syncRelay(c, room, 0, [{ t: 'n', _rid: 'c:hello', n: 3 }]);
  assert.equal(cJoin.ok, true);
  const cNext = await syncRelay(c, room, Number(cJoin.lastId), [{ t: 'n', _rid: 'c:msg2', n: 7 }]);
  assert.equal(cNext.ok, true);

  await rows(`UPDATE public.room_relay_participants SET last_seen_at = now() - interval '2 minutes' WHERE room_key = $1 AND user_id = $2`, [room, c]);
  await rows(`UPDATE public.room_relay_participants SET last_seen_at = now() WHERE room_key = $1 AND user_id = $2`, [room, a]);

  const bRejoin = await syncRelay(b, room, bOldSince, [{ t: 'n', _rid: 'b:rejoin', n: 5 }]);
  assert.equal(bRejoin.ok, true);
  assert.equal(bRejoin.rejoined, true);
  assert.deepEqual(bRejoin.messages, []);
  const bOwn = (await rows(`SELECT max(id)::int AS m FROM public.room_relay_messages WHERE room_key = $1 AND user_id = $2`, [room, b]))[0].m;
  assert.ok(Number(bRejoin.lastId) >= Number(bOwn));

  const bNext = await syncRelay(b, room, Number(bRejoin.lastId), []);
  assert.equal(bNext.ok, true);
  assert.equal(bNext.rejoined, false);

  const aPoll = await syncRelay(a, room, aCursor, []);
  assert.equal(aPoll.ok, true);
  const rids = aPoll.messages.map((m) => m.msg._rid);
  assert.ok(rids.includes('c:hello') && rids.includes('c:msg2') && rids.includes('b:rejoin'), `live member rids: ${rids.join(',')}`);

  const cnt = (await rows('SELECT count(*)::int AS n FROM public.room_relay_participants WHERE room_key = $1', [room]))[0].n;
  assert.ok(cnt <= 2);
});

test('relay: _rid dedup across batch and across calls without unique index, and room_full drops third member outbox', async () => {
  const room = newRoom();
  const d = randomUUID();
  const r1 = await syncRelay(d, room, 0, [
    { t: 'n', _rid: 'dup:1', n: 1 },
    { t: 'n', _rid: 'dup:1', n: 2 },
  ]);
  assert.equal(r1.ok, true);
  const rows1 = await rows(`SELECT msg FROM public.room_relay_messages WHERE room_key = $1 AND msg->>'_rid' = 'dup:1'`, [room]);
  assert.equal(rows1.length, 1);
  assert.equal(Number(rows1[0].msg.n), 1);

  const r2 = await syncRelay(d, room, Number(r1.lastId), [{ t: 'n', _rid: 'dup:1', n: 3 }]);
  assert.equal(r2.ok, true);
  const rows2 = await rows(`SELECT msg FROM public.room_relay_messages WHERE room_key = $1 AND msg->>'_rid' = 'dup:1'`, [room]);
  assert.equal(rows2.length, 1);
  assert.equal(Number(rows2[0].msg.n), 1);

  const room2 = newRoom();
  const u1 = randomUUID(); const u2 = randomUUID(); const u3 = randomUUID();
  assert.equal((await syncRelay(u1, room2, 0, [])).ok, true);
  assert.equal((await syncRelay(u2, room2, 0, [])).ok, true);
  const full = await syncRelay(u3, room2, 5, [{ t: 'surrender', _rid: 'u3:evil' }]);
  assert.equal(full.ok, false);
  assert.equal(full.error, 'room_full');
  assert.deepEqual(full.messages, []);
  assert.equal((await rows('SELECT count(*)::int AS n FROM public.room_relay_messages WHERE room_key = $1 AND user_id = $2', [room2, u3]))[0].n, 0);
  assert.equal((await rows('SELECT count(*)::int AS n FROM public.room_relay_participants WHERE room_key = $1', [room2]))[0].n, 2);
});

test('PvP create/join: friendly started_at NULL on create, unconditional started_at on join, 45s new-guest match_expired and guest rejoin', async () => {
  const a = await newUser('crA', { tickets: 10 });
  const b = await newUser('crB', { tickets: 10 });
  const c = await newUser('crC', { tickets: 10 });

  const midF = randomUUID();
  await call('pb_duel_match_create', [a, midF, 'push', null, false]);
  assert.equal((await rows('SELECT started_at FROM public.duel_matches WHERE id = $1', [midF]))[0].started_at, null);
  await rows(`UPDATE public.duel_matches SET started_at = now() - interval '5 minutes' WHERE id = $1`, [midF]);
  assert.equal((await call('pb_duel_match_join', [b, midF, null, false])).ok, true);
  const stAfterJoin = (await rows('SELECT started_at FROM public.duel_matches WHERE id = $1', [midF]))[0].started_at;
  assert.ok(Date.now() - new Date(stAfterJoin).getTime() < 10_000, 'join overwrote stale started_at with now()');

  const midOld = randomUUID();
  await call('pb_duel_match_create', [a, midOld, 'push', null, true]);
  await rows(`UPDATE public.duel_matches SET created_at = now() - interval '50 seconds' WHERE id = $1`, [midOld]);
  const bTicketsBeforeExpired = Number((await profile(b)).duel_tickets);
  const expired = await call('pb_duel_match_join', [b, midOld, null, true]);
  assert.deepEqual(expired, { ok: false, error: 'match_expired' });
  const mOldRow = (await rows('SELECT player2_id, status, p2_session_id FROM public.duel_matches WHERE id = $1', [midOld]))[0];
  assert.equal(mOldRow.player2_id, null);
  assert.equal(mOldRow.status, 'waiting');
  assert.equal(Number((await profile(b)).duel_tickets), bTicketsBeforeExpired, 'expired join spent no ticket');

  const { mid } = await makeP2P(a, b, true);
  await rows(`UPDATE public.duel_matches SET created_at = now() - interval '120 seconds' WHERE id = $1`, [mid]);
  const bSessionBefore = (await rows('SELECT p2_session_id FROM public.duel_matches WHERE id = $1', [mid]))[0].p2_session_id;
  const rejoin = await call('pb_duel_match_join', [b, mid, null, true]);
  assert.equal(rejoin.ok, true);
  assert.equal(rejoin.status, 'active');
  assert.equal(rejoin.sessionId, bSessionBefore);
  assert.equal((await call('pb_duel_match_join', [c, mid, null, true])).ok, false);
});

test('PvP scenario 1 and phantom-timeout guard: all-NULL stays active at 9m, refunds once at 10m05s or 70s settle_timeout, never phantom 1:0', async () => {
  const a = await newUser('s1a', { tickets: 10 });
  const b = await newUser('s1b', { tickets: 10 });
  const { mid } = await makeP2P(a, b, true);
  assert.equal(Number((await profile(a)).duel_tickets), 9);
  assert.equal(Number((await profile(b)).duel_tickets), 9);

  await rows(`UPDATE public.duel_matches SET created_at = now() - interval '20 minutes', started_at = now() - interval '9 minutes' WHERE id = $1`, [mid]);
  await call('pb_cleanup_stale_duels', []);
  assert.equal((await rows('SELECT status FROM public.duel_matches WHERE id = $1', [mid]))[0].status, 'active');

  await rows(`UPDATE public.duel_matches SET started_at = now() - interval '10 minutes 5 seconds' WHERE id = $1`, [mid]);
  await call('pb_cleanup_stale_duels', []);
  assert.equal((await rows('SELECT status FROM public.duel_matches WHERE id = $1', [mid]))[0].status, 'cancelled');
  assert.equal(Number((await profile(a)).duel_tickets), 10);
  assert.equal(Number((await profile(b)).duel_tickets), 10);
  await call('pb_cleanup_stale_duels', []);
  assert.equal(Number((await profile(a)).duel_tickets), 10);
  assert.equal(Number((await profile(b)).duel_tickets), 10);

  const m2 = await makeP2P(a, b, true);
  await rows(`UPDATE public.duel_matches SET started_at = now() - interval '30 seconds' WHERE id = $1`, [m2.mid]);
  const early = await call('pb_report_match_duel', [b, m2.mid, 0, 0, 0, false, false, true]);
  assert.equal(early.waiting, true);
  assert.equal(early.cancelled, false);
  assert.deepEqual((await rows('SELECT p1_self, p2_self FROM public.duel_matches WHERE id = $1', [m2.mid]))[0], { p1_self: null, p2_self: null });

  await rows(`UPDATE public.duel_matches SET started_at = now() - interval '70 seconds' WHERE id = $1`, [m2.mid]);
  const res = await call('pb_report_match_duel', [b, m2.mid, 0, 0, 0, false, false, true]);
  assert.equal(res.cancelled, true);
  assert.equal(res.applied, false);
  assert.equal(Number(res.ticketsDelta), 1);
  const row2 = (await rows('SELECT p1_self, p2_self, winner_id FROM public.duel_matches WHERE id = $1', [m2.mid]))[0];
  assert.deepEqual(row2, { p1_self: null, p2_self: null, winner_id: null });
  assert.equal(Number((await profile(a)).duel_tickets), 10);
  assert.equal(Number((await profile(b)).duel_tickets), 10);
  assert.equal(Number((await profile(a)).wins), 0);
  assert.equal((await rows('SELECT count(*)::int AS n FROM public.matches WHERE room = $1', [`m_${m2.mid}`]))[0].n, 0);
});

test('PvP scenario 2: B reports 15:8, A closes; settle_timeout never backfills, cleanup finalizes reported 15:8 for reporter B once', async () => {
  const closer = await newUser('s2cl', { tickets: 10, push: 1000 });
  const reporter = await newUser('s2rp', { tickets: 10, push: 1100 });
  const { mid } = await makeP2P(reporter, closer, true);
  await rows(`UPDATE public.duel_matches SET started_at = now() - interval '50 seconds', created_at = now() - interval '50 seconds' WHERE id = $1`, [mid]);

  const rep = await call('pb_report_match_duel', [reporter, mid, 15, 8, 60, false, true, false]);
  assert.equal(rep.ok, true);
  assert.equal(rep.waiting, true);

  const toPoll = await call('pb_report_match_duel', [closer, mid, 0, 0, 0, false, false, true]);
  assert.equal(toPoll.ok, true);
  assert.equal(toPoll.applied, false);
  assert.equal(toPoll.cancelled, false);
  const rowMid = (await rows('SELECT p1_self, p2_self, duration1, duration2 FROM public.duel_matches WHERE id = $1', [mid]))[0];
  assert.equal(Number(rowMid.p1_self), 15);
  assert.equal(rowMid.p2_self, null);
  assert.equal(rowMid.duration2, null);
  assert.equal(Number(rowMid.duration1), 60);

  await rows(`UPDATE public.duel_matches SET started_at = now() - interval '80 seconds' WHERE id = $1`, [mid]);
  const clean = await call('pb_cleanup_stale_duels', []);
  assert.ok(clean.matchesFinalized >= 1);
  const mRow = (await rows('SELECT status, score1, score2, winner_id, elo_applied FROM public.duel_matches WHERE id = $1', [mid]))[0];
  assert.equal(mRow.status, 'finished');
  assert.equal(mRow.winner_id, reporter);
  assert.equal(Number(mRow.score1), 15);
  assert.equal(Number(mRow.score2), 8);
  assert.equal(mRow.elo_applied, true);
  assert.equal(Number((await profile(reporter)).duel_tickets), 11);
  assert.equal(Number((await profile(closer)).duel_tickets), 9);
  assert.equal((await rows('SELECT count(*)::int AS n FROM public.matches WHERE room = $1', [`m_${mid}`]))[0].n, 1);

  const rSnap = await econProfile(reporter);
  const cSnap = await econProfile(closer);
  await call('pb_cleanup_stale_duels', []);
  const lateB = await call('pb_report_match_duel', [closer, mid, 30, 0, 60, true, true, true]);
  assert.equal(lateB.applied, true);
  assert.deepEqual(await econProfile(reporter), rSnap);
  assert.deepEqual(await econProfile(closer), cSnap);
  assert.equal((await rows('SELECT count(*)::int AS n FROM public.matches WHERE room = $1', [`m_${mid}`]))[0].n, 1);
});

test('PvP scenarios 3 and 7: one reporter at 25h is deterministically settled by cleanup once, late reports cannot alter or duplicate', async () => {
  const a = await newUser('s3a', { tickets: 10, push: 1100 });
  const b = await newUser('s3b', { tickets: 10, push: 1000 });
  const { mid } = await makeP2P(a, b, true);
  await rows(`UPDATE public.duel_matches SET started_at = now() - interval '25 hours', created_at = now() - interval '25 hours' WHERE id = $1`, [mid]);

  const sub = await call('pb_report_match_duel', [a, mid, 15, 8, 60, false, true, false]);
  assert.equal(sub.waiting, true);
  await call('pb_cleanup_stale_duels', []);

  const mRow = (await rows('SELECT status, score1, score2, winner_id FROM public.duel_matches WHERE id = $1', [mid]))[0];
  assert.equal(mRow.status, 'finished');
  assert.equal(mRow.winner_id, a);
  assert.equal(Number(mRow.score1), 15);
  assert.equal(Number(mRow.score2), 8);
  assert.equal(Number((await profile(a)).duel_tickets), 11, 'A ticket settled to win (+2 from 9)');
  assert.equal(Number((await profile(b)).duel_tickets), 9, 'B ticket not refunded');

  const sA = await rows('SELECT settled_at, result, ticket_delta FROM public.duel_sessions WHERE id IN (SELECT p1_session_id FROM public.duel_matches WHERE id = $1) OR id IN (SELECT p2_session_id FROM public.duel_matches WHERE id = $1) ORDER BY user_id', [mid]);
  assert.equal(sA.length, 2);
  for (const s of sA) assert.ok(s.settled_at);
  const snapA = await econProfile(a);
  const snapB = await econProfile(b);

  await call('pb_cleanup_stale_duels', []);
  await call('pb_report_match_duel', [a, mid, 99, 0, 60, false, true, false]);
  await call('pb_report_match_duel', [b, mid, 50, 0, 60, true, true, true]);
  assert.deepEqual(await econProfile(a), snapA);
  assert.deepEqual(await econProfile(b), snapB);
  assert.equal((await rows('SELECT count(*)::int AS n FROM public.matches WHERE room = $1', [`m_${mid}`]))[0].n, 1);
});

test('PvP scenarios 4 and 5: unjoined lobby refund once, joined guest leaver-surrender settles once and refuses match_already_started cancel', async () => {
  const host = await newUser('s4h', { tickets: 10 });
  const guest = await newUser('s4g', { tickets: 10 });
  const lobbyId = randomUUID();
  const cr = await call('pb_duel_match_create', [host, lobbyId, 'push', null, true]);
  assert.equal(Number((await profile(host)).duel_tickets), 9);
  const r1 = await call('pb_refund_duel_ticket', [cr.sessionId, host]);
  assert.equal(r1.ok, true);
  assert.equal(r1.matchCancelled, true);
  assert.equal(Number(r1.ticketsDelta), 1);
  assert.equal(Number(r1.duelTickets), 10);
  const r2 = await call('pb_refund_duel_ticket', [cr.sessionId, host]);
  assert.equal(r2.ok, true);
  assert.equal(r2.alreadySettled, true);
  assert.equal(Number(r2.ticketsDelta), 0);
  assert.equal(Number((await profile(host)).duel_tickets), 10);
  void guest;

  const g1 = await newUser('s5g1', { tickets: 10 });
  const h1 = await newUser('s5h1', { tickets: 10 });
  const { mid } = await makeP2P(h1, g1, true);
  const gSid = (await rows('SELECT p2_session_id FROM public.duel_matches WHERE id = $1', [mid]))[0].p2_session_id;
  const refBusy = await call('pb_refund_duel_ticket', [gSid, g1]);
  assert.deepEqual(refBusy, { ok: false, error: 'match_already_started', duelTickets: 9, ticketsDelta: 0 });

  const sur = await call('pb_report_match_duel', [g1, mid, 2, 5, 4, true, true, false]);
  assert.equal(sur.ok, true);
  assert.equal(sur.applied, true);
  assert.equal(sur.myResult, 'lose');
  const sur2 = await call('pb_report_match_duel', [g1, mid, 50, 1, 60, true, true, false]);
  assert.equal(sur2.applied, true);
  assert.equal(sur2.myResult, 'lose');
  assert.equal(sur2.myScore, sur.myScore);
  assert.equal(sur2.oppScore, sur.oppScore);
  const refAfter = await call('pb_refund_duel_ticket', [gSid, g1]);
  assert.equal(refAfter.alreadySettled, true);
  assert.equal(Number(refAfter.ticketsDelta), 0);
  assert.equal((await rows('SELECT count(*)::int AS n FROM public.matches WHERE room = $1', [`m_${mid}`]))[0].n, 1);
});

test('PvP scenarios 6 and 8: 5m consistent reports settle, post-cleanup late report cancelled, finished replay ignores new numbers and surrender', async () => {
  const a = await newUser('s6a', { tickets: 10 });
  const b = await newUser('s6b', { tickets: 10 });
  const { mid } = await makeP2P(a, b, true);
  await rows(`UPDATE public.duel_matches SET started_at = now() - interval '5 minutes', created_at = now() - interval '5 minutes' WHERE id = $1`, [mid]);
  await call('pb_cleanup_stale_duels', []);
  assert.equal((await rows('SELECT status FROM public.duel_matches WHERE id = $1', [mid]))[0].status, 'active');
  const wA = await call('pb_report_match_duel', [a, mid, 15, 10, 60, false, true, false]);
  assert.equal(wA.waiting, true);
  const wB = await call('pb_report_match_duel', [b, mid, 10, 15, 60, false, true, false]);
  assert.equal(wB.applied, true);
  assert.equal(wB.myResult, 'lose');

  const aSnap = await econProfile(a);
  const bSnap = await econProfile(b);
  const mJsonBefore = await rows(`SELECT row_to_json(m)::text AS j FROM public.matches m WHERE room = $1`, [`m_${mid}`]);
  const r1 = await call('pb_report_match_duel', [a, mid, 99, 1, 60, false, true, false]);
  assert.equal(r1.applied, true);
  assert.equal(r1.myScore, 15);
  assert.equal(r1.oppScore, 10);
  assert.equal(r1.myResult, 'win');
  const r2 = await call('pb_report_match_duel', [a, mid, 0, 0, 1, true, true, false]);
  assert.equal(r2.applied, true);
  assert.equal(r2.myScore, 15);
  assert.equal(r2.oppScore, 10);
  assert.deepEqual(await econProfile(a), aSnap);
  assert.deepEqual(await econProfile(b), bSnap);
  assert.deepEqual(await rows(`SELECT row_to_json(m)::text AS j FROM public.matches m WHERE room = $1`, [`m_${mid}`]), mJsonBefore);

  const c = await newUser('s6c', { tickets: 10 });
  const d = await newUser('s6d', { tickets: 10 });
  const { mid: mid2 } = await makeP2P(c, d, true);
  await rows(`UPDATE public.duel_matches SET started_at = now() - interval '11 minutes', created_at = now() - interval '11 minutes' WHERE id = $1`, [mid2]);
  await call('pb_cleanup_stale_duels', []);
  assert.equal((await rows('SELECT status FROM public.duel_matches WHERE id = $1', [mid2]))[0].status, 'cancelled');
  const cAfterCancel = await econProfile(c);
  const late = await call('pb_report_match_duel', [c, mid2, 15, 10, 60, false, true, false]);
  assert.equal(late.cancelled, true);
  assert.equal(late.applied, false);
  assert.equal(Number(late.ticketsDelta), 0);
  assert.deepEqual(await econProfile(c), cAfterCancel);
  assert.equal((await rows('SELECT count(*)::int AS n FROM public.matches WHERE room = $1', [`m_${mid2}`]))[0].n, 0);
});

test('PvP mismatch window is driven by stored changed report timestamps: unchanged resends neither extend grace nor misattribute', async () => {
  const a = await newUser('mmA', { tickets: 10 });
  const b = await newUser('mmB', { tickets: 10 });
  const { mid } = await makeP2P(a, b, true);
  await rows(`UPDATE public.duel_matches SET created_at = now() - interval '5 minutes', started_at = now() - interval '70 seconds' WHERE id = $1`, [mid]);

  await call('pb_report_match_duel', [a, mid, 10, 40, 60, false, true, false]);
  const grace = await call('pb_report_match_duel', [b, mid, 20, 5, 60, false, true, false]);
  assert.equal(grace.waiting, true);
  assert.equal(grace.disputed, false, '5-minute lobby age must not force immediate disputed');

  await rows(`UPDATE public.duel_matches SET p1_reported_at = now() - interval '10 seconds', p2_reported_at = now() - interval '3 seconds' WHERE id = $1`, [mid]);
  const beforeUnchanged = await rows(`SELECT p2_reported_at FROM duel_matches WHERE id = $1`, [mid]);
  const pollUnchanged = await call('pb_report_match_duel', [b, mid, 20, 5, 60, false, true, false]);
  assert.equal(pollUnchanged.waiting, true, 'unchanged resend inside 8s window still waits');
  const afterUnchanged = await rows(`SELECT p2_reported_at FROM duel_matches WHERE id = $1`, [mid]);
  assert.equal(new Date(afterUnchanged[0].p2_reported_at).getTime(), new Date(beforeUnchanged[0].p2_reported_at).getTime(), 'unchanged resend does not refresh changed-report timestamp');

  await rows(`UPDATE public.duel_matches SET p1_reported_at = now() - interval '10 seconds', p2_reported_at = now() - interval '12 seconds' WHERE id = $1`, [mid]);
  const dispFromCleanup = await call('pb_report_match_duel', [a, mid, 0, 0, 65, false, false, true]);
  assert.equal(dispFromCleanup.disputed, true);
  assert.equal(dispFromCleanup.applied, false);
  const evs1 = await rows(`SELECT user_id, meta FROM public.anticheat_events WHERE kind = 'duel_score_mismatch' AND meta->>'matchId' = $1`, [mid]);
  assert.equal(evs1.length, 1);
  assert.equal(evs1[0].user_id, a, 'latest stored changed report belongs to A when p1_reported_at is newer');
  assert.equal(evs1[0].meta.otherUserId, b);

  const { mid: mid2 } = await makeP2P(a, b, true);
  await rows(`UPDATE public.duel_matches SET started_at = now() - interval '70 seconds' WHERE id = $1`, [mid2]);
  await call('pb_report_match_duel', [a, mid2, 10, 40, 60, false, true, false]);
  await call('pb_report_match_duel', [b, mid2, 20, 5, 60, false, true, false]);
  await rows(`UPDATE public.duel_matches SET p1_reported_at = now() - interval '10 seconds', p2_reported_at = now() - interval '20 seconds' WHERE id = $1`, [mid2]);
  const dispUnchangedB = await call('pb_report_match_duel', [b, mid2, 20, 5, 60, false, true, false]);
  assert.equal(dispUnchangedB.disputed, true, 'unchanged resend after grace expiry settles dispute rather than looping forever');
  const evs2 = await rows(`SELECT user_id, meta FROM public.anticheat_events WHERE kind = 'duel_score_mismatch' AND meta->>'matchId' = $1`, [mid2]);
  assert.equal(evs2.length, 1);
  assert.equal(evs2[0].user_id, a, 'author of latest stored changed report (A) attributed, not hardcoded player1 on B submit');
  assert.equal(evs2[0].meta.otherUserId, b);

  const defRow = (await rows(`SELECT pg_get_functiondef('public.pb_report_match_duel(uuid,uuid,integer,integer,numeric,boolean,boolean,boolean)'::regprocedure) AS d`))[0];
  assert.match(defRow.d, /p1_reported_at = CASE WHEN v_report_changed OR p1_reported_at IS NULL THEN now\(\) ELSE p1_reported_at END/);
  assert.doesNotMatch(defRow.d, /m\.created_at < interval '180 seconds'/);
});

test('cleanup: mixed active/single-report/dual-report/stale-bot states finalize cleanly, lock order safe, ephemeral rows pruned, friendly finalized without ELO', async () => {
  const a = await newUser('mixA', { tickets: 20 });
  const b = await newUser('mixB', { tickets: 20 });

  const staleWait = await call('pb_duel_match_create', [a, randomUUID(), 'push', null, true]);
  await rows(`UPDATE public.duel_matches SET created_at = now() - interval '15 minutes' WHERE id = $1`, [staleWait.matchId]);

  const fMix = await makeP2P(a, b, false);
  await rows(`UPDATE public.duel_matches SET started_at = now() - interval '90 seconds', p2_self = 5, p2_opp = 12, p2_reported_at = now() - interval '60 seconds' WHERE id = $1`, [fMix.mid]);
  await rows(`UPDATE public.duel_matches SET p1_self = 12, p1_opp = 5, p1_reported_at = now() - interval '60 seconds' WHERE id = $1`, [fMix.mid]);

  const paidBot = await startBot(a, { ageSec: 3700, botElo: 400 });
  const freeBot = await startBot(b, { ageSec: 3700, daily: true, botElo: 400 });
  const tA0 = Number((await profile(a)).duel_tickets);

  await rows(
    `INSERT INTO public.room_relay_messages (room_key, user_id, msg, created_at) VALUES ('mixroom1', $1, '{"t":"n","_rid":"old"}'::jsonb, now() - interval '20 minutes'), ('mixroom1', $1, '{"t":"n","_rid":"new"}'::jsonb, now())`,
    [a],
  );
  await rows(
    `INSERT INTO public.room_relay_participants (room_key, user_id, last_seen_at) VALUES ('mixroom1', $1, now() - interval '20 minutes'), ('mixroom1', $2, now())`,
    [a, b],
  );
  await rows(
    `INSERT INTO public.bot_webhook_updates (update_id, claim_token, lease_until, updated_at) VALUES ($1, gen_random_uuid(), now(), now() - interval '8 days'), ($2, gen_random_uuid(), now(), now())`,
    [nextUpdateId(), nextUpdateId()],
  );

  const out1 = await call('pb_cleanup_stale_duels', []);
  assert.equal(out1.ok, true);

  assert.equal((await rows('SELECT status FROM public.duel_matches WHERE id = $1', [staleWait.matchId]))[0].status, 'cancelled');
  assert.equal((await rows('SELECT status, delta1, delta2 FROM public.duel_matches WHERE id = $1', [fMix.mid]))[0].status, 'finished');
  const fRow = (await rows('SELECT delta1, delta2, elo_applied FROM public.duel_matches WHERE id = $1', [fMix.mid]))[0];
  assert.deepEqual({ d1: Number(fRow.delta1), d2: Number(fRow.delta2), el: fRow.elo_applied }, { d1: 0, d2: 0, el: true });

  assert.ok((await rows('SELECT settled_at FROM public.duel_sessions WHERE id = $1', [paidBot]))[0].settled_at);
  assert.ok((await rows('SELECT settled_at FROM public.duel_sessions WHERE id = $1', [freeBot]))[0].settled_at);
  const tA1 = Number((await profile(a)).duel_tickets);
  const tB1 = Number((await profile(b)).duel_tickets);
  assert.equal(tA1, tA0 + 2, 'stale paid bot refunded +1 on top of stale lobby refund (+1)');

  assert.deepEqual(await rows(`SELECT msg->>'_rid' AS rid FROM public.room_relay_messages WHERE room_key = 'mixroom1'`), [{ rid: 'new' }]);
  assert.deepEqual((await rows(`SELECT user_id FROM public.room_relay_participants WHERE room_key = 'mixroom1'`)).map((r) => r.user_id), [b]);
  assert.equal((await rows(`SELECT count(*)::int AS n FROM public.bot_webhook_updates WHERE updated_at < now() - interval '7 days'`))[0].n, 0);

  const out2 = await call('pb_cleanup_stale_duels', []);
  assert.equal(out2.ok, true);
  assert.equal(out2.matchesCancelled, 0);
  assert.equal(out2.botSessionsClosed, 0);
  assert.equal(Number((await profile(a)).duel_tickets), tA1);
});

test('0012 apply is row-preserving and idempotent, ACL/RLS clean, and rollback restores exact pre-0012 MD5s and drops new objects', async (t) => {
  const db2 = await PGlite.create();
  t.after(() => db2.close());
  await db2.exec('CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;');
  const mdir = path.resolve('supabase/migrations');
  const allFiles = fs.readdirSync(mdir).filter((x) => x.endsWith('.sql')).sort();
  const idx12 = allFiles.indexOf(MIGRATION_0012);
  assert.ok(idx12 > 0);
  for (const f of allFiles.slice(0, idx12)) {
    await db2.exec(fs.readFileSync(path.join(mdir, f), 'utf8'));
  }

  const u1 = randomUUID();
  await db2.query(`INSERT INTO public.profiles (id, username, telegram_id, duel_tickets, coins, timezone) VALUES ($1, 'rb12_u1', 981234500, 7, 321, 'Asia/Tokyo')`, [u1]);
  await db2.query('SELECT public.pb_duel_start($1::uuid, $2::uuid, \'push\', true, 1000)', [u1, randomUUID()]);
  await db2.query(`INSERT INTO public.room_relay_messages (room_key, user_id, msg) VALUES ('rb12room', $1, '{"t":"n","_rid":"keep:1"}'::jsonb)`, [u1]);

  const snapshot = async () => {
    const tables = (await db2.query(`SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`)).rows;
    const out = {};
    for (const { tablename } of tables) {
      const r = await db2.query(`SELECT count(*)::int AS n, md5(coalesce(string_agg(md5(row_to_json(t)::text), ',' ORDER BY md5(row_to_json(t)::text)), '')) AS h FROM public."${tablename}" t`);
      out[tablename] = r.rows[0];
    }
    return out;
  };
  const hashesOf = async (names) => {
    const out = {};
    for (const n of names) {
      const r = await db2.query(`SELECT md5(rtrim(btrim(pg_get_functiondef(p.oid)), ';')) AS h FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace WHERE ns.nspname = 'public' AND p.proname = $1`, [n]);
      assert.equal(r.rows.length, 1, `one overload for ${n}`);
      out[n] = r.rows[0].h;
    }
    return out;
  };

  const preHashes = await hashesOf(REPLACED_NAMES);
  const beforeSnap = await snapshot();

  const sql12 = fs.readFileSync(path.join(mdir, MIGRATION_0012), 'utf8');
  const rollbackSql = fs.readFileSync(path.resolve(ROLLBACK_0012), 'utf8');

  await db2.exec(sql12);
  const afterApplySnap = await snapshot();
  const expectedAfterApply = { ...beforeSnap, bot_webhook_updates: afterApplySnap.bot_webhook_updates };
  assert.deepEqual(afterApplySnap.bot_webhook_updates.n, 0);
  assert.deepEqual(afterApplySnap, expectedAfterApply, '0012 creates empty dedup table and mutates zero existing rows');

  await assertCleanAcl(db2);
  const tblAcl = (await db2.query(
    `SELECT has_table_privilege('service_role', 'public.bot_webhook_updates', 'SELECT') AS sr,
            has_table_privilege('anon', 'public.bot_webhook_updates', 'SELECT') AS an,
            has_table_privilege('authenticated', 'public.bot_webhook_updates', 'INSERT') AS au,
            EXISTS (SELECT 1 FROM aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a WHERE a.grantee = 0) AS pub
       FROM pg_class c WHERE c.oid = 'public.bot_webhook_updates'::regclass`,
  )).rows[0];
  assert.deepEqual(tblAcl, { sr: true, an: false, au: false, pub: false });

  for (const sig of [...REPLACE_SIGS, ...NEW_SIGS]) {
    const r = (await db2.query(
      `SELECT prosecdef, proconfig, pg_get_functiondef(oid) AS def FROM pg_proc WHERE oid = $1::regprocedure`,
      [sig],
    )).rows[0];
    assert.equal(r.prosecdef, true, sig);
    assert.ok(Array.isArray(r.proconfig) && r.proconfig.some((x) => x.replace(/\s+/g, '') === 'search_path=public,extensions'), `${sig} search_path ${JSON.stringify(r.proconfig)}`);
  }

  const midHashes = await hashesOf([...REPLACED_NAMES, 'pb_claim_bot_update', 'pb_finish_bot_update']);
  await db2.exec(sql12);
  assert.deepEqual(await hashesOf([...REPLACED_NAMES, 'pb_claim_bot_update', 'pb_finish_bot_update']), midHashes, 're-applying 0012 is idempotent');
  assert.deepEqual(await snapshot(), afterApplySnap, 'second 0012 apply also mutates zero rows');

  await db2.exec(rollbackSql);
  assert.equal((await db2.query(`SELECT to_regclass('public.bot_webhook_updates') AS t`)).rows[0].t, null);
  assert.equal((await db2.query(`SELECT count(*)::int AS n FROM pg_proc WHERE proname IN ('pb_claim_bot_update', 'pb_finish_bot_update')`)).rows[0].n, 0);
  assert.deepEqual(await hashesOf(REPLACED_NAMES), preHashes, 'rollback restores exact pre-0012 function MD5s');
  assert.deepEqual(await snapshot(), beforeSnap, 'rollback leaves user rows untouched');
  await assertCleanAcl(db2);

  await db2.exec(rollbackSql);
  assert.deepEqual(await hashesOf(REPLACED_NAMES), preHashes, 'second rollback is idempotent');
  await assertCleanAcl(db2);
});

test('bot ELO-only 0:0 draw with empty schedule does not increment losses and gives zero rewards', async () => {
  const u = await newUser('zero-draw', { tickets: 10, push: 1000, coins: 400, xp: 0 });
  const sid = await startBot(u, { ageSec: 50, schedule: [] });
  await rows(`UPDATE public.profiles SET duel_coins_count = 0, duel_coins_day = (now() AT TIME ZONE 'UTC')::date WHERE id = $1`, [u]);
  const before = await profile(u);
  const fin = await call('pb_finish_bot_duel', [u, sid, 'push', 0, 0, 45, false]);
  assert.equal(fin.myScore, 0);
  assert.equal(fin.oppScore, 0);
  assert.equal(fin.myResult, 'draw');
  const after = await profile(u);
  assert.equal(Number(after.losses), Number(before.losses));
  assert.equal(Number(after.wins), Number(before.wins));
  assert.equal(Number(after.games_played), Number(before.games_played) + 1);
  assert.equal(Number(after.coins), Number(before.coins));
  assert.equal(Number(after.xp), Number(before.xp));
  assert.equal(Number(after.streak_current), Number(before.streak_current));
  assert.equal((await rows('SELECT count(*)::int AS n FROM public.streak_days WHERE user_id = $1', [u]))[0].n, 0);
});
