import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decideBalancePoll, decideInvoicePoll } from '../src/lib/purchasePolling.ts';
import { handleWebhook, T } from '../supabase/functions/pb-bot/webhook.ts';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WEBHOOK_SECRET = 'test-webhook-secret';
const BOT_TOKEN = '123456:test-bot-token';

function makeReq(body, { method = 'POST', secretHeader = WEBHOOK_SECRET } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (secretHeader !== null) headers['x-telegram-bot-api-secret-token'] = secretHeader;
  return new Request('https://example.supabase.co/functions/v1/pb-bot', {
    method,
    headers,
    body: method === 'POST' ? JSON.stringify(body) : undefined,
  });
}

function paymentUpdate(overrides = {}) {
  return {
    update_id: 1,
    message: {
      message_id: 10,
      chat: { id: 555, type: 'private' },
      from: { id: 777, language_code: 'ru' },
      successful_payment: {
        currency: 'XTR',
        total_amount: 50,
        invoice_payload: 'duel_5_abc',
        telegram_payment_charge_id: 'charge-123',
      },
    },
    ...overrides,
  };
}

function preCheckoutUpdate() {
  return {
    update_id: 2,
    pre_checkout_query: {
      id: 'pcq-1',
      from: { id: 777, language_code: 'ru' },
      currency: 'XTR',
      total_amount: 50,
      invoice_payload: 'duel_5_abc',
    },
  };
}

function createHarness(opts = {}) {
  const { rpcImpl, fetchImpl } = opts;
  const secret = 'secret' in opts ? opts.secret : WEBHOOK_SECRET;
  const tgCalls = [];
  const rpcCalls = [];
  const deps = {
    appUrl: 'https://example.com/app/',
    getSecret: async (key) => {
      if (key === 'webhook_secret') return secret;
      if (key === 'bot_token') return BOT_TOKEN;
      return '';
    },
    rpc: async (fn, params) => {
      rpcCalls.push({ fn, params });
      if (rpcImpl) return rpcImpl(fn, params);
      return { data: { ok: true } };
    },
    fetchFn: async (url, init) => {
      const body = JSON.parse(init.body);
      tgCalls.push({ url, body });
      if (fetchImpl) return fetchImpl(url, body);
      return { ok: true, status: 200, json: async () => ({ ok: true, result: {} }) };
    },
  };
  return { deps, tgCalls, rpcCalls };
}

test('decideBalancePoll: success ONLY when balance > startBalance', () => {
  assert.deepEqual(decideBalancePoll({ balance: 6, startBalance: 5, attempt: 1 }), { action: 'success', balance: 6 });
  for (const attempt of [1, 2, 3, 7, 8]) {
    assert.deepEqual(decideBalancePoll({ balance: 5, startBalance: 5, attempt, maxAttempts: 8 }), {
      action: attempt >= 8 ? 'pending' : 'continue',
    });
    assert.deepEqual(decideBalancePoll({ balance: 3, startBalance: 5, attempt, maxAttempts: 8 }), {
      action: attempt >= 8 ? 'pending' : 'continue',
    });
    assert.deepEqual(decideBalancePoll({ balance: null, startBalance: 5, attempt, maxAttempts: 8 }), {
      action: attempt >= 8 ? 'pending' : 'continue',
    });
  }
  assert.deepEqual(decideBalancePoll({ balance: null, startBalance: 5, attempt: 99, maxAttempts: 8 }), { action: 'pending' });
});

test('decideInvoicePoll requires THIS invoice paid AND balance increase (no daily top-up false success)', () => {
  assert.deepEqual(decideInvoicePoll({ invoicePaid: false, balance: 8, startBalance: 3, attempt: 1 }), { action: 'continue' });
  assert.deepEqual(decideInvoicePoll({ invoicePaid: false, balance: 8, startBalance: 3, attempt: 8, maxAttempts: 8 }), { action: 'pending' });
  assert.deepEqual(decideInvoicePoll({ invoicePaid: true, balance: 3, startBalance: 3, attempt: 1 }), { action: 'continue' });
  assert.deepEqual(decideInvoicePoll({ invoicePaid: true, balance: 8, startBalance: 3, attempt: 3 }), { action: 'success', balance: 8 });
});

