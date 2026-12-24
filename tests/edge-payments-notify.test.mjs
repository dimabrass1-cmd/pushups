import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import * as esbuild from 'esbuild';

import { INVOICE_COPY, buildInvoiceCopy, invoiceCopyFor } from '../supabase/functions/pb-api/invoiceCopy.ts';
import { callTelegram, handleWebhook, T, timeoutSignal } from '../supabase/functions/pb-bot/webhook.ts';
import {
  habitMessages,
  pushCopy,
  streakRiskMessage,
  challengeWin,
  challengeAttempt,
  challengeNotification,
} from '../supabase/functions/_shared/pushMessages.ts';

const LANGS = ['ru', 'en', 'zh', 'pt', 'es', 'ja', 'ko', 'ar'];
const BOT_TOKEN = '123456:test-bot-token';
const KO_NAME = String.fromCharCode(0xC624, 0xC774, 0xB3CC, 0xC774);
const AR_NAME = 'خيارو';
const JA_NAME = 'キュウリくん';

const CANONICAL_MASCOT = {
  ru: 'Огурчик',
  en: 'Pickle',
  zh: '小黄瓜',
  pt: 'Pepino',
  es: 'Pepino',
  ja: JA_NAME,
  ko: KO_NAME,
  ar: AR_NAME,
};

let serveHandler;
const rpcResults = {};
const rpcCalls = [];
const invoiceInserts = [];
const anticheatInserts = [];
const tgInvoiceCalls = [];
const profileUids = new Map();

function makeChain(result, onCall) {
  const chain = {
    select(...args) { onCall?.('select', args); return chain; },
    insert(...args) { onCall?.('insert', args); return Promise.resolve(result); },
    update(...args) { onCall?.('update', args); return chain; },
    eq(col, val) { onCall?.('eq', [col, val]); return chain; },
    is() { return chain; },
    in() { return Promise.resolve(result); },
    or() { return chain; },
    gte() { return chain; },
    lte() { return chain; },
    limit() { return Promise.resolve(result); },
    order() { return chain; },
    maybeSingle() { return Promise.resolve({ data: null, error: null }); },
    then(resolve, reject) { return Promise.resolve(result).then(resolve, reject); },
  };
  return chain;
}

before(async () => {
  const supabaseStub = `
    export function createClient() { return globalThis.__PB_NOTIFY_MOCK_DB; }
  `;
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

  globalThis.__PB_NOTIFY_MOCK_DB = {
    rpc: async (fn, args) => {
      rpcCalls.push({ fn, args });
      if (fn === 'pb_ensure_profile') {
        const key = String(args.p_tg_id);
        if (!profileUids.has(key)) profileUids.set(key, crypto.randomUUID());
        return { data: profileUids.get(key), error: null };
      }
      const entry = rpcResults[fn];
      const r = typeof entry === 'function' ? entry(args) : entry;
      return r ?? { data: { ok: true }, error: null };
    },
    from: (table) => {
      if (table === 'app_secrets') {
        return makeChain({ data: [{ key: 'bot_token', value: BOT_TOKEN }, { key: 'dev_login_key', value: 'test-dev-key' }], error: null });
      }
      if (table === 'duel_invoices') {
        return makeChain({ data: null, error: null }, (op, args) => {
          if (op === 'insert') invoiceInserts.push(args[0]);
        });
      }
      if (table === 'anticheat_events') {
        return {
          insert: async (row) => {
            anticheatInserts.push(row);
            return { data: null, error: null };
          },
        };
      }
      return makeChain({ data: [], error: null });
    },
  };

  globalThis.Deno = {
    env: { get: () => undefined },
    serve: (fn) => { serveHandler = fn; },
  };
  const code = Buffer.from(out.outputFiles[0].contents).toString('base64');
  await import(`data:text/javascript;base64,${code}`);
});

function initDataFor(tgId, lang = 'en') {
  const params = new URLSearchParams();
  params.set('auth_date', String(Math.floor(Date.now() / 1000)));
  params.set('user', JSON.stringify({ id: tgId, first_name: 'Test', language_code: lang }));
  const pairs = [...params.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const dcs = pairs.map(([k, v]) => `${k}=${v}`).join('\n');
  const secretKey = crypto.createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
  const hash = crypto.createHmac('sha256', secretKey).update(dcs).digest('hex');
  params.set('hash', hash);
  return params.toString();
}

let nextTgId = 700000000;
function reqFor(tgId, action, body = {}, lang) {
  return new Request('https://example.test/functions/v1/pb-api', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-telegram-init-data': initDataFor(tgId) },
    body: JSON.stringify({ action, lang, ...body }),
  });
}

