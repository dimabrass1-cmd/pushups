import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  PEER_ICE_SERVERS,
  PEER_OPTIONS,
  ROOM_PEER_CONNECT_TIMEOUT_MS,
  ROOM_PEER_RETRY_DELAY_MS,
} from '../src/lib/peerConfig.ts';
import {
  RELAY_CONTROL_TYPES,
  isRelayControlType,
  makeRelaySenderTag,
  RoomRelayTransport,
} from '../src/lib/roomRelay.ts';
import {
  BOT_MINIAPP_BASE,
  normalizeInviteRoomCode,
  buildRoomInviteLink,
  roomStartParamToTrainRoute,
} from '../src/lib/roomInvite.ts';

const RID_RE = /^[a-zA-Z0-9_-]{4,16}:\d{1,10}$/;

test('PEER_OPTIONS uses only verified STUN servers, no TURN and no host override', () => {
  const urls = PEER_OPTIONS.config.iceServers.map((s) => s.urls);
  assert.deepEqual(urls, [
    'stun:stun.l.google.com:19302',
    'stun:stun1.l.google.com:19302',
    'stun:stun.cloudflare.com:3478',
    'stun:global.stun.twilio.com:3478',
  ]);
  assert.deepEqual(PEER_ICE_SERVERS.map((s) => s.urls), urls);
  for (const u of urls) {
    assert.ok(!u.startsWith('turn:') && !u.startsWith('turns:'), `unexpected TURN url ${u}`);
    assert.ok(!u.includes('openrelay') && !u.includes('peerjs.com'), `unexpected url ${u}`);
  }
  assert.equal('host' in PEER_OPTIONS, false, 'host override must not be set');
  assert.equal(ROOM_PEER_CONNECT_TIMEOUT_MS, 10000);
  assert.equal(ROOM_PEER_RETRY_DELAY_MS, 3000);
});

test('RELAY_CONTROL_TYPES and isRelayControlType classify control vs tick messages', () => {
  assert.deepEqual([...RELAY_CONTROL_TYPES], ['hi', 'ready', 'start', 'bound', 'join_failed', 'final', 'surrender']);
  for (const t of RELAY_CONTROL_TYPES) assert.equal(isRelayControlType(t), true);
  for (const bad of ['n', 'ping', '', undefined, null, 42, {}]) assert.equal(isRelayControlType(bad), false);
});

test('makeRelaySenderTag returns 8-12 char alphanumeric tags', () => {
  const seen = new Set();
  for (let i = 0; i < 500; i++) {
    const tag = makeRelaySenderTag();
    assert.match(tag, /^[a-zA-Z0-9]{8,12}$/);
    seen.add(tag);
  }
  assert.ok(seen.size > 450, 'tags should be distinct');
});

test('tagWithRid produces valid incrementing _rid and preserves payload', () => {
  const t = new RoomRelayTransport('tag12345');
  const p = { t: 'start', mid: 'm1' };
  const a = t.tagWithRid(p);
  const b = t.tagWithRid(p);
  assert.equal(a._rid, 'tag12345:1');
  assert.equal(b._rid, 'tag12345:2');
  assert.match(a._rid, RID_RE);
  assert.equal(p._rid, undefined, 'original payload not mutated');
  assert.equal(a.mid, 'm1');
});

test('same _rid sent over P2P and relay is accepted only once, _rid stripped', () => {
  const sender = new RoomRelayTransport('sendertag');
  const recvP2P = new RoomRelayTransport('recvp2p');
  const recvRelay = new RoomRelayTransport('recvrelay');

  const tagged = sender.tagWithRid({ t: 'n', n: 5, mid: 'm1' });
  // Simulate dual delivery into shared session inbox and per-channel dedup:
  // receiver transport dedups regardless of which channel delivered it first.
  const overP2P = recvP2P.acceptIncoming(tagged);
  const overRelayDuplicate = recvP2P.acceptIncoming(tagged);
  assert.deepEqual(overP2P, { t: 'n', n: 5, mid: 'm1' });
  assert.equal(overRelayDuplicate, null);

  // Separate receiver instance also dedups a second copy on another transport reference.
  assert.notEqual(recvRelay.acceptIncoming(tagged), null);
  assert.equal(recvRelay.acceptIncoming(tagged), null);
});

