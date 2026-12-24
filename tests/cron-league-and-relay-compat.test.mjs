import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import * as esbuild from 'esbuild';
import { sanitizeRelayMessage } from '../supabase/functions/pb-api/validation.mjs';

async function importTsSource(source, label) {
  const out = await esbuild.build({
    stdin: { contents: source, loader: 'ts', resolveDir: process.cwd() },
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'neutral',
    target: 'node22',
    logLevel: 'silent',
  });
  const b64 = Buffer.from(out.outputFiles[0].contents).toString('base64');
  return import(`data:text/javascript;base64,${b64}#${label}`);
}

const { fetchAllPages } = await importTsSource(
  fs.readFileSync('supabase/functions/pb-cron/pagination.ts', 'utf8'),
  'pagination-ts',
);

test('mixed pair old HEAD RoomRelayTransport and new RoomRelayTransport exchange all duel message types 100% with cross-channel _rid dedup', async () => {
  const oldSrc = execFileSync('git', ['show', 'HEAD:src/lib/roomRelay.ts'], { encoding: 'utf8' });
  const curSrc = fs.readFileSync('src/lib/roomRelay.ts', 'utf8');
  const OldMod = await importTsSource(oldSrc, 'old-head-roomrelay');
  const NewMod = await importTsSource(curSrc, 'new-roomrelay');

  const oldT = new OldMod.RoomRelayTransport('oldclien1');
  const newT = new NewMod.RoomRelayTransport('newclien2');

  const samplePayloads = [
    { t: 'hi', name: 'Old', r: 1000, mid: 'm-1' },
    { t: 'ready', mid: 'm-1' },
    { t: 'start', ex: 'push', mid: 'm-1' },
    { t: 'n', n: 7, mid: 'm-1' },
    { t: 'bound', mid: 'm-1' },
    { t: 'join_failed', mid: 'm-1', reason: 'x' },
    { t: 'emo', e: '🔥' },
    { t: 'final', n: 42, mid: 'm-1' },
    { t: 'surrender', n: 12, mid: 'm-1' },
  ];

  for (const p of samplePayloads) {
    const sent = oldT.tagWithRid(p);
    assert.match(sent._rid, /^[a-zA-Z0-9_-]{4,16}:\d{1,10}$/);
    assert.ok(sanitizeRelayMessage(sent), `server relay sanitizer accepts old tagged ${p.t}`);
    const viaP2P = newT.acceptIncoming(sent);
    assert.ok(viaP2P, `new transport accepts old ${p.t}`);
    assert.equal(viaP2P.t, p.t);
    assert.equal(viaP2P._rid, undefined);
    assert.equal(newT.acceptIncoming(sent), null, `duplicate _rid of old ${p.t} via relay deduplicated`);
  }

  for (const p of samplePayloads) {
    const sent = newT.tagWithRid(p);
    assert.ok(sanitizeRelayMessage(sent), `server relay sanitizer accepts new tagged ${p.t}`);
    const got = oldT.acceptIncoming(sent);
    assert.ok(got, `old HEAD transport accepts new ${p.t}`);
    assert.equal(got.t, p.t);
    assert.equal(got._rid, undefined);
    assert.equal(oldT.acceptIncoming(sent), null, `old transport also dedups duplicate _rid for ${p.t}`);
  }

  assert.equal(sanitizeRelayMessage({ t: 'n', n: 5 }), null);

  const headTrain = execFileSync('git', ['show', 'HEAD:src/pages/TrainPage.tsx'], { encoding: 'utf8' });
  assert.ok(headTrain.includes('const tagged = relayTransport.tagWithRid(withMid);'));
  assert.ok(headTrain.includes('c?.send(tagged)'));

  const curTrain = fs.readFileSync('src/pages/TrainPage.tsx', 'utf8');
  const hdStart = curTrain.indexOf('handleDataRef.current = (raw');
  const hdSlice = curTrain.slice(hdStart, hdStart + 700);
  assert.ok(hdSlice.indexOf("modeRef.current === 'duel'") < hdSlice.indexOf('acceptIncoming(raw)'));
});

function buildCronHarness({ profilesError = null } = {}) {
  const state = { profiles: [], leagueRows: [], updates: [], rpcCalls: [] };
  const db = {
    rpc: async (fn) => {
      state.rpcCalls.push(fn);
      return { data: fn === 'pb_settle_leagues' ? 0 : { ok: true, matchesCancelled: 0, botSessionsClosed: 0, matchesFinalized: 0 }, error: null };
    },
    from(table) {
      const filters = { eq: {}, in: {} };
      const api = {
        select() { return api; },
        eq(col, val) { filters.eq[col] = val; return api; },
        not() { return api; },
        gt() { return api; },
        in(col, vals) { filters.in[col] = vals; return api; },
        order() { return api; },
        range(from, to) {
          if (table !== 'league_results') return Promise.resolve({ data: [], error: null });
          const rows = state.leagueRows.filter((r) => !('notified' in filters.eq) || r.notified === filters.eq.notified);
          return Promise.resolve({ data: rows.slice(from, to + 1), error: null });
        },
        limit() { return Promise.resolve({ data: [], error: null }); },
        maybeSingle() { return Promise.resolve({ data: null, error: null }); },
        then(resolve, reject) {
          if (table === 'profiles') {
            if (profilesError) return Promise.resolve({ data: null, error: profilesError }).then(resolve, reject);
            const ids = filters.in.id || [];
            return Promise.resolve({ data: state.profiles.filter((p) => ids.includes(p.id)), error: null }).then(resolve, reject);
          }
          return Promise.resolve({ data: [], error: null }).then(resolve, reject);
        },
        update(patch) {
          const eqs = {};
          const apply = () => {
            if (table === 'league_results') {
              for (const r of state.leagueRows) {
                if (r.user_id === eqs.user_id && r.week_start === eqs.week_start) {
                  if (patch.notified === true) state.updates.push(r.user_id);
                  Object.assign(r, patch);
                }
              }
            }
          };
          const chain = {
            eq(col, val) { eqs[col] = val; return chain; },
            then(resolve, reject) { apply(); return Promise.resolve({ error: null }).then(resolve, reject); },
          };
          return chain;
        },
        upsert() { return Promise.resolve({ error: null }); },
        async insert() { return { error: null }; },
      };
      return api;
    },
  };
  return { state, db };
}