async function withMockedInvoiceFetch(t, impl) {
  const prevFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(String(init?.body || '{}'));
    tgInvoiceCalls.push({ url: String(url), body, signal: init?.signal });
    if (impl) return impl(url, init, body);
    return new Response(JSON.stringify({ ok: true, result: 'https://t.me/$test' }), { status: 200 });
  };
  t.after(() => { globalThis.fetch = prevFetch; });
}

test('invoiceCopy covers all 8 locales with correct pack numbers, no placeholders left, and English fallback', () => {
  assert.deepEqual(Object.keys(INVOICE_COPY).sort(), [...LANGS].sort());
  for (const lang of LANGS) {
    for (const pack of [5, 15]) {
      const copy = buildInvoiceCopy(pack, lang);
      for (const key of ['title', 'description', 'label']) {
        const s = copy[key];
        assert.equal(typeof s, 'string');
        assert.ok(s.length > 0, `${lang}.${key} empty`);
        assert.ok(s.includes(String(pack)), `${lang}.${key} missing ${pack}: ${s}`);
        assert.doesNotMatch(s, /[{}]/, `unreplaced brace in ${lang}.${key}: ${s}`);
        if (lang !== 'ru') assert.doesNotMatch(s, /[Ѐ-ӿ]/, `Cyrillic leaked into ${lang}.${key}: ${s}`);
      }
      assert.ok(copy.title.length >= 1 && copy.title.length <= 32, `${lang} title length ${copy.title.length} out of 1..32: ${copy.title}`);
      assert.ok(copy.description.length <= 255, `${lang} description too long: ${copy.description.length}`);
    }
    assert.ok(buildInvoiceCopy(5, lang).title.includes('5'));
  }

  assert.equal(buildInvoiceCopy(5, 'ru').title, 'Pushup Battle — +5 попыток');
  assert.equal(buildInvoiceCopy(15, 'ru').title, 'Pushup Battle — +15 попыток');
  assert.equal(buildInvoiceCopy(5, 'ru').description, '+5 попыток для рейтинговых дуэлей. Победа возвращает попытку и даёт ещё +1 бонусную!');
  assert.equal(buildInvoiceCopy(15, 'ru').label, '+15 попыток дуэлей');

  assert.equal(invoiceCopyFor('fr'), INVOICE_COPY.en);
  assert.equal(invoiceCopyFor(undefined), INVOICE_COPY.en);
  assert.equal(invoiceCopyFor(''), INVOICE_COPY.en);
  assert.doesNotMatch(buildInvoiceCopy(5, 'fr').title, /[Ѐ-ӿ]/);
  assert.equal(invoiceCopyFor('ru-RU'), INVOICE_COPY.ru);
  assert.equal(invoiceCopyFor('pt_BR'), INVOICE_COPY.pt);
});

