import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  RELAY_BACKGROUND_RESET_MS,
  RoomRelayTransport,
  isRelayRejoinSync,
  nextRoomFullRetryDelayMs,
  shouldResetRelayAfterBackground,
} from '../src/lib/roomRelay.ts';
import {
  isAllowedRelayControlMessage,
  shouldRetrySettleTimeout,
} from '../src/lib/matchExit.ts';

test('dropTicks removes only n ticks from outbox and keeps control messages', () => {
  const t = new RoomRelayTransport('droptag12');
  const types = ['start', 'n', 'hi', 'n', 'final', 'n', 'surrender', 'ready', 'bound', 'join_failed', 'n'];
  for (const ty of types) t.enqueueRelay(t.tagWithRid({ t: ty, mid: 'm1', n: 3 }));
  assert.equal(t.pendingCount(), types.length);

  t.dropTicks();
  const kept = t.drainOutbox(50);
  assert.equal(kept.length, 7);
  assert.equal(kept.some((m) => m.t === 'n'), false);
  assert.deepEqual(kept.map((m) => m.t), ['start', 'hi', 'final', 'surrender', 'ready', 'bound', 'join_failed']);
  assert.ok(kept.every((m) => typeof m._rid === 'string'), 'control messages keep their _rid');

  t.dropTicks();
  assert.equal(t.pendingCount(), 0);
});

test('reset clears outbox and dedup cache so old start is gone and same _rid is accepted in new session', () => {
  const t = new RoomRelayTransport('resetsess');
  t.enqueueRelay(t.tagWithRid({ t: 'start', mid: 'old-mid' }));
  t.enqueueRelay(t.tagWithRid({ t: 'n', n: 4 }));
  const incoming = t.tagWithRid({ t: 'hi', n: 1 });
  assert.notEqual(t.acceptIncoming(incoming), null);
  assert.equal(t.acceptIncoming(incoming), null);
  assert.ok(t.seen.size > 0 && t.seenOrder.length > 0);

  t.reset();
  assert.equal(t.pendingCount(), 0);
  assert.deepEqual(t.drainOutbox(20), []);
  assert.equal(t.seen.size, 0);
  assert.equal(t.seenOrder.length, 0);

  assert.deepEqual(t.acceptIncoming(incoming), { t: 'hi', n: 1 }, 'previous session _rid accepted again after reset');
  const nextOut = t.tagWithRid({ t: 'start', mid: 'new-mid' });
  assert.ok(!t.outbox.some((m) => m.mid === 'old-mid'), 'old start never re-enqueued');
  assert.match(nextOut._rid, /^resetsess:\d+$/);
  assert.notEqual(nextOut._rid, incoming._rid, 'seq keeps advancing so peer seen cache does not reject fresh messages');
});

test('room_full reset drops stale start/control from rejected attempt while dropTicks removes only n ticks', () => {
  const t = new RoomRelayTransport('roomfulltag');
  t.enqueueRelay(t.tagWithRid({ t: 'start', mid: 'stale-mid' }));
  t.enqueueRelay(t.tagWithRid({ t: 'final', mid: 'stale-mid' }));
  t.enqueueRelay(t.tagWithRid({ t: 'n', n: 5 }));
  t.reset();
  assert.equal(t.pendingCount(), 0, 'room_full reset removes stale control messages that must not leak to room occupants');

  t.enqueueRelay(t.tagWithRid({ t: 'hi' }));
  t.enqueueRelay(t.tagWithRid({ t: 'n', n: 99 }));
  t.dropTicks();
  assert.deepEqual(t.drainOutbox(50).map((m) => m.t), ['hi'], 'dropTicks still removes only n ticks');
});

