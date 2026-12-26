import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import * as esbuild from 'esbuild';

import { HOME_GUIDE_COPY } from '../supabase/functions/_shared/homeGuideMessages.ts';

const BOT_TOKEN = '123456:guide-bot-token';
let serveHandler;

const profileUids = new Map();
const uidToTg = new Map();
const claimCalls = [];
const markCalls = [];
const tgCalls = [];
let claimResult = true;
let claimError = null;
let tgMode = 'ok';
let originalFetch;
const profilePatches = [];
let markQueue = [];

function makeChain(getResult, table = '') {
  const chain = {
    select() { return chain; },
    insert() { return chain; },
    update(patch) { if (table === 'profiles') profilePatches.push(patch); return chain; },
    delete() { return chain; },
    eq() { return chain; },
    neq() { return chain; },
    is() { return chain; },
    in() { return chain; },
    not() { return chain; },
    or() { return chain; },
    gte() { return chain; },
    lte() { return chain; },
    limit() { return chain; },
    order() { return chain; },
    maybeSingle() { return Promise.resolve({ data: null, error: null }); },
    single() { return Promise.resolve({ data: null, error: null }); },
    then(resolve, reject) { return Promise.resolve(getResult()).then(resolve, reject); },
  };
  return chain;
}

before(async () => {
  const supabaseStub = `
    export function createClient() { return globalThis.__PB_HOME_GUIDE_MOCK_DB; }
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

  globalThis.__PB_HOME_GUIDE_MOCK_DB = {
    rpc: async (fn, args) => {
      if (fn === 'pb_ensure_profile') {
        const key = String(args.p_tg_id);
        if (!profileUids.has(key)) {
          const id = crypto.randomUUID();
          profileUids.set(key, id);
          uidToTg.set(id, Number(args.p_tg_id));
        }
        return { data: profileUids.get(key), error: null };
      }
      if (fn === 'pb_claim_home_guide') {
        claimCalls.push(args);
        return { data: claimResult, error: claimError };
      }
      if (fn === 'pb_mark_home_guide_sent') {
        markCalls.push(args);
        return markQueue.length ? markQueue.shift() : { data: true, error: null };
      }
      if (fn === 'pb_profile_json') {
        return {
          data: {
            id: args.p_uid,
            telegramId: uidToTg.get(args.p_uid) ?? 700000001,
            timezone: 'Europe/Moscow',
            locale: 'ru',
            weekChestClaimed: null,
          },
          error: null,
        };
      }
      return { data: null, error: null };
    },
    from: (table) => {
      if (table === 'app_secrets') {
        return makeChain(() => ({
          data: [{ key: 'bot_token', value: BOT_TOKEN }, { key: 'dev_login_key', value: 'dev-guide-key' }],
          error: null,
          count: 2,
        }));
      }
      return makeChain(() => ({ data: [], error: null, count: 0 }), table);
    },
  };

  globalThis.Deno = {
    env: { get: () => undefined },
    serve: (fn) => { serveHandler = fn; },
  };

  originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = String(typeof input === 'string' ? input : input?.url || '');
    if (!url.startsWith('https://api.telegram.org/')) {
      throw new Error('unexpected non-Telegram fetch in home guide test');
    }
    tgCalls.push({ url, body: JSON.parse(String(init.body || '{}')) });
    if (tgMode === 'throw') throw new TypeError('network down');
    if (tgMode === 'blocked') {
      return new Response(
        JSON.stringify({ ok: false, error_code: 403, description: "Forbidden: bot can't initiate conversation with a user" }),
        { status: 403 },
      );
    }
    return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), { status: 200 });
  };

  const code = Buffer.from(out.outputFiles[0].contents).toString('base64');
  await import(`data:text/javascript;base64,${code}`);
});

after(() => {
  if (originalFetch) globalThis.fetch = originalFetch;
  delete globalThis.Deno;
  delete globalThis.__PB_HOME_GUIDE_MOCK_DB;
});

function initDataFor(tgId, lang = 'ru') {
  const params = new URLSearchParams();
  params.set('auth_date', String(Math.floor(Date.now() / 1000)));
  params.set('user', JSON.stringify({ id: tgId, first_name: 'GuideTester', language_code: lang }));
  const pairs = [...params.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const dcs = pairs.map(([k, v]) => `${k}=${v}`).join('\n');
  const secretKey = crypto.createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
  const hash = crypto.createHmac('sha256', secretKey).update(dcs).digest('hex');
  params.set('hash', hash);
  return params.toString();
}

let nextTgId = 820000000;
function uidFor(tgId) {
  return profileUids.get(String(tgId));
}

async function callBootstrap({ lang = 'ru', platform = 'ios', claim = true, claimErr = null, mode = 'ok' } = {}) {
  claimResult = claim;
  claimError = claimErr;
  tgMode = mode;
  tgCalls.length = 0;
  claimCalls.length = 0;
  markCalls.length = 0;
  profilePatches.length = 0;

  const tgId = ++nextTgId;
  const body = { action: 'bootstrap', initData: initDataFor(tgId, lang), lang, platform };
  const res = await serveHandler(new Request('http://localhost/pb-api', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }));
  const json = await res.json();
  return { status: res.status, json, tgId, uid: uidFor(tgId) };
}

test('a) first bootstrap claims guide and sends localized HTML message once, then marks sent', async () => {
  const r = await callBootstrap({ lang: 'ru', platform: 'ios' });
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);

  assert.equal(claimCalls.length, 1);
  assert.deepEqual(claimCalls[0], { p_user: r.uid });

  assert.equal(tgCalls.length, 1);
  const tg = tgCalls[0];
  assert.equal(tg.url, `https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`);
  assert.equal(tg.body.chat_id, r.tgId);
  assert.equal(tg.body.parse_mode, 'HTML');
  assert.equal(tg.body.disable_web_page_preview, true);
  assert.ok(!tg.body.text.includes(BOT_TOKEN));

  const kb = tg.body.reply_markup.inline_keyboard;
  assert.equal(kb.length, 1);
  assert.ok(kb[0][0].text.length > 0);
  assert.ok(String(kb[0][0].web_app.url).startsWith('https://'));

  const iosHeading = HOME_GUIDE_COPY.ru.ios.split('\n')[0];
  const androidHeading = HOME_GUIDE_COPY.ru.android.split('\n')[0];
  assert.ok(tg.body.text.indexOf(iosHeading) !== -1);
  assert.ok(tg.body.text.indexOf(iosHeading) < tg.body.text.indexOf(androidHeading));

  assert.equal(markCalls.length, 1);
  assert.deepEqual(markCalls[0], { p_user: r.uid });
});

test('b) claimResult false sends nothing and never marks sent, bootstrap still ok', async () => {
  const r = await callBootstrap({ claim: false });
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);
  assert.equal(claimCalls.length, 1);
  assert.equal(tgCalls.length, 0);
  assert.equal(markCalls.length, 0);
});

test('b2) non-boolean claim data does not send', async () => {
  const r = await callBootstrap({ claim: 'true' });
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);
  assert.equal(claimCalls.length, 1);
  assert.equal(tgCalls.length, 0);
  assert.equal(markCalls.length, 0);
});

test('c) blocked Telegram user (403) is not marked sent, resets bot_started and bootstrap still succeeds', async () => {
  const r = await callBootstrap({ mode: 'blocked', platform: 'android' });
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);
  assert.equal(tgCalls.length, 1);
  assert.equal(markCalls.length, 0);
  assert.ok(profilePatches.some((p) => p.bot_started === false));
  assert.ok(!profilePatches.some((p) => 'home_guide_sent_at' in p));
});

test('g) mark RPC transient failure retries and avoids duplicate re-sends', async () => {
  markQueue = [{ data: false, error: { message: 'transient mark failure' } }, { data: true, error: null }];
  const r = await callBootstrap({ claim: true });
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);
  assert.equal(markCalls.length, 2);
  assert.ok(!profilePatches.some((p) => 'home_guide_sent_at' in p), 'fallback direct update not needed when retry RPC succeeds');
});

test('h) persistent mark RPC failure falls back to direct service-role update on profiles', async () => {
  markQueue = [{ data: false, error: { message: 'rpc down' } }, { data: false, error: { message: 'rpc down' } }];
  const r = await callBootstrap({ claim: true });
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);
  assert.equal(markCalls.length, 2);
  const sentPatches = profilePatches.filter((p) => 'home_guide_sent_at' in p);
  assert.equal(sentPatches.length, 1);
  assert.ok(typeof sentPatches[0].home_guide_sent_at === 'string');
});

test('d) claim RPC error sends nothing and never fails bootstrap', async () => {
  const r = await callBootstrap({ claim: false, claimErr: { message: 'db down' } });
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);
  assert.equal(claimCalls.length, 1);
  assert.equal(tgCalls.length, 0);
  assert.equal(markCalls.length, 0);
});

test('e) ja and ar locales produce Japanese and Arabic guide texts', async () => {
  const ja = await callBootstrap({ lang: 'ja', platform: 'android' });
  assert.equal(ja.status, 200);
  assert.equal(ja.json.ok, true);
  assert.equal(tgCalls.length, 1);
  assert.ok(tgCalls[0].body.text.includes(HOME_GUIDE_COPY.ja.title));

  const ar = await callBootstrap({ lang: 'ar', platform: 'ios' });
  assert.equal(ar.status, 200);
  assert.equal(ar.json.ok, true);
  assert.equal(tgCalls.length, 1);
  assert.ok(tgCalls[0].body.text.includes(HOME_GUIDE_COPY.ar.title));
});

test('f) Telegram network throw is caught, bootstrap stays 200 ok and mark sent is skipped', async () => {
  const r = await callBootstrap({ mode: 'throw', platform: 'android' });
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);
  assert.equal(tgCalls.length, 1);
  assert.equal(markCalls.length, 0);
});