test('pb-api create_duel_invoice sends localized invoice copy, payload/stars shape, and handles Telegram failures safely', async (t) => {
  await withMockedInvoiceFetch(t);
  tgInvoiceCalls.length = 0;
  const cases = [
    { lang: 'en', pack: 5, amount: 50 },
    { lang: 'ja', pack: 15, amount: 120 },
    { lang: 'fr', pack: 5, amount: 50 },
    { lang: 'ru', pack: 5, amount: 50 },
  ];
  for (let i = 0; i < cases.length; i++) {
    const c = cases[i];
    const res = await serveHandler(reqFor(nextTgId++, 'create_duel_invoice', { pack: c.pack }, c.lang));
    assert.equal(res.status, 200);
    const j = await res.json();
    assert.equal(j.ok, true);
    assert.equal(j.tickets, c.pack);
    assert.equal(j.stars, c.amount);
    assert.match(j.payload, /^duel_[0-9a-f]{32}$/);
  }
  assert.equal(tgInvoiceCalls.length, 4);
  const [enCall, jaCall, frCall, ruCall] = tgInvoiceCalls.map((c) => c.body);
  for (const b of [enCall, jaCall, frCall, ruCall]) {
    assert.equal(b.currency, 'XTR');
    assert.equal(b.provider_token, '');
    assert.ok(b.title && b.description && b.prices?.[0]?.label);
  }
  assert.doesNotMatch(enCall.title + enCall.description + enCall.prices[0].label, /[Ѐ-ӿ]/);
  assert.ok(enCall.title.includes('5'));
  assert.equal(enCall.prices[0].amount, 50);
  assert.ok(jaCall.title.includes('15'));
  assert.doesNotMatch(jaCall.title + jaCall.description, /[Ѐ-ӿ]/);
  assert.equal(jaCall.prices[0].amount, 120);
  assert.equal(frCall.title, enCall.title);
  assert.equal(ruCall.title, 'Pushup Battle — +5 попыток');
  assert.ok(tgInvoiceCalls.every((c) => c.url.includes('/createInvoiceLink') && c.signal instanceof AbortSignal));

  const prevErr = console.error;
  const logged = [];
  console.error = (...args) => { logged.push(args.join(' ')); };
  try {
    globalThis.fetch = async () => { throw new TypeError('connect failed https://api.telegram.org/botSECRET_TOKEN_VALUE/createInvoiceLink'); };
    const bad = await serveHandler(reqFor(nextTgId++, 'create_duel_invoice', { pack: 5 }, 'en'));
    assert.equal(bad.status, 200);
    assert.deepEqual(await bad.json(), { ok: false, error: 'invoice_create_failed' });
    assert.ok(logged.length > 0);
    assert.ok(!logged.some((s) => s.includes('SECRET_TOKEN_VALUE')));
  } finally {
    console.error = prevErr;
  }
});

test('pb-api create_duel_invoice rate limits to 10 per 10 minutes per uid with HTTP 429', async (t) => {
  await withMockedInvoiceFetch(t);
  tgInvoiceCalls.length = 0;
  invoiceInserts.length = 0;
  const tgId = nextTgId++;
  for (let i = 0; i < 10; i++) {
    const res = await serveHandler(reqFor(tgId, 'create_duel_invoice', { pack: 5 }, 'en'));
    assert.equal(res.status, 200);
    assert.equal((await res.json()).ok, true);
  }
  const limited = await serveHandler(reqFor(tgId, 'create_duel_invoice', { pack: 5 }, 'en'));
  assert.equal(limited.status, 429);
  const body = await limited.json();
  assert.equal(body.ok, false);
  assert.equal(body.error, 'rate_limited');
  assert.equal(tgInvoiceCalls.length, 10);
  assert.equal(invoiceInserts.length, 10);

  const otherUser = await serveHandler(reqFor(nextTgId++, 'create_duel_invoice', { pack: 5 }, 'en'));
  assert.equal(otherUser.status, 200);
});

test('pb-api room_relay_sync passes ok:false room_full through with messages:[] and numeric lastId', async () => {
  rpcResults.pb_room_relay_sync = { data: { ok: false, error: 'room_full', lastId: 5, messages: [] }, error: null };
  const res = await serveHandler(reqFor(nextTgId++, 'room_relay_sync', { room: 'abcd1234' }));
  assert.equal(res.status, 200);
  const j = await res.json();
  assert.equal(j.ok, false);
  assert.equal(j.error, 'room_full');
  assert.deepEqual(j.messages, []);
  assert.equal(j.lastId, 5);

  rpcResults.pb_room_relay_sync = { data: { ok: false, error: 'room_full' }, error: null };
  const res2 = await serveHandler(reqFor(nextTgId++, 'room_relay_sync', { room: 'abcd1234' }));
  const j2 = await res2.json();
  assert.equal(j2.ok, false);
  assert.equal(j2.error, 'room_full');
  assert.deepEqual(j2.messages, []);
  assert.equal(typeof j2.lastId, 'number');
  delete rpcResults.pb_room_relay_sync;
});

