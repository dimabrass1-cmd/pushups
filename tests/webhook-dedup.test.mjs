import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto, { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { handleWebhook, T } from '../supabase/functions/pb-bot/webhook.ts';
import { decideKnownInvoicePoll } from '../src/lib/purchasePolling.ts';

const BOT_TOKEN = '123456:dedup-test-bot-token';
const WH_SECRET = 'dedup-test-webhook-secret';
const APP_URL = 'https://example.test/app';

let db;
const pgFnArgs = new Map();

async function rows(sql, params = []) {
  return (await db.query(sql, params)).rows;
}

async function pgCall(fn, args = []) {
  const ph = args.map((_, i) => `$${i + 1}`).join(', ');
  const r = await rows(`SELECT public.${fn}(${ph}) AS result`, args);
  return r[0]?.result;
}

async function pgRpc(fn, params = {}) {
  const argNames = pgFnArgs.get(fn);
  if (!argNames) return { data: null, error: { message: `unknown rpc ${fn}`, code: 'PGRST202' } };
  const args = argNames.map((k) => {
    const v = params[k];
    if (v === undefined) return null;
    return v !== null && typeof v === 'object' && !(v instanceof Date) ? JSON.stringify(v) : v;
  });
  try {
    const out = await pgCall(fn, args);
    return { data: out === undefined ? null : out, error: null };
  } catch (e) {
    return { data: null, error: { message: e?.message || String(e), code: e?.code || null } };
  }
}

function makeTableChain(table) {
  const state = { filters: [], mode: 'select' };
  const safeCol = (c) => {
    if (!/^[a-z_][a-z0-9_]*$/.test(c)) throw new Error(`bad column ${c}`);
    return c;
  };
  const run = async (single) => {
    try {
      if (state.mode === 'update') {
        const cols = Object.keys(state.values || {});
        const setSql = cols.map((c, i) => `${safeCol(c)} = $${i + 1}`).join(', ');
        const conds = state.filters.map(([c], i) => `${safeCol(c)} = $${cols.length + i + 1}`).join(' AND ');
        const params = [...cols.map((c) => state.values[c]), ...state.filters.map(([, v]) => v)];
        await db.query(`UPDATE public.${safeCol(table)} SET ${setSql}${conds ? ' WHERE ' + conds : ''}`, params);
        return { data: null, error: null };
      }
      const params = state.filters.map(([, v]) => v);
      const conds = state.filters.map(([c], i) => `${safeCol(c)} = $${i + 1}`).join(' AND ');
      const colsSql = !state.cols || state.cols === '*'
        ? '*'
        : state.cols.split(',').map((s) => safeCol(s.trim())).join(', ');
      const sqlText = `SELECT ${colsSql} FROM public.${safeCol(table)}${conds ? ' WHERE ' + conds : ''}`;
      const r = await db.query(sqlText, params);
      const list = r.rows || [];
      return { data: single ? (list[0] || null) : list, error: null };
    } catch (e) {
      return { data: null, error: { message: e?.message || String(e) } };
    }
  };
  const chain = {
    select(cols) { state.cols = cols || '*'; state.mode = 'select'; return chain; },
    update(patch) { state.mode = 'update'; state.values = patch; return chain; },
    eq(col, val) { state.filters.push([col, val]); return chain; },
    maybeSingle() { return run(true); },
    then(resolve, reject) { return run(false).then(resolve, reject); },
  };
  return chain;
}

before(async () => {
  db = await PGlite.create();
  await db.exec('CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;');
  const mdir = path.resolve('supabase/migrations');
  const files = fs.readdirSync(mdir).filter((f) => f.endsWith('.sql')).sort();
  for (const f of files) {
    await db.exec(fs.readFileSync(path.join(mdir, f), 'utf8'));
  }
  const fnRows = await rows(`SELECT p.proname, p.proargnames FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.prokind = 'f'`);
  for (const r of fnRows) if (Array.isArray(r.proargnames)) pgFnArgs.set(r.proname, r.proargnames);
  assert.ok(pgFnArgs.has('pb_claim_bot_update'), 'migration 0012 pb_claim_bot_update must be applied');
  assert.ok(pgFnArgs.has('pb_finish_bot_update'), 'migration 0012 pb_finish_bot_update must be applied');
});

after(async () => {
  await db?.close();
});

function deferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

function makeBotDeps(opts = {}) {
  const tgCalls = [];
  const rpcCalls = [];
  const dbRpcCalls = [];
  const secrets = { bot_token: BOT_TOKEN, webhook_secret: WH_SECRET, ...opts.secrets };
  const fetchFn = async (url, init) => {
    const method = String(url).split('/').pop();
    const payload = init?.body ? JSON.parse(String(init.body)) : {};
    if (opts.beforeFetch) await opts.beforeFetch(method, payload, tgCalls.length);
    tgCalls.push({ method, payload });
    const fail = typeof opts.failMethod === 'function' ? opts.failMethod(method, payload, tgCalls.length) : false;
    if (fail) return new Response(JSON.stringify({ ok: false, description: 'injected telegram failure' }), { status: 502 });
    return new Response(JSON.stringify({ ok: true, result: true }), { status: 200 });
  };
  const rpc = async (fn, params) => {
    rpcCalls.push({ fn, params });
    if (opts.rpcImpl) return opts.rpcImpl(fn, params, pgRpc);
    return pgRpc(fn, params);
  };
  const dbRpc = async (fn, params) => {
    dbRpcCalls.push({ fn, params });
    if (opts.dbRpcImpl) return opts.dbRpcImpl(fn, params);
    return pgRpc(fn, params);
  };
  const deps = {
    getSecret: async (k) => secrets[k] || '',
    rpc,
    getDb: () => ({ rpc: dbRpc, from: (table) => makeTableChain(table) }),
    appUrl: APP_URL,
    fetchFn,
  };
  return { deps, tgCalls, rpcCalls, dbRpcCalls };
}

function webhookReq(body, secret = WH_SECRET, method = 'POST') {
  const headers = { 'Content-Type': 'application/json' };
  if (secret !== null) headers['x-telegram-bot-api-secret-token'] = secret;
  return new Request('https://example.test/functions/v1/pb-bot', {
    method,
    headers,
    body: method === 'POST' ? JSON.stringify(body) : undefined,
  });
}

function startUpdate(updateId, tgId, over = {}) {
  return {
    update_id: updateId,
    message: {
      message_id: 1,
      chat: { id: tgId, type: 'private' },
      from: { id: tgId, first_name: 'Dedup', username: `dedup_${tgId}`, language_code: 'ru' },
      text: '/start',
      ...over,
    },
  };
}

function payUpdate(updateId, tgId, payload, chargeId) {
  return {
    update_id: updateId,
    message: {
      message_id: 2,
      chat: { id: tgId, type: 'private' },
      from: { id: tgId, first_name: 'Payer', language_code: 'ru' },
      successful_payment: {
        currency: 'XTR',
        total_amount: 50,
        invoice_payload: payload,
        telegram_payment_charge_id: chargeId,
      },
    },
  };
}

let tgSeq = 610000000;
function nextTg() { tgSeq += 1; return tgSeq; }

async function profileByTg(tgId) {
  const r = await rows('SELECT id, bot_started, duel_tickets FROM public.profiles WHERE telegram_id = $1', [tgId]);
  return r[0] || null;
}

async function updateRow(updateId) {
  const r = await rows('SELECT status, attempts, last_error FROM public.bot_webhook_updates WHERE update_id = $1', [updateId]);
  return r[0] || null;
}

function businessRpcCalls(h) {
  const dedup = new Set(['pb_claim_bot_update', 'pb_finish_bot_update']);
  return {
    edge: h.rpcCalls.filter((c) => !dedup.has(c.fn)),
    db: h.dbRpcCalls,
  };
}

test('1. duplicate /start update_id: first 200 + profile + 1 greeting, redelivery 200 with 0 side effects', async () => {
  const tgId = nextTg();
  const h1 = makeBotDeps();
  const r1 = await handleWebhook(webhookReq(startUpdate(1001, tgId)), h1.deps);
  assert.equal(r1.status, 200);
  assert.equal(await r1.text(), 'ok');
  const prof = await profileByTg(tgId);
  assert.ok(prof);
  assert.equal(prof.bot_started, true);
  assert.equal(h1.tgCalls.filter((c) => c.method === 'sendMessage').length, 1);

  const h2 = makeBotDeps();
  const r2 = await handleWebhook(webhookReq(startUpdate(1001, tgId)), h2.deps);
  assert.equal(r2.status, 200);
  assert.equal(await r2.text(), 'ok');
  assert.equal(h2.tgCalls.length, 0);
  assert.deepEqual(businessRpcCalls(h2), { edge: [], db: [] });

  const dedupRows = await rows('SELECT status FROM public.bot_webhook_updates WHERE update_id = 1001');
  assert.equal(dedupRows.length, 1);
  assert.equal(dedupRows[0].status, 'processed');
});

test('2. same user /start with NEW update_id is processed as a distinct update', async () => {
  const tgId = nextTg();
  const h1 = makeBotDeps();
  assert.equal((await handleWebhook(webhookReq(startUpdate(1002, tgId)), h1.deps)).status, 200);
  const h2 = makeBotDeps();
  assert.equal((await handleWebhook(webhookReq(startUpdate(1003, tgId)), h2.deps)).status, 200);
  assert.equal(h1.tgCalls.length, 1);
  assert.equal(h2.tgCalls.length, 1);
  assert.equal(h2.tgCalls[0].method, 'sendMessage');
});

test('3. /start Telegram failure: 500, bot_started stays true, status failed, immediate retry attempts=2 -> 200, 1 delivered greeting', async () => {
  const tgId = nextTg();
  let failCount = 0;
  const hFail = makeBotDeps({ failMethod: (m) => m === 'sendMessage' && failCount++ === 0 });
  const r1 = await handleWebhook(webhookReq(startUpdate(1004, tgId)), hFail.deps);
  assert.equal(r1.status, 500);
  const prof = await profileByTg(tgId);
  assert.ok(prof, 'profile persisted before greeting failure');
  assert.equal(prof.bot_started, true, 'bot_started is never reset to false on send failure');
  const rowAfterFail = await updateRow(1004);
  assert.equal(rowAfterFail.status, 'failed');
  assert.ok(typeof rowAfterFail.last_error === 'string' && rowAfterFail.last_error.length <= 40);

  const hRetry = makeBotDeps();
  const r2 = await handleWebhook(webhookReq(startUpdate(1004, tgId)), hRetry.deps);
  assert.equal(r2.status, 200);
  assert.equal(hRetry.tgCalls.length, 1);
  const rowAfterOk = await updateRow(1004);
  assert.equal(rowAfterOk.status, 'processed');
  assert.equal(Number(rowAfterOk.attempts), 2);

  const hThird = makeBotDeps();
  assert.equal((await handleWebhook(webhookReq(startUpdate(1004, tgId)), hThird.deps)).status, 200);
  assert.equal(hThird.tgCalls.length, 0);
  assert.equal(failCount, 1, 'only first attempt hit the failing sendMessage');
});

test('4. concurrent same update_id: busy owner returns 500 with no duplicate side effects; owner finishes 200; later retry 200 no-op', async () => {
  const tgId = nextTg();
  const gate = deferred();
  const reachedTg = deferred();
  const hSlow = makeBotDeps({
    beforeFetch: async (method) => {
      if (method === 'sendMessage') {
        reachedTg.resolve();
        await gate.promise;
      }
    },
  });
  const firstPromise = handleWebhook(webhookReq(startUpdate(1005, tgId)), hSlow.deps);
  await reachedTg.promise;

  const hParallel = makeBotDeps();
  const rBusy = await handleWebhook(webhookReq(startUpdate(1005, tgId)), hParallel.deps);
  assert.equal(rBusy.status, 500, 'busy lease must return 500 so Telegram retries later');
  assert.equal(hParallel.tgCalls.length, 0);
  assert.deepEqual(businessRpcCalls(hParallel), { edge: [], db: [] });

  gate.resolve();
  const rFirst = await firstPromise;
  assert.equal(rFirst.status, 200);

  const hAfter = makeBotDeps();
  assert.equal((await handleWebhook(webhookReq(startUpdate(1005, tgId)), hAfter.deps)).status, 200);
  assert.equal(hAfter.tgCalls.length, 0);
  assert.equal(hSlow.tgCalls.length, 1, 'exactly one greeting delivered across concurrent + later retries');
});

test('5. successful_payment dedup: same update_id once; new update_id same charge once; charge_id with other payload rejected 500', async () => {
  const tgId = nextTg();
  const uid = await pgCall('pb_ensure_profile', [tgId, `pay_${tgId}`, 'Payer', null, 'Europe/Moscow']);
  await rows(`UPDATE public.profiles SET duel_tickets = 3, duel_tickets_day = (now() AT TIME ZONE 'UTC')::date WHERE id = $1`, [uid]);
  const mkInv = async (n) => {
    const p = 'duel_' + crypto.randomBytes(16).toString('hex');
    await rows('INSERT INTO public.duel_invoices (payload, user_id, tickets, stars) VALUES ($1, $2, $3, 50)', [p, uid, n]);
    return p;
  };
  const ticketsOf = async () => Number((await rows('SELECT duel_tickets FROM public.profiles WHERE id = $1', [uid]))[0].duel_tickets);

  const pay1 = await mkInv(5);
  const ch1 = 'charge_' + randomUUID();
  const h1 = makeBotDeps();
  assert.equal((await handleWebhook(webhookReq(payUpdate(1006, tgId, pay1, ch1)), h1.deps)).status, 200);
  assert.equal(await ticketsOf(), 8);
  assert.equal(h1.tgCalls.filter((c) => c.method === 'sendMessage').length, 1);

  const hDup = makeBotDeps();
  assert.equal((await handleWebhook(webhookReq(payUpdate(1006, tgId, pay1, ch1)), hDup.deps)).status, 200);
  assert.equal(hDup.tgCalls.length, 0);
  assert.equal(businessRpcCalls(hDup).edge.length, 0);
  assert.equal(await ticketsOf(), 8);

  // New Telegram update (different update_id) carrying the same charge_id: SQL ledger returns already:true.
  const hNewUpd = makeBotDeps();
  assert.equal((await handleWebhook(webhookReq(payUpdate(1007, tgId, pay1, ch1)), hNewUpd.deps)).status, 200);
  assert.equal(await ticketsOf(), 8, 'charge_id ledger prevents double credit across distinct update_ids');
  assert.equal(hNewUpd.tgCalls.length, 1);
  const storedLoc = (await rows('SELECT locale FROM public.profiles WHERE id = $1', [uid]))[0]?.locale;
  const payLang = T[storedLoc] ? storedLoc : 'en';
  assert.equal(hNewUpd.tgCalls[0].payload.text, T[payLang].payAlready);

  // Same charge_id reused on a different unpaid payload must fail (charge_used -> ok:false -> 500) and not credit.
  const pay2 = await mkInv(5);
  const hReplay = makeBotDeps();
  assert.equal((await handleWebhook(webhookReq(payUpdate(1008, tgId, pay2, ch1)), hReplay.deps)).status, 500);
  assert.equal(await ticketsOf(), 8);
  assert.equal(hReplay.tgCalls.length, 0);
});

test('6. pre_checkout_query dedup: 1 answer, duplicate 0; failure on first answer -> 500 then retry 200', async () => {
  const tgId = nextTg();
  const uid = await pgCall('pb_ensure_profile', [tgId, `pre_${tgId}`, 'Pre', null, 'Europe/Moscow']);
  const payload = 'duel_' + crypto.randomBytes(16).toString('hex');
  await rows('INSERT INTO public.duel_invoices (payload, user_id, tickets, stars) VALUES ($1, $2, 5, 50)', [payload, uid]);
  const mkPre = (updateId, qid) => ({
    update_id: updateId,
    pre_checkout_query: {
      id: qid, from: { id: tgId, language_code: 'en' }, currency: 'XTR', total_amount: 50, invoice_payload: payload,
    },
  });

  const h1 = makeBotDeps();
  assert.equal((await handleWebhook(webhookReq(mkPre(1009, 'pq_ok_1')), h1.deps)).status, 200);
  assert.equal(h1.tgCalls.filter((c) => c.method === 'answerPreCheckoutQuery').length, 1);

  const h2 = makeBotDeps();
  assert.equal((await handleWebhook(webhookReq(mkPre(1009, 'pq_ok_1')), h2.deps)).status, 200);
  assert.equal(h2.tgCalls.length, 0);
  assert.equal(businessRpcCalls(h2).edge.length, 0);

  let fails = 0;
  const hFlaky = makeBotDeps({ failMethod: (m) => m === 'answerPreCheckoutQuery' && fails++ === 0 });
  assert.equal((await handleWebhook(webhookReq(mkPre(1010, 'pq_retry')), hFlaky.deps)).status, 500);
  const hRetry = makeBotDeps();
  assert.equal((await handleWebhook(webhookReq(mkPre(1010, 'pq_retry')), hRetry.deps)).status, 200);
  assert.equal(hRetry.tgCalls.length, 1);
  assert.equal(hRetry.tgCalls[0].payload.ok, true);
  assert.equal((await updateRow(1010)).status, 'processed');
});

test('7. claim/finish failures and unusual outcomes never produce false 200', async () => {
  const tgId = nextTg();

  const claimThrow = makeBotDeps({ rpcImpl: async (fn) => {
    if (fn === 'pb_claim_bot_update') throw new Error('claim down');
    return { data: true };
  } });
  assert.equal((await handleWebhook(webhookReq(startUpdate(1011, tgId)), claimThrow.deps)).status, 500);
  assert.equal(claimThrow.tgCalls.length, 0);
  assert.deepEqual(businessRpcCalls(claimThrow), { edge: [], db: [] });

  const claimErr = makeBotDeps({ rpcImpl: async () => ({ data: null, error: { message: 'claim error' } }) });
  assert.equal((await handleWebhook(webhookReq(startUpdate(1012, tgId)), claimErr.deps)).status, 500);
  assert.equal(claimErr.tgCalls.length, 0);

  const badData = makeBotDeps({ rpcImpl: async () => ({ data: { ok: true } }) });
  assert.equal((await handleWebhook(webhookReq(startUpdate(1013, tgId)), badData.deps)).status, 500);

  const busy = makeBotDeps({ rpcImpl: async () => ({ data: { outcome: 'busy' } }) });
  assert.equal((await handleWebhook(webhookReq(startUpdate(1014, tgId)), busy.deps)).status, 500);
  assert.equal(busy.tgCalls.length, 0);

  const invalid = makeBotDeps({ rpcImpl: async () => ({ data: { outcome: 'invalid' } }) });
  assert.equal((await handleWebhook(webhookReq(startUpdate(1015, tgId)), invalid.deps)).status, 500);

  const done = makeBotDeps({ rpcImpl: async () => ({ data: { outcome: 'done' } }) });
  const rDone = await handleWebhook(webhookReq(startUpdate(1016, tgId)), done.deps);
  assert.equal(rDone.status, 200);
  assert.equal(await rDone.text(), 'ok');
  assert.equal(done.tgCalls.length, 0);
  assert.deepEqual(businessRpcCalls(done), { edge: [], db: [] });

  const finishFalse = makeBotDeps({ rpcImpl: async (fn, params, real) => {
    if (fn === 'pb_claim_bot_update') return real(fn, params);
    if (fn === 'pb_finish_bot_update') return { data: false, error: null };
    return real(fn, params);
  } });
  assert.equal((await handleWebhook(webhookReq(startUpdate(1017, tgId)), finishFalse.deps)).status, 500);

  const finishErr = makeBotDeps({ rpcImpl: async (fn, params, real) => {
    if (fn === 'pb_claim_bot_update') return real(fn, params);
    if (fn === 'pb_finish_bot_update') return { data: null, error: { message: 'finish down' } };
    return real(fn, params);
  } });
  assert.equal((await handleWebhook(webhookReq(startUpdate(1018, tgId)), finishErr.deps)).status, 500);

  const finishThrow = makeBotDeps({ rpcImpl: async (fn, params, real) => {
    if (fn === 'pb_claim_bot_update') return real(fn, params);
    if (fn === 'pb_finish_bot_update') throw new Error('finish threw');
    return real(fn, params);
  } });
  assert.equal((await handleWebhook(webhookReq(startUpdate(1019, tgId)), finishThrow.deps)).status, 500);
});

test('8. AGENTS.md invariants: secret/method/update_id guards run before any claim or business RPC', async () => {
  const tgId = nextTg();
  const mkTracking = (secrets = {}) => {
    const seenRpc = [];
    const h = makeBotDeps({ secrets });
    const origRpc = h.deps.rpc;
    h.deps.rpc = async (fn, params) => { seenRpc.push(fn); return origRpc(fn, params); };
    return { h, seenRpc };
  };

  const noSecret = mkTracking({ webhook_secret: '' });
  assert.equal((await handleWebhook(webhookReq(startUpdate(1020, tgId)), noSecret.h.deps)).status, 503);
  assert.equal(noSecret.seenRpc.length, 0);
  assert.equal(noSecret.h.tgCalls.length, 0);

  const badHeader = mkTracking();
  assert.equal((await handleWebhook(webhookReq(startUpdate(1021, tgId), 'wrong'), badHeader.h.deps)).status, 403);
  assert.equal(badHeader.seenRpc.length, 0);

  const getReq = mkTracking();
  assert.equal((await handleWebhook(webhookReq(startUpdate(1022, tgId), WH_SECRET, 'GET'), getReq.h.deps)).status, 405);
  assert.equal(getReq.seenRpc.length, 0);

  for (const badId of [undefined, 'abc', -1, 1.5, null]) {
    const m = mkTracking();
    const body = startUpdate(1, tgId);
    if (badId === undefined) delete body.update_id;
    else body.update_id = badId;
    assert.equal((await handleWebhook(webhookReq(body), m.h.deps)).status, 500, String(badId));
    assert.equal(m.seenRpc.length, 0, `no claim RPC for update_id=${String(badId)}`);
    assert.equal(m.h.tgCalls.length, 0);
  }

  const invalidJson = await handleWebhook(new Request('https://example.test/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-telegram-bot-api-secret-token': WH_SECRET },
    body: '{broken',
  }), makeBotDeps().deps);
  assert.equal(invalidJson.status, 500);
});

