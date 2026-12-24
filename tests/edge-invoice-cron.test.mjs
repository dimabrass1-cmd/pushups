import test from 'node:test';
import assert from 'node:assert/strict';
import * as esbuild from 'esbuild';
import { openInvoice } from '../src/lib/telegram.ts';
import { handleWebhook } from '../supabase/functions/pb-bot/webhook.ts';
import { fetchAllPages } from '../supabase/functions/pb-cron/pagination.ts';

function setWindow(win, t) {
  const hadWindow = 'window' in globalThis;
  const prev = globalThis.window;
  globalThis.window = win;
  t.after(() => {
    if (hadWindow) globalThis.window = prev;
    else delete globalThis.window;
  });
}

test('openInvoice resolves paid from callback', async (t) => {
  setWindow({ Telegram: { WebApp: { openInvoice: (_url, cb) => cb('paid') } } }, t);
  assert.equal(await openInvoice('https://t.me/invoice/1', 100), 'paid');
});

test('openInvoice resolves cancelled and maps unknown status to failed', async (t) => {
  setWindow({ Telegram: { WebApp: { openInvoice: (_url, cb) => cb('cancelled') } } }, t);
  assert.equal(await openInvoice('u', 100), 'cancelled');
  setWindow({ Telegram: { WebApp: { openInvoice: (_url, cb) => cb('weird') } } }, t);
  assert.equal(await openInvoice('u', 100), 'failed');
});

test('openInvoice resolves failed on timeout when callback never fires', async (t) => {
  setWindow({ Telegram: { WebApp: { openInvoice: () => {} } } }, t);
  const start = Date.now();
  const res = await openInvoice('u', 30);
  const elapsed = Date.now() - start;
  assert.equal(res, 'failed');
  assert.ok(elapsed < 500, `elapsed ${elapsed}ms should be < 500ms`);
});

test('openInvoice resolves unsupported when Telegram missing or openInvoice throws', async (t) => {
  setWindow({}, t);
  assert.equal(await openInvoice('u', 30), 'unsupported');
  setWindow({ Telegram: { WebApp: { openInvoice: () => { throw new Error('boom'); } } } }, t);
  assert.equal(await openInvoice('u', 30), 'unsupported');
});

test('openInvoice double-callback resolves only once with first value', async (t) => {
  let capturedCb = null;
  setWindow({ Telegram: { WebApp: { openInvoice: (_url, cb) => { capturedCb = cb; } } } }, t);
  const p = openInvoice('u', 50);
  capturedCb('cancelled');
  capturedCb('paid');
  assert.equal(await p, 'cancelled');
  await new Promise((r) => setTimeout(r, 70));
});

function makeWebhookDeps(dbOverride) {
  const calls = [];
  const mockDb = {
    from(table) {
      assert.equal(table, 'profiles');
      return {
        update(patch) {
          return {
            async eq(col, val) {
              calls.push({ patch, col, val });
              return { error: dbOverride ? dbOverride() : null };
            },
          };
        },
      };
    },
  };
  const deps = {
    getSecret: async (k) => (k === 'webhook_secret' ? 'sec' : 'tok'),
    rpc: async (fn) => {
      if (fn === 'pb_claim_bot_update') return { data: { outcome: 'process', token: 'tok' }, error: null };
      return { data: true, error: null };
    },
    getDb: () => mockDb,
    appUrl: 'https://example.com',
    fetchFn: async () => new Response('{"ok":true}'),
  };
  return { deps, calls };
}

