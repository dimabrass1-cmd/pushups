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

async function challengeByCode(code) {
  return rows('SELECT * FROM public.challenges WHERE code = $1', [code]).then((r) => r[0]);
}

function achievementCoins(res) {
  return (res.unlocked || []).reduce((sum, a) => sum + Number(a.coins || 0), 0);
}

async function newUser(prefix, extra = {}) {
  const id = randomUUID();
  const tg = Math.floor(100000000 + Math.random() * 800000000);
  await rows(
    `INSERT INTO public.profiles (id, username, telegram_id, elo_rating, elo_push, elo_squat, elo_situp, duel_tickets, duel_tickets_day, coins)
     VALUES ($1, $2, $3, 1000, 1000, 1000, 1000, $4, public.pb_local_today($1) + ($5::int), $6)`,
    [id, `${prefix}_${id.slice(0, 8)}`, tg, extra.tickets ?? 20, extra.dayOffset ?? 0, extra.coins ?? 500],
  );
  return id;
}

async function newChallenge(creator, ex, reps, opts = {}) {
  const code = 'ch_' + randomUUID().replace(/-/g, '').slice(0, 10);
  await rows(
    `INSERT INTO public.challenges (code, creator_id, exercise, creator_reps, status, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [code, creator, ex, reps, opts.status ?? 'open', opts.expired ? new Date(Date.now() - 86400000).toISOString() : new Date(Date.now() + 7 * 86400000).toISOString()],
  );
  return code;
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

test('privacy ACLs: zero public policies/grants, anon & authenticated denied, service_role full, default privileges locked', async () => {
  const pols = await rows(`SELECT policyname FROM pg_policies WHERE schemaname = 'public'`);
  assert.equal(pols.length, 0);

  const openPols = await rows(`
    SELECT pol.polname FROM pg_policy pol
    JOIN pg_class cls ON cls.oid = pol.polrelid
    JOIN pg_namespace ns ON ns.oid = cls.relnamespace
    WHERE ns.nspname = 'public' AND (
      0 = ANY (pol.polroles)
      OR EXISTS (SELECT 1 FROM unnest(pol.polroles) u(oid) JOIN pg_roles r ON r.oid = u.oid WHERE r.rolname IN ('anon', 'authenticated'))
    )`);
  assert.equal(openPols.length, 0);

  const rls = await rows(`SELECT count(*) FILTER (WHERE NOT c.relrowsecurity)::int AS missing FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r'`);
  assert.equal(rls[0].missing, 0);

  const grants = await rows(`SELECT grantee, table_name, privilege_type FROM information_schema.role_table_grants WHERE table_schema = 'public' AND grantee IN ('anon', 'authenticated')`);
  assert.deepEqual(grants, []);

  const tablePrivs = await rows(`
    SELECT
      bool_or(has_table_privilege('anon', c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')) AS anon_t,
      bool_or(has_table_privilege('authenticated', c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')) AS auth_t,
      bool_and(has_table_privilege('service_role', c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')) AS sr_all
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'r'`);
  assert.deepEqual(tablePrivs[0], { anon_t: false, auth_t: false, sr_all: true });

  const seqPrivs = await rows(`
    SELECT
      bool_or(has_sequence_privilege('anon', c.oid, 'USAGE, SELECT, UPDATE')) AS anon_s,
      bool_or(has_sequence_privilege('authenticated', c.oid, 'USAGE, SELECT, UPDATE')) AS auth_s,
      bool_and(has_sequence_privilege('service_role', c.oid, 'USAGE, SELECT')) AS sr_s
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'S'`);
  assert.deepEqual(seqPrivs[0], { anon_s: false, auth_s: false, sr_s: true });

  const fnPrivs = await rows(`
    SELECT
      bool_or(has_function_privilege('anon', p.oid, 'EXECUTE')) AS anon_f,
      bool_or(has_function_privilege('authenticated', p.oid, 'EXECUTE')) AS auth_f,
      bool_and(has_function_privilege('service_role', p.oid, 'EXECUTE')) AS sr_f
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'`);
  assert.deepEqual(fnPrivs[0], { anon_f: false, auth_f: false, sr_f: true });

  const u = await newUser('acl_priv');
  await db.exec('SET ROLE anon');
  try {
    await assert.rejects(() => rows('SELECT id, telegram_id FROM public.profiles LIMIT 1'), /permission denied/i);
    await assert.rejects(() => rows('SELECT * FROM public.duel_invoices LIMIT 1'), /permission denied/i);
    await assert.rejects(() => rows('SELECT * FROM public.matches LIMIT 1'), /permission denied/i);
    await assert.rejects(() => rows('SELECT * FROM public.match_queue LIMIT 1'), /permission denied/i);
    await assert.rejects(() => call('pb_profile_json', [u]), /permission denied/i);
    await assert.rejects(() => call('pb_ensure_duel_tickets', [u]), /permission denied/i);
  } finally {
    await db.exec('RESET ROLE');
  }

  await db.exec('SET ROLE authenticated');
  try {
    await assert.rejects(() => rows('SELECT * FROM public.profiles LIMIT 1'), /permission denied/i);
    await assert.rejects(() => rows('SELECT * FROM public.duel_matches LIMIT 1'), /permission denied/i);
  } finally {
    await db.exec('RESET ROLE');
  }

  await db.exec('SET ROLE service_role');
  try {
    const pj = await call('pb_profile_json', [u]);
    assert.equal(pj.id, u);
    const sel = await rows('SELECT id FROM public.profiles WHERE id = $1', [u]);
    assert.equal(sel.length, 1);
  } finally {
    await db.exec('RESET ROLE');
  }

  await db.exec(`
    CREATE TABLE public.privacy_acl_probe (id int PRIMARY KEY, label text);
    CREATE SEQUENCE public.privacy_acl_probe_seq;
    CREATE FUNCTION public.privacy_acl_probe_fn() RETURNS integer LANGUAGE sql AS 'SELECT 1';
  `);
  try {
    const probe = await rows(`
      SELECT
        has_table_privilege('anon', 'public.privacy_acl_probe', 'SELECT') AS anon_tbl,
        has_table_privilege('authenticated', 'public.privacy_acl_probe', 'SELECT') AS auth_tbl,
        has_table_privilege('service_role', 'public.privacy_acl_probe', 'SELECT, INSERT, UPDATE, DELETE') AS sr_tbl,
        has_sequence_privilege('anon', 'public.privacy_acl_probe_seq', 'USAGE, SELECT') AS anon_seq,
        has_sequence_privilege('service_role', 'public.privacy_acl_probe_seq', 'USAGE, SELECT') AS sr_seq,
        has_function_privilege('service_role', 'public.privacy_acl_probe_fn()', 'EXECUTE') AS sr_fn
    `);
    assert.deepEqual(probe[0], {
      anon_tbl: false, auth_tbl: false, sr_tbl: true,
      anon_seq: false, sr_seq: true,
      sr_fn: true,
    });
  } finally {
    await db.exec('DROP TABLE IF EXISTS public.privacy_acl_probe; DROP SEQUENCE IF EXISTS public.privacy_acl_probe_seq; DROP FUNCTION IF EXISTS public.privacy_acl_probe_fn();');
  }
});