test('9. decideKnownInvoicePoll never declares success from balance growth without invoicePaid confirmation', () => {
  assert.deepEqual(
    decideKnownInvoicePoll({ balance: 3, startBalance: 0, attempt: 1, maxAttempts: 8, invoicePaid: false }),
    { action: 'continue' },
  );
  assert.deepEqual(
    decideKnownInvoicePoll({ balance: 3, startBalance: 0, attempt: 1, maxAttempts: 8, invoicePaid: undefined, lastInvoicePaid: false }),
    { action: 'continue' },
  );
  assert.deepEqual(
    decideKnownInvoicePoll({ balance: 3, startBalance: 0, attempt: 1, maxAttempts: 8, invoicePaid: undefined, lastInvoicePaid: undefined }),
    { action: 'continue' },
  );
  assert.deepEqual(
    decideKnownInvoicePoll({ balance: 3, startBalance: 0, attempt: 8, maxAttempts: 8, invoicePaid: false, lastInvoicePaid: false }),
    { action: 'pending' },
  );
  assert.deepEqual(
    decideKnownInvoicePoll({ balance: 3, startBalance: 0, attempt: 8, maxAttempts: 8, invoicePaid: undefined, lastInvoicePaid: undefined }),
    { action: 'pending' },
  );
  assert.deepEqual(
    decideKnownInvoicePoll({ balance: 8, startBalance: 3, attempt: 2, maxAttempts: 8, invoicePaid: true }),
    { action: 'success', balance: 8 },
  );
  assert.deepEqual(
    decideKnownInvoicePoll({ balance: 3, startBalance: 3, attempt: 1, maxAttempts: 8, invoicePaid: true }),
    { action: 'continue' },
  );
  assert.deepEqual(
    decideKnownInvoicePoll({ balance: 999, startBalance: 999, attempt: 8, maxAttempts: 8, invoicePaid: true }),
    { action: 'pending' },
  );
});
