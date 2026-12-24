import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

let db;
let tgSeq = 400000000;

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
      extra.tickets ?? 20,
      extra.ticketsDay ?? null,
      extra.coins ?? 500,
      extra.xp ?? 0,
      extra.tz ?? 'Europe/Moscow',
    ],
  );
  return id;
}

function achievementCoins(r) {
  return (r.unlocked || []).reduce((sum, a) => sum + Number(a.coins || 0), 0);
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

async function makeStaleSession(user, ageInterval, isBot = true, freeDaily = false) {
  const sid = randomUUID();
  await rows(
    `INSERT INTO public.duel_sessions (id, user_id, ex, is_bot, bot_elo, free_daily_bot, created_at)
     VALUES ($1, $2, 'push', $3, 1000, $4, now() - $5::interval)`,
    [sid, user, isBot, freeDaily, ageInterval],
  );
  return sid;
}

before(async () => {
  db = await PGlite.create();
  await db.exec('CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;');
  const dir = path.resolve('supabase/migrations');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
  assert.ok(files.includes('202612240009_economy_relay_payment_integrity.sql'));
  for (const file of files) {
    await db.exec(fs.readFileSync(path.join(dir, file), 'utf8'));
  }
});

after(async () => {
  await db?.close();
});

test('0009 ACL, unique indexes, new columns, and English locale default are in place', async () => {
  const idx = await rows(`SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND indexname IN (
    'duel_payment_credits_payload_key', 'duel_matches_p1_session_key', 'duel_matches_p2_session_key', 'challenges_workout_id_key'
  )`);
  assert.deepEqual(idx.map((r) => r.indexname).sort(), [
    'challenges_workout_id_key',
    'duel_matches_p1_session_key',
    'duel_matches_p2_session_key',
    'duel_payment_credits_payload_key',
  ]);

  const cols = await rows(`SELECT column_name, data_type FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'profiles'
      AND column_name IN ('challenge_reward_day', 'challenge_reward_count')`);
  assert.equal(cols.length, 2);

  const u = randomUUID();
  await rows(`INSERT INTO public.profiles (id, username) VALUES ($1, $2)`, [u, `locdef_${u.slice(0, 8)}`]);
  assert.equal((await profile(u)).locale, 'en');

  await db.exec('SET ROLE anon');
  try {
    await assert.rejects(() => rows('SELECT * FROM public.room_relay_participants'), /permission denied/);
    await assert.rejects(() => call('pb_cleanup_stale_duels', []), /permission denied/);
  } finally {
    await db.exec('RESET ROLE');
  }
});

test('timezone flip-flop cannot re-refill duel tickets or reset UTC daily coin anchor (20 cycles)', async () => {
  const utcToday = (await rows(`SELECT (now() AT TIME ZONE 'UTC')::date AS d`))[0].d.toISOString().slice(0, 10);
  const u = await newUser('tzt', { tickets: 1 });
  await rows(
    `UPDATE public.profiles SET duel_tickets = 1, duel_tickets_day = (now() AT TIME ZONE 'UTC')::date - 1, timezone = 'Pacific/Kiritimati' WHERE id = $1`,
    [u],
  );

  assert.equal(await call('pb_ensure_duel_tickets', [u]), 3);
  await rows(`UPDATE public.profiles SET duel_tickets = 0 WHERE id = $1`, [u]);

  for (let i = 0; i < 20; i += 1) {
    const tz = i % 2 === 0 ? 'Etc/GMT+12' : 'Pacific/Kiritimati';
    await rows(`UPDATE public.profiles SET timezone = $2 WHERE id = $1`, [u, tz]);
    const got = await call('pb_ensure_duel_tickets', [u]);
    assert.equal(got, 0, `unexpected refill on cycle ${i}`);
  }
  const p = await profile(u);
  assert.equal(p.duel_tickets, 0);
  assert.equal(p.duel_tickets_day.toISOString().slice(0, 10), utcToday);

  // Purchased tickets above 3 survive a new UTC day refill.
  const rich = await newUser('tzrich', { tickets: 80 });
  await rows(`UPDATE public.profiles SET duel_tickets_day = (now() AT TIME ZONE 'UTC')::date - 1 WHERE id = $1`, [rich]);
  assert.equal(await call('pb_ensure_duel_tickets', [rich]), 80);

  // Duel coin daily counter anchors to UTC day and does not reset when timezone changes.
  const cu = await newUser('tzc', { tickets: 10 });
  await rows(
    `UPDATE public.profiles SET duel_coins_day = (now() AT TIME ZONE 'UTC')::date, duel_coins_count = 10, timezone = 'Pacific/Kiritimati' WHERE id = $1`,
    [cu],
  );
  for (let i = 0; i < 20; i += 1) {
    await rows(`UPDATE public.profiles SET timezone = $2 WHERE id = $1`, [cu, i % 2 ? 'Etc/GMT+12' : 'Pacific/Kiritimati']);
    await call('pb_apply_duel_player', [cu, 'push', 0, 'draw', false]);
  }
  const cp = await profile(cu);
  assert.equal(cp.duel_coins_day.toISOString().slice(0, 10), utcToday);
  assert.equal(cp.duel_coins_count, 30, 'coin counter incremented per call instead of resetting on timezone flips');

  for (const fnName of ['pb_apply_duel_player', 'pb_finish_bot_duel', 'pb_report_match_duel']) {
    const sig = fnName === 'pb_apply_duel_player' ? 'uuid,text,integer,text,boolean'
      : fnName === 'pb_finish_bot_duel' ? 'uuid,uuid,text,integer,integer,numeric,boolean'
        : 'uuid,uuid,integer,integer,numeric,boolean,boolean,boolean';
    const def = await rows(`SELECT pg_get_functiondef($1::regprocedure) AS d`, [`public.${fnName}(${sig})`]);
    assert.doesNotMatch(def[0].d, /duel_coins_day IS DISTINCT FROM public\.pb_local_today|duel_coins_day = public\.pb_local_today/);
  }
});

test('free daily bot limit is a rolling 24h window immune to timezone flips and keeps reuse/schedule contract', async () => {
  const u = await newUser('freebot', { tickets: 12 });
  const ids = [];
  for (let i = 0; i < 5; i += 1) {
    await rows(`UPDATE public.profiles SET timezone = $2 WHERE id = $1`, [u, i % 2 ? 'Etc/GMT+12' : 'Pacific/Kiritimati']);
    const sid = randomUUID();
    ids.push(sid);
    const r = await call('pb_daily_bot_start', [u, sid, 'push', 1000]);
    assert.equal(r.ok, true);
    assert.equal(r.dailyFree, true);
    assert.equal(r.duelTickets, 12);
    assert.ok(Array.isArray(r.schedule) && r.schedule.length >= 10);
    assert.ok(r.botElo >= 400 && r.botElo <= 2600);
  }

  for (let i = 0; i < 20; i += 1) {
    await rows(`UPDATE public.profiles SET timezone = $2 WHERE id = $1`, [u, i % 2 ? 'Pacific/Kiritimati' : 'Etc/GMT+12']);
    const r = await call('pb_daily_bot_start', [u, randomUUID(), 'push', 1000]);
    assert.deepEqual(r, { ok: false, error: 'daily_bot_limit', duelTickets: 12 });
  }
  assert.equal((await rows('SELECT count(*)::int AS n FROM duel_sessions WHERE user_id = $1 AND free_daily_bot', [u]))[0].n, 5);

  const reuse = await call('pb_daily_bot_start', [u, ids[0], 'push', 9999]);
  assert.equal(reuse.ok, true);
  assert.equal(reuse.dailyFree, true);
  assert.equal(reuse.sessionId, ids[0]);
  assert.ok(Array.isArray(reuse.schedule) && reuse.schedule.length >= 10);

  await rows(`UPDATE public.duel_sessions SET created_at = now() - interval '25 hours' WHERE id = $1`, [ids[0]]);
  const afterWindow = await call('pb_daily_bot_start', [u, randomUUID(), 'push', 1000]);
  assert.equal(afterWindow.ok, true);
});

test('duel payment credits an invoice payload once across different charge_ids while preserving payer/charge checks', async () => {
  const u = await newUser('payint', { tickets: 3 });
  const tg = Number((await profile(u)).telegram_id);
  await rows(
    `INSERT INTO duel_invoices (payload, user_id, tickets, stars) VALUES
      ('pay_integrity_1', $1, 5, 50), ('pay_integrity_2', $1, 5, 50)`,
    [u],
  );

  const first = await call('pb_credit_duel_payment', ['pay_integrity_1', 'chg_integrity_A', tg]);
  assert.deepEqual(first, { ok: true, tickets: 5, duelTickets: 8 });

  const secondCharge = await call('pb_credit_duel_payment', ['pay_integrity_1', 'chg_integrity_B', tg]);
  assert.deepEqual(secondCharge, { ok: true, already: true, tickets: 5, duelTickets: 8 });
  assert.equal((await profile(u)).duel_tickets, 8);

  const wrongPayerAfterPaid = await call('pb_credit_duel_payment', ['pay_integrity_1', 'chg_integrity_C', tg + 1]);
  assert.deepEqual(wrongPayerAfterPaid, { ok: false, error: 'wrong_payer' });
  const badChargeAfterPaid = await call('pb_credit_duel_payment', ['pay_integrity_1', 'x', tg]);
  assert.deepEqual(badChargeAfterPaid, { ok: false, error: 'bad_charge' });

  const sameChargeOtherInvoice = await call('pb_credit_duel_payment', ['pay_integrity_2', 'chg_integrity_A', tg]);
  assert.deepEqual(sameChargeOtherInvoice, { ok: false, error: 'charge_used' });
  assert.equal((await profile(u)).duel_tickets, 8);
  assert.equal((await rows(`SELECT count(*)::int AS n FROM duel_payment_credits WHERE payload = 'pay_integrity_1'`))[0].n, 1);
  assert.equal((await rows(`SELECT paid_at FROM duel_invoices WHERE payload = 'pay_integrity_2'`))[0].paid_at, null);

  await assert.rejects(
    () => rows(`INSERT INTO public.duel_payment_credits (charge_id, payload, user_id, tickets) VALUES ('chg_direct_dup', 'pay_integrity_1', $1, 5)`, [u]),
    /duplicate key|unique/i,
  );
});

test('session reuse is rejected across matches, same-match retry is idempotent and does not double-charge tickets', async () => {
  const a = await newUser('sessA', { tickets: 20 });
  const b = await newUser('sessB', { tickets: 20 });
  const c = await newUser('sessC', { tickets: 20 });

  const sid = randomUUID();
  const m1 = randomUUID();
  const create1 = await call('pb_duel_match_create', [a, m1, 'push', sid, true]);
  assert.equal(create1.ok, true);
  assert.equal(create1.sessionId, sid);
  assert.equal((await profile(a)).duel_tickets, 19);

  const m2 = await call('pb_duel_match_create', [a, randomUUID(), 'push', sid, true]);
  assert.deepEqual(m2, { ok: false, error: 'session_already_used' });
  assert.equal((await profile(a)).duel_tickets, 19, 'failed reuse did not consume an extra ticket');

  const retrySame = await call('pb_duel_match_create', [a, m1, 'push', sid, true]);
  assert.equal(retrySame.ok, true);
  assert.equal(retrySame.matchId, m1);
  assert.equal(retrySame.sessionId, sid);
  assert.equal((await profile(a)).duel_tickets, 19);

  const directReuse = await call('pb_duel_start', [a, sid, 'push', false, 1000]);
  assert.equal(directReuse.ok, false);
  assert.equal(directReuse.error, 'session_already_used');

  // B pre-creates a standalone PvP session then tries to attach it to M1 and later to another lobby M5.
  const sb = randomUUID();
  const startB = await call('pb_duel_start', [b, sb, 'push', false, 1000]);
  assert.equal(startB.ok, true);
  const joinedM1 = await call('pb_duel_match_join', [b, m1, sb, true]);
  assert.equal(joinedM1.ok, true);
  assert.equal(joinedM1.sessionId, sb);
  assert.equal((await profile(b)).duel_tickets, 19);

  const reuseBOnM2 = await call('pb_duel_match_create', [b, randomUUID(), 'push', sb, true]);
  assert.deepEqual(reuseBOnM2, { ok: false, error: 'session_already_used' });

  const m5 = randomUUID();
  assert.equal((await call('pb_duel_match_create', [c, m5, 'push', null, true])).ok, true);
  const cTickets = (await profile(c)).duel_tickets;
  const bBefore = (await profile(b)).duel_tickets;
  const joinReuse = await call('pb_duel_match_join', [b, m5, sb, true]);
  assert.deepEqual(joinReuse, { ok: false, error: 'session_already_used' });
  assert.equal((await profile(b)).duel_tickets, bBefore);
  assert.equal((await profile(c)).duel_tickets, cTickets);
  const m5Row = (await rows('SELECT status, player2_id FROM duel_matches WHERE id = $1', [m5]))[0];
  assert.equal(m5Row.status, 'waiting');
  assert.equal(m5Row.player2_id, null);

  // Same p_session_id cannot be attached to two matches even by direct SQL (unique indexes).
  await assert.rejects(
    () => rows(`INSERT INTO public.duel_matches (id, ex, player1_id, status, p1_session_id) VALUES ($1, 'push', $2, 'waiting', $3)`, [randomUUID(), a, sid]),
    /duplicate key|unique/i,
  );
});

test('pb_refund_duel_ticket blocks joined/active refund cancellation, allows unjoined lobby refund, and settles cleanly once', async () => {
  const a = await newUser('rfA', { tickets: 10 });
  const b = await newUser('rfB', { tickets: 10 });
  const stranger = await newUser('rfC', { tickets: 10 });

  // Unjoined lobby refunds once and never echoes a stale delta on repeat.
  const lobbyId = randomUUID();
  const lobby = await call('pb_duel_match_create', [a, lobbyId, 'push', null, true]);
  assert.equal(lobby.duelTickets, 9);
  const otherTry = await call('pb_refund_duel_ticket', [lobby.sessionId, stranger]);
  assert.equal(otherTry.ok, true);
  assert.equal(otherTry.ticketsDelta, 0);
  assert.equal((await profile(a)).duel_tickets, 9);

  const first = await call('pb_refund_duel_ticket', [lobby.sessionId, a]);
  assert.equal(first.ok, true);
  assert.equal(first.matchCancelled, true);
  assert.equal(first.ticketsDelta, 1);
  assert.equal(first.duelTickets, 10);
  const again = await call('pb_refund_duel_ticket', [lobby.sessionId, a]);
  assert.deepEqual(again, { ok: true, duelTickets: 10, ticketsDelta: 0, alreadySettled: true });
  assert.equal((await profile(a)).duel_tickets, 10);

  // Joined active match refuses cancellation; ELO and ticket accounting still apply normally afterwards.
  const { mid, ca, jb } = await makeP2P(a, b, true);
  assert.equal(ca.duelTickets, 9);
  assert.equal(jb.duelTickets, 9);

  const refJoined = await call('pb_refund_duel_ticket', [ca.sessionId, a]);
  assert.deepEqual(refJoined, { ok: false, error: 'match_already_started', duelTickets: 9, ticketsDelta: 0 });
  assert.deepEqual((await rows('SELECT status, elo_applied FROM duel_matches WHERE id = $1', [mid]))[0], { status: 'active', elo_applied: false });
  const unsettledCount = (await rows('SELECT count(*)::int AS n FROM duel_sessions WHERE id IN ($1, $2) AND settled_at IS NULL', [ca.sessionId, jb.sessionId]))[0].n;
  assert.equal(unsettledCount, 2);

  // Even a joined match manually forced back to waiting with player2_id set cannot be refunded.
  await rows(`UPDATE duel_matches SET status = 'waiting' WHERE id = $1`, [mid]);
  const refJoinedWaiting = await call('pb_refund_duel_ticket', [jb.sessionId, b]);
  assert.equal(refJoinedWaiting.error, 'match_already_started');
  assert.equal((await profile(b)).duel_tickets, 9);
  await rows(`UPDATE duel_matches SET status = 'active' WHERE id = $1`, [mid]);

  const eloA0 = (await profile(a)).elo_push;
  await rows(`UPDATE duel_matches SET started_at = now() - interval '70 seconds' WHERE id = $1`, [mid]);
  await call('pb_report_match_duel', [a, mid, 18, 9, 60, false, true, false]);
  const winBView = await call('pb_report_match_duel', [b, mid, 9, 18, 60, false, true, false]);
  assert.equal(winBView.applied, true);
  assert.equal(winBView.myResult, 'lose');
  assert.ok((await profile(a)).elo_push > eloA0);
  assert.equal((await profile(a)).duel_tickets, 11);
  assert.equal((await profile(b)).duel_tickets, 9);

  const postSettleRefund = await call('pb_refund_duel_ticket', [ca.sessionId, a]);
  assert.deepEqual(postSettleRefund, { ok: true, duelTickets: 11, ticketsDelta: 0, alreadySettled: true });
});

test('bot session refunds: <45s paid refund restores ticket once and blocks finish; >45s refused; stale cleanup & >60m finish block', async () => {
  const u = await newUser('botrf', { tickets: 10, push: 1000, coins: 300 });

  // Free daily bot refund mints nothing and marks settled so it cannot later be finished for ELO.
  const freeSid = randomUUID();
  assert.equal((await call('pb_daily_bot_start', [u, freeSid, 'push', 1000])).ok, true);
  const freeRef = await call('pb_refund_duel_ticket', [freeSid, u]);
  assert.deepEqual(freeRef, { ok: true, duelTickets: 10, ticketsDelta: 0 });
  assert.equal((await profile(u)).duel_tickets, 10);
  await assert.rejects(() => call('pb_finish_bot_duel', [u, freeSid, 'push', 20, 0, 60, false]), /bad session/);

  // Paid bot <45s refund returns exactly 1 ticket once and blocks subsequent finish.
  const paidSid = randomUUID();
  const st = await call('pb_duel_start', [u, paidSid, 'push', true, 1000]);
  assert.equal(st.ok, true);
  assert.equal(st.duelTickets, 9);
  const ref1 = await call('pb_refund_duel_ticket', [paidSid, u]);
  assert.deepEqual(ref1, { ok: true, duelTickets: 10, ticketsDelta: 1 });
  const ref2 = await call('pb_refund_duel_ticket', [paidSid, u]);
  assert.equal(ref2.alreadySettled, true);
  assert.equal(ref2.ticketsDelta, 0);
  assert.equal(ref2.duelTickets, 10);

  await rows(`UPDATE duel_sessions SET created_at = now() - interval '70 seconds' WHERE id = $1`, [paidSid]);
  const pBefore = await profile(u);
  await assert.rejects(() => call('pb_finish_bot_duel', [u, paidSid, 'push', 40, 0, 60, false]), /bad session/);
  await assert.rejects(() => call('pb_finish_bot_duel', [u, paidSid, 'push', 20, 0, 60, false]), /bad session/);
  const pAfter = await profile(u);
  assert.equal(pAfter.elo_push, pBefore.elo_push);
  assert.equal(pAfter.coins, pBefore.coins);
  assert.equal(pAfter.xp, pBefore.xp);
  assert.equal(pAfter.games_played, pBefore.games_played);
  assert.equal((await rows('SELECT count(*)::int AS n FROM matches WHERE room = $1', [`bot_${paidSid}`]))[0].n, 0);

  // Paid bot >45s immediate refund refused, but normal finish still allowed inside the 60m window.
  const olderSid = randomUUID();
  await call('pb_duel_start', [u, olderSid, 'push', true, 1000]);
  await rows(`UPDATE duel_sessions SET created_at = now() - interval '50 seconds' WHERE id = $1`, [olderSid]);
  const refOld = await call('pb_refund_duel_ticket', [olderSid, u]);
  assert.deepEqual(refOld, { ok: false, error: 'bot_session_expired_refund', duelTickets: 9, ticketsDelta: 0 });
  assert.equal((await profile(u)).duel_tickets, 9);
  await rows(`UPDATE duel_sessions SET created_at = now() - interval '70 seconds' WHERE id = $1`, [olderSid]);
  const finOld = await call('pb_finish_bot_duel', [u, olderSid, 'push', 0, 0, 60, true]);
  assert.equal(finOld.ok, true);
  assert.equal(finOld.applied, true);

  // Finish is rejected for any bot session older than 60 minutes (even before cron runs).
  const tooOldFinish = await makeStaleSession(u, '61 minutes', true, false);
  await rows(`UPDATE public.profiles SET duel_tickets = 5 WHERE id = $1`, [u]);
  await assert.rejects(() => call('pb_finish_bot_duel', [u, tooOldFinish, 'push', 30, 0, 60, false]), /bad session/);
  assert.equal((await profile(u)).duel_tickets, 5);

  // Stale cleanup refunds >60m paid bots once (+1 capped at 999), closes free bots with +0, cancels stale matches and refunds once.
  const stalePaid = await makeStaleSession(u, '61 minutes', true, false);
  await rows(`UPDATE public.profiles SET duel_tickets = 998 WHERE id = $1`, [u]);
  const freeStaleUser = await newUser('stfree', { tickets: 7 });
  const staleFree = await makeStaleSession(freeStaleUser, '61 minutes', true, true);
  const freshBotSid = await makeStaleSession(freeStaleUser, '50 minutes', true, false);

  const w1 = await newUser('stw1', { tickets: 10 });
  const w2 = await newUser('stw2', { tickets: 10 });
  const staleActive = await makeP2P(w1, w2, true);
  const staleLobbyUser = await newUser('stl', { tickets: 10 });
  const staleLobbyMid = randomUUID();
  const staleLobby = await call('pb_duel_match_create', [staleLobbyUser, staleLobbyMid, 'push', null, true]);
  await rows(`UPDATE duel_matches SET created_at = now() - interval '40 minutes' WHERE id IN ($1, $2)`, [staleActive.mid, staleLobbyMid]);

  const clean1 = await call('pb_cleanup_stale_duels', []);
  assert.equal(clean1.ok, true);
  assert.ok(clean1.matchesCancelled >= 2);
  assert.ok(clean1.botSessionsClosed >= 2);

  assert.equal((await profile(u)).duel_tickets, 999, 'stale paid bot refund capped at 999');
  const stalePaidRow = (await rows('SELECT settled_at, result, ticket_delta FROM duel_sessions WHERE id = $1', [stalePaid]))[0];
  assert.ok(stalePaidRow.settled_at);
  assert.equal(stalePaidRow.result, 'refund');
  assert.equal(stalePaidRow.ticket_delta, 1);
  assert.equal((await rows('SELECT settled_at IS NOT NULL AS done FROM duel_sessions WHERE id = $1', [tooOldFinish]))[0].done, true);
  assert.equal((await profile(u)).duel_tickets, 999);

  assert.equal((await profile(freeStaleUser)).duel_tickets, 7, 'free bot cleanup restores zero tickets');
  assert.equal((await rows('SELECT ticket_delta FROM duel_sessions WHERE id = $1', [staleFree]))[0].ticket_delta, 0);
  assert.equal((await rows('SELECT settled_at FROM duel_sessions WHERE id = $1', [freshBotSid]))[0].settled_at, null);

  assert.equal((await rows('SELECT status FROM duel_matches WHERE id = $1', [staleActive.mid]))[0].status, 'cancelled');
  assert.equal((await rows('SELECT status FROM duel_matches WHERE id = $1', [staleLobbyMid]))[0].status, 'cancelled');
  assert.equal((await profile(w1)).duel_tickets, 10);
  assert.equal((await profile(w2)).duel_tickets, 10);
  assert.equal((await profile(staleLobbyUser)).duel_tickets, 10);

  const clean2 = await call('pb_cleanup_stale_duels', []);
  assert.deepEqual(clean2, { ok: true, matchesCancelled: 0, botSessionsClosed: 0 });
});

test('stake=false friendly matches return match outcome to UI but grant zero ELO, XP, coins, wins, or streak', async () => {
  const a = await newUser('frA', { tickets: 10, push: 1200, elo: 1150, coins: 500, xp: 0 });
  const b = await newUser('frB', { tickets: 10, push: 1100, elo: 1080, coins: 500, xp: 0 });
  const snapA0 = await profile(a);
  const snapB0 = await profile(b);

  for (let i = 0; i < 10; i += 1) {
    const { mid } = await makeP2P(a, b, false);
    const r = await call('pb_report_match_duel', [a, mid, 0, 0, 0, true, true, false]);
    assert.equal(r.ok, true);
    assert.equal(r.applied, true);
    assert.ok(r.myResult === 'win' || r.myResult === 'lose' || r.myResult === 'draw');
    assert.equal(r.delta, 0);
    assert.equal(r.ticketsDelta, 0);
    assert.equal(r.duelTickets, 10);
    assert.equal(typeof r.myScore, 'number');
    assert.equal(typeof r.oppScore, 'number');

    const repeat = await call('pb_report_match_duel', [b, mid, 99, 1, 60, false, true, false]);
    assert.equal(repeat.applied, true);
    assert.equal(repeat.delta, 0);
    assert.equal(repeat.ticketsDelta, 0);
    const row = (await rows('SELECT status, score1, score2, delta1, delta2, winner_id, elo_applied FROM duel_matches WHERE id = $1', [mid]))[0];
    assert.equal(row.status, 'finished');
    assert.equal(row.elo_applied, true);
    assert.equal(row.delta1, 0);
    assert.equal(row.delta2, 0);
    assert.equal((await rows('SELECT count(*)::int AS n FROM matches WHERE room = $1', [`m_${mid}`]))[0].n, 0);
  }

  // Non-surrender friendly match also settles with outcome and zero rewards.
  const norm = await makeP2P(a, b, false);
  await rows(`UPDATE duel_matches SET started_at = now() - interval '70 seconds' WHERE id = $1`, [norm.mid]);
  const f1 = await call('pb_report_match_duel', [a, norm.mid, 14, 10, 60, false, true, false]);
  assert.equal(f1.waiting, true);
  const f2 = await call('pb_report_match_duel', [b, norm.mid, 10, 14, 60, false, true, false]);
  assert.equal(f2.applied, true);
  assert.equal(f2.myResult, 'lose');
  assert.equal(f2.delta, 0);

  const sa = await profile(a);
  const sb = await profile(b);
  for (const [after, before] of [[sa, snapA0], [sb, snapB0]]) {
    assert.equal(after.elo_push, before.elo_push);
    assert.equal(after.elo_rating, before.elo_rating);
    assert.equal(after.wins, before.wins);
    assert.equal(after.losses, before.losses);
    assert.equal(after.games_played, before.games_played);
    assert.equal(after.xp, before.xp);
    assert.equal(after.coins, before.coins);
    assert.equal(after.duel_tickets, before.duel_tickets);
    assert.equal(after.streak_current, before.streak_current);
  }
  assert.equal((await rows('SELECT count(*)::int AS n FROM streak_days WHERE user_id IN ($1, $2)', [a, b]))[0].n, 0);
});

test('stake=true timeout: non-reporting leaver forfeits, consistent dual timeout reports compare scores, both-vanished refunds', async () => {
  const a = await newUser('tmA', { tickets: 10, push: 1200 });
  const b = await newUser('tmB', { tickets: 10, push: 1000 });

  // Leaver A never reports at all; B signals timeout with submit=false and its own valid partial score.
  const m1 = await makeP2P(a, b, true);
  const aTicketsBefore = (await profile(a)).duel_tickets;
  const bTicketsBefore = (await profile(b)).duel_tickets;
  await rows(`UPDATE duel_matches SET started_at = now() - interval '70 seconds' WHERE id = $1`, [m1.mid]);
  const forfeit = await call('pb_report_match_duel', [b, m1.mid, 12, 12, 65, false, false, true]);
  assert.equal(forfeit.ok, true);
  assert.equal(forfeit.applied, true);
  assert.equal(forfeit.forfeit, true);
  assert.equal(forfeit.myResult, 'win');
  assert.equal(forfeit.myScore, 12);
  assert.equal(forfeit.oppScore, 0);
  assert.ok(forfeit.delta > 0);
  assert.equal((await profile(b)).elo_push, 1000 + forfeit.delta);
  assert.ok((await profile(a)).elo_push < 1200);
  assert.equal((await profile(b)).duel_tickets, bTicketsBefore + 2);
  assert.equal((await profile(a)).duel_tickets, aTicketsBefore);

  // Reporter already filed a normal report; opponent vanishes -> forfeit on later timeout poll.
  const m2 = await makeP2P(a, b, true);
  await rows(`UPDATE duel_matches SET started_at = now() - interval '70 seconds' WHERE id = $1`, [m2.mid]);
  await call('pb_report_match_duel', [a, m2.mid, 15, 8, 60, false, true, false]);
  const fo2 = await call('pb_report_match_duel', [a, m2.mid, 15, 8, 60, false, false, true]);
  assert.equal(fo2.applied, true);
  assert.equal(fo2.forfeit, true);
  assert.equal(fo2.myResult, 'win');

  // Both sides report consistent scores with timeout flag set -> normal score settlement, no cancel/dispute.
  const m3 = await makeP2P(a, b, true);
  await rows(`UPDATE duel_matches SET started_at = now() - interval '70 seconds' WHERE id = $1`, [m3.mid]);
  const preB = await call('pb_report_match_duel', [b, m3.mid, 11, 20, 60, false, true, false]);
  assert.equal(preB.waiting, true);
  const bothA = await call('pb_report_match_duel', [a, m3.mid, 20, 11, 60, false, true, true]);
  assert.equal(bothA.applied, true);
  assert.equal(bothA.myResult, 'win');
  assert.equal(bothA.cancelled, false);
  assert.equal(bothA.disputed, false);
  assert.equal(bothA.forfeit, undefined);

  // Neither side has a stored or plausible score at >=65s -> cancel and refund both once.
  const m4 = await makeP2P(a, b, true);
  const preCancelA = (await profile(a)).duel_tickets;
  const preCancelB = (await profile(b)).duel_tickets;
  await rows(`UPDATE duel_matches SET started_at = now() - interval '70 seconds' WHERE id = $1`, [m4.mid]);
  const vanish = await call('pb_report_match_duel', [a, m4.mid, 200, 0, 0, false, false, true]);
  assert.equal(vanish.cancelled, true);
  assert.equal(vanish.applied, false);
  assert.equal(vanish.ticketsDelta, 1);
  assert.equal((await profile(a)).duel_tickets, preCancelA + 1);
  assert.equal((await profile(b)).duel_tickets, preCancelB + 1);
  const vanishB = await call('pb_report_match_duel', [b, m4.mid, 200, 0, 0, false, false, true]);
  assert.equal(vanishB.cancelled, true);
  assert.equal(vanishB.ticketsDelta, 0);

  // Explicit surrender by leaver still immediately applies loss/stake (kept behavior).
  const m5 = await makeP2P(a, b, true);
  const sur = await call('pb_report_match_duel', [a, m5.mid, 2, 5, 5, true, true, false]);
  assert.equal(sur.applied, true);
  assert.equal(sur.myResult, 'lose');
  const m5Row = (await rows('SELECT status, elo_applied FROM duel_matches WHERE id = $1', [m5.mid]))[0];
  assert.deepEqual(m5Row, { status: 'finished', elo_applied: true });
});

test('pb_create_challenge locks profile, rejects duplicate workout_id with unique index, and keeps 12/day limit', async () => {
  const creator = await newUser('chcr', { tickets: 5 });
  const other = await newUser('choth', { tickets: 5 });
  const wid = randomUUID();
  await rows(
    `INSERT INTO public.workouts (id, user_id, day, exercise, reps, duration_sec, best_set)
     VALUES ($1, $2, public.pb_local_today($2), 'push', 10, 20, 10)`,
    [wid, creator],
  );

  const c1 = await call('pb_create_challenge', [creator, wid]);
  assert.equal(c1.ok, true);
  assert.equal(c1.challenge.workout_id, wid);
  assert.match(c1.challenge.code, /^ch_[a-f0-9]{10}$/);

  await assert.rejects(() => call('pb_create_challenge', [creator, wid]), /workout_already_challenged/);
  assert.equal((await rows('SELECT count(*)::int AS n FROM challenges WHERE workout_id = $1', [wid]))[0].n, 1);
  await assert.rejects(() => call('pb_create_challenge', [other, wid]), /workout not found/);
  await assert.rejects(() => call('pb_create_challenge', [creator, randomUUID()]), /workout not found/);

  // 1 challenge already exists in last 24h -> 11 more succeed, 13th distinct workout hits challenge_limit.
  for (let i = 0; i < 11; i += 1) {
    const wNext = randomUUID();
    await rows(
      `INSERT INTO public.workouts (id, user_id, day, exercise, reps, duration_sec, best_set)
       VALUES ($1, $2, public.pb_local_today($2), 'push', 12, 20, 12)`,
      [wNext, creator],
    );
    assert.equal((await call('pb_create_challenge', [creator, wNext])).ok, true);
  }
  const w13 = randomUUID();
  await rows(
    `INSERT INTO public.workouts (id, user_id, day, exercise, reps, duration_sec, best_set)
     VALUES ($1, $2, public.pb_local_today($2), 'push', 12, 20, 12)`,
    [w13, creator],
  );
  await assert.rejects(() => call('pb_create_challenge', [creator, w13]), /challenge_limit/);
});

test('challenge reward bonus is capped at 3 per UTC day per opponent while challenge status/winner still update', async () => {
  const opp = await newUser('chopp', { coins: 1000, xp: 0 });
  const codes = [];
  for (let i = 0; i < 6; i += 1) {
    const creator = await newUser(`chc${i}`, { coins: 100 });
    const wid = randomUUID();
    await rows(
      `INSERT INTO public.workouts (id, user_id, day, exercise, reps, duration_sec, best_set)
       VALUES ($1, $2, public.pb_local_today($2), 'push', 10, 20, 10)`,
      [wid, creator],
    );
    const ch = await call('pb_create_challenge', [creator, wid]);
    assert.equal(ch.ok, true);
    codes.push(ch.challenge.code);
  }

  for (let i = 0; i < 5; i += 1) {
    const before = await profile(opp);
    const r = await call('pb_record_workout', [opp, 'push', 15, 20, 'camera', 'challenge', 15, codes[i], randomUUID()]);
    assert.equal(r.ok, true);
    assert.equal(r.challengeEvent.type, 'opponent_win');
    if (i < 3) {
      assert.equal(r.challengeEvent.coins, 60);
      assert.equal(r.challengeEvent.xp, 50);
    } else {
      assert.equal(r.challengeEvent.coins, 0);
      assert.equal(r.challengeEvent.xp, 0);
    }
    const after = await profile(opp);
    const extraCoins = after.coins - before.coins - achievementCoins(r);
    const extraXp = Number(after.xp) - Number(before.xp) - r.xpGained;
    assert.equal(extraCoins, i < 3 ? 60 : 0, `workout ${i + 1} net challenge coins`);
    assert.equal(extraXp, i < 3 ? 50 : 0, `workout ${i + 1} bonus XP`);
    assert.equal(after.challenge_reward_count, Math.min(i + 1, 3));
    assert.equal(after.challenge_reward_day.toISOString().slice(0, 10), (await rows(`SELECT (now() AT TIME ZONE 'UTC')::date AS d`))[0].d.toISOString().slice(0, 10));

    const chRow = (await rows('SELECT status, winner_id, reward_paid, result FROM challenges WHERE code = $1', [codes[i]]))[0];
    assert.deepEqual(chRow, { status: 'completed', winner_id: opp, reward_paid: true, result: 'opponent_win' });
  }

  // Draw path after cap also reports exact 0/0 reward fields and completes challenge normally.
  const drawBefore = await profile(opp);
  const drawR = await call('pb_record_workout', [opp, 'push', 10, 20, 'camera', 'challenge', 10, codes[5], randomUUID()]);
  assert.equal(drawR.challengeEvent.type, 'draw');
  assert.equal(drawR.challengeEvent.coins, 0);
  assert.equal(drawR.challengeEvent.xp, 0);
  const drawAfter = await profile(opp);
  assert.equal(drawAfter.coins - drawBefore.coins - achievementCoins(drawR), 0);
  assert.equal(Number(drawAfter.xp) - Number(drawBefore.xp), drawR.xpGained);
  assert.equal((await rows('SELECT status FROM challenges WHERE code = $1', [codes[5]]))[0].status, 'completed');
});

test('0009 functions are executable by service_role only and SECURITY DEFINER with fixed search_path', async () => {
  const sigs = [
    'pb_ensure_duel_tickets(uuid)',
    'pb_apply_duel_player(uuid,text,integer,text,boolean)',
    'pb_daily_bot_start(uuid,uuid,text,integer)',
    'pb_duel_start(uuid,uuid,text,boolean,integer)',
    'pb_duel_match_create(uuid,uuid,text,uuid,boolean)',
    'pb_duel_match_join(uuid,uuid,uuid,boolean)',
    'pb_settle_duel_session(uuid,uuid,text,boolean)',
    'pb_credit_duel_payment(text,text,bigint)',
    'pb_refund_duel_ticket(uuid,uuid)',
    'pb_finish_bot_duel(uuid,uuid,text,integer,integer,numeric,boolean)',
    'pb_report_match_duel(uuid,uuid,integer,integer,numeric,boolean,boolean,boolean)',
    'pb_cleanup_stale_duels()',
    'pb_create_challenge(uuid,uuid)',
    'pb_record_workout(uuid,text,integer,numeric,text,text,integer,text,uuid)',
    'pb_room_relay_sync(uuid,text,bigint,jsonb)',
  ];
  for (const s of sigs) {
    const r = await rows(
      `SELECT p.prosecdef,
              has_function_privilege('service_role', p.oid, 'EXECUTE') AS sr,
              has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_p,
              has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_p,
              EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE a.grantee = 0) AS pub
         FROM pg_proc p WHERE p.oid = $1::regprocedure`,
      [`public.${s}`],
    );
    assert.deepEqual(r[0], { prosecdef: true, sr: true, anon_p: false, auth_p: false, pub: false }, s);
  }
});