function postWebhook(body, headers = {}) {
  return new Request('https://example.com/webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

test('handleWebhook my_chat_member kicked sets bot_started=false by telegram_id', async () => {
  const { deps, calls } = makeWebhookDeps();
  const res = await handleWebhook(postWebhook({
    update_id: 7001,
    my_chat_member: {
      chat: { id: 12345, type: 'private' },
      old_chat_member: { status: 'member' },
      new_chat_member: { status: 'kicked' },
    },
  }, { 'x-telegram-bot-api-secret-token': 'sec' }), deps);
  assert.equal(res.status, 200);
  assert.deepEqual(calls, [{ patch: { bot_started: false }, col: 'telegram_id', val: 12345 }]);
});

test('handleWebhook my_chat_member DB error returns 500 for Telegram retry', async () => {
  const { deps } = makeWebhookDeps(() => ({ message: 'db down' }));
  const res = await handleWebhook(postWebhook({
    update_id: 7002,
    my_chat_member: {
      chat: { id: 12345, type: 'private' },
      old_chat_member: { status: 'member' },
      new_chat_member: { status: 'left' },
    },
  }, { 'x-telegram-bot-api-secret-token': 'sec' }), deps);
  assert.equal(res.status, 500);
});

test('handleWebhook my_chat_member unblock transition sets bot_started=true', async () => {
  const { deps, calls } = makeWebhookDeps();
  const res = await handleWebhook(postWebhook({
    update_id: 7003,
    my_chat_member: {
      chat: { id: 777, type: 'private' },
      old_chat_member: { status: 'kicked' },
      new_chat_member: { status: 'member' },
    },
  }, { 'x-telegram-bot-api-secret-token': 'sec' }), deps);
  assert.equal(res.status, 200);
  assert.deepEqual(calls, [{ patch: { bot_started: true }, col: 'telegram_id', val: 777 }]);

  calls.length = 0;
  const res2 = await handleWebhook(postWebhook({
    update_id: 7004,
    my_chat_member: {
      chat: { id: 777, type: 'private' },
      old_chat_member: { status: 'member' },
      new_chat_member: { status: 'member' },
    },
  }, { 'x-telegram-bot-api-secret-token': 'sec' }), deps);
  assert.equal(res2.status, 200);
  assert.equal(calls.length, 0);
});

test('handleWebhook missing secret returns 503 and wrong header returns 403', async () => {
  const { deps } = makeWebhookDeps();
  deps.getSecret = async () => '';
  const res503 = await handleWebhook(postWebhook({}, { 'x-telegram-bot-api-secret-token': 'sec' }), deps);
  assert.equal(res503.status, 503);

  deps.getSecret = async (k) => (k === 'webhook_secret' ? 'sec' : 'tok');
  const res403 = await handleWebhook(postWebhook({}, { 'x-telegram-bot-api-secret-token': 'wrong' }), deps);
  assert.equal(res403.status, 403);
});

test('fetchAllPages requests deterministic consecutive ranges and accumulates past 2000', async () => {
  const total = 4505;
  const all = Array.from({ length: total }, (_, i) => ({ id: i }));
  const ranges = [];
  const rows = await fetchAllPages(async (from, to) => {
    ranges.push([from, to]);
    return { data: all.slice(from, to + 1), error: null };
  }, { pageSize: 1000 });
  assert.deepEqual(ranges, [[0, 999], [1000, 1999], [2000, 2999], [3000, 3999], [4000, 4999]]);
  assert.equal(rows.length, total);
});

test('fetchAllPages stops on exact multiple boundary via short/empty page without error', async () => {
  const ranges = [];
  const rows = await fetchAllPages(async (from, to) => {
    ranges.push([from, to]);
    return { data: from < 2000 ? new Array(1000).fill({ id: from }) : [], error: null };
  }, { pageSize: 1000 });
  assert.deepEqual(ranges, [[0, 999], [1000, 1999], [2000, 2999]]);
  assert.equal(rows.length, 2000);
});

test('fetchAllPages throws page_failed when page 2 errors', async () => {
  let calls = 0;
  await assert.rejects(
    fetchAllPages(async (from, to) => {
      calls++;
      if (from === 1000) return { data: null, error: new Error('timeout') };
      return { data: new Array(1000).fill({ id: from }), error: null };
    }, { pageSize: 1000 }),
    /page_failed/,
  );
  assert.equal(calls, 2);
});

let cronServe;
const cronState = {
  hours: {},
  dates: {},
  tgCalls: [],
  profiles: [],
  leagueRows: [],
  streakDays: [],
  streakQueries: [],
  ranges: [],
  orders: [],
  pushLog: [],
  cursor: '',
  updates: [],
};

function cronEqChain(currentTable, filters, applyEq) {
  const api = {
    eq(col, val) { filters[col] = val; applyEq?.(col, val); return api; },
    not() { return api; },
    gt(col, val) { filters[`${col}__gt`] = val; return api; },
    order(col, opts) { cronState.orders.push([col, opts]); return api; },
    range(from, to) {
      cronState.ranges.push([from, to]);
      const all = filterRows(currentTable, filters);
      return Promise.resolve({ data: all.slice(from, to + 1), error: null });
    },
    limit(n) {
      const all = filterRows(currentTable, filters).slice(0, n);
      return Promise.resolve({ data: all, error: null });
    },
    maybeSingle() {
      const all = filterRows(currentTable, filters);
      return Promise.resolve({ data: all[0] || null, error: null });
    },
    in(col, vals) {
      filters[`${col}__in`] = vals;
      if (col === 'day' && currentTable === 'streak_days') {
        cronState.streakQueries.push(vals.slice());
      }
      return api;
    },
    then(resolve, reject) { return Promise.resolve({ data: filterRows(currentTable, filters), error: null }).then(resolve, reject); },
  };
  return api;
}

function filterRows(table, f) {
  if (table === 'league_results') {
    const rows = cronState.leagueRows.filter((r) => !f.notified || r.notified === f.notified);
    rows.sort((a, b) => (a.user_id < b.user_id ? -1 : a.user_id > b.user_id ? 1 : String(a.week_start).localeCompare(String(b.week_start))));
    return rows;
  }
  if (table === 'profiles') {
    return cronState.profiles.filter((p) => {
      if (f.id__in && !f.id__in.includes(p.id)) return false;
      if (f.id__gt && !(p.id > f.id__gt)) return false;
      if ('push_enabled' in f && p.push_enabled !== f.push_enabled) return false;
      if ('bot_started' in f && p.bot_started !== f.bot_started) return false;
      return true;
    }).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }
  if (table === 'streak_days') {
    return cronState.streakDays.filter((s) => (!f.user_id__in || f.user_id__in.includes(s.user_id)) && (!f.day__in || f.day__in.includes(s.day)));
  }
  if (table === 'cron_state') {
    return cronState.cursor ? [{ key: 'daily_push_cursor', value: cronState.cursor }] : [];
  }
  return [];
}

function makeCronDb() {
  return {
    rpc: async (fn) => ({ data: fn === 'pb_settle_leagues' ? 0 : { ok: true }, error: null }),
    from(table) {
      return {
        select() { return cronEqChain(table, {}); },
        update(patch) {
          let filters = {};
          const apply = () => {
            if (table === 'league_results') {
              for (const r of cronState.leagueRows) {
                if (r.user_id === filters.user_id && String(r.week_start) === String(filters.week_start)) Object.assign(r, patch);
              }
            } else if (table === 'profiles') {
              for (const p of cronState.profiles) {
                if (p.id === filters.id) { Object.assign(p, patch); cronState.updates.push({ id: p.id, patch }); }
              }
            }
          };
          const chain = {
            eq(col, val) { filters[col] = val; if ('week_start' in filters || 'key' in filters) apply(); return chain; },
            then(resolve, reject) { apply(); return Promise.resolve({ error: null }).then(resolve, reject); },
          };
          return chain;
        },
        upsert(row) { cronState.cursor = row.value; return Promise.resolve({ error: null }); },
        async insert(row) { cronState.pushLog.push(row); return { error: null }; },
      };
    },
  };
}

async function getCronServe() {
  if (cronServe) return cronServe;
  const commonStub = `
    export const APP_URL = 'https://example.test/app';
    export const admin = () => globalThis.__CRON_TEST_STATE.db;
    export const getSecret = async (k) => (k === 'cron_secret' ? 'cron-sec' : 'tok');
    export const validTz = (tz) => String(tz || 'UTC');
    export const localHour = (tz) => globalThis.__CRON_TEST_STATE.hours[tz] ?? 12;
    export const localDateStr = (tz) => globalThis.__CRON_TEST_STATE.dates[tz] ?? '2026-12-24';
    export const sendTg = async (chatId, text, kb) => {
      const st = globalThis.__CRON_TEST_STATE;
      st.tgCalls.push({ chatId, text, kb });
      const r = st.sendResults && st.sendResults[chatId];
      return r || { ok: true, blocked: false };
    };
  `;
  const out = await esbuild.build({
    entryPoints: ['supabase/functions/pb-cron/index.ts'],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'neutral',
    target: 'node22',
    plugins: [{
      name: 'cron-common-stub',
      setup(build) {
        build.onResolve({ filter: /common\.ts$/ }, () => ({ path: 'common.ts', namespace: 'cron-stub' }));
        build.onLoad({ filter: /.*/, namespace: 'cron-stub' }, () => ({ contents: commonStub, loader: 'ts' }));
      },
    }],
    logLevel: 'silent',
  });
  cronState.db = makeCronDb();
  globalThis.__CRON_TEST_STATE = cronState;
  globalThis.Deno = { env: { get: () => undefined }, serve: (fn) => { cronServe = fn; } };
  const code = Buffer.from(out.outputFiles[0].contents).toString('base64');
  await import(`data:text/javascript;base64,${code}`);
  return cronServe;
}

async function runCron() {
  const handler = await getCronServe();
  const res = await handler(new Request('https://example.test/cron', {
    method: 'POST',
    headers: { 'x-cron-secret': 'cron-sec' },
  }));
  return { status: res.status, body: await res.json() };
}

test('pb-cron league pushes page past quiet-hour first rows deterministically without skipping others', async () => {
  const today = '2026-12-24';
  cronState.hours = { NightTZ: 2, DayTZ: 12 };
  cronState.dates = { NightTZ: today, DayTZ: today };
  cronState.tgCalls = [];
  cronState.ranges = [];
  cronState.orders = [];
  cronState.pushLog = [];
  cronState.cursor = '';
  cronState.updates = [];
  cronState.streakDays = [];
  cronState.streakQueries = [];
  cronState.profiles = [];
  cronState.leagueRows = [];
  cronState.sendResults = {};

  for (let i = 0; i < 250; i++) {
    const id = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
    const night = i < 210;
    cronState.profiles.push({
      id, telegram_id: 900000 + i, timezone: night ? 'NightTZ' : 'DayTZ',
      push_enabled: true, bot_started: true, locale: 'en', streak_current: 0, push_hour: 19,
    });
    cronState.leagueRows.push({
      user_id: id, week_start: '2026-12-21', rank: 3, cohort_size: 25,
      tier_before: 1, tier_after: 1, coins_awarded: 30, notified: false,
    });
  }
  // League rows intentionally stored in reverse user_id order so PG natural scan order differs from user_id order.
  cronState.leagueRows.reverse();

  const { status, body } = await runCron();
  assert.equal(status, 200);
  assert.equal(body.ok, true);
  assert.ok(cronState.orders.some(([col]) => col === 'user_id'), 'league query must order deterministically by user_id');
  assert.deepEqual(cronState.ranges.slice(0, 2), [[0, 199], [200, 399]]);

  const leagueSends = cronState.tgCalls.filter((c) => c.text.includes('Weekly league results') || c.text.includes('Weekly'));
  assert.equal(leagueSends.length, 40, 'all 40 daytime users past the first 200 receive pushes');
  const notifiedCount = cronState.leagueRows.filter((r) => r.notified === true).length;
  assert.equal(notifiedCount, 40);
  const nightNotified = cronState.leagueRows.filter((r) => r.user_id < '00000000-0000-4000-8000-000000000210' && r.notified).length;
  assert.equal(nightNotified, 0, 'quiet-hour rows remain unnotified');
});


test('pb-cron streak-risk skips users with neither today nor yesterday streak day, still pushes yesterday-continued streak', async () => {
  const today = '2026-12-24';
  const yesterday = '2026-12-23';
  cronState.hours = { RiskTZ: 21 };
  cronState.dates = { RiskTZ: today };
  cronState.tgCalls = [];
  cronState.ranges = [];
  cronState.orders = [];
  cronState.pushLog = [];
  cronState.cursor = '';
  cronState.updates = [];
  cronState.streakQueries = [];
  cronState.leagueRows = [];
  cronState.sendResults = {};

  const mk = (id, tg) => ({
    id, telegram_id: tg, timezone: 'RiskTZ', push_enabled: true, bot_started: true,
    locale: 'en', streak_current: 7, push_hour: 19, last_habit_push_date: today, streak_risk_push_date: '',
  });
  const uCont = '11111111-1111-4111-8111-000000000001';
  const uBroke = '11111111-1111-4111-8111-000000000002';
  cronState.profiles = [mk(uCont, 111001), mk(uBroke, 111002)];
  cronState.streakDays = [{ user_id: uCont, day: yesterday }];

  const { status, body } = await runCron();
  assert.equal(status, 200);
  assert.equal(body.ok, true);

  const riskSends = cronState.tgCalls.filter((c) => c.text.includes('at risk'));
  assert.equal(riskSends.length, 1);
  assert.equal(riskSends[0].chatId, 111001);
  assert.ok(riskSends[0].text.includes('7'));
  assert.ok(cronState.streakQueries.some((days) => days.includes(yesterday)), 'cron queried streak_days for local yesterday');
  assert.deepEqual(cronState.pushLog.map((r) => r.user_id), [uCont]);
});
