import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto, { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import * as esbuild from 'esbuild';
import { PGlite } from '@electric-sql/pglite';
import { buildInvoiceCopy } from '../supabase/functions/pb-api/invoiceCopy.ts';
import { handleWebhook, T } from '../supabase/functions/pb-bot/webhook.ts';
import { buildEdgeBundle, extractRemoteBundleSha256 } from '../scripts/edge-bundle.mjs';

const BOT_TOKEN = '123456:release-gate-test-token';
const WH_SECRET = 'release-gate-webhook-secret';
const CRON_SECRET = 'release-gate-cron-secret';
const DEV_KEY = 'release-gate-dev-key';

const PROD_PRE_0011_MD5 = {
  pb_cleanup_stale_duels: 'e78758476e4712ed5a9bcc067a6ac801',
  pb_ensure_profile: '59dfcbd1bc8bf8f0b42b1b6d151d4233',
  pb_finish_bot_duel: '01ad78268608a27374c545f333608e2d',
  pb_report_match_duel: '5990824eb76d8f08ec906940018369a8',
  pb_room_relay_sync: '072866b6166d74ca1bbe3555c8111771',
};

let db;
let pbaHandler;
const pgFnArgs = new Map();
const invoiceRows = [];
const tgFetchLog = [];
let tgCreateInvoiceImpl = null;

let tgSeq = 970000000;
function nextTg() { tgSeq += 1; return tgSeq; }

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
  if (!argNames) return { data: null, error: { message: `unknown rpc ${fn}` } };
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

function makePbaChain(table, state = {}) {
  const chain = {
    select() { return chain; },
    update(patch) { state.patch = patch; return chain; },
    insert(row) {
      state.inserted = row;
      if (table === 'duel_invoices') invoiceRows.push({ ...row, paid_at: null, created_at: new Date().toISOString() });
      return Promise.resolve({ data: [row], error: null });
    },
    eq(col, val) { (state.eqs ||= []).push([col, val]); return chain; },
    in(col, vals) {
      state.ins = [col, vals];
      if (table === 'app_secrets') {
        return Promise.resolve({
          data: [
            { key: 'bot_token', value: BOT_TOKEN },
            { key: 'webhook_secret', value: WH_SECRET },
            { key: 'cron_secret', value: CRON_SECRET },
            { key: 'dev_login_key', value: DEV_KEY },
          ].filter((r) => vals.includes(r.key)),
          error: null,
        });
      }
      return Promise.resolve({ data: [], error: null });
    },
    is() { return chain; },
    limit() { return Promise.resolve({ data: [], error: null }); },
    order() { return chain; },
    maybeSingle() {
      if (table === 'duel_invoices') {
        const eqs = state.eqs || [];
        const found = invoiceRows.find((r) => eqs.every(([c, v]) => r[c] === v)) || null;
        return Promise.resolve({ data: found, error: null });
      }
      return Promise.resolve({ data: null, error: null });
    },
    then(resolve, reject) { return Promise.resolve({ data: [], error: null }).then(resolve, reject); },
  };
  return chain;
}

function makePgTableChain(table) {
  const state = { filters: [] };
  const safeCol = (c) => {
    if (!/^[a-z_][a-z0-9_]*$/.test(c)) throw new Error(`bad column ${c}`);
    return c;
  };
  const run = async (single) => {
    if (globalThis.__REL_FAIL_UPDATE && state.mode === 'update') {
      return { data: null, error: { message: 'injected update failure', code: 'XX000' } };
    }
    try {
      let sqlText = '';
      const params = [];
      const conds = state.filters.map(([c], i) => `${safeCol(c)} = $${(state.values ? Object.keys(state.values).length : 0) + i + 1}`).join(' AND ');
      if (state.mode === 'update') {
        const cols = Object.keys(state.values || {});
        const setSql = cols.map((c, i) => `${safeCol(c)} = $${i + 1}`).join(', ');
        params.push(...cols.map((c) => state.values[c]));
        sqlText = `UPDATE public.${table} SET ${setSql}${conds ? ' WHERE ' + conds : ''} RETURNING *`;
      } else {
        const colsSql = state.cols === '*' ? '*' : state.cols.split(',').map((s) => safeCol(s.trim())).join(', ');
        sqlText = `SELECT ${colsSql} FROM public.${table}${conds ? ' WHERE ' + conds : ''}`;
      }
      params.push(...state.filters.map(([, v]) => v));
      const r = await db.query(sqlText, params);
      const list = r.rows || [];
      return { data: single ? (list[0] || null) : list, error: null };
    } catch (e) {
      return { data: null, error: { message: e?.message || String(e) } };
    }
  };
  const chain = {
    select(cols) { state.cols = cols || '*'; state.mode = state.mode || 'select'; return chain; },
    update(patch) { state.mode = 'update'; state.values = patch; return chain; },
    eq(col, val) { state.filters.push([col, val]); return chain; },
    maybeSingle() { return run(true); },
    then(resolve, reject) { return run(false).then(resolve, reject); },
  };
  return chain;
}

function initDataFor(tgId, opts = {}) {
  const params = new URLSearchParams();
  params.set('auth_date', String(opts.authDateSec ?? Math.floor(Date.now() / 1000)));
  params.set('user', JSON.stringify({ id: tgId, first_name: opts.firstName || 'ReleaseTester', language_code: opts.languageCode || 'en' }));
  const pairs = [...params.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const dcs = pairs.map(([k, v]) => `${k}=${v}`).join('\n');
  const secretKey = crypto.createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
  const hash = crypto.createHmac('sha256', secretKey).update(dcs).digest('hex');
  params.set('hash', opts.badHash ? hash.replace(/[0-9a-f]/, (c) => (c === '0' ? '1' : '0')) : hash);
  return params.toString();
}

async function pbaCall(tgId, body, opts = {}) {
  const headers = { 'Content-Type': opts.contentType || 'application/json' };
  if (opts.omitAuth !== true) headers['x-telegram-init-data'] = opts.rawInitData ?? initDataFor(tgId);
  if (opts.devKey !== undefined) headers['x-dev-key'] = opts.devKey;
  const res = await pbaHandler(new Request('https://example.test/functions/v1/pb-api', {
    method: 'POST',
    headers,
    body: JSON.stringify(opts.omitAuth ? { action: 'create_duel_invoice', pack: 5 } : { action: 'create_duel_invoice', ...body }),
  }));
  const json = await res.json();
  return { status: res.status, body: json };
}

async function installTgFetch(impl) {
  const prev = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    const payload = init?.body ? JSON.parse(String(init.body)) : {};
    tgFetchLog.push({ url: u, payload });
    if (u.includes('/createInvoiceLink')) {
      if (tgCreateInvoiceImpl) return tgCreateInvoiceImpl(payload);
      return new Response(JSON.stringify({ ok: true, result: 'https://t.me/invoice/test-link' }), { status: 200 });
    }
    return new Response(JSON.stringify({ ok: true, result: true }), { status: 200 });
  };
  return () => { globalThis.fetch = prev; };
}

async function ticketsOf(uid) {
  return Number((await rows('SELECT duel_tickets FROM public.profiles WHERE id = $1', [uid]))[0].duel_tickets);
}

before(async () => {
  db = await PGlite.create();
  await db.exec('CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;');
  const mdir = path.resolve('supabase/migrations');
  for (const f of fs.readdirSync(mdir).filter((x) => x.endsWith('.sql')).sort()) {
    await db.exec(fs.readFileSync(path.join(mdir, f), 'utf8'));
  }
  const fnRows = await rows(`SELECT p.proname, p.proargnames FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.prokind = 'f'`);
  for (const r of fnRows) if (Array.isArray(r.proargnames)) pgFnArgs.set(r.proname, r.proargnames);
  assert.deepEqual(pgFnArgs.get('pb_refund_duel_ticket'), ['p_session_id', 'p_uid']);

  const supabaseStub = 'export function createClient() { return globalThis.__REL_PBA_MOCK_DB; }';
  const out = await esbuild.build({
    entryPoints: ['supabase/functions/pb-api/index.ts'],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'neutral',
    target: 'node22',
    plugins: [{
      name: 'supabase-client-stub',
      setup(build) {
        build.onResolve({ filter: /^https:\/\/esm\.sh\// }, (args) => ({ path: args.path, namespace: 'stub' }));
        build.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: supabaseStub, loader: 'js' }));
      },
    }],
    logLevel: 'silent',
  });

  globalThis.__REL_PBA_MOCK_DB = {
    rpc: (fn, params) => pgRpc(fn, params),
    from: (table) => makePbaChain(table),
  };
  globalThis.Deno = {
    env: { get: () => undefined },
    serve: (fn) => { pbaHandler = fn; },
  };
  const code = Buffer.from(out.outputFiles[0].contents).toString('base64');
  await import(`data:text/javascript;base64,${code}`);
});