test('webhook: missing webhook_secret -> 503 before processing body', async () => {
  for (const secret of ['', null, undefined]) {
    const { deps, tgCalls, rpcCalls } = createHarness({ secret });
    const res = await handleWebhook(makeReq(paymentUpdate()), deps);
    assert.equal(res.status, 503);
    assert.equal(rpcCalls.length, 0);
    assert.equal(tgCalls.length, 0);
  }
});

test('webhook: wrong or missing secret header -> 403', async () => {
  for (const secretHeader of ['wrong-secret', null]) {
    const { deps, rpcCalls, tgCalls } = createHarness();
    const res = await handleWebhook(makeReq(paymentUpdate(), { secretHeader }), deps);
    assert.equal(res.status, 403);
    assert.equal(rpcCalls.length, 0);
    assert.equal(tgCalls.length, 0);
  }
});

test('webhook: non-POST -> 405 safely', async () => {
  const { deps, rpcCalls } = createHarness();
  const res = await handleWebhook(makeReq(null, { method: 'GET' }), deps);
  assert.ok(res.status === 200 || res.status === 405);
  assert.equal(rpcCalls.length, 0);
});

test('webhook: credit RPC transport error -> 500 and no message sent', async () => {
  const { deps, tgCalls } = createHarness({
    rpcImpl: async () => ({ data: null, error: { message: 'connection reset' } }),
  });
  const res = await handleWebhook(makeReq(paymentUpdate()), deps);
  assert.equal(res.status, 500);
  assert.equal(tgCalls.length, 0);
});

test('webhook: credit RPC ok:false -> 500 and no message sent', async () => {
  const { deps, tgCalls } = createHarness({
    rpcImpl: async () => ({ data: { ok: false, error: 'bad_charge' } }),
  });
  const res = await handleWebhook(makeReq(paymentUpdate()), deps);
  assert.equal(res.status, 500);
  assert.equal(tgCalls.length, 0);
});

test('webhook: credit ok -> 200, sends confirmation only after credit', async () => {
  const order = [];
  const { deps, tgCalls } = createHarness({
    rpcImpl: async (fn) => {
      order.push('rpc:' + fn);
      return { data: { ok: true, already: false, tickets: 5, duelTickets: 10 } };
    },
    fetchImpl: async (url) => {
      order.push('fetch:' + url);
      return { ok: true, status: 200, json: async () => ({ ok: true, result: {} }) };
    },
  });
  const res = await handleWebhook(makeReq(paymentUpdate()), deps);
  assert.equal(res.status, 200);
  assert.equal(tgCalls.length, 1);
  assert.ok(tgCalls[0].url.endsWith(`/bot${BOT_TOKEN}/sendMessage`));
  assert.match(tgCalls[0].body.text, /\+5/);
  assert.match(tgCalls[0].body.text, /10/);
  assert.deepEqual(order, ['rpc:pb_credit_duel_payment', `fetch:https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`]);
});

test('webhook: Telegram sendMessage failure -> 500, retry with already:true credits once and resends', async () => {
  let balance = 0;
  let credits = 0;
  let failNextTg = true;
  const seenCharges = new Set();
  const { deps, tgCalls } = createHarness({
    rpcImpl: async (fn, params) => {
      if (fn !== 'pb_credit_duel_payment') return { data: true };
      if (seenCharges.has(params.p_charge_id)) {
        return { data: { ok: true, already: true, duelTickets: balance } };
      }
      seenCharges.add(params.p_charge_id);
      balance += 5;
      credits += 1;
      return { data: { ok: true, already: false, tickets: 5, duelTickets: balance } };
    },
    fetchImpl: async () => {
      if (failNextTg) return { ok: false, status: 502, json: async () => ({ ok: false }) };
      return { ok: true, status: 200, json: async () => ({ ok: true, result: {} }) };
    },
  });

  const r1 = await handleWebhook(makeReq(paymentUpdate()), deps);
  assert.equal(r1.status, 500);
  assert.equal(balance, 5);
  assert.equal(credits, 1);

  failNextTg = false;
  const r2 = await handleWebhook(makeReq(paymentUpdate()), deps);
  assert.equal(r2.status, 200);
  assert.equal(balance, 5);
  assert.equal(credits, 1);
  assert.equal(tgCalls.length, 2);
  assert.equal(tgCalls[1].body.text, T.ru.payAlready);

  const r3 = await handleWebhook(makeReq(paymentUpdate()), deps);
  assert.equal(r3.status, 200);
  assert.equal(credits, 1);
  assert.equal(balance, 5);
});