test('two RoomRelayTransport instances crossing messages dedup independently', () => {
  const a = new RoomRelayTransport('senderAA1');
  const b = new RoomRelayTransport('senderBB2');

  const m1 = a.tagWithRid({ t: 'hi', seq: 1 });
  const m2 = a.tagWithRid({ t: 'n', n: 2 });
  const n1 = b.tagWithRid({ t: 'ready' });

  assert.deepEqual(b.acceptIncoming(m1), { t: 'hi', seq: 1 });
  assert.deepEqual(b.acceptIncoming(n1), { t: 'ready' });
  assert.deepEqual(b.acceptIncoming(m2), { t: 'n', n: 2 });
  assert.equal(b.acceptIncoming(m1), null);
  assert.equal(b.acceptIncoming(m2), null);

  assert.deepEqual(a.acceptIncoming(n1), { t: 'ready' });
  assert.equal(a.acceptIncoming(n1), null);
});

test('drainOutbox(20) returns oldest 20 and keeps remainder for next flush', () => {
  const t = new RoomRelayTransport('outboxtag');
  for (let i = 1; i <= 25; i++) t.enqueueRelay({ t: 'n', n: i });
  const first = t.drainOutbox(20);
  assert.equal(first.length, 20);
  assert.equal(first[0].n, 1);
  assert.equal(first[19].n, 20);
  const second = t.drainOutbox(20);
  assert.deepEqual(second.map((m) => m.n), [21, 22, 23, 24, 25]);
  assert.deepEqual(t.drainOutbox(20), []);
});