after(async () => {
  await db?.close();
});

test('edge bundles are deterministic, use repo-relative comment paths, and edge-bundle --verify checks remote content', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pb-edge-verify-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  for (const slug of ['pb-api', 'pb-bot', 'pb-cron']) {
    const a = await buildEdgeBundle(slug);
    const b = await buildEdgeBundle(slug);
    assert.equal(a.sha256, b.sha256);
    assert.ok(a.text.startsWith('// supabase/functions/'), `${slug} bundle comments must be repo-relative`);
    assert.ok(a.text.includes('from "https://esm.sh/@supabase/supabase-js@2.45.4"') || a.text.includes('https://esm.sh/@supabase/supabase-js@2.45.4'));
  }
  const api = await buildEdgeBundle('pb-api');
  const goodFile = path.join(tmpDir, 'good.json');
  const badFile = path.join(tmpDir, 'bad.json');
  fs.writeFileSync(goodFile, JSON.stringify({ files: [{ name: 'index.ts', content: api.text }] }));
  fs.writeFileSync(badFile, JSON.stringify({ files: [{ name: 'index.ts', content: api.text + '\n' }] }));
  execFileSync(process.execPath, ['scripts/edge-bundle.mjs', '--verify', 'pb-api', goodFile], { stdio: 'pipe' });
  assert.throws(() => execFileSync(process.execPath, ['scripts/edge-bundle.mjs', '--verify', 'pb-api', badFile], { stdio: 'pipe' }));
  const remoteMeta = extractRemoteBundleSha256(fs.readFileSync(goodFile, 'utf8'));
  assert.equal(remoteMeta.sha256, api.sha256);
});