test('webhook: Telegram HTTP 200 with body.ok false -> 500', async () => {
  const { deps } = createHarness({
    rpcImpl: async () => ({ data: { ok: true, tickets: 5, duelTickets: 5 } }),
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ ok: false, description: 'blocked' }) }),
  });
  const res = await handleWebhook(makeReq(paymentUpdate()), deps);
  assert.equal(res.status, 500);
});

test('webhook: Telegram fetch network throw -> 500', async () => {
  const { deps } = createHarness({
    rpcImpl: async () => ({ data: { ok: true, tickets: 5, duelTickets: 5 } }),
    fetchImpl: async () => { throw new Error('network down'); },
  });
  const res = await handleWebhook(makeReq(paymentUpdate()), deps);
  assert.equal(res.status, 500);
});

test('webhook: outer throw (e.g. invalid JSON body or RPC throw) -> 500, never ok', async () => {
  const { deps } = createHarness();
  const badJson = new Request('https://example.com', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-telegram-bot-api-secret-token': WEBHOOK_SECRET },
    body: '{not-json',
  });
  assert.equal((await handleWebhook(badJson, deps)).status, 500);

  const throwingRpc = createHarness({ rpcImpl: async () => { throw new Error('rpc exploded'); } });
  const res = await handleWebhook(makeReq(paymentUpdate()), throwingRpc.deps);
  assert.equal(res.status, 500);
});

test('webhook: pre-checkout transient RPC error -> 500 and does NOT answer ok:false', async () => {
  for (const mode of ['error', 'throw']) {
    const { deps, tgCalls } = createHarness({
      rpcImpl: async () => {
        if (mode === 'throw') throw new Error('timeout');
        return { data: null, error: { message: 'timeout' } };
      },
    });
    const res = await handleWebhook(makeReq(preCheckoutUpdate()), deps);
    assert.equal(res.status, 500);
    assert.equal(tgCalls.length, 0);
  }
});

test('webhook: pre-checkout valid/invalid answers Telegram and checks Telegram response', async () => {
  const okRun = createHarness({ rpcImpl: async () => ({ data: true }) });
  const r1 = await handleWebhook(makeReq(preCheckoutUpdate()), okRun.deps);
  assert.equal(r1.status, 200);
  assert.equal(okRun.tgCalls.length, 1);
  assert.equal(okRun.tgCalls[0].body.ok, true);

  const invalidRun = createHarness({ rpcImpl: async () => ({ data: false }) });
  const r2 = await handleWebhook(makeReq(preCheckoutUpdate()), invalidRun.deps);
  assert.equal(r2.status, 200);
  assert.equal(invalidRun.tgCalls[0].body.ok, false);
  assert.ok(invalidRun.tgCalls[0].body.error_message);

  const tgFailRun = createHarness({
    rpcImpl: async () => ({ data: true }),
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ ok: false }) }),
  });
  assert.equal((await handleWebhook(makeReq(preCheckoutUpdate()), tgFailRun.deps)).status, 500);
});

test('webhook: non-payment text update returns 200 when handled', async () => {
  const { deps } = createHarness();
  const res = await handleWebhook(makeReq({
    update_id: 3,
    message: { message_id: 11, chat: { id: 555, type: 'private' }, from: { id: 777, language_code: 'en' }, text: 'hello' },
  }), deps);
  assert.equal(res.status, 200);
});

test('bot strings are plain literals without b64 and preserve Russian copy', () => {
  const webhookSrc = fs.readFileSync(path.join(rootDir, 'supabase/functions/pb-bot/webhook.ts'), 'utf8');
  assert.ok(!/\bb64\s*\(/.test(webhookSrc));
  assert.equal(T.ru.payAlready, 'Оплата уже учтена — попытки на твоём счету!');
  assert.ok(T.ru.paySuccess.includes('Оплата прошла!'));
});