test('isAllowedRelayControlMessage applies strict mid rules by type', () => {
  // final / surrender: strict boundMid match in both directions
  for (const ty of ['final', 'surrender']) {
    assert.equal(isAllowedRelayControlMessage(ty, 'm1', 'm1'), true);
    assert.equal(isAllowedRelayControlMessage(ty, 'm2', 'm1'), false);
    assert.equal(isAllowedRelayControlMessage(ty, undefined, 'm1'), false);
    assert.equal(isAllowedRelayControlMessage(ty, null, 'm1'), false);
    assert.equal(isAllowedRelayControlMessage(ty, 'm1', null), false);
  }

  // start: fresh mid allowed, garbage rejected
  assert.equal(isAllowedRelayControlMessage('start', 'next-mid', 'm1'), true);
  assert.equal(isAllowedRelayControlMessage('start', 'next-mid', null), true);
  assert.equal(isAllowedRelayControlMessage('start', 'x'.repeat(128), null), true);
  for (const badMid of ['', '   ', '\t\n', 'x'.repeat(129), undefined, null, 123, {}]) {
    assert.equal(isAllowedRelayControlMessage('start', badMid, 'm1'), false, `start must reject mid=${String(badMid)}`);
  }

  // n: bound match requires exact mid; pre-binding handshake allowed
  assert.equal(isAllowedRelayControlMessage('n', 'm1', 'm1'), true);
  assert.equal(isAllowedRelayControlMessage('n', 'm2', 'm1'), false);
  assert.equal(isAllowedRelayControlMessage('n', undefined, 'm1'), false);
  assert.equal(isAllowedRelayControlMessage('n', null, 'm1'), false);
  assert.equal(isAllowedRelayControlMessage('n', '', 'm1'), false);
  assert.equal(isAllowedRelayControlMessage('n', undefined, null), true);
  assert.equal(isAllowedRelayControlMessage('n', 'm1', null), true);

  // handshake/profile types keep permissive relay gate (TrainPage handlers check specifics)
  for (const ty of ['hi', 'ready', 'bound', 'join_failed', 'emo']) {
    assert.equal(isAllowedRelayControlMessage(ty, undefined, 'm1'), true);
    assert.equal(isAllowedRelayControlMessage(ty, 'other', 'm1'), true);
  }
});

test('shouldResetRelayAfterBackground triggers only after more than 60s in background', () => {
  const now = 1_000_000;
  assert.equal(shouldResetRelayAfterBackground(null, now), false);
  assert.equal(shouldResetRelayAfterBackground(now - 30_000, now), false);
  assert.equal(shouldResetRelayAfterBackground(now - RELAY_BACKGROUND_RESET_MS, now), false);
  assert.equal(shouldResetRelayAfterBackground(now - RELAY_BACKGROUND_RESET_MS - 1, now), true);
  assert.equal(shouldResetRelayAfterBackground(Number.NaN, now), false);
});

test('isRelayRejoinSync and nextRoomFullRetryDelayMs classify rejoin and bounded backoff', () => {
  assert.equal(isRelayRejoinSync({ ok: true, rejoined: true, lastId: 55, messages: [] }), true);
  assert.equal(isRelayRejoinSync({ ok: true, rejoined: false, lastId: 55 }), false);
  assert.equal(isRelayRejoinSync({ ok: true, lastId: 55 }), false);
  assert.equal(isRelayRejoinSync(null), false);

  let d = 0;
  const seq = [];
  for (let i = 0; i < 6; i++) {
    d = nextRoomFullRetryDelayMs(d);
    seq.push(d);
  }
  assert.deepEqual(seq, [5000, 10000, 15000, 15000, 15000, 15000]);
  assert.ok(seq.every((ms) => ms >= 5000), 'room_full never degrades into a 200ms hot loop');
});