test('pb-api auth under verify_jwt=false: missing, forged, stale, future initData and bad dev key get 401 without side effects', async () => {
  const restore = await installTgFetch();
  try {
    invoiceRows.length = 0;
    tgFetchLog.length = 0;
    const tgId = nextTg();

    const noAuth = await pbaCall(tgId, { pack: 5 }, { omitAuth: true });
    assert.equal(noAuth.status, 401);
    assert.equal(noAuth.body.error, 'unauthorized');

    const forged = await pbaCall(tgId, { pack: 5 }, { rawInitData: initDataFor(tgId, { badHash: true }) });
    assert.equal(forged.status, 401);
    assert.equal(forged.body.error, 'bad_init_data');

    const stale = await pbaCall(tgId, { pack: 5 }, { rawInitData: initDataFor(tgId, { authDateSec: Math.floor(Date.now() / 1000) - 90000 }) });
    assert.equal(stale.status, 401);
    assert.equal(stale.body.error, 'bad_init_data');

    const future = await pbaCall(tgId, { pack: 5 }, { rawInitData: initDataFor(tgId, { authDateSec: Math.floor(Date.now() / 1000) + 1200 }) });
    assert.equal(future.status, 401);
    assert.equal(future.body.error, 'bad_init_data');

    const badDev = await pbaCall(tgId, { pack: 5 }, { omitAuth: true, devKey: 'wrong-dev-key' });
    assert.equal(badDev.status, 401);
    assert.equal(badDev.body.error, 'unauthorized');

    assert.equal(invoiceRows.length, 0, 'unauthorized requests never insert invoices');
    assert.equal(tgFetchLog.length, 0, 'unauthorized requests never call Telegram');
  } finally {
    restore();
  }
});

test('pb-api purchase success in ru/pt/es/ar packs 5 and 15: titles <=32 chars, XTR amounts, server-owned tickets/stars, distinct payloads', async () => {
  const restore = await installTgFetch();
  try {
    const captured = [];
    tgCreateInvoiceImpl = (payload) => {
      captured.push(payload);
      return Promise.resolve(new Response(JSON.stringify({ ok: true, result: `https://t.me/invoice/${payload.payload}` }), { status: 200 }));
    };
    for (const lang of ['ru', 'pt', 'es', 'ar']) {
      const tgId = nextTg();
      const seenPayloads = new Set();
      for (const pack of [5, 15]) {
        const { status, body } = await pbaCall(tgId, { pack, lang, tickets: 999, stars: 1, user_id: randomUUID() });
        assert.equal(status, 200, `${lang} pack ${pack} status`);
        assert.equal(body.ok, true);
        assert.deepEqual(Object.keys(body).sort(), ['invoiceLink', 'ok', 'payload', 'stars', 'tickets']);
        assert.equal(body.tickets, pack);
        assert.equal(body.stars, pack === 15 ? 120 : 50);
        assert.match(body.payload, /^duel_[0-9a-f]{32}$/);
        assert.equal(seenPayloads.has(body.payload), false, 'repeat purchase gets a distinct payload');
        seenPayloads.add(body.payload);

        const sent = captured[captured.length - 1];
        const copy = buildInvoiceCopy(pack, lang);
        assert.equal(sent.title, copy.title);
        assert.ok(sent.title.length >= 1 && sent.title.length <= 32, `${lang} title length ${sent.title.length}`);
        assert.equal(sent.description, copy.description);
        if (lang !== 'ru') assert.doesNotMatch(sent.title + sent.description, /[Ѐ-ӿ]/);
        assert.equal(sent.currency, 'XTR');
        assert.equal(sent.provider_token, '');
        assert.deepEqual(sent.prices, [{ label: copy.label, amount: pack === 15 ? 120 : 50 }]);
        assert.equal(sent.payload, body.payload);
      }
    }
    tgCreateInvoiceImpl = null;
  } finally {
    restore();
  }
});

