import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import * as esbuild from 'esbuild';

const UID = 'aaaaaaaa-1111-4111-8111-111111111111';
let serveHandler;
let bundleCode = '';
let importNonce = 0;
async function freshHandler() {
  serveHandler = undefined;
  const code = bundleCode + '#fresh' + (++importNonce);
  await import(`data:text/javascript;base64,${code}`);
  return serveHandler;
}
let rpcCalls = [];
let rpcResults = {};
let invoiceRow = null;
let invoiceQueries = [];
let insertedFlags = [];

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
    maybeSingle() { onCall?.('maybeSingle', []); return Promise.resolve(result); },
    then(resolve, reject) { return Promise.resolve(result).then(resolve, reject); },
  };
  return chain;
}

before(async () => {
  const supabaseStub = `
    export function createClient() { return globalThis.__PB_MOCK_DB; }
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
  globalThis.__PB_MOCK_DB = {
    rpc: async (fn, args) => {
      rpcCalls.push({ fn, args });
      if (fn === 'pb_ensure_profile') return { data: UID, error: null };
      const entry = rpcResults[fn];
      const r = typeof entry === 'function' ? entry(args) : entry;
      return r ?? { data: { ok: true }, error: null };
    },
    from: (table) => {
      if (table === 'app_secrets') {
        return makeChain({ data: [{ key: 'dev_login_key', value: 'test-dev-key' }, { key: 'bot_token', value: '' }], error: null });
      }
      if (table === 'duel_invoices') {
        const q = makeChain({ data: invoiceRow, error: null }, (op, args) => {
          if (op === 'eq' || op === 'maybeSingle') invoiceQueries.push([op, ...args]);
        });
        return q;
      }
      if (table === 'anticheat_events') {
        return {
          insert: async (row) => {
            insertedFlags.push(row);
            return { data: null, error: null };
          },
        };
      }
      return makeChain({ data: [], error: null });
    },
  };
  globalThis.Deno = {
    env: { get: () => 'test-value' },
    serve: (fn) => { serveHandler = fn; },
  };
  bundleCode = Buffer.from(out.outputFiles[0].contents).toString('base64');
  await import(`data:text/javascript;base64,${bundleCode}`);
});

function req(action, body = {}) {
  return new Request('https://example.test/functions/v1/pb-api', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-dev-key': 'test-dev-key' },
    body: JSON.stringify({ action, ...body }),
  });
}

test('record_workout returns HTTP 400 for invalid reps without calling RPC, passes clientId and server source on valid', async () => {
  for (const reps of [0, -2, 1.5, NaN, null, '10', 251]) {
    rpcCalls = [];
    const res = await serveHandler(req('record_workout', { exercise: 'push', reps, bestSet: 1, durationSec: 20 }));
    assert.equal(res.status, 400, `reps=${String(reps)}`);
    assert.equal((await res.json()).error, 'bad reps');
    assert.equal(rpcCalls.filter((c) => c.fn === 'pb_record_workout').length, 0);
  }

  rpcCalls = [];
  const clientId = 'bbbbbbbb-2222-4222-8222-222222222222';
  rpcResults.pb_record_workout = { data: { ok: true, duplicate: true, challengeEvent: null }, error: null };
  const ok = await serveHandler(req('record_workout', {
    exercise: 'push', reps: 10, bestSet: 10, durationSec: 10, clientId, source: 'spoofed',
  }));
  assert.equal(ok.status, 200);
  const call = rpcCalls.find((c) => c.fn === 'pb_record_workout');
  assert.ok(call);
  assert.equal(call.args.p_client_id, clientId);
  assert.equal(call.args.p_source, 'camera');
  assert.equal(call.args.p_reps, 10);
});

test('duel endpoints reject legacy unbound report_duel and non-bot start_duel, route matchId to match RPC', async () => {
  rpcCalls = [];
  const r1 = await serveHandler(req('report_duel', { room: 'goypadal-q-push-0', myScore: 50, oppScore: 1 }));
  assert.equal(r1.status, 400);
  assert.equal((await r1.json()).error, 'bad match');

  const r2 = await serveHandler(req('start_duel', { sessionId: 'bbbbbbbb-2222-4222-8222-222222222222', ex: 'push', isBot: false }));
  assert.equal(r2.status, 400);
  assert.equal(rpcCalls.filter((c) => c.fn === 'pb_duel_start').length, 0);

  const r3 = await serveHandler(req('finish_bot_duel', { sessionId: 'bbbbbbbb-2222-4222-8222-222222222222', ex: 'pullup', myScore: 10, durationSec: 60 }));
  assert.equal(r3.status, 400);

  const mid = 'cccccccc-3333-4333-8333-333333333333';
  rpcResults.pb_report_match_duel = { data: { ok: true, applied: false, waiting: true }, error: null };
  const r4 = await serveHandler(req('report_duel', {
    matchId: mid, myScore: 12, oppScore: 10, durationSec: 60, oppPid: 'dddddddd-4444-4444-8444-444444444444',
  }));
  assert.equal(r4.status, 200);
  const call = rpcCalls.find((c) => c.fn === 'pb_report_match_duel');
  assert.ok(call);
  assert.equal(call.args.p_match_id, mid);
  assert.equal(call.args.p_user, UID);
  assert.equal(rpcCalls.some((c) => c.fn === 'pb_report_duel'), false);
});

test('get_duel_invoice_status filters by authenticated user and reports invoice paid state', async () => {
  invoiceRow = null;
  invoiceQueries = [];
  const payload = 'duel_0123456789abcdef0123456789abcdef';
  const missing = await serveHandler(req('get_duel_invoice_status', { payload }));
  assert.equal(missing.status, 404);
  assert.ok(invoiceQueries.some((q) => q[0] === 'eq' && q[1] === 'user_id' && q[2] === UID));

  invoiceRow = { payload, tickets: 5, paid_at: '2026-12-24T12:00:00Z' };
  const found = await serveHandler(req('get_duel_invoice_status', { payload }));
  assert.equal(found.status, 200);
  const body = await found.json();
  assert.equal(body.ok, true);
  assert.equal(body.paid, true);
  assert.equal(body.tickets, 5);

  const bad = await serveHandler(req('get_duel_invoice_status', { payload: 'other' }));
  assert.equal(bad.status, 400);
});

test('record_workout logs invalid requests to anticheat_events (throttled at 5/min per uid) and always returns 400 without RPC', async () => {
  const handler = await freshHandler();
  insertedFlags = [];
  rpcCalls = [];
  for (let i = 0; i < 7; i++) {
    const res = await handler(req('record_workout', { exercise: 'push', reps: -5, bestSet: 1, durationSec: 20 }));
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error, 'bad reps');
  }
  assert.equal(rpcCalls.filter((c) => c.fn === 'pb_record_workout').length, 0);
  assert.equal(insertedFlags.length, 5);
  assert.equal(insertedFlags[0].user_id, UID);
  assert.equal(insertedFlags[0].kind, 'invalid_workout_request');
  assert.equal(insertedFlags[0].reps, -5);
  assert.equal(insertedFlags[0].meta.reason, 'bad reps');
});

test('record_workout returns 429 on rate_limited RPC result and 400 on bad* RPC error', async () => {
  insertedFlags = [];
  rpcResults.pb_record_workout = { data: { ok: false, error: 'rate_limited', retryAfterSec: 60 }, error: null };
  const limited = await serveHandler(req('record_workout', { exercise: 'push', reps: 10, bestSet: 10, durationSec: 15 }));
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('access-control-allow-origin'), '*');
  const limitedBody = await limited.json();
  assert.equal(limitedBody.error, 'rate_limited');
  assert.equal(limitedBody.retryAfterSec, 60);

  rpcResults.pb_record_workout = { data: null, error: { message: 'new row violates check: bad duration' } };
  const badDur = await serveHandler(req('record_workout', { exercise: 'push', reps: 10, bestSet: 10, durationSec: 15 }));
  assert.equal(badDur.status, 400);
  assert.equal((await badDur.json()).error, 'bad duration');
  assert.ok(insertedFlags.some((r) => r.kind === 'workout_rpc_error'));

  rpcResults.pb_record_workout = { data: null, error: { message: 'connection reset' } };
  const serverErr = await serveHandler(req('record_workout', { exercise: 'push', reps: 10, bestSet: 10, durationSec: 15 }));
  assert.equal(serverErr.status, 200);
  assert.deepEqual(await serverErr.json(), { ok: false, error: 'server_error' });
  delete rpcResults.pb_record_workout;
});

test('record_workout derives duel and challenge source from context', async () => {
  rpcResults.pb_record_workout = { data: { ok: true, duplicate: false }, error: null };
  for (const [context, expected] of [['duel', 'duel'], ['ranked', 'duel'], ['challenge', 'challenge'], ['free', 'camera']]) {
    rpcCalls = [];
    const res = await serveHandler(req('record_workout', { exercise: 'push', reps: 10, bestSet: 10, durationSec: 15, context }));
    assert.equal(res.status, 200);
    const call = rpcCalls.find((c) => c.fn === 'pb_record_workout');
    assert.equal(call.args.p_source, expected, `context=${context}`);
  }
  delete rpcResults.pb_record_workout;
});