test('requeueFailed restores unsent order and on overflow drops oldest n ticks instead of tail control/new items', () => {
  const t = new RoomRelayTransport('requeuetag');
  for (let i = 1; i <= 5; i++) t.enqueueRelay({ t: 'ready', i });
  const batch = t.drainOutbox(3); // 1,2,3
  for (let i = 6; i <= 10; i++) t.enqueueRelay({ t: 'ready', i });
  t.requeueFailed(batch);
  assert.deepEqual(t.drainOutbox(20).map((m) => m.i), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

  const u = new RoomRelayTransport('requeueMix');
  for (let i = 1; i <= 20; i++) u.enqueueRelay(u.tagWithRid({ t: 'n', n: i }));
  const batch2 = u.drainOutbox(20);
  for (let i = 21; i <= 25; i++) u.enqueueRelay(u.tagWithRid({ t: 'n', n: i }));
  for (let i = 1; i <= 5; i++) u.enqueueRelay(u.tagWithRid({ t: 'final', i }));
  u.requeueFailed(batch2, 30);
  const all = u.drainOutbox(40);
  assert.equal(all.length, 30);
  assert.equal(all.filter((m) => m.t === 'final').length, 5, 'all control messages preserved');

  const v = new RoomRelayTransport('requeueOverflow');
  for (let i = 1; i <= 25; i++) v.enqueueRelay(v.tagWithRid({ t: 'n', n: i }));
  const failedBatch = v.drainOutbox(25);
  for (let i = 1; i <= 5; i++) v.enqueueRelay(v.tagWithRid({ t: 'surrender', i }));
  for (let i = 26; i <= 35; i++) v.enqueueRelay(v.tagWithRid({ t: 'n', n: i }));
  v.requeueFailed(failedBatch, 30);
  const kept = v.drainOutbox(40);
  assert.equal(kept.length, 30);
  assert.equal(kept.filter((m) => m.t === 'surrender').length, 5, 'control messages never dropped for n ticks');
  const keptN = kept.filter((m) => m.t === 'n').map((m) => m.n);
  assert.equal(keptN[keptN.length - 1], 35, 'newest n tick kept');
  assert.ok(!keptN.includes(1) && keptN.includes(11), 'oldest n ticks evicted first');

  const dedupT = new RoomRelayTransport('requeueDedup');
  const taggedA = dedupT.tagWithRid({ t: 'final', n: 3 });
  dedupT.enqueueRelay(taggedA);
  dedupT.requeueFailed([taggedA]);
  assert.equal(dedupT.drainOutbox(10).length, 1, 'requeue does not duplicate same _rid already in outbox');
});

test('outbox overflow drops oldest non-control n messages before control messages', () => {
  const t = new RoomRelayTransport('overflowtag');
  for (let i = 0; i < 10; i++) t.enqueueRelay({ t: 'start', i });
  for (let i = 0; i < 25; i++) t.enqueueRelay({ t: 'n', n: i });
  const drained = t.drainOutbox(50);
  assert.equal(drained.length, 30);
  assert.equal(drained.filter((m) => m.t === 'start').length, 10, 'all control messages kept');
  const keptN = drained.filter((m) => m.t === 'n').map((m) => m.n);
  assert.deepEqual(keptN, Array.from({ length: 20 }, (_, i) => i + 5), 'oldest n dropped first');

  const allControl = new RoomRelayTransport('allctrltag');
  for (let i = 0; i < 32; i++) allControl.enqueueRelay({ t: 'ready', i });
  const c = allControl.drainOutbox(50);
  assert.equal(c.length, 30);
  assert.deepEqual(c.map((m) => m.i), Array.from({ length: 30 }, (_, i) => i + 2));
});

test('acceptIncoming rejects invalid shapes, missing _rid and invalid _rid', () => {
  const t = new RoomRelayTransport('validtag');
  for (const bad of [null, undefined, 123, 'str', true, [], [{ _rid: 'abcd:1' }]]) {
    assert.equal(t.acceptIncoming(bad), null);
  }
  for (const badRid of ['short', 'a:b', 'tag_with_too_long_tag:1', 'abcd:12345678901', 'abcd:1:2', 42, null, undefined]) {
    assert.equal(t.acceptIncoming({ t: 'hi', _rid: badRid }), null);
  }
  const untagged = { t: 'hi', n: 1 };
  assert.equal(t.acceptIncoming(untagged), null, 'messages without _rid must not bypass relay dedup');
  assert.equal(untagged._rid, undefined, 'input not mutated');
  const tagged = { t: 'hi', _rid: 'validtag:77' };
  assert.deepEqual(t.acceptIncoming(tagged), { t: 'hi' });
  assert.equal(tagged._rid, 'validtag:77', 'input not mutated');
});

test('seen cache stays bounded over >350 unique messages and dedups recent ones', () => {
  const t = new RoomRelayTransport('fuzztag');
  for (let i = 1; i <= 400; i++) {
    const accepted = t.acceptIncoming({ t: 'n', n: i, _rid: `fuzztag:${i}` });
    assert.deepEqual(accepted, { t: 'n', n: i });
    assert.ok(t.seen.size <= 300, `seen set grew to ${t.seen.size}`);
    assert.ok(t.seenOrder.length <= 300);
  }
  // Latest 300 are still in cache and rejected on replay
  for (let i = 101; i <= 400; i++) {
    assert.equal(t.acceptIncoming({ t: 'n', n: i, _rid: `fuzztag:${i}` }), null);
  }
  // Evicted oldest ids fall out of FIFO cache without crashing
  assert.deepEqual(t.acceptIncoming({ t: 'n', n: 1, _rid: 'fuzztag:1' }), { t: 'n', n: 1 });
  assert.ok(t.seen.size <= 300);
});

test('room invite links and start param routes normalize and validate codes', () => {
  assert.equal(BOT_MINIAPP_BASE, 'https://t.me/pushupbattleapp_bot/pushupbattle');
  assert.equal(
    buildRoomInviteLink('929947'),
    'https://t.me/pushupbattleapp_bot/pushupbattle?startapp=room_929947&mode=fullscreen',
  );
  assert.equal(
    buildRoomInviteLink('AB12-CD34EF56GH78IJ90KL12'),
    'https://t.me/pushupbattleapp_bot/pushupbattle?startapp=room_ab12cd34ef56gh78ij90&mode=fullscreen',
  );
  assert.equal(buildRoomInviteLink('ab'), BOT_MINIAPP_BASE);
  assert.equal(buildRoomInviteLink(undefined), BOT_MINIAPP_BASE);
  assert.equal(normalizeInviteRoomCode(' A-b_12! '), 'ab12');

  assert.equal(roomStartParamToTrainRoute('room_929947'), '/train?ex=push&mode=duel&room=929947');
  assert.equal(roomStartParamToTrainRoute('room_AB-12_CD'), '/train?ex=push&mode=duel&room=ab12cd');
  assert.equal(roomStartParamToTrainRoute('room_ab'), null);
  assert.equal(roomStartParamToTrainRoute('train'), null);
  assert.equal(roomStartParamToTrainRoute(undefined), null);
  assert.equal(roomStartParamToTrainRoute(42), null);

  const injected = roomStartParamToTrainRoute('room_https://evil.com/?x=1#frag');
  assert.ok(injected && injected.startsWith('/train?ex=push&mode=duel&room='));
  assert.match(injected.split('room=')[1], /^[a-z0-9]{3,20}$/);
});

test('telegram.ts no longer uses FS_RELAUNCH_TS_KEY, relaunch, tg.close() or openTelegramLink in initTelegram', () => {
  const src = fs.readFileSync(new URL('../src/lib/telegram.ts', import.meta.url), 'utf8');
  assert.equal(src.includes('FS_RELAUNCH_TS_KEY'), false);
  assert.equal(src.includes('relaunchToNativeFullscreen'), false);
  const start = src.indexOf('export function initTelegram()');
  assert.ok(start >= 0);
  const rest = src.slice(start + 1);
  const nextExport = rest.indexOf('\nexport function ');
  const body = nextExport >= 0 ? rest.slice(0, nextExport) : rest;
  assert.equal(body.includes('tg.close()'), false);
  assert.equal(body.includes('openTelegramLink'), false);
});