test('pb-api purchase failure on Telegram 400 or network error returns invoice_create_failed without payload or ticket credit, and rate-limits 11th invoice', async () => {
  const restore = await installTgFetch();
  try {
    tgCreateInvoiceImpl = async () => new Response(JSON.stringify({ ok: false, error_code: 400, description: 'Bad Request' }), { status: 400 });
    for (const lang of ['ru', 'pt', 'es', 'ar']) {
      const tgId = nextTg();
      const prof = await pgCall('pb_ensure_profile', [tgId, `buyer_${tgId}`, 'Buyer', null, 'Europe/Moscow']);
      const beforeTickets = await ticketsOf(prof);
      const { status, body } = await pbaCall(tgId, { pack: 5, lang });
      assert.equal(status, 200);
      assert.deepEqual(body, { ok: false, error: 'invoice_create_failed' });
      assert.equal(body.invoiceLink, undefined);
      assert.equal(body.payload, undefined);
      assert.equal(await ticketsOf(prof), beforeTickets, 'failed invoice creation must not credit tickets');
    }
    tgCreateInvoiceImpl = null;

    tgCreateInvoiceImpl = async () => { throw new Error('network down'); };
    const netFail = await pbaCall(nextTg(), { pack: 15, lang: 'pt' });
    assert.deepEqual(netFail.body, { ok: false, error: 'invoice_create_failed' });
    tgCreateInvoiceImpl = null;

    const tgLimit = nextTg();
    let tgCalled = 0;
    tgCreateInvoiceImpl = (payload) => {
      tgCalled += 1;
      return Promise.resolve(new Response(JSON.stringify({ ok: true, result: 'https://t.me/invoice/' + payload.payload }), { status: 200 }));
    };
    for (let i = 0; i < 10; i++) {
      const ok = await pbaCall(tgLimit, { pack: 5, lang: 'en' });
      assert.equal(ok.body.ok, true, `call ${i + 1} within limit`);
    }
    const limited = await pbaCall(tgLimit, { pack: 5, lang: 'en' });
    assert.equal(limited.status, 429);
    assert.equal(limited.body.ok, false);
    assert.equal(limited.body.error, 'rate_limited');
    assert.equal(tgCalled, 10, 'rate-limited request never reaches Telegram');
  } finally {
    restore();
    tgCreateInvoiceImpl = null;
  }
});

test('get_duel_invoice_status enforces invoice ownership and explicit paid/unpaid boolean', async () => {
  const tgA = nextTg();
  const tgB = nextTg();
  await pbaCall(tgA, { pack: 5, lang: 'en' });
  await pbaCall(tgB, { pack: 5, lang: 'en' });
  const rowA = invoiceRows[invoiceRows.length - 2];
  const rPaid = await pbaCall(tgA, { action: 'get_duel_invoice_status', payload: rowA.payload });
  assert.deepEqual(rPaid.body, { ok: true, payload: rowA.payload, paid: false, tickets: 5 });

  rowA.paid_at = new Date().toISOString();
  const rNowPaid = await pbaCall(tgA, { action: 'get_duel_invoice_status', payload: rowA.payload });
  assert.equal(rNowPaid.body.paid, true);

  const foreign = await pbaCall(tgB, { action: 'get_duel_invoice_status', payload: rowA.payload });
  assert.equal(foreign.status, 404);
  assert.equal(foreign.body.ok, false);
  assert.equal(foreign.body.error, 'invoice_not_found');

  const badFmt = await pbaCall(tgB, { action: 'get_duel_invoice_status', payload: 'not-an-invoice' });
  assert.equal(badFmt.status, 400);
});

