import test from 'node:test';
import assert from 'node:assert/strict';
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
    rpc: async () => ({ data: true }),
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