test('shouldRetrySettleTimeout retries waiting and transient failures, stops on settled or terminal states', () => {
  assert.equal(shouldRetrySettleTimeout({ ok: true, applied: true, waiting: false }), false);
  assert.equal(shouldRetrySettleTimeout({ ok: true, applied: false, cancelled: true }), false);
  assert.equal(shouldRetrySettleTimeout({ ok: true, applied: false, disputed: true }), false);

  assert.equal(shouldRetrySettleTimeout({ ok: true, applied: false, waiting: true }), true);
  assert.equal(shouldRetrySettleTimeout({ ok: true, applied: false, status: 'waiting' }), true);
  assert.equal(shouldRetrySettleTimeout(null), true, 'reportDuel returns null on network failure');
  assert.equal(shouldRetrySettleTimeout({ ok: false, error: 'network' }), true);
  assert.equal(shouldRetrySettleTimeout({ ok: false, error: 'timeout' }), true);
  assert.equal(shouldRetrySettleTimeout({ ok: false, error: 'bad_json' }), true);
  assert.equal(shouldRetrySettleTimeout({ ok: false, error: 'server_error' }), true);
  assert.equal(shouldRetrySettleTimeout({ ok: false, error: 'rate_limited' }), true);
  assert.equal(shouldRetrySettleTimeout({ ok: false, error: 'x', httpStatus: 500 }), true);
  assert.equal(shouldRetrySettleTimeout({ ok: false, error: 'x', httpStatus: 429 }), true);
  assert.equal(shouldRetrySettleTimeout({ ok: false, error: 'bad match state' }), false);
});

test('TrainPage wires relay recovery, liveness-after-accept, swipe scope and drops dead closing/drain hacks', () => {
  const src = fs.readFileSync(new URL('../src/pages/TrainPage.tsx', import.meta.url), 'utf8');

  assert.equal(src.includes("onTelegramEvent('closing'"), false, 'nonexistent Telegram closing event subscription removed');
  assert.equal(src.includes("onTelegramEvent('activated'"), true, 'Telegram activated event wired');
  assert.equal(src.includes('shouldResetRelayAfterBackground(hiddenAt, now)'), true);
  assert.equal(src.includes('relayTransport.dropTicks()'), true);
  assert.equal(src.includes('isRelayRejoinSync(r)'), true);
  assert.equal(src.includes('relayTransport.reset()'), true);

  const roomFullIdx = src.indexOf("r?.error === 'room_full'");
  assert.ok(roomFullIdx > 0);
  const roomFullBranch = src.slice(roomFullIdx, roomFullIdx + 700);
  assert.equal(roomFullBranch.includes('drainOutbox(100)'), false);
  assert.equal(roomFullBranch.includes('requeueFailed(batch)'), false, 'room_full must not keep stale control batch for strangers');
  assert.ok(roomFullBranch.includes('relayTransport.reset()'));
  assert.ok(roomFullBranch.includes('wasRoomFull = true'));
  assert.ok(roomFullBranch.includes('nextRoomFullRetryDelayMs(retryDelayMs)'));

  const handleDataIdx = src.indexOf('handleDataRef.current = (raw: unknown, conn: DataConnection | null) => {');
  assert.ok(handleDataIdx > 0);
  const handleDataSlice = src.slice(handleDataIdx, handleDataIdx + 1600);
  const gateIdx = handleDataSlice.indexOf('isAllowedRelayControlMessage(');
  const acceptIdx = handleDataSlice.indexOf('relayTransport.acceptIncoming(raw)');
  const livenessIdx = handleDataSlice.indexOf('relayPeerSeenAtRef.current = Date.now()');
  assert.ok(gateIdx >= 0 && acceptIdx > gateIdx && livenessIdx > acceptIdx, 'relay liveness updates only after mid/type gate and acceptIncoming dedup');

  assert.equal(src.includes('matchesDuelMid(e.mid, boundMid, modeRef.current === \'ranked\''), false);
  assert.equal(src.includes('setVerticalSwipesDisabled(activeRound)'), true);
  assert.equal(src.includes('return () => setVerticalSwipesDisabled(false);'), true);
  assert.equal(src.includes("const pushView = 'side' as const;"), true);
});