test('ticket refund via Edge settle_duel_ticket with real PGlite: fresh bot refund once, repeat no double credit, cross-user blocked, stale bot and active PvP refused', async () => {
  const restore = await installTgFetch();
  try {
    const tgA = nextTg();
    const tgB = nextTg();
    const uidA = await pgCall('pb_ensure_profile', [tgA, `refA_${tgA}`, 'A', null, 'Europe/Moscow']);
    const uidB = await pgCall('pb_ensure_profile', [tgB, `refB_${tgB}`, 'B', null, 'Europe/Moscow']);
    await rows('UPDATE public.profiles SET duel_tickets = 10, duel_tickets_day = (now() AT TIME ZONE \'UTC\')::date WHERE id IN ($1, $2)', [uidA, uidB]);

    const callSettle = (tgId, sessionId) => pbaCall(tgId, { action: 'settle_duel_ticket', sessionId }).then((x) => x.body);

    const botSid = randomUUID();
    await pgCall('pb_duel_start', [uidA, botSid, 'push', true, 1000]);
    const afterStart = await ticketsOf(uidA);
    assert.equal(afterStart, 9, 'bot start deducted 1 ticket');

    const r1 = await callSettle(tgA, botSid);
    assert.equal(r1.ok, true);
    assert.equal(r1.ticketsDelta, 1);
    assert.equal(r1.duelTickets, 10);

    const r2 = await callSettle(tgA, botSid);
    assert.equal(r2.ok, true);
    assert.equal(r2.ticketsDelta, 0);
    assert.equal(r2.duelTickets, 10, 'repeated refund cannot mint tickets');
    assert.equal(await ticketsOf(uidA), 10);

    const victimSid = randomUUID();
    await pgCall('pb_duel_start', [uidA, victimSid, 'push', true, 1000]);
    const aBeforeCross = await ticketsOf(uidA);
    const bBeforeCross = await ticketsOf(uidB);
    const cross = await callSettle(tgB, victimSid);
    assert.equal(cross.ticketsDelta, 0);
    assert.equal(await ticketsOf(uidA), aBeforeCross, 'other user refund attempt did not touch owner session');
    assert.equal(await ticketsOf(uidB), bBeforeCross, 'caller did not receive victim ticket');
    assert.equal((await rows('SELECT settled_at FROM public.duel_sessions WHERE id = $1', [victimSid]))[0].settled_at, null);

    const oldSid = randomUUID();
    await pgCall('pb_duel_start', [uidA, oldSid, 'push', true, 1000]);
    await rows(`UPDATE public.duel_sessions SET created_at = now() - interval '50 seconds' WHERE id = $1`, [oldSid]);
    const staleRefund = await callSettle(tgA, oldSid);
    assert.equal(staleRefund.ok, false);
    assert.equal(staleRefund.error, 'bot_session_expired_refund');
    assert.equal(staleRefund.ticketsDelta, 0);

    const mid = randomUUID();
    await pgCall('pb_duel_match_create', [uidA, mid, 'push', randomUUID(), true]);
    await pgCall('pb_duel_match_join', [uidB, mid, randomUUID(), true]);
    const pvA = await ticketsOf(uidA);
    const pvB = await ticketsOf(uidB);
    const pvRef = await callSettle(tgA, (await rows('SELECT p1_session_id FROM public.duel_matches WHERE id = $1', [mid]))[0].p1_session_id);
    assert.equal(pvRef.ok, false);
    assert.equal(pvRef.error, 'match_already_started');
    assert.equal(await ticketsOf(uidA), pvA);
    assert.equal(await ticketsOf(uidB), pvB);
  } finally {
    restore();
  }
});

test('create_duel_match repeated request with same matchId is idempotent on session and ticket deduction', async () => {
  const restore = await installTgFetch();
  try {
    const tg = nextTg();
    const uid = await pgCall('pb_ensure_profile', [tg, `idem_${tg}`, 'Idem', null, 'Europe/Moscow']);
    await rows('UPDATE public.profiles SET duel_tickets = 5, duel_tickets_day = (now() AT TIME ZONE \'UTC\')::date WHERE id = $1', [uid]);
    const matchId = randomUUID();
    const sessionId = randomUUID();
    const r1 = await pbaCall(tg, { action: 'create_duel_match', matchId, sessionId, ex: 'push', stake: true });
    assert.equal(r1.body.ok, true);
    const t1 = await ticketsOf(uid);
    assert.equal(t1, 4);
    const r2 = await pbaCall(tg, { action: 'create_duel_match', matchId, sessionId, ex: 'push', stake: true });
    assert.equal(r2.body.ok, true);
    assert.equal(r2.body.sessionId, r1.body.sessionId);
    assert.equal(await ticketsOf(uid), 4, 'duplicate create_duel_match never deducts a second ticket');
    const cnt = await rows('SELECT count(*)::int AS n FROM public.duel_sessions WHERE id = $1', [r1.body.sessionId]);
    assert.equal(cnt[0].n, 1);
  } finally {
    restore();
  }
});