test('pb-api forwards ok:false RPC jsonb results and known SQL error codes to clients', async () => {
  rpcResults.pb_duel_match_create = { data: { ok: false, error: 'session_already_used' }, error: null };
  const createRes = await serveHandler(reqFor(nextTgId++, 'create_duel_match', { ex: 'push', sessionId: crypto.randomUUID() }));
  assert.equal(createRes.status, 200);
  assert.deepEqual(await createRes.json(), { ok: false, error: 'session_already_used' });

  rpcResults.pb_duel_match_join = { data: { ok: false, error: 'match_already_started' }, error: null };
  const joinRes = await serveHandler(reqFor(nextTgId++, 'join_duel_match', { matchId: crypto.randomUUID() }));
  assert.deepEqual(await joinRes.json(), { ok: false, error: 'match_already_started' });

  rpcResults.pb_create_challenge = { data: null, error: { message: 'duplicate key workout_already_challenged' } };
  const chRes = await serveHandler(reqFor(nextTgId++, 'create_challenge', { workoutId: crypto.randomUUID() }));
  assert.deepEqual(await chRes.json(), { ok: false, error: 'workout_already_challenged' });
  rpcResults.pb_create_challenge = { data: { ok: false, error: 'workout_already_challenged' }, error: null };
  const chRes2 = await serveHandler(reqFor(nextTgId++, 'create_challenge', { workoutId: crypto.randomUUID() }));
  assert.deepEqual(await chRes2.json(), { ok: false, error: 'workout_already_challenged' });

  rpcResults.pb_refund_duel_ticket = { data: { ok: false, error: 'match_already_started' }, error: null };
  const tgRefund = nextTgId++;
  for (let i = 0; i < 20; i++) {
    const r = await serveHandler(reqFor(tgRefund, 'settle_duel_ticket', { sessionId: crypto.randomUUID() }));
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { ok: false, error: 'match_already_started' });
  }
  const refundLimited = await serveHandler(reqFor(tgRefund, 'settle_duel_ticket', { sessionId: crypto.randomUUID() }));
  assert.equal(refundLimited.status, 429);
  assert.equal((await refundLimited.json()).error, 'rate_limited');

  delete rpcResults.pb_duel_match_create;
  delete rpcResults.pb_duel_match_join;
  delete rpcResults.pb_create_challenge;
  delete rpcResults.pb_refund_duel_ticket;
});

test('pb-api get_league refreshPoints honors 20s minimum interval and invalid workouts cap anticheat inserts', async () => {
  const tgLeague = nextTgId++;
  const beforeCount = rpcCalls.filter((c) => c.fn === 'pb_refresh_league_points').length;
  for (let i = 0; i < 3; i++) {
    const r = await serveHandler(reqFor(tgLeague, 'get_league', { refreshPoints: true }));
    assert.equal(r.status, 200);
    assert.equal((await r.json()).ok, true);
  }
  const afterCount = rpcCalls.filter((c) => c.fn === 'pb_refresh_league_points').length;
  assert.equal(afterCount - beforeCount, 1);

  const tgInvalid = nextTgId++;
  anticheatInserts.length = 0;
  for (let i = 0; i < 8; i++) {
    const r = await serveHandler(reqFor(tgInvalid, 'record_workout', { exercise: 'push', reps: -1 }));
    assert.equal(r.status, 400);
    assert.equal((await r.json()).ok, false);
  }
  assert.equal(anticheatInserts.length, 5);
});

test('webhook callTelegram rejects signal-ignoring hanging fetches within timeoutMs', async () => {
  const start = Date.now();
  const ok = await callTelegram(() => new Promise(() => {}), 'tok', 'answerPreCheckoutQuery', {}, 40);
  const elapsed = Date.now() - start;
  assert.equal(ok, false);
  assert.ok(elapsed < 1500, `timeout took ${elapsed}ms`);

  const sig = timeoutSignal(15);
  assert.equal(sig.aborted, false);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(sig.aborted, true);
});

test('webhook callTelegram catch logs only method and error name, never token-bearing URLs', async () => {
  const prevErr = console.error;
  const logged = [];
  console.error = (...args) => { logged.push(args.map((a) => String(a)).join(' ')); };
  try {
    const ok = await callTelegram(
      async () => { throw new TypeError('network fail https://api.telegram.org/botSECRETTOKEN123/sendMessage'); },
      'SECRETTOKEN123',
      'sendMessage',
      { chat_id: 1, text: 'hi' },
      100,
    );
    assert.equal(ok, false);
  } finally {
    console.error = prevErr;
  }
  assert.ok(logged.length > 0);
  for (const line of logged) {
    assert.ok(!line.includes('SECRETTOKEN123'), `token leaked in log: ${line}`);
  }
});

