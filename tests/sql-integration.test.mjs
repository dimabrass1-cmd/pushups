import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

let db;

async function rows(sql, params = []) {
  return (await db.query(sql, params)).rows;
}

async function call(fn, args = []) {
  const placeholders = args.map((_, i) => `$${i + 1}`).join(', ');
  const r = await rows(`SELECT public.${fn}(${placeholders}) AS result`, args);
  return r[0]?.result;
}

async function profile(uid) {
  return rows('SELECT * FROM public.profiles WHERE id = $1', [uid]).then((r) => r[0]);
}

async function newUser(prefix, extra = {}) {
  const id = randomUUID();
  const tg = Math.floor(100000000 + Math.random() * 800000000);
  await rows(
    `INSERT INTO public.profiles (id, username, telegram_id, elo_rating, elo_push, elo_squat, elo_situp, duel_tickets, duel_tickets_day)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, public.pb_local_today($1))`,
    [id, `${prefix}_${id.slice(0, 8)}`, tg, extra.elo ?? 1000, extra.push ?? 1000, extra.squat ?? 1000, extra.situp ?? 1000, extra.tickets ?? 20],
  );
  return id;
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

test('baseline + all migrations produce complete schema and locked-down RPC privileges', async () => {
  const fns = await rows(`SELECT pg_get_function_identity_arguments(oid) AS args FROM pg_proc WHERE proname = 'pb_record_workout' AND pronamespace = 'public'::regnamespace`);
  assert.equal(fns.length, 1);
  assert.match(fns[0].args, /p_client_id uuid/);

  const rls = await rows(`SELECT count(*) FILTER (WHERE NOT c.relrowsecurity)::int AS missing FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r'`);
  assert.equal(rls[0].missing, 0);

  const u = await newUser('acl');
  await db.exec('SET ROLE anon');
  try {
    await assert.rejects(() => call('pb_profile_json', [u]), /permission denied/);
  } finally {
    await db.exec('RESET ROLE');
  }
  await db.exec('SET ROLE service_role');
  try {
    const pj = await call('pb_profile_json', [u]);
    assert.equal(pj.id, u);
  } finally {
    await db.exec('RESET ROLE');
  }
});

test('pb_record_workout is atomic and idempotent by (user_id, client_id), rejects invalid reps and tempo', async () => {
  const u = await newUser('wo');
  const cid = randomUUID();
  const first = await call('pb_record_workout', [u, 'push', 10, 10, 'camera', 'free', 10, null, cid]);
  assert.equal(first.ok, true);
  assert.equal(first.duplicate, false);
  assert.equal(first.profile.totalReps, 10);

  const replay = await call('pb_record_workout', [u, 'push', 25, 25, 'camera', 'free', 25, null, cid]);
  assert.equal(replay.ok, true);
  assert.equal(replay.duplicate, true);
  assert.equal(replay.workoutId, first.workoutId);
  assert.equal(replay.profile.totalReps, 10);
  assert.equal(replay.profile.xp, first.profile.xp);

  const cid2 = randomUUID();
  const concurrent = await Promise.all([
    call('pb_record_workout', [u, 'push', 8, 6, 'camera', 'free', 8, null, cid2]),
    call('pb_record_workout', [u, 'push', 8, 6, 'camera', 'free', 8, null, cid2]),
  ]);
  assert.ok(concurrent.every((r) => r.ok));
  assert.equal(concurrent[0].workoutId, concurrent[1].workoutId);
  const wrows = await rows('SELECT count(*)::int AS n, coalesce(sum(reps),0)::int AS reps FROM workouts WHERE user_id = $1', [u]);
  assert.deepEqual(wrows[0], { n: 2, reps: 18 });

  await assert.rejects(() => call('pb_record_workout', [u, 'push', 0, 5, 'camera', 'free', 1, null, randomUUID()]), /bad reps/);
  await assert.rejects(() => call('pb_record_workout', [u, 'push', 251, 200, 'camera', 'free', 1, null, randomUUID()]), /bad reps/);
  await assert.rejects(() => call('pb_record_workout', [u, 'push', 20, 9, 'camera', 'free', 20, null, randomUUID()]), /bad duration/);

  const clientFormulaDur = Math.max(3, Math.ceil(23 * 0.65));
  const okFast = await call('pb_record_workout', [u, 'squat', 23, clientFormulaDur, 'camera', 'free', 23, null, randomUUID()]);
  assert.equal(okFast.ok, true);
});

test('per-exercise ELO updates only target exercise column and profile keeps all fields plus lastStreakDay', async () => {
  const u = await newUser('elo', { elo: 1000, push: 1500, squat: 1100, situp: 1200 });
  await call('pb_apply_duel_player', [u, 'squat', 30, 'win', false]);
  const p = await profile(u);
  assert.equal(p.elo_squat, 1130);
  assert.equal(p.elo_push, 1500);
  assert.equal(p.elo_situp, 1200);
  assert.equal(p.elo_rating, 1030);

  const pj = await call('pb_profile_json', [u]);
  assert.ok('weekDuels' in pj);
  assert.ok('lastStreakDay' in pj);
  assert.equal(pj.eloSquat, 1130);
  assert.equal(pj.eloPush, 1500);
});

test('daily bot limit 5 is locked per profile, free sessions keep tickets, retries validate session type/ex/settled_at', async () => {
  const u = await newUser('daily', { tickets: 7 });
  const ids = [];
  for (let i = 0; i < 5; i += 1) {
    const sid = randomUUID();
    ids.push(sid);
    const r = await call('pb_daily_bot_start', [u, sid, 'push', 1]);
    assert.equal(r.ok, true);
    assert.equal(r.dailyFree, true);
    assert.equal(r.duelTickets, 7);
    assert.ok(r.botElo >= 400 && r.botElo <= 2600);
    assert.ok(Array.isArray(r.schedule) && r.schedule.length >= 10);
    for (let k = 1; k < r.schedule.length; k += 1) {
      assert.ok(r.schedule[k] - r.schedule[k - 1] >= 900);
    }
  }
  const sixth = await call('pb_daily_bot_start', [u, randomUUID(), 'push', 1]);
  assert.deepEqual(sixth, { ok: false, error: 'daily_bot_limit', duelTickets: 7 });

  const retry = await call('pb_daily_bot_start', [u, ids[0], 'push', 9999]);
  assert.equal(retry.ok, true);
  assert.equal(retry.dailyFree, true);
  assert.deepEqual(retry.schedule, (await call('pb_daily_bot_start', [u, ids[0], 'push', 1])).schedule);
  await assert.rejects(() => call('pb_daily_bot_start', [u, ids[0], 'squat', 1000]), /bad session/);

  const paidBot = await call('pb_duel_start', [u, randomUUID(), 'push', true, 1000]);
  await assert.rejects(() => call('pb_daily_bot_start', [u, paidBot.sessionId, 'push', 1000]), /bad session/);

  await call('pb_settle_duel_session', [ids[1], u, 'win', false]);
  await assert.rejects(() => call('pb_daily_bot_start', [u, ids[1], 'push', 1000]), /bad session/);
  await call('pb_settle_duel_session', [paidBot.sessionId, u, 'win', false]);
  const settledRetry = await call('pb_duel_start', [u, paidBot.sessionId, 'push', true, 1000]);
  assert.equal(settledRetry.ok, false);
  assert.equal(settledRetry.error, 'session_settled');
});

test('bot finish computes botScore from server schedule, ignores forged botScore, and is replay-safe', async () => {
  const u = await newUser('botscore', { push: 1500, squat: 1100, elo: 1000, tickets: 5 });
  const sid = randomUUID();
  const start = await call('pb_duel_start', [u, sid, 'push', true, 1]);
  assert.equal(start.ok, true);
  assert.equal(start.duelTickets, 4);
  assert.deepEqual((await call('pb_duel_start', [u, sid, 'push', true, 1])).schedule, start.schedule);

  await rows('UPDATE duel_sessions SET created_at = now() - interval \'70 seconds\' WHERE id = $1', [sid]);
  const expectedOpp = start.schedule.filter((t) => t <= 60000).length;
  const my = Math.min(240, expectedOpp + 5);
  const fin = await call('pb_finish_bot_duel', [u, sid, 'push', my, 999, 60, false]);
  assert.equal(fin.ok, true);
  assert.equal(fin.oppScore, expectedOpp);
  assert.equal(fin.myScore, my);
  assert.equal(fin.newElo, 1500 + fin.delta);
  assert.equal(fin.profile.eloPush, 1500 + fin.delta);
  assert.equal(fin.profile.eloSquat, 1100);

  const again = await call('pb_finish_bot_duel', [u, sid, 'push', 1, 1, 60, false]);
  assert.equal(again.alreadySettled, true);
  assert.equal(again.myScore, my);
  assert.equal(again.oppScore, expectedOpp);
  assert.equal(again.profile.gamesPlayed, fin.profile.gamesPlayed);
  assert.equal(again.duelTickets, fin.duelTickets);

  const sid2 = randomUUID();
  await call('pb_duel_start', [u, sid2, 'push', true, 1000]);
  await rows('UPDATE duel_sessions SET created_at = now() - interval \'70 seconds\' WHERE id = $1', [sid2]);
  await assert.rejects(() => call('pb_finish_bot_duel', [u, sid2, 'push', 200, 0, 60, false]), /bad result/);
});

test('payment credit is idempotent per invoice payload, rejects second charge on paid invoice, wrong payer/reuse', async () => {
  const u = await newUser('pay', { tickets: 3 });
  const p = (await profile(u)).telegram_id;
  await rows("INSERT INTO duel_invoices (payload, user_id, tickets, stars) VALUES ('duel_pay_test_a', $1, 5, 50), ('duel_pay_test_b', $1, 15, 120), ('duel_pay_test_c', $1, 5, 50)", [u]);

  const first = await call('pb_credit_duel_payment', ['duel_pay_test_a', 'charge_test_12345', p]);
  assert.equal(first.ok, true);
  assert.equal(first.duelTickets, 8);
  const replay = await call('pb_credit_duel_payment', ['duel_pay_test_a', 'charge_test_12345', p]);
  assert.equal(replay.ok, true);
  assert.equal(replay.already, true);
  assert.equal(replay.duelTickets, 8);

  const wrongOnPaid = await call('pb_credit_duel_payment', ['duel_pay_test_a', 'charge_test_12345', Number(p) + 1]);
  assert.equal(wrongOnPaid.ok, false);
  assert.equal(wrongOnPaid.error, 'wrong_payer');
  const nullPayerOnPaid = await call('pb_credit_duel_payment', ['duel_pay_test_a', 'charge_test_12345', null]);
  assert.equal(nullPayerOnPaid.ok, false);
  assert.equal(nullPayerOnPaid.error, 'wrong_payer');

  const reused = await call('pb_credit_duel_payment', ['duel_pay_test_b', 'charge_test_12345', p]);
  assert.equal(reused.ok, false);
  assert.equal(reused.error, 'charge_used');
  assert.equal((await profile(u)).duel_tickets, 8);

  const second = await call('pb_credit_duel_payment', ['duel_pay_test_a', 'charge_second_67890', p]);
  assert.equal(second.ok, true);
  assert.equal(second.already, true);
  assert.equal(second.tickets, 5);
  assert.equal(second.duelTickets, 8);

  const secondReplay = await call('pb_credit_duel_payment', ['duel_pay_test_a', 'charge_second_67890', p]);
  assert.equal(secondReplay.ok, true);
  assert.equal(secondReplay.already, true);
  assert.equal(secondReplay.duelTickets, 8);
  assert.equal((await profile(u)).duel_tickets, 8);

  const invRow = (await rows("SELECT charge_id, paid_at IS NOT NULL AS paid FROM duel_invoices WHERE payload = 'duel_pay_test_a'"))[0];
  assert.equal(invRow.charge_id, 'charge_test_12345');
  assert.equal(invRow.paid, true);
  const ledgerA = await rows("SELECT charge_id FROM duel_payment_credits WHERE payload = 'duel_pay_test_a' ORDER BY charge_id");
  assert.deepEqual(ledgerA.map((r) => r.charge_id), ['charge_test_12345']);

  const wrongPayer = await call('pb_credit_duel_payment', ['duel_pay_test_b', 'charge_other_9999', Number(p) + 1]);
  assert.equal(wrongPayer.ok, false);
  assert.equal(wrongPayer.error, 'wrong_payer');
  const paidCount = await rows('SELECT count(*)::int AS n FROM duel_invoices WHERE user_id = $1 AND paid_at IS NOT NULL', [u]);
  assert.equal(paidCount[0].n, 1);

  const beforeConc = (await profile(u)).duel_tickets;
  const conc = await Promise.all([
    call('pb_credit_duel_payment', ['duel_pay_test_c', 'charge_concurrent_999', p]),
    call('pb_credit_duel_payment', ['duel_pay_test_c', 'charge_concurrent_999', p]),
  ]);
  assert.ok(conc.every((r) => r.ok === true));
  assert.equal(conc.filter((r) => r.already === true).length, 1);
  assert.equal((await profile(u)).duel_tickets, beforeConc + 5);
  const concLedger = await rows("SELECT count(*)::int AS n FROM duel_payment_credits WHERE charge_id = 'charge_concurrent_999'");
  assert.equal(concLedger[0].n, 1);
});

async function makeP2P(a, b, ex = 'push', stake = true) {
  const mid = randomUUID();
  const ca = await call('pb_duel_match_create', [a, mid, ex, null, stake]);
  assert.equal(ca.ok, true);
  const jb = await call('pb_duel_match_join', [b, mid, null, stake]);
  assert.equal(jb.ok, true);
  assert.equal(jb.matchId, mid);
  return { mid, ca, jb };
}

test('P2P server match binds participants, cross-checks reports, settles once and protects non-exercise ELO', async () => {
  const a = await newUser('p1', { tickets: 10, push: 1400, elo: 1000 });
  const b = await newUser('p2', { tickets: 10, push: 1000, elo: 1000 });
  const outsider = await newUser('p3', { tickets: 10 });
  const { mid, ca } = await makeP2P(a, b, 'push', true);
  assert.equal(ca.duelTickets, 9);
  assert.equal((await profile(b)).duel_tickets, 9);

  const replayCreate = await call('pb_duel_match_create', [a, mid, 'push', null, true]);
  assert.equal(replayCreate.ok, true);
  assert.equal(replayCreate.duelTickets, 9);
  assert.equal((await call('pb_duel_match_join', [outsider, mid, null, true])).ok, false);
  assert.equal((await profile(outsider)).duel_tickets, 10);

  await rows("UPDATE duel_matches SET started_at = now() - interval '70 seconds' WHERE id = $1", [mid]);
  assert.equal((await call('pb_report_match_duel', [outsider, mid, 20, 20, 60, false, true, false])).error, 'not_a_participant');

  const w1 = await call('pb_report_match_duel', [a, mid, 21, 20, 60, false, true, false]);
  assert.equal(w1.applied, false);
  assert.equal(w1.waiting, true);
  const w2 = await call('pb_report_match_duel', [b, mid, 20, 21, 60, false, true, false]);
  assert.equal(w2.applied, true);
  assert.equal(w2.myScore, 20);
  assert.equal(w2.oppScore, 21);
  assert.equal(w2.myResult, 'lose');

  const aAfter = await profile(a);
  assert.ok(aAfter.elo_push > 1400);
  assert.equal(aAfter.elo_squat, 1000);
  assert.equal(aAfter.elo_situp, 1000);
  assert.equal(aAfter.duel_tickets, 11);
  assert.equal((await profile(b)).duel_tickets, 9);

  const repeat = await call('pb_report_match_duel', [a, mid, 99, 1, 60, false, true, false]);
  assert.equal(repeat.applied, true);
  assert.equal(repeat.myScore, 21);
  assert.equal(repeat.oppScore, 20);
  assert.equal(repeat.myResult, 'win');
  assert.equal(aAfter.elo_push, 1400 + repeat.delta);
  assert.equal(repeat.duelTickets, 11);
  assert.equal((await profile(a)).games_played, aAfter.games_played);

  const m1 = await rows("SELECT count(*)::int AS n FROM matches WHERE room = $1 AND elo_applied = true", [`m_${mid}`]);
  assert.equal(m1[0].n, 1);
});

test('P2P disputed mismatch refunds both players without ELO; surrender and timeout settle deterministically', async () => {
  const a = await newUser('pd1', { tickets: 10 });
  const b = await newUser('pd2', { tickets: 10 });

  const m1 = await makeP2P(a, b);
  await rows("UPDATE duel_matches SET started_at = now() - interval '70 seconds' WHERE id = $1", [m1.mid]);
  const eloBefore = (await profile(a)).elo_push;
  await call('pb_report_match_duel', [a, m1.mid, 10, 40, 60, false, true, false]);
  const grace = await call('pb_report_match_duel', [b, m1.mid, 20, 10, 60, false, true, false]);
  assert.equal(grace.waiting, true);
  assert.equal(grace.disputed, false);
  assert.equal(grace.applied, false);

  await rows("UPDATE duel_matches SET p1_reported_at = now() - interval '20 seconds', p2_reported_at = now() - interval '20 seconds' WHERE id = $1", [m1.mid]);
  const disp = await call('pb_report_match_duel', [a, m1.mid, 10, 40, 60, false, true, false]);
  assert.equal(disp.disputed, true);
  assert.equal(disp.applied, false);
  assert.equal((await profile(a)).elo_push, eloBefore);
  assert.equal((await profile(a)).duel_tickets, 10);
  assert.equal((await profile(b)).duel_tickets, 10);
  await call('pb_report_match_duel', [a, m1.mid, 10, 40, 60, false, true, false]);
  assert.equal((await profile(a)).duel_tickets, 10);

  const m2 = await makeP2P(a, b);
  await rows("UPDATE duel_matches SET started_at = now() - interval '10 seconds' WHERE id = $1", [m2.mid]);
  const sur = await call('pb_report_match_duel', [a, m2.mid, 5, 4, 5, true, true, false]);
  assert.equal(sur.applied, true);
  assert.equal(sur.myResult, 'lose');
  const bView = await call('pb_report_match_duel', [b, m2.mid, 4, 5, 5, false, true, false]);
  assert.equal(bView.applied, true);
  assert.equal(bView.myResult, 'win');

  const m3 = await makeP2P(a, b);
  const beforeM3A = (await profile(a)).duel_tickets;
  const beforeM3B = (await profile(b)).duel_tickets;
  await rows("UPDATE duel_matches SET started_at = now() - interval '70 seconds' WHERE id = $1", [m3.mid]);
  const noReportTimeout = await call('pb_report_match_duel', [a, m3.mid, 10, 10, 60, false, false, true]);
  assert.equal(noReportTimeout.cancelled, true);
  assert.equal(noReportTimeout.applied, false);
  assert.equal(Number(noReportTimeout.ticketsDelta), 1);
  assert.equal((await profile(a)).duel_tickets, beforeM3A + 1);
  assert.equal((await profile(b)).duel_tickets, beforeM3B + 1);
  const late = await call('pb_report_match_duel', [b, m3.mid, 10, 10, 60, false, true, false]);
  assert.equal(late.cancelled, true);
  assert.equal(late.applied, false);
  assert.equal((await profile(b)).duel_tickets, beforeM3B + 1);
});

test('unrecorded baseline applied after 0001/0002 on existing DB is idempotent and preserves data before 0003/0004', async () => {
  const legacy = await PGlite.create();
  try {
    const dir = path.resolve('supabase/migrations');
    const read = (name) => fs.readFileSync(path.join(dir, name), 'utf8');
    await legacy.exec(read('202612150000_baseline_schema.sql'));
    await legacy.exec(read('202612240001_duel_streak.sql'));
    await legacy.exec(read('202612240002_daily_duel_bot.sql'));

    const id = randomUUID();
    await legacy.query(`INSERT INTO profiles (id, username) VALUES ($1, 'existing_before_baseline')`, [id]);

    await legacy.exec(read('202612150000_baseline_schema.sql'));
    const kept = await legacy.query('SELECT username FROM profiles WHERE id = $1', [id]);
    assert.equal(kept.rows[0].username, 'existing_before_baseline');

    await legacy.exec(read('202612240003_security_integrity.sql'));
    await legacy.exec(read('202612240004_profile_locale.sql'));

    const tables = await legacy.query(`SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = 'public' AND table_name IN ('duel_matches', 'workouts')`);
    assert.equal(tables.rows[0].n, 2);
    const policies = await legacy.query(`SELECT count(*)::int AS n FROM pg_policies WHERE schemaname = 'public'`);
    assert.equal(policies.rows[0].n, 3);
    const cols = await legacy.query(`SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name IN ('workouts', 'profiles') AND column_name IN ('client_id', 'locale')`);
    assert.equal(cols.rows.length, 2);
  } finally {
    await legacy.close();
  }
});

test('bot surrender always loses, mints zero tickets and negative ELO, and wrong ex fails before replay', async () => {
  const u = await newUser('bsur', { tickets: 3, push: 1500, elo: 1400 });
  let prevTickets = 3;
  let prevElo = 1500;

  for (let i = 0; i < 3; i += 1) {
    const sid = randomUUID();
    const start = await call('pb_duel_start', [u, sid, 'push', true, 1]);
    assert.equal(start.ok, true);
    assert.equal(start.duelTickets, prevTickets - 1);
    assert.equal(start.duelTickets, 3 - (i + 1));

    const fin = await call('pb_finish_bot_duel', [u, sid, 'push', 250, 0, 0, true]);
    assert.equal(fin.myResult, 'lose');
    assert.equal(fin.myScore, 12);
    assert.ok(fin.oppScore > fin.myScore);
    assert.equal(fin.ticketsDelta, 0);
    assert.equal(fin.duelTickets, start.duelTickets);
    assert.ok(fin.newElo < prevElo);
    assert.equal(fin.profile.wins, 0);
    assert.equal(fin.profile.eloPush, fin.newElo);

    const replay = await call('pb_finish_bot_duel', [u, sid, 'push', 999, 0, 60, false]);
    assert.equal(replay.alreadySettled, true);
    assert.equal(replay.myResult, 'lose');
    assert.equal(replay.myScore, 12);
    assert.equal(replay.oppScore, fin.oppScore);
    assert.equal(replay.duelTickets, start.duelTickets);

    prevTickets = start.duelTickets;
    prevElo = fin.newElo;
  }
  assert.equal((await profile(u)).wins, 0);
  assert.equal((await profile(u)).duel_tickets, 0);

  const broke = await call('pb_duel_start', [u, randomUUID(), 'push', true, 1]);
  assert.equal(broke.ok, false);
  assert.equal(broke.error, 'no_duel_tickets');
  assert.equal(broke.duelTickets, 0);

  await rows('UPDATE profiles SET duel_tickets = 5 WHERE id = $1', [u]);
  const s1 = randomUUID();
  await call('pb_duel_start', [u, s1, 'push', true, 1]);
  const lowSur = await call('pb_finish_bot_duel', [u, s1, 'push', 0, 999, 1, true]);
  assert.equal(lowSur.myResult, 'lose');
  assert.equal(lowSur.ticketsDelta, 0);
  assert.equal(lowSur.duelTickets, 4);
  assert.ok(lowSur.oppScore > 0);

  await assert.rejects(() => call('pb_finish_bot_duel', [u, s1, 'squat', 0, 0, 1, true]), /bad session/);

  const s2 = randomUUID();
  await call('pb_duel_start', [u, s2, 'push', true, 1]);
  await assert.rejects(() => call('pb_finish_bot_duel', [u, s2, 'squat', 5, 0, 60, false]), /bad session/);
});

test('cross-day duplicate pb_record_workout replay returns current day quests and week state', async () => {
  const u = await newUser('xdup');
  const cid = randomUUID();
  const first = await call('pb_record_workout', [u, 'push', 12, 12, 'camera', 'free', 8, null, cid]);
  assert.equal(first.ok, true);

  await rows(`UPDATE workouts SET day = public.pb_local_today($2) - 1, created_at = now() - interval '1 day' WHERE id = $1`, [first.workoutId, u]);
  await rows(`SELECT public.pb_ensure_daily_quests($1)`, [u]);
  await rows(
    `INSERT INTO daily_quests (user_id, day, code, kind, exercise, target)
     SELECT user_id, public.pb_local_today($1) - 1, code, kind, exercise, 999
     FROM daily_quests WHERE user_id = $1 AND day = public.pb_local_today($1)
     ON CONFLICT (user_id, day, code) DO UPDATE SET target = 999`,
    [u],
  );
  await rows(`UPDATE daily_quests SET target = 555 WHERE user_id = $1 AND day = public.pb_local_today($1) AND code = 'main'`, [u]);

  const dup = await call('pb_record_workout', [u, 'push', 12, 12, 'camera', 'free', 8, null, cid]);
  assert.equal(dup.duplicate, true);
  assert.equal(dup.workoutId, first.workoutId);
  assert.equal(dup.workout.id, first.workoutId);

  const todayQuests = await rows(`SELECT code, target, progress FROM daily_quests WHERE user_id = $1 AND day = public.pb_local_today($1)`, [u]);
  assert.equal(dup.quests.length, todayQuests.length);
  for (const q of todayQuests) {
    const got = dup.quests.find((x) => x.code === q.code);
    assert.ok(got, `missing quest ${q.code}`);
    assert.equal(got.target, q.target);
    assert.equal(got.progress, q.progress);
  }
  assert.equal(dup.quests.find((x) => x.code === 'main').target, 555);

  const expectedWeek = (await rows(
    `SELECT count(distinct day)::int AS n FROM workouts
     WHERE user_id = $1 AND day BETWEEN public.pb_local_today($1) - (extract(isodow FROM public.pb_local_today($1))::int - 1)
       AND public.pb_local_today($1) - (extract(isodow FROM public.pb_local_today($1))::int - 1) + 6`,
    [u],
  ))[0].n;
  assert.equal(dup.weekActiveDays, expectedWeek);
  assert.equal(dup.profile.workoutsCount, 1);
});

test('P2P uses self reports as official scores, allows report updates, and grace window allows late correction', async () => {
  const a = await newUser('poff1', { tickets: 10 });
  const b = await newUser('poff2', { tickets: 10 });
  const { mid } = await makeP2P(a, b);
  await rows("UPDATE duel_matches SET started_at = now() - interval '70 seconds' WHERE id = $1", [mid]);

  const wA0 = await call('pb_report_match_duel', [a, mid, 12, 21, 60, false, true, false]);
  assert.equal(wA0.waiting, true);
  const t1 = (await rows('SELECT p1_reported_at FROM duel_matches WHERE id = $1', [mid]))[0].p1_reported_at;
  assert.ok(t1);

  const wA1 = await call('pb_report_match_duel', [a, mid, 10, 21, 60, false, true, false]);
  assert.equal(wA1.waiting, true);
  const rowA = (await rows('SELECT p1_self, p1_reported_at FROM duel_matches WHERE id = $1', [mid]))[0];
  assert.equal(rowA.p1_self, 10);
  assert.ok(new Date(rowA.p1_reported_at).getTime() >= new Date(t1).getTime());

  const wB = await call('pb_report_match_duel', [b, mid, 20, 11, 60, false, true, false]);
  assert.equal(wB.applied, true);
  assert.equal(wB.myScore, 20);
  assert.equal(wB.oppScore, 10);
  const mRow = (await rows('SELECT score1, score2 FROM duel_matches WHERE id = $1', [mid]))[0];
  assert.deepEqual(mRow, { score1: 10, score2: 20 });

  const ga = await newUser('grc1', { tickets: 10 });
  const gb = await newUser('grc2', { tickets: 10 });
  const m2 = await makeP2P(ga, gb);
  await rows("UPDATE duel_matches SET started_at = now() - interval '70 seconds' WHERE id = $1", [m2.mid]);
  await call('pb_report_match_duel', [ga, m2.mid, 10, 30, 60, false, true, false]);
  const g1 = await call('pb_report_match_duel', [gb, m2.mid, 25, 10, 60, false, true, false]);
  assert.equal(g1.waiting, true);
  assert.equal(g1.disputed, false);

  const fixed = await call('pb_report_match_duel', [gb, m2.mid, 30, 10, 60, false, true, false]);
  assert.equal(fixed.applied, true);
  assert.equal(fixed.disputed, false);
  assert.equal(fixed.myScore, 30);
  assert.equal(fixed.oppScore, 10);
  assert.equal(fixed.myResult, 'win');
});

test('P2P timeout cannot cancel before 65s elapsed, early disconnect skips report validation, leaver timeout forfeits', async () => {
  const a = await newUser('pto1', { tickets: 10 });
  const b = await newUser('pto2', { tickets: 10 });
  const { mid } = await makeP2P(a, b);
  await rows("UPDATE duel_matches SET started_at = now() - interval '50 seconds' WHERE id = $1", [mid]);

  const earlyCancel = await call('pb_report_match_duel', [b, mid, 50, 10, 0, false, false, true]);
  assert.equal(earlyCancel.ok, true);
  assert.equal(earlyCancel.applied, false);
  assert.equal(earlyCancel.waiting, true);
  assert.equal(earlyCancel.cancelled, false);
  assert.equal((await profile(a)).duel_tickets, 9);
  assert.equal((await profile(b)).duel_tickets, 9);
  assert.deepEqual((await rows('SELECT p1_self, p2_self FROM duel_matches WHERE id = $1', [mid]))[0], { p1_self: null, p2_self: null });

  const pollNegDur = await call('pb_report_match_duel', [b, mid, 0, 0, -5, false, false, false]);
  assert.equal(pollNegDur.waiting, true);
  assert.equal(pollNegDur.applied, false);

  await rows("UPDATE duel_matches SET started_at = now() - interval '70 seconds' WHERE id = $1", [mid]);
  const realTimeout = await call('pb_report_match_duel', [b, mid, 50, 0, 0, false, false, true]);
  assert.equal(realTimeout.cancelled, true);
  assert.equal(realTimeout.applied, false);
  assert.equal((await profile(a)).duel_tickets, 10);
  assert.equal((await profile(b)).duel_tickets, 10);

  const m2 = await makeP2P(a, b);
  const earlyDisc = await call('pb_report_match_duel', [a, m2.mid, 50, 3, 5, false, true, true]);
  assert.equal(earlyDisc.ok, true);
  assert.equal(earlyDisc.waiting, true);
  const m2Row = (await rows('SELECT p1_self, status FROM duel_matches WHERE id = $1', [m2.mid]))[0];
  assert.equal(m2Row.p1_self, null);
  assert.equal(m2Row.status, 'active');

  await rows("UPDATE duel_matches SET started_at = now() - interval '70 seconds' WHERE id = $1", [m2.mid]);
  await call('pb_report_match_duel', [b, m2.mid, 12, 10, 60, false, true, false]);
  const m2Forfeit = await call('pb_report_match_duel', [b, m2.mid, 12, 10, 60, false, false, true]);
  assert.equal(m2Forfeit.cancelled, false);
  assert.equal(m2Forfeit.applied, true);
  assert.equal(m2Forfeit.forfeit, true);
  assert.equal(m2Forfeit.myResult, 'win');
  assert.equal((await profile(b)).duel_tickets, 11);
  assert.equal((await profile(a)).duel_tickets, 9);
});

test('pb_refund_duel_ticket refuses active/joined match cancellation, cancels unjoined lobby, and is idempotent on settled', async () => {
  const a = await newUser('rf1', { tickets: 10 });
  const b = await newUser('rf2', { tickets: 10 });
  const outsider = await newUser('rf3', { tickets: 10 });
  const { mid, ca, jb } = await makeP2P(a, b);

  const badRefund = await call('pb_refund_duel_ticket', [ca.sessionId, outsider]);
  assert.equal(badRefund.ok, true);
  assert.equal(badRefund.ticketsDelta, 0);
  assert.equal((await profile(a)).duel_tickets, 9);
  assert.equal((await profile(b)).duel_tickets, 9);
  assert.equal((await rows('SELECT status FROM duel_matches WHERE id = $1', [mid]))[0].status, 'active');

  const refA = await call('pb_refund_duel_ticket', [ca.sessionId, a]);
  assert.equal(refA.ok, false);
  assert.equal(refA.error, 'match_already_started');
  assert.equal(refA.ticketsDelta, 0);
  assert.equal((await profile(a)).duel_tickets, 9);
  assert.equal((await profile(b)).duel_tickets, 9);
  assert.equal((await rows('SELECT status FROM duel_matches WHERE id = $1', [mid]))[0].status, 'active');

  const rejoinB = await call('pb_duel_match_join', [b, mid, null, true]);
  assert.equal(rejoinB.ok, true);
  assert.equal(rejoinB.sessionId, jb.sessionId);

  const lobbyId = randomUUID();
  const lobby = await call('pb_duel_match_create', [a, lobbyId, 'push', null, true]);
  assert.equal(lobby.ok, true);
  assert.equal((await profile(a)).duel_tickets, 8);
  const lobbyRef = await call('pb_refund_duel_ticket', [lobby.sessionId, a]);
  assert.equal(lobbyRef.ok, true);
  assert.equal(lobbyRef.matchCancelled, true);
  assert.equal(lobbyRef.ticketsDelta, 1);
  assert.equal(lobbyRef.duelTickets, 9);
  assert.equal((await profile(a)).duel_tickets, 9);
  const lobbyRefAgain = await call('pb_refund_duel_ticket', [lobby.sessionId, a]);
  assert.equal(lobbyRefAgain.ok, true);
  assert.equal(lobbyRefAgain.alreadySettled, true);
  assert.equal(lobbyRefAgain.ticketsDelta, 0);
  assert.equal(lobbyRefAgain.duelTickets, 9);
  assert.deepEqual(await call('pb_duel_match_join', [b, lobbyId, null, true]), { ok: false, error: 'bad match state' });

  const eloA = (await profile(a)).elo_push;
  await rows("UPDATE duel_matches SET started_at = now() - interval '70 seconds' WHERE id = $1", [mid]);
  const lateA = await call('pb_report_match_duel', [a, mid, 15, 10, 60, false, true, false]);
  const lateB = await call('pb_report_match_duel', [b, mid, 10, 15, 60, false, true, false]);
  assert.equal(lateA.applied, false);
  assert.equal(lateA.waiting, true);
  assert.equal(lateB.applied, true);
  assert.equal(lateB.myResult, 'lose');
  assert.ok((await profile(a)).elo_push > eloA);
  assert.equal((await profile(a)).duel_tickets, 11);
  assert.equal((await profile(b)).duel_tickets, 9);

  const beforeM2A = (await profile(a)).duel_tickets;
  const beforeM2B = (await profile(b)).duel_tickets;
  const m2 = await makeP2P(a, b);
  await rows("UPDATE duel_matches SET started_at = now() - interval '70 seconds' WHERE id = $1", [m2.mid]);
  await call('pb_report_match_duel', [a, m2.mid, 20, 10, 60, false, true, false]);
  await call('pb_report_match_duel', [b, m2.mid, 10, 20, 60, false, true, false]);
  assert.equal((await profile(a)).duel_tickets, beforeM2A + 1);
  assert.equal((await profile(b)).duel_tickets, beforeM2B - 1);

  const loserRefund = await call('pb_refund_duel_ticket', [m2.jb.sessionId, b]);
  assert.equal(loserRefund.ok, true);
  assert.equal(loserRefund.alreadySettled, true);
  assert.equal(loserRefund.ticketsDelta, 0);
  assert.equal((await profile(b)).duel_tickets, beforeM2B - 1);
  assert.equal((await profile(a)).duel_tickets, beforeM2A + 1);

  const rejoinFinished = await call('pb_duel_match_join', [b, m2.mid, null, true]);
  assert.deepEqual(rejoinFinished, { ok: false, error: 'bad match state' });
});

test('pb_record_workout derives server source from context and rejects out-of-range bestSet', async () => {
  const u = await newUser('src');
  for (const [context, pSource, expected] of [
    ['duel', 'manual', 'duel'],
    ['ranked', 'spoofed', 'duel'],
    ['challenge', 'camera', 'challenge'],
    ['free', 'manual', 'camera'],
  ]) {
    const r = await call('pb_record_workout', [u, 'push', 10, 15, pSource, context, 10, null, randomUUID()]);
    assert.equal(r.ok, true);
    const w = (await rows('SELECT source, context FROM public.workouts WHERE id = $1', [r.workoutId]))[0];
    assert.equal(w.source, expected, `context=${context}`);
    assert.equal(w.context, context);
  }
  await assert.rejects(() => call('pb_record_workout', [u, 'push', 10, 15, 'camera', 'free', 0, null, null]), /bad bestSet/);
  await assert.rejects(() => call('pb_record_workout', [u, 'push', 10, 15, 'camera', 'free', 11, null, null]), /bad bestSet/);
});

test('pb_record_workout enforces 30/hour rate limit atomically while allowing client_id replay and logging event', async () => {
  const u = await newUser('ratelim');
  const replayCid = randomUUID();
  await rows(
    `INSERT INTO public.workouts (user_id, day, exercise, reps, duration_sec, source, context, best_set, xp_gained, client_id)
     SELECT $1, public.pb_local_today($1), 'push', 5, 10, 'camera', 'free', 5, 0,
            CASE WHEN g = 1 THEN $2::uuid ELSE gen_random_uuid() END
     FROM generate_series(1, 30) AS g`,
    [u, replayCid],
  );

  const limited = await call('pb_record_workout', [u, 'push', 10, 15, 'camera', 'free', 10, null, randomUUID()]);
  assert.deepEqual(limited, { ok: false, error: 'rate_limited', retryAfterSec: 60 });

  const events = await rows("SELECT * FROM public.anticheat_events WHERE user_id = $1 AND kind = 'workout_rate_hour'", [u]);
  assert.equal(events.length, 1);
  assert.equal(events[0].reps, 10);
  assert.equal(Number(events[0].meta.hourCount), 30);

  const cnt = await rows('SELECT count(*)::int AS n FROM public.workouts WHERE user_id = $1', [u]);
  assert.equal(cnt[0].n, 30);

  const replay = await call('pb_record_workout', [u, 'push', 5, 10, 'manual', 'free', 5, null, replayCid]);
  assert.equal(replay.ok, true);
  assert.equal(replay.duplicate, true);
  const eventsAfter = await rows("SELECT count(*)::int AS n FROM public.anticheat_events WHERE user_id = $1 AND kind = 'workout_rate_hour'", [u]);
  assert.equal(eventsAfter[0].n, 1);
});

test('pb_record_workout soft-flags sustained fast pace while still accepting the workout', async () => {
  const u = await newUser('anom');
  const normal = await call('pb_record_workout', [u, 'push', 10, 15, 'camera', 'free', 10, null, randomUUID()]);
  assert.equal(normal.ok, true);
  assert.equal(normal.flagged, false);
  assert.deepEqual(normal.flags, []);

  const fast = await call('pb_record_workout', [u, 'push', 40, 22, 'camera', 'free', 40, null, randomUUID()]);
  assert.equal(fast.ok, true);
  assert.equal(fast.flagged, true);
  assert.ok(fast.flags.includes('fast_pace'));

  const anomalies = await rows("SELECT * FROM public.anticheat_events WHERE user_id = $1 AND kind = 'workout_anomaly'", [u]);
  assert.equal(anomalies.length, 1);
  assert.ok(anomalies[0].meta.flags.includes('fast_pace'));

  const cnt = await rows('SELECT count(*)::int AS n FROM public.workouts WHERE user_id = $1', [u]);
  assert.equal(cnt[0].n, 2);
});

test('anticheat_events ACL allows service_role insert/select and denies anon', async () => {
  const u = await newUser('aclue');
  await db.exec('SET ROLE service_role');
  try {
    await rows('INSERT INTO public.anticheat_events (user_id, kind) VALUES ($1, $2)', [u, 'acl_smoke']);
    const found = await rows('SELECT kind FROM public.anticheat_events WHERE user_id = $1 AND kind = $2', [u, 'acl_smoke']);
    assert.equal(found.length, 1);
  } finally {
    await db.exec('RESET ROLE');
  }

  await db.exec('SET ROLE anon');
  try {
    await assert.rejects(() => rows('SELECT * FROM public.anticheat_events'), /permission denied/);
    await assert.rejects(() => rows("INSERT INTO public.anticheat_events (user_id, kind) VALUES (NULL, 'anon_bad')"), /permission denied/);
    await assert.rejects(() => call('pb_record_workout', [u, 'push', 10, 15, 'camera', 'free', 10, null, null]), /permission denied/);
  } finally {
    await db.exec('RESET ROLE');
  }
});

test('duel pace caps reject impossible scores in P2P and bot duels, and dispute branch journals mismatch', async () => {
  const a = await newUser('pacea', { tickets: 20 });
  const b = await newUser('paceb', { tickets: 20 });

  const m = await makeP2P(a, b, 'push', true);
  await rows("UPDATE duel_matches SET started_at = now() - interval '70 seconds' WHERE id = $1", [m.mid]);
  await assert.rejects(() => call('pb_report_match_duel', [a, m.mid, 120, 10, 40, false, true, false]), /bad result/);
  await assert.rejects(() => call('pb_report_match_duel', [a, m.mid, 70, 10, 40, false, true, false]), /bad result/);

  const u = await newUser('botpace', { tickets: 5 });
  const sid = randomUUID();
  await call('pb_duel_start', [u, sid, 'push', true, 1000]);
  await rows("UPDATE duel_sessions SET created_at = now() - interval '65 seconds' WHERE id = $1", [sid]);
  await assert.rejects(() => call('pb_finish_bot_duel', [u, sid, 'push', 120, 0, 40, false]), /bad result/);

  const dm = await makeP2P(a, b, 'push', true);
  await rows("UPDATE duel_matches SET started_at = now() - interval '70 seconds', created_at = now() - interval '70 seconds' WHERE id = $1", [dm.mid]);
  await call('pb_report_match_duel', [a, dm.mid, 10, 40, 60, false, true, false]);
  await call('pb_report_match_duel', [b, dm.mid, 20, 10, 60, false, true, false]);
  await rows("UPDATE duel_matches SET p1_reported_at = now() - interval '20 seconds', p2_reported_at = now() - interval '20 seconds' WHERE id = $1", [dm.mid]);
  const disp = await call('pb_report_match_duel', [a, dm.mid, 10, 40, 60, false, true, false]);
  assert.equal(disp.disputed, true);
  const mismatchRows = await rows("SELECT * FROM public.anticheat_events WHERE user_id = $1 AND kind = 'duel_score_mismatch'", [a]);
  assert.ok(mismatchRows.some((r) => r.meta.matchId === dm.mid));
});