test('pb_ensure_duel_tickets preserves purchased tickets above 50 on daily reset and tops up low balances', async () => {
  const u1 = await newUser('tk80y', { tickets: 80, dayOffset: 0 });
  await rows(`UPDATE public.profiles SET duel_tickets_day = (now() AT TIME ZONE 'UTC')::date - 1 WHERE id = $1`, [u1]);
  const r1 = await call('pb_ensure_duel_tickets', [u1]);
  assert.equal(r1, 80);
  const p1 = await profile(u1);
  assert.equal(p1.duel_tickets, 80);
  const today1 = await rows(`SELECT (now() AT TIME ZONE 'UTC')::date AS d`);
  assert.equal(p1.duel_tickets_day.toISOString().slice(0, 10), today1[0].d.toISOString().slice(0, 10));

  const u2 = await newUser('tk1y', { tickets: 1, dayOffset: 0 });
  await rows(`UPDATE public.profiles SET duel_tickets_day = (now() AT TIME ZONE 'UTC')::date - 1 WHERE id = $1`, [u2]);
  assert.equal(await call('pb_ensure_duel_tickets', [u2]), 3);
  assert.equal((await profile(u2)).duel_tickets, 3);

  const u3 = await newUser('tk80t', { tickets: 80, dayOffset: 0 });
  await rows(`UPDATE public.profiles SET duel_tickets_day = (now() AT TIME ZONE 'UTC')::date WHERE id = $1`, [u3]);
  assert.equal(await call('pb_ensure_duel_tickets', [u3]), 80);
  assert.equal((await profile(u3)).duel_tickets, 80);

  const u4 = await newUser('tk0y', { tickets: 0, dayOffset: 0 });
  await rows(`UPDATE public.profiles SET duel_tickets_day = (now() AT TIME ZONE 'UTC')::date - 1 WHERE id = $1`, [u4]);
  assert.equal(await call('pb_ensure_duel_tickets', [u4]), 3);
});