function makeBotDeps(opts = {}) {
  const tgCalls = [];
  const secrets = { bot_token: BOT_TOKEN, webhook_secret: WH_SECRET };
  if (opts.noWebhookSecret) delete secrets.webhook_secret;
  const fetchFn = async (url, init) => {
    const method = String(url).split('/').pop();
    const payload = init?.body ? JSON.parse(String(init.body)) : {};
    tgCalls.push({ method, payload });
    const fail = typeof opts.failMethod === 'function' ? opts.failMethod(method, payload, tgCalls) : false;
    if (fail) return new Response(JSON.stringify({ ok: false, description: 'injected telegram failure' }), { status: 502 });
    return new Response(JSON.stringify({ ok: true, result: true }), { status: 200 });
  };
  const deps = {
    getSecret: async (k) => secrets[k] || '',
    rpc: (fn, params) => pgRpc(fn, params),
    getDb: () => ({
      rpc: (fn, params) => pgRpc(fn, params),
      from: (table) => makePgTableChain(table),
    }),
    appUrl: 'https://example.test/app',
    fetchFn,
  };
  return { deps, tgCalls, secrets };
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

test('pb-bot webhook secret and method checks under verify_jwt=false: 503 missing secret, 403 bad secret, 405 non-POST, zero RPC side effects', async () => {
  const noSecret = makeBotDeps({ noWebhookSecret: true });
  const r503 = await handleWebhook(webhookReq({}), noSecret.deps);
  assert.equal(r503.status, 503);

  const badSecret = makeBotDeps();
  const r403 = await handleWebhook(webhookReq({ message: { chat: { type: 'private', id: 1 }, from: { id: 1 }, text: '/start' } }, 'wrong-secret'), badSecret.deps);
  assert.equal(r403.status, 403);

  const r405 = await handleWebhook(webhookReq(null, WH_SECRET, 'GET'), badSecret.deps);
  assert.equal(r405.status, 405);
  assert.equal(badSecret.tgCalls.length, 0);
});

test('pre_checkout_query validates owner, amount, currency, paid state against real SQL and answers in profile locale; failure -> 500 then retry 200', async () => {
  const tgId = nextTg();
  const uid = await pgCall('pb_ensure_profile', [tgId, `pre_${tgId}`, 'Pre', null, 'Europe/Moscow']);
  await rows(`UPDATE public.profiles SET locale = 'es', duel_tickets = 10 WHERE id = $1`, [uid]);
  const payload = 'duel_' + crypto.randomBytes(16).toString('hex');
  await rows('INSERT INTO public.duel_invoices (payload, user_id, tickets, stars) VALUES ($1, $2, 5, 50)', [payload, uid]);

  let preSeq = 880000;
  const mkPre = (over = {}, updateId = ++preSeq) => ({
    update_id: updateId,
    pre_checkout_query: {
      id: 'pq_' + Math.random().toString(36).slice(2, 10),
      from: { id: tgId, first_name: 'Pre', language_code: 'en' },
      currency: 'XTR',
      total_amount: 50,
      invoice_payload: payload,
      ...over,
    },
  });

  const okUpdateId = ++preSeq;
  const okRun = makeBotDeps();
  assert.equal((await handleWebhook(webhookReq(mkPre({}, okUpdateId)), okRun.deps)).status, 200);
  assert.equal(okRun.tgCalls.length, 1);
  assert.equal(okRun.tgCalls[0].method, 'answerPreCheckoutQuery');
  assert.equal(okRun.tgCalls[0].payload.ok, true);
  assert.equal(okRun.tgCalls[0].payload.error_message, undefined);

  const dupOk = makeBotDeps();
  assert.equal((await handleWebhook(webhookReq(mkPre({}, okUpdateId)), dupOk.deps)).status, 200);
  assert.equal(dupOk.tgCalls.length, 0, 'same update_id redelivery is acknowledged without duplicate Telegram answer');

  const freshDup = makeBotDeps();
  assert.equal((await handleWebhook(webhookReq(mkPre()), freshDup.deps)).status, 200);
  assert.equal(freshDup.tgCalls[0].payload.ok, true, 'independent pre-checkout update is answered consistently');

  for (const badOver of [{ total_amount: 1 }, { currency: 'USD' }, { invoice_payload: 'duel_' + '0'.repeat(32) }]) {
    const badRun = makeBotDeps();
    assert.equal((await handleWebhook(webhookReq(mkPre(badOver)), badRun.deps)).status, 200);
    assert.equal(badRun.tgCalls[0].payload.ok, false);
    assert.equal(badRun.tgCalls[0].payload.error_message, T.es.preErr, 'preErr uses stored profile locale es, not Telegram en');
  }

  const otherUser = makeBotDeps();
  const foreignPre = mkPre();
  foreignPre.pre_checkout_query.from.id = nextTg();
  await handleWebhook(webhookReq(foreignPre), otherUser.deps);
  assert.equal(otherUser.tgCalls[0].payload.ok, false, 'payer tg_id mismatch rejected by pre_checkout SQL');

  let attempt = 0;
  const retryPreId = ++preSeq;
  const flakyTg = makeBotDeps({ failMethod: (method) => method === 'answerPreCheckoutQuery' && attempt++ === 0 });
  assert.equal((await handleWebhook(webhookReq(mkPre({}, retryPreId)), flakyTg.deps)).status, 500, 'Telegram answer failure returns 500 for retry');
  assert.equal((await handleWebhook(webhookReq(mkPre({}, retryPreId)), flakyTg.deps)).status, 200, 'retry after recovery returns 200');
});

test('successful_payment webhook: localized success, idempotent duplicate deliveries, 500-on-Telegram-failure then payAlready retry, charge replay protection', async () => {
  const tgId = nextTg();
  const uid = await pgCall('pb_ensure_profile', [tgId, `pay_${tgId}`, 'Pay', null, 'Europe/Moscow']);
  await rows(`UPDATE public.profiles SET locale = 'pt', duel_tickets = 3, duel_tickets_day = (now() AT TIME ZONE 'UTC')::date WHERE id = $1`, [uid]);

  let paySeq = 990000;
  const mkPay = (payload, chargeId, updateId = ++paySeq) => ({
    update_id: updateId,
    message: {
      message_id: 1,
      chat: { id: tgId, type: 'private' },
      from: { id: tgId, first_name: 'Pay', language_code: 'en' },
      successful_payment: {
        currency: 'XTR',
        total_amount: 50,
        invoice_payload: payload,
        telegram_payment_charge_id: chargeId,
      },
    },
  });

  const pay1 = 'duel_' + crypto.randomBytes(16).toString('hex');
  await rows('INSERT INTO public.duel_invoices (payload, user_id, tickets, stars) VALUES ($1, $2, 5, 50)', [pay1, uid]);
  const charge1 = 'charge_' + randomUUID();
  const pay1UpdateId = ++paySeq;

  const first = makeBotDeps();
  assert.equal((await handleWebhook(webhookReq(mkPay(pay1, charge1, pay1UpdateId)), first.deps)).status, 200);
  assert.equal(await ticketsOf(uid), 8, 'pack of 5 tickets credited once to 3 initial');
  const text1 = first.tgCalls.find((c) => c.method === 'sendMessage')?.payload.text || '';
  assert.ok(text1.includes('+5') && text1.includes('Pagamento'), 'first payment message in pt-BR from profiles.locale');
  const paidAt1 = (await rows('SELECT paid_at FROM public.duel_invoices WHERE payload = $1', [pay1]))[0].paid_at;

  for (let i = 0; i < 3; i++) {
    const repeat = makeBotDeps();
    assert.equal((await handleWebhook(webhookReq(mkPay(pay1, charge1, pay1UpdateId)), repeat.deps)).status, 200);
    assert.equal(repeat.tgCalls.length, 0, 'redelivery of processed update_id sends no duplicate message');
    assert.equal(await ticketsOf(uid), 8, 'duplicate delivery never double-credits tickets');
  }
  for (let i = 0; i < 2; i++) {
    const freshUpdate = makeBotDeps();
    assert.equal((await handleWebhook(webhookReq(mkPay(pay1, charge1)), freshUpdate.deps)).status, 200);
    assert.equal(freshUpdate.tgCalls[0].payload.text, T.pt.payAlready, 'new update_id with already-credited charge sends localized payAlready');
    assert.equal(await ticketsOf(uid), 8, 'replayed charge_id under new update never double-credits tickets');
  }
  assert.equal((await rows('SELECT paid_at FROM public.duel_invoices WHERE payload = $1', [pay1]))[0].paid_at.getTime?.() ?? paidAt1, paidAt1.getTime?.() ?? paidAt1);

  const pay2 = 'duel_' + crypto.randomBytes(16).toString('hex');
  await rows('INSERT INTO public.duel_invoices (payload, user_id, tickets, stars) VALUES ($1, $2, 15, 120)', [pay2, uid]);
  const charge2 = 'charge_' + randomUUID();
  const pay2UpdateId = ++paySeq;
  let msgAttempt = 0;
  const flakyPay = makeBotDeps({ failMethod: (method) => method === 'sendMessage' && msgAttempt++ === 0 });
  assert.equal((await handleWebhook(webhookReq(mkPay(pay2, charge2, pay2UpdateId)), flakyPay.deps)).status, 500, 'credited payment with failed confirmation send returns 500');
  assert.equal(await ticketsOf(uid), 23, '15 tickets already committed exactly once before 500 response');

  const retryAfterFail = makeBotDeps();
  assert.equal((await handleWebhook(webhookReq(mkPay(pay2, charge2, pay2UpdateId)), retryAfterFail.deps)).status, 200, 'Telegram retry after 500 recovers with 200');
  assert.equal(retryAfterFail.tgCalls[0].payload.text, T.pt.payAlready);
  assert.equal(await ticketsOf(uid), 23, 'retry after 500 did not credit pack again');

  const pay3 = 'duel_' + crypto.randomBytes(16).toString('hex');
  await rows('INSERT INTO public.duel_invoices (payload, user_id, tickets, stars) VALUES ($1, $2, 15, 120)', [pay3, uid]);
  const replayCharge = makeBotDeps();
  assert.equal((await handleWebhook(webhookReq(mkPay(pay3, charge2)), replayCharge.deps)).status, 500, 'same charge_id on different payload rejected -> non-2xx');
  assert.equal(await ticketsOf(uid), 23, 'replayed charge_id grants zero extra tickets');
  assert.equal((await rows('SELECT paid_at FROM public.duel_invoices WHERE payload = $1', [pay3]))[0].paid_at, null);
});

test('/start with 0011 preserves existing timezone, marks bot_started=true and sends localized greeting', async () => {
  const tgId = nextTg();
  const uid = await pgCall('pb_ensure_profile', [tgId, `tzUser${tgId}`, 'TZ', null, 'America/New_York']);
  await rows(`UPDATE public.profiles SET locale = 'ja', bot_started = false WHERE id = $1`, [uid]);
  const run = makeBotDeps();
  const res = await handleWebhook(webhookReq({
    update_id: 770001,
    message: { message_id: 2, chat: { id: tgId, type: 'private' }, from: { id: tgId, first_name: 'TZ', username: `tzuser${tgId}`, language_code: 'en' }, text: '/start' },
  }), run.deps);
  assert.equal(res.status, 200);
  const afterProf = (await rows('SELECT timezone, bot_started FROM public.profiles WHERE id = $1', [uid]))[0];
  assert.equal(afterProf.timezone, 'America/New_York');
  assert.equal(afterProf.bot_started, true);
  assert.ok(run.tgCalls[0].payload.text.includes('キュウリくん'), 'greeting follows stored locale ja');
});

test('0011 migration idempotency, zero row mutation at apply time, exact rollback to production-verified pre-0011 definitions and ACL preservation', async (t) => {
  const db2 = await PGlite.create();
  t.after(() => db2.close());
  await db2.exec('CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;');
  const mdir = path.resolve('supabase/migrations');
  const allFiles = fs.readdirSync(mdir).filter((x) => x.endsWith('.sql')).sort();
  for (const f of allFiles) {
    if (f === '202612240011_duel_economy_hardening.sql') break;
    await db2.exec(fs.readFileSync(path.join(mdir, f), 'utf8'));
  }

  const u1 = randomUUID();
  await db2.query(`INSERT INTO public.profiles (id, username, telegram_id, duel_tickets, coins, timezone) VALUES ($1, 'rollback_u1', 980000001, 7, 321, 'Asia/Tokyo')`, [u1]);
  await db2.query('SELECT public.pb_duel_start($1::uuid, $2::uuid, \'push\', true, 1000)', [u1, randomUUID()]);

  const snapshot = async () => {
    const tables = (await db2.query(`SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`)).rows;
    const out = {};
    for (const { tablename } of tables) {
      const r = await db2.query(`SELECT count(*)::int AS n, md5(coalesce(string_agg(md5(row_to_json(t)::text), ',' ORDER BY md5(row_to_json(t)::text)), '')) AS h FROM public."${tablename}" t`);
      out[tablename] = r.rows[0];
    }
    return out;
  };
  const targetMd5 = async () => {
    const out = {};
    for (const n of Object.keys(PROD_PRE_0011_MD5)) {
      const r = await db2.query(`SELECT md5(rtrim(btrim(pg_get_functiondef(p.oid)), ';')) AS h FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace WHERE ns.nspname = 'public' AND p.proname = $1`, [n]);
      out[n] = r.rows[0].h;
    }
    return out;
  };
  const aclViolations = async () => {
    const fns = await db2.query(`SELECT p.oid FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public'`);
    for (const { oid } of fns.rows) {
      const priv = (await db2.query(`SELECT has_function_privilege('anon', $1::oid, 'EXECUTE') AS a, has_function_privilege('authenticated', $1::oid, 'EXECUTE') AS b, has_function_privilege('service_role', $1::oid, 'EXECUTE') AS s, EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl WHERE acl.grantee = 0 AND acl.privilege_type = 'EXECUTE') AS pub FROM pg_proc p WHERE p.oid = $1::oid`, [oid])).rows[0];
      if (priv.a || priv.b || !priv.s || priv.pub) return false;
    }
    const pols = await db2.query(`SELECT count(*)::int AS n FROM pg_policies WHERE schemaname = 'public'`);
    return pols.rows[0].n === 0;
  };

  assert.deepEqual(await targetMd5(), PROD_PRE_0011_MD5, 'pre-0011 functions match verified production definitions');
  const beforeSnap = await snapshot();

  const sql0011 = fs.readFileSync(path.join(mdir, '202612240011_duel_economy_hardening.sql'), 'utf8');
  await db2.exec(sql0011);
  assert.deepEqual(await snapshot(), beforeSnap, 'applying 0011 must not modify or delete any existing table rows');
  const postHashes = await targetMd5();

  await db2.exec(sql0011);
  assert.deepEqual(await targetMd5(), postHashes, 're-applying 0011 is idempotent (safe after uncertain network outcome)');
  assert.deepEqual(await snapshot(), beforeSnap, 'second application also leaves data rows untouched');
  assert.equal(await aclViolations(), true, 'ACL invariants hold after 0011 twice');

  const rollbackSql = fs.readFileSync('supabase/rollback/202612240011_rollback.sql', 'utf8');
  await db2.exec(rollbackSql);
  assert.deepEqual(await targetMd5(), PROD_PRE_0011_MD5, 'rollback restores exact production pre-0011 function bodies');
  assert.deepEqual(await snapshot(), beforeSnap, 'rollback also touches zero user rows');
  assert.equal(await aclViolations(), true, 'ACL invariants hold after rollback');
});