test('webhook handleWebhook pre_checkout returns 500 when Telegram answer fails (safe retry)', async () => {
  const prevErr = console.error;
  console.error = () => {};
  try {
    const res = await handleWebhook(new Request('https://example.test/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-telegram-bot-api-secret-token': 'whsec' },
      body: JSON.stringify({
        update_id: 555001,
        pre_checkout_query: { id: 'pcq1', from: { id: 5, language_code: 'es' }, invoice_payload: 'duel_abc', currency: 'XTR', total_amount: 50 },
      }),
    }), {
      getSecret: async (k) => (k === 'webhook_secret' ? 'whsec' : BOT_TOKEN),
      rpc: async (fn) => {
        if (fn === 'pb_claim_bot_update') return { data: { outcome: 'process', token: 'tok' }, error: null };
        return { data: true, error: null };
      },
      appUrl: 'https://example.test/',
      fetchFn: async (_url, init) => {
        assert.ok(init.signal instanceof AbortSignal);
        throw new TypeError('network down https://api.telegram.org/bot' + BOT_TOKEN + '/answerPreCheckoutQuery');
      },
    });
    assert.equal(res.status, 500);
  } finally {
    console.error = prevErr;
  }
});

test('pushMessages habit/streakRisk templates include units and canonical mascot names', () => {
  for (const lang of LANGS) {
    const hs = habitMessages(lang, 5);
    assert.equal(hs.length, 3);
    for (const h of hs) {
      assert.doesNotMatch(h, /\{\w+\}/);
    }
  }
  assert.ok(!habitMessages('en', 5)[1].includes('Your <b>5</b> streak'));
  assert.ok(habitMessages('en', 5)[1].includes('5</b>-day'));
  assert.ok(habitMessages('pt', 5)[1].includes('dias'));
  assert.ok(habitMessages('es', 5)[1].includes('días'));
  assert.ok(streakRiskMessage('pt', 5).includes('5 dias'));
  assert.ok(streakRiskMessage('es', 5).includes('5 días'));
  assert.ok(streakRiskMessage('en', 5).includes('5-day'));

  for (const lang of LANGS) {
    assert.equal(pushCopy(lang).mascot, CANONICAL_MASCOT[lang], `mascot mismatch for ${lang}`);
    const names = Object.values(pushCopy(lang)).filter((v) => typeof v === 'string').join(' ');
    if (lang !== 'en') assert.ok(!names.includes('Pickle'), `English mascot Pickle left in ${lang}`);
  }
});

test('Arabic challenge templates render clean score phrasing without singular noun after numerals', () => {
  for (const n of [2, 5, 12]) {
    for (const ex of ['push', 'squat', 'situp']) {
      for (const fn of [challengeWin, challengeAttempt]) {
        const { text } = fn('ar', { oppReps: n, creatorReps: 12, exercise: ex, opponentName: 'Player' });
        assert.ok(!text.includes('{'), `unfilled placeholder in ${text}`);
        assert.ok(text.includes(String(n)), `missing number in ${text}`);
        assert.ok(!new RegExp(`${n}\\\\s+تمرين`).test(text), `singular exercise noun after numeral: ${text}`);
        assert.ok(!new RegExp(`${n}\\\\s+قرفصاء`).test(text), `squat noun after numeral: ${text}`);
        if (fn === challengeWin) assert.ok(text.includes(AR_NAME));
      }
    }
  }
});