test('pb_weekly_chest uses atomic conditional claim and preserves not-ready/already-claimed semantics', async () => {
  const def = await rows(`SELECT pg_get_functiondef('public.pb_weekly_chest(uuid)'::regprocedure) AS d`);
  assert.match(def[0].d, /week_chest_claimed is distinct from/);
  assert.match(def[0].d, /update public\.profiles p set week_chest_claimed = v_wk, coins = p\.coins \+ 150/i);

  const u = await newUser('chest4', { coins: 500 });
  await rows(
    `INSERT INTO public.workouts (user_id, day, exercise, reps, duration_sec)
     SELECT $1, (public.pb_local_today($1) - (extract(isodow from public.pb_local_today($1))::int - 1)) + d, 'push', 10, 20
     FROM generate_series(0, 3) AS d`,
    [u],
  );
  const r = await call('pb_weekly_chest', [u]);
  assert.equal(r.ok, true);
  assert.equal(r.chest.coins, 150);
  const pAfter = await profile(u);
  assert.equal(pAfter.coins, 650);
  assert.ok(pAfter.week_chest_claimed);

  await assert.rejects(() => call('pb_weekly_chest', [u]), /chest_already_claimed/);
  assert.equal((await profile(u)).coins, 650);

  const uFew = await newUser('chest3', { coins: 200 });
  await rows(
    `INSERT INTO public.workouts (user_id, day, exercise, reps, duration_sec)
     SELECT $1, (public.pb_local_today($1) - (extract(isodow from public.pb_local_today($1))::int - 1)) + d, 'push', 10, 20
     FROM generate_series(0, 2) AS d`,
    [uFew],
  );
  await assert.rejects(() => call('pb_weekly_chest', [uFew]), /chest_not_ready/);
  assert.equal((await profile(uFew)).coins, 200);
});

test('challenge opponent_win works for matching exercise and context and pays once', async () => {
  const creator = await newUser('chCr');
  const opp = await newUser('chOp', { coins: 300 });
  const code = await newChallenge(creator, 'squat', 10);
  const beforeCoins = (await profile(opp)).coins;

  const r = await call('pb_record_workout', [opp, 'squat', 12, 20, 'camera', 'challenge', 12, code, randomUUID()]);
  assert.equal(r.ok, true);
  assert.equal(r.challengeEvent.type, 'opponent_win');
  assert.equal(r.challengeEvent.exercise, 'squat');
  assert.equal(r.challengeEvent.code, code);

  const ch = await challengeByCode(code);
  assert.equal(ch.status, 'completed');
  assert.equal(ch.winner_id, opp);
  assert.equal(ch.result, 'opponent_win');
  assert.equal(ch.reward_paid, true);
  assert.equal((await profile(opp)).coins - beforeCoins - achievementCoins(r), 60);
});

test('forged wrong-exercise challenge rolls back workout and leaves challenge and coins untouched', async () => {
  const creator = await newUser('badExCr');
  const opp = await newUser('badExOp', { coins: 400 });
  const code = await newChallenge(creator, 'squat', 10);
  const cid = randomUUID();

  await assert.rejects(
    () => call('pb_record_workout', [opp, 'push', 11, 20, 'camera', 'challenge', 11, code, cid]),
    /bad challenge exercise/i,
  );

  const w = await rows('SELECT * FROM public.workouts WHERE user_id = $1 AND client_id = $2', [opp, cid]);
  assert.equal(w.length, 0);
  const ch = await challengeByCode(code);
  assert.equal(ch.status, 'open');
  assert.equal(ch.winner_id, null);
  assert.equal(ch.opponent_id, null);
  assert.equal(ch.reward_paid, false);
  assert.equal((await profile(opp)).coins, 400);
});

test('non-empty challenge code with non-challenge context rejects before recording workout', async () => {
  const creator = await newUser('badCtxCr');
  const opp = await newUser('badCtxOp', { coins: 400 });
  const code = await newChallenge(creator, 'push', 10);

  for (const ctx of ['free', 'daily']) {
    const cid = randomUUID();
    await assert.rejects(
      () => call('pb_record_workout', [opp, 'push', 12, 20, 'camera', ctx, 12, code, cid]),
      /bad challenge context/i,
    );
    assert.equal((await rows('SELECT id FROM public.workouts WHERE client_id = $1', [cid])).length, 0);
  }
  assert.equal((await profile(opp)).coins, 400);
  assert.equal((await challengeByCode(code)).status, 'open');
});