async function loadCronServe(db) {
  const commonStub = `
    export const APP_URL = 'https://example.test/app';
    export const admin = () => globalThis.__CRON_COMPAT_DB;
    export const getSecret = async (k) => (k === 'cron_secret' ? 'cron-sec' : 'tok');
    export const validTz = (tz) => String(tz || 'UTC');
    export const localHour = () => 12;
    export const localDateStr = () => '2026-12-25';
    export const sendTg = async (chatId, text) => {
      globalThis.__CRON_COMPAT_TG.push({ chatId, text });
      return { ok: true, blocked: false };
    };
  `;
  globalThis.__CRON_COMPAT_DB = db;
  globalThis.__CRON_COMPAT_TG = [];
  const out = await esbuild.build({
    entryPoints: ['supabase/functions/pb-cron/index.ts'],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'neutral',
    target: 'node22',
    plugins: [{
      name: 'cron-common-stub-compat',
      setup(build) {
        build.onResolve({ filter: /common\.ts$/ }, () => ({ path: 'common.ts', namespace: 'cron-stub-compat' }));
        build.onLoad({ filter: /.*/, namespace: 'cron-stub-compat' }, () => ({ contents: commonStub, loader: 'ts' }));
      },
    }],
    logLevel: 'silent',
  });
  let serveFn = null;
  const prevDeno = globalThis.Deno;
  globalThis.Deno = { env: { get: () => undefined }, serve: (fn) => { serveFn = fn; } };
  try {
    await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].contents).toString('base64')}#${Math.random()}`);
  } finally {
    globalThis.Deno = prevDeno;
  }
  const tgRef = globalThis.__CRON_COMPAT_TG;
  return { serveFn: (req) => { globalThis.__CRON_COMPAT_DB = db; globalThis.__CRON_COMPAT_TG = tgRef; return serveFn(req); }, tg: tgRef };
}

async function invokeCron(serveFn) {
  const prevErr = console.error;
  console.error = () => {};
  try {
    const res = await serveFn(new Request('https://example.test/cron', {
      method: 'POST',
      headers: { 'x-cron-secret': 'cron-sec' },
    }));
    return { status: res.status, body: await res.json() };
  } finally {
    console.error = prevErr;
  }
}

test('pb-cron profiles read error never marks league_results notified and never sends league pushes', async () => {
  const { state, db } = buildCronHarness({ profilesError: { message: 'profiles timeout', code: '57014' } });
  for (let i = 0; i < 5; i++) {
    const id = `u-${i}`;
    state.profiles.push({ id, telegram_id: 100 + i, timezone: 'UTC', push_enabled: true, bot_started: true, locale: 'en' });
    state.leagueRows.push({ user_id: id, week_start: '2026-12-21', rank: 1, cohort_size: 10, coins_awarded: 20, tier_before: 1, tier_after: 1, notified: false });
  }
  const { serveFn, tg } = await loadCronServe(db);
  const r = await invokeCron(serveFn);
  assert.equal(r.status, 200);
  assert.equal(tg.length, 0, 'zero Telegram messages sent when profiles read fails');
  assert.equal(state.updates.length, 0, 'zero league_results rows marked notified on profiles read error');
  assert.ok(state.leagueRows.every((x) => x.notified === false), 'all rows remain unnotified for next cron retry');
  assert.ok(state.rpcCalls.includes('pb_cleanup_stale_duels'), 'other cron jobs (stale duel cleanup) still run');
});

test('league results cap 2000 per cron run rolls forward across runs and processes all 4505 without loss or duplicates', async () => {
  const { state, db } = buildCronHarness();
  const N = 4505;
  for (let i = 0; i < N; i++) {
    const id = `user-${String(i).padStart(5, '0')}`;
    state.profiles.push({ id, telegram_id: 1000 + i, timezone: 'UTC', push_enabled: true, bot_started: true, locale: 'en' });
    state.leagueRows.push({ user_id: id, week_start: '2026-12-21', rank: 2, cohort_size: 20, coins_awarded: 10, tier_before: 1, tier_after: 1, notified: false });
  }
  const { serveFn, tg } = await loadCronServe(db);

  for (const expected of [2000, 4000, 4505]) {
    const r = await invokeCron(serveFn);
    assert.equal(r.status, 200);
    assert.equal(state.leagueRows.filter((x) => x.notified).length, expected);
  }
  assert.equal(state.updates.length, N, 'each row marked notified exactly once');
  assert.equal(new Set(state.updates).size, N, 'no duplicate row notifications');
  const uniqueRecipients = new Set(tg.map((t) => t.chatId));
  assert.equal(uniqueRecipients.size, N, 'each of 4505 users receives exactly one league notification across the 3 runs');
  assert.equal(tg.length, N, 'exactly N league Telegram messages sent in total');

  await assert.rejects(
    () => fetchAllPages(async (from) => (from >= 200 ? { data: null, error: new Error('db down') } : { data: new Array(200).fill({}) }), { pageSize: 200, maxPages: 10 }),
    /page_failed/,
  );
});