test('webhook T dictionaries have identical keys/placeholders and canonical mascot names', () => {
  const keysOf = (obj) => Object.keys(obj).sort();
  const placeholders = (s) => [...String(s).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
  const baseKeys = keysOf(T.en);
  const OLD_JA = 'ピクルス';
  const OLD_KO = '피클';
  const OLD_AR1 = 'المخلل';
  const OLD_AR2 = 'بيكل';

  for (const lang of LANGS) {
    assert.deepEqual(keysOf(T[lang]), baseKeys, `key mismatch in T.${lang}`);
    for (const k of baseKeys) {
      assert.equal(placeholders(T[lang][k]), placeholders(T.en[k]), `placeholder mismatch ${lang}.${k}`);
    }
    assert.ok(T[lang].welcome.includes(CANONICAL_MASCOT[lang]), `welcome missing mascot for ${lang}`);
    assert.equal(pushCopy(lang).mascot, CANONICAL_MASCOT[lang]);
    const allT = Object.values(T[lang]).join('\n');
    if (lang !== 'en') assert.ok(!allT.includes('Pickle'), `Pickle left in T.${lang}`);
    if (lang !== 'es' && lang !== 'ru') assert.ok(!allT.includes('Pepinillo'), `Pepinillo left in T.${lang}`);
    if (lang === 'ja') assert.ok(!allT.includes(OLD_JA));
    if (lang === 'ko') assert.ok(!allT.includes(OLD_KO));
    if (lang === 'ar') {
      assert.ok(!allT.includes(OLD_AR1));
      assert.ok(!allT.includes(OLD_AR2));
    }
  }
});

test('pb-api challenge draw push uses ch_draw_ kind and draw copy after attempt push already sent', async (t) => {
  const pushLogRows = [];
  const origFrom = globalThis.__PB_NOTIFY_MOCK_DB.from;
  globalThis.__PB_NOTIFY_MOCK_DB.from = (table) => {
    if (table === 'push_log') {
      let kindFilter = null;
      const c = {
        select() { return c; },
        eq(col, val) { if (col === 'kind') kindFilter = val; return c; },
        async limit() { return { data: pushLogRows.filter((r) => r.kind === kindFilter).map(() => ({ id: 1 })), error: null }; },
        async insert(row) { pushLogRows.push(row); return { data: null, error: null }; },
      };
      return c;
    }
    if (table === 'profiles') {
      return {
        select() {
          return {
            eq() {
              return { async maybeSingle() { return { data: { telegram_id: 424242, push_enabled: true, bot_started: true, locale: 'en' }, error: null }; } };
            },
          };
        },
      };
    }
    return origFrom(table);
  };
  t.after(() => { globalThis.__PB_NOTIFY_MOCK_DB.from = origFrom; });

  let currentEv = { type: 'attempt', oppReps: 20, creatorReps: 30 };
  rpcResults.pb_record_workout = () => ({
    data: {
      ok: true,
      duplicate: false,
      challengeEvent: { ...currentEv, creatorId: 'creator-uid-1', code: 'ch_abc1234567', exercise: 'push' },
    },
    error: null,
  });
  t.after(() => { delete rpcResults.pb_record_workout; });

  await withMockedInvoiceFetch(t);
  tgInvoiceCalls.length = 0;
  const tgId = nextTgId++;

  const r1 = await serveHandler(reqFor(tgId, 'record_workout', { exercise: 'push', reps: 20, durationSec: 25, bestSet: 20 }));
  assert.equal(r1.status, 200);
  assert.equal((await r1.json()).ok, true);
  assert.equal(tgInvoiceCalls.length, 1);
  assert.ok(tgInvoiceCalls[0].url.endsWith('/sendMessage'));
  assert.deepEqual(pushLogRows.map((r) => r.kind), ['ch_att_ch_abc1234567']);

  currentEv = { type: 'draw', oppReps: 30, creatorReps: 30 };
  const r2 = await serveHandler(reqFor(tgId, 'record_workout', { exercise: 'push', reps: 30, durationSec: 40, bestSet: 30 }));
  assert.equal(r2.status, 200);
  assert.equal((await r2.json()).ok, true);
  assert.equal(tgInvoiceCalls.length, 2, 'draw push must not be suppressed by earlier attempt push');
  const expectedDraw = challengeNotification('en', 'draw', { oppReps: 30, creatorReps: 30, exercise: 'push' }).text;
  assert.equal(tgInvoiceCalls[1].body.text, expectedDraw);
  assert.notEqual(tgInvoiceCalls[1].body.text, tgInvoiceCalls[0].body.text);
  assert.deepEqual(pushLogRows.map((r) => r.kind), ['ch_att_ch_abc1234567', 'ch_draw_ch_abc1234567']);

  const r3 = await serveHandler(reqFor(tgId, 'record_workout', { exercise: 'push', reps: 30, durationSec: 40, bestSet: 30 }));
  assert.equal(r3.status, 200);
  assert.equal(tgInvoiceCalls.length, 2, 'repeat draw push dedupes on ch_draw_ kind');
});