test('expired challenge records workout normally without progress, reward, or mutation', async () => {
  const creator = await newUser('expCr');
  const opp = await newUser('expOp', { coins: 250 });
  const code = await newChallenge(creator, 'push', 10, { expired: true });
  const cid = randomUUID();

  const r = await call('pb_record_workout', [opp, 'push', 15, 20, 'camera', 'challenge', 15, code, cid]);
  assert.equal(r.ok, true);
  assert.equal(r.challengeEvent, null);
  assert.equal((await rows('SELECT id FROM public.workouts WHERE user_id = $1 AND client_id = $2', [opp, cid])).length, 1);

  const ch = await challengeByCode(code);
  assert.equal(ch.status, 'open');
  assert.equal(ch.reward_paid, false);
  assert.equal(ch.winner_id, null);
  assert.equal((await profile(opp)).coins - 250 - achievementCoins(r), 0);
});

test('completed challenges and opponent-bound open challenges cannot be re-won by others', async () => {
  const creator = await newUser('doneCr');
  const opp1 = await newUser('doneOp1', { coins: 100 });
  const opp2 = await newUser('doneOp2', { coins: 100 });
  const code = await newChallenge(creator, 'push', 10);

  const win = await call('pb_record_workout', [opp1, 'push', 12, 20, 'camera', 'challenge', 12, code, randomUUID()]);
  assert.equal(win.challengeEvent.type, 'opponent_win');
  const afterWinCoins = (await profile(opp1)).coins;

  const again1 = await call('pb_record_workout', [opp1, 'push', 15, 25, 'camera', 'challenge', 15, code, randomUUID()]);
  assert.equal(again1.ok, true);
  assert.equal(again1.challengeEvent, null);

  const beforeAgain2 = (await profile(opp2)).coins;
  const again2 = await call('pb_record_workout', [opp2, 'push', 20, 30, 'camera', 'challenge', 20, code, randomUUID()]);
  assert.equal(again2.ok, true);
  assert.equal(again2.challengeEvent, null);

  const chDone = await challengeByCode(code);
  assert.equal(chDone.status, 'completed');
  assert.equal(chDone.winner_id, opp1);
  assert.equal(chDone.result, 'opponent_win');
  assert.equal(chDone.reward_paid, true);
  assert.equal(chDone.best_opp_reps, 12);
  assert.equal((await profile(opp1)).coins - afterWinCoins - achievementCoins(again1), 0);
  assert.equal((await profile(opp2)).coins - beforeAgain2 - achievementCoins(again2), 0);

  const boundCode = await newChallenge(creator, 'push', 10);
  const boundAttempt = await call('pb_record_workout', [opp1, 'push', 8, 16, 'camera', 'challenge', 8, boundCode, randomUUID()]);
  assert.equal(boundAttempt.challengeEvent.type, 'attempt');
  let boundCh = await challengeByCode(boundCode);
  assert.equal(boundCh.status, 'open');
  assert.equal(boundCh.opponent_id, opp1);
  assert.equal(boundCh.best_opp_reps, 8);

  const beforeThird = (await profile(opp2)).coins;
  const third = await call('pb_record_workout', [opp2, 'push', 20, 30, 'camera', 'challenge', 20, boundCode, randomUUID()]);
  assert.equal(third.ok, true);
  assert.equal(third.challengeEvent, null);
  boundCh = await challengeByCode(boundCode);
  assert.equal(boundCh.status, 'open');
  assert.equal(boundCh.opponent_id, opp1);
  assert.equal(boundCh.winner_id, null);
  assert.equal(boundCh.best_opp_reps, 8);
  assert.equal((await profile(opp2)).coins - beforeThird - achievementCoins(third), 0);

  const selfAttempt = await call('pb_record_workout', [creator, 'push', 25, 40, 'camera', 'challenge', 25, boundCode, randomUUID()]);
  assert.equal(selfAttempt.ok, true);
  assert.equal(selfAttempt.challengeEvent, null);
  assert.equal((await challengeByCode(boundCode)).status, 'open');

  const ownerWin = await call('pb_record_workout', [opp1, 'push', 15, 25, 'camera', 'challenge', 15, boundCode, randomUUID()]);
  assert.equal(ownerWin.challengeEvent.type, 'opponent_win');
  assert.equal((await challengeByCode(boundCode)).winner_id, opp1);
});
