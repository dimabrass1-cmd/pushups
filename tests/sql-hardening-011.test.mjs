import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

let db;
let tgSeq = 950000000;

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
       $1, $2, $3, $4, $5, $5, $5,
       $6, (now() AT TIME ZONE 'UTC')::date, $7, $8, $9
     )`,
    [
      id,
      `${prefix}_${id.slice(0, 8)}`,
      extra.tg ?? tgSeq,
      extra.elo ?? 1000,
      extra.push ?? 1000,
      extra.tickets ?? 20,
      extra.coins ?? 500,
      extra.xp ?? 0,
      extra.tz ?? 'Europe/Moscow',
    ],
  );
  return id;
}

async function syncRelay(user, room) {
  const r = await rows(
    'SELECT public.pb_room_relay_sync($1::uuid, $2::text, $3::bigint, $4::jsonb) AS result',
    [user, room, 0, '[]'],
  );
  return r[0].result;
}

before(async () => {
  db = await PGlite.create();
  await db.exec('CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;');
  const dir = path.resolve('supabase/migrations');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
  assert.equal(files.at(-1), '202612240014_profile_customization.sql');
  for (const file of files) {
    await db.exec(fs.readFileSync(path.join(dir, file), 'utf8'));
  }
});

after(async () => {
  await db?.close();
});

test('0011 function privileges restricted to service_role only', async () => {
  const sigs = [
    'public.pb_ensure_profile(bigint,text,text,text,text)',
    'public.pb_finish_bot_duel(uuid,uuid,text,integer,integer,numeric,boolean)',
    'public.pb_report_match_duel(uuid,uuid,integer,integer,numeric,boolean,boolean,boolean)',
    'public.pb_cleanup_stale_duels()',
    'public.pb_room_relay_sync(uuid,text,bigint,jsonb)',
  ];
  for (const sig of sigs) {
    const r = (await rows(
      `SELECT has_function_privilege('service_role', $1, 'EXECUTE') AS svc,
              has_function_privilege('anon', $1, 'EXECUTE') AS anon_ok,
              has_function_privilege('authenticated', $1, 'EXECUTE') AS auth_ok`,
      [sig],
    ))[0];
    assert.deepEqual(r, { svc: true, anon_ok: false, auth_ok: false }, sig);
  }
});

test('bot pace exploit: durationSec=200 at 41s session age rejected, short-age score inflation capped, honest 60s round wins normally', async () => {
  const u = await newUser('pace', { tickets: 20, push: 1000, coins: 500 });

  const sidExploit = randomUUID();
  assert.equal((await call('pb_duel_start', [u, sidExploit, 'push', true, 400])).ok, true);
  await rows(`UPDATE public.duel_sessions SET created_at = now() - interval '41 seconds' WHERE id = $1`, [sidExploit]);
  await assert.rejects(
    () => call('pb_finish_bot_duel', [u, sidExploit, 'push', 250, 0, 200, false]),
    /bad duration/,
  );

  const sidPace = randomUUID();
  await call('pb_duel_start', [u, sidPace, 'push', true, 400]);
  await rows(`UPDATE public.duel_sessions SET created_at = now() - interval '41 seconds' WHERE id = $1`, [sidPace]);
  await assert.rejects(
    () => call('pb_finish_bot_duel', [u, sidPace, 'push', 90, 0, 50, false]),
    /bad result/,
  );

  const sidOk = randomUUID();
  await call('pb_duel_start', [u, sidOk, 'push', true, 400]);
  await rows(`UPDATE public.duel_sessions SET created_at = now() - interval '65 seconds' WHERE id = $1`, [sidOk]);
  const before = await profile(u);
  const fin = await call('pb_finish_bot_duel', [u, sidOk, 'push', 40, 0, 60, false]);
  assert.equal(fin.ok, true);
  assert.equal(fin.myResult, 'win');
  assert.equal(fin.myScore, 40);
  assert.ok(fin.delta > 0);
  assert.ok(fin.newElo > 1000);
  const after = await profile(u);
  assert.equal(Number(after.elo_push), Number(before.elo_push) + fin.delta);
  assert.equal(Number(after.coins), Number(before.coins) + 25);
  assert.equal(Number(after.games_played), Number(before.games_played) + 1);
});

test('bot surrenders at any age give ELO loss without coins, XP, or streak rewards', async () => {
  const u = await newUser('sur0', { tickets: 10, push: 1000, coins: 300, xp: 0 });
  for (let i = 1; i <= 5; i += 1) {
    const sid = randomUUID();
    const st = await call('pb_daily_bot_start', [u, sid, 'push', 1000]);
    assert.equal(st.ok, true, `daily bot start ${i}`);
    const fin = await call('pb_finish_bot_duel', [u, sid, 'push', 0, 0, 0, true]);
    assert.equal(fin.ok, true);
    assert.equal(fin.applied, true);
    assert.equal(fin.myResult, 'lose');
    assert.ok(fin.oppScore > fin.myScore);
    assert.equal(fin.ticketsDelta, 0);
    assert.equal(fin.duelTickets, 10);
    assert.ok(fin.delta < 0);

    const p = await profile(u);
    assert.equal(Number(p.streak_current), 0, `streak_current after ${i}`);
    assert.equal(Number(p.coins), 300, `coins unchanged after ${i}`);
    assert.equal(Number(p.xp), 0, `xp unchanged after ${i}`);
    assert.equal(Number(p.losses), i);
    assert.equal(Number(p.games_played), i);
    assert.equal(Number(p.wins), 0);
    assert.equal(Number(p.duel_tickets), 10);
    assert.equal(Number(p.elo_push), fin.newElo);
    assert.ok(Number(p.elo_push) < 1000);

    const sRow = (await rows('SELECT settled_at, result FROM public.duel_sessions WHERE id = $1', [sid]))[0];
    assert.ok(sRow.settled_at !== null);
    assert.equal(sRow.result, 'lose');
  }

  assert.equal((await rows('SELECT count(*)::int AS n FROM public.streak_days WHERE user_id = $1', [u]))[0].n, 0);
  const uBotRows = (await rows(
    'SELECT score1, score2, winner_id, elo_applied FROM public.matches WHERE player1_id = $1 AND is_bot = true',
    [u],
  ));
  assert.equal(uBotRows.length, 5);
  for (const m of uBotRows) {
    assert.ok(Number(m.score2) > Number(m.score1));
    assert.equal(m.winner_id, null);
    assert.equal(m.elo_applied, true);
  }

  const u2 = await newUser('sur45', { tickets: 10, push: 1000, coins: 300, xp: 0 });
  const sid45 = randomUUID();
  await call('pb_daily_bot_start', [u2, sid45, 'push', 1000]);
  await rows(`UPDATE public.duel_sessions SET created_at = now() - interval '45 seconds' WHERE id = $1`, [sid45]);
  const fin45 = await call('pb_finish_bot_duel', [u2, sid45, 'push', 5, 0, 45, true]);
  assert.equal(fin45.ok, true);
  assert.equal(fin45.myResult, 'lose');
  const p45 = await profile(u2);
  assert.equal(Number(p45.coins), 300);
  assert.equal(Number(p45.xp), 0);
  assert.equal(Number(p45.streak_current), 0);
  assert.equal((await rows('SELECT count(*)::int AS n FROM public.streak_days WHERE user_id = $1', [u2]))[0].n, 0);
});

test('pb_ensure_profile preserves existing saved timezone while INSERT and pb_save_settings still set timezone', async () => {
  const tg = 880123456;
  const uid = await call('pb_ensure_profile', [tg, 'tzpres', 'Tz Pres', null, 'America/New_York']);
  assert.equal((await profile(uid)).timezone, 'America/New_York');

  const uid2 = await call('pb_ensure_profile', [tg, 'tzpres', 'Tz Pres', null, 'Europe/Moscow']);
  assert.equal(uid2, uid);
  assert.equal((await profile(uid)).timezone, 'America/New_York');

  await call('pb_save_settings', [uid, 'Asia/Tokyo', true, 20]);
  assert.equal((await profile(uid)).timezone, 'Asia/Tokyo');
});

test('pb_cleanup_stale_duels uses started_at for active matches, cleans stale rounds and preserves self scores without leaving stale matches active forever', async () => {
  const a = await newUser('clA', { tickets: 20 });
  const b = await newUser('clB', { tickets: 20 });
  const c = await newUser('clC', { tickets: 20 });

  const mkMatch = async (user, ageLobby, ageStart, p1Self) => {
    const mid = randomUUID();
    const cr = await call('pb_duel_match_create', [user, mid, 'push', null, true]);
    assert.equal(cr.ok, true);
    await rows(
      `UPDATE public.duel_matches
          SET status = 'active', created_at = now() - $2::interval,
              started_at = now() - $3::interval, p1_self = $4
        WHERE id = $1`,
      [mid, ageLobby, ageStart, p1Self],
    );
    return { mid, sid: cr.sessionId };
  };

  const youngRound = await mkMatch(a, '9 minutes 50 seconds', '40 seconds', null);
  const oldRound = await mkMatch(b, '20 minutes', '11 minutes', null);
  const reported = await mkMatch(c, '20 minutes', '11 minutes', 10);

  const out = await call('pb_cleanup_stale_duels', []);
  assert.equal(out.ok, true);

  const yRow = (await rows('SELECT status FROM public.duel_matches WHERE id = $1', [youngRound.mid]))[0];
  assert.equal(yRow.status, 'active', 'round started 40s ago must survive despite 9m50s lobby age');
  const ySess = (await rows('SELECT settled_at FROM public.duel_sessions WHERE id = $1', [youngRound.sid]))[0];
  assert.equal(ySess.settled_at, null);

  const oRow = (await rows('SELECT status FROM public.duel_matches WHERE id = $1', [oldRound.mid]))[0];
  assert.equal(oRow.status, 'cancelled', 'active round started 11m ago must be cleaned up');
  const oSess = (await rows('SELECT settled_at FROM public.duel_sessions WHERE id = $1', [oldRound.sid]))[0];
  assert.ok(oSess.settled_at !== null);

  const rRow = (await rows('SELECT status, p1_self FROM public.duel_matches WHERE id = $1', [reported.mid]))[0];
  assert.equal(rRow.status, 'cancelled', 'stale unjoined active match is closed rather than left active forever');
  assert.equal(Number(rRow.p1_self), 10, 'stored self score is never wiped by cleanup');
});

test('pb_report_match_duel unjoined lobby timeout cancels and refunds stake=true without crash or NULL-player matches row', async () => {
  const a = await newUser('unjA', { tickets: 10 });
  const mid = randomUUID();
  const cr = await call('pb_duel_match_create', [a, mid, 'push', null, true]);
  assert.equal(cr.ok, true);
  assert.equal((await profile(a)).duel_tickets, 9);

  await rows(`UPDATE public.duel_matches SET created_at = now() - interval '70 seconds', started_at = NULL WHERE id = $1`, [mid]);
  const res = await call('pb_report_match_duel', [a, mid, 0, 0, 0, false, true, true]);
  assert.equal(res.ok, true);
  assert.equal(res.cancelled, true);
  assert.equal(res.applied, false);
  assert.equal(res.ticketsDelta, 1);
  assert.equal(res.duelTickets, 10);
  assert.equal((await profile(a)).duel_tickets, 10);
  assert.equal((await rows('SELECT status FROM public.duel_matches WHERE id = $1', [mid]))[0].status, 'cancelled');
  assert.equal((await rows('SELECT count(*)::int AS n FROM public.matches WHERE room = $1', [`m_${mid}`]))[0].n, 0);
});

test('pb_report_match_duel unjoined stake=false timeout cancels without phantom win, and early timeout still waits', async () => {
  const a = await newUser('unjF', { tickets: 10 });
  const midEarly = randomUUID();
  await call('pb_duel_match_create', [a, midEarly, 'push', null, false]);
  await rows(`UPDATE public.duel_matches SET created_at = now() - interval '30 seconds', started_at = NULL WHERE id = $1`, [midEarly]);
  const early = await call('pb_report_match_duel', [a, midEarly, 0, 0, 0, false, true, true]);
  assert.equal(early.ok, true);
  assert.equal(early.cancelled, false);

  const mid = randomUUID();
  await call('pb_duel_match_create', [a, mid, 'push', null, false]);
  await rows(`UPDATE public.duel_matches SET created_at = now() - interval '70 seconds', started_at = NULL WHERE id = $1`, [mid]);
  const res = await call('pb_report_match_duel', [a, mid, 0, 0, 0, false, true, true]);
  assert.equal(res.ok, true);
  assert.equal(res.cancelled, true);
  assert.equal(res.applied, false);
  assert.equal(res.ticketsDelta, 0);
  assert.equal((await profile(a)).wins, 0);
  assert.equal((await rows('SELECT status FROM public.duel_matches WHERE id = $1', [mid]))[0].status, 'cancelled');
  assert.equal((await rows('SELECT count(*)::int AS n FROM public.matches WHERE room = $1', [`m_${mid}`]))[0].n, 0);
});

test('pb_report_match_duel non-surrender duration beyond elapsed+15 is rejected and 60s pace cap holds', async () => {
  const a = await newUser('rpA', { tickets: 10 });
  const b = await newUser('rpB', { tickets: 10 });
  const mid = randomUUID();
  await call('pb_duel_match_create', [a, mid, 'push', null, true]);
  await call('pb_duel_match_join', [b, mid, null, true]);
  await rows(`UPDATE public.duel_matches SET started_at = now() - interval '41 seconds' WHERE id = $1`, [mid]);

  await assert.rejects(
    () => call('pb_report_match_duel', [a, mid, 30, 10, 120, false, true, false]),
    /bad duration/,
  );
  await assert.rejects(
    () => call('pb_report_match_duel', [a, mid, 90, 10, 45, false, true, false]),
    /bad result/,
  );
});

test('pb_room_relay_sync frees inactive seats after 90 seconds and keeps 2-member cap for active peers', async () => {
  const room = 'h' + randomUUID().replace(/-/g, '').slice(0, 15);
  const u1 = randomUUID();
  const u2 = randomUUID();
  const u3 = randomUUID();

  assert.equal((await syncRelay(u1, room)).ok, true);
  assert.equal((await syncRelay(u2, room)).ok, true);
  const fullBefore = await syncRelay(u3, room);
  assert.equal(fullBefore.ok, false);
  assert.equal(fullBefore.error, 'room_full');

  await rows(`UPDATE public.room_relay_participants SET last_seen_at = now() - interval '60 seconds' WHERE room_key = $1 AND user_id = $2`, [room, u2]);
  assert.equal((await syncRelay(u3, room)).ok, false, '60s-old heartbeat is still active under 90s TTL');

  await rows(`UPDATE public.room_relay_participants SET last_seen_at = now() - interval '2 minutes' WHERE room_key = $1 AND user_id = $2`, [room, u2]);
  const joined = await syncRelay(u3, room);
  assert.equal(joined.ok, true, '2-minute inactive seat must be freed by 90s TTL');
  assert.equal((await syncRelay(u2, room)).error, 'room_full', 'evicted user finds both active seats taken');
});
