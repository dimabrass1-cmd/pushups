import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import {
  RELAY_EMOJIS,
  RELAY_MESSAGE_TYPES,
  isValidRelayRoom,
  sanitizeRelayMessage,
  sanitizeRelayOutbox,
} from '../supabase/functions/pb-api/validation.mjs';

let db;

async function rows(sql, params = []) {
  return (await db.query(sql, params)).rows;
}

async function syncRelay(user, room, since = 0, outbox = []) {
  const r = await rows(
    'SELECT public.pb_room_relay_sync($1::uuid, $2::text, $3::bigint, $4::jsonb) AS result',
    [user, room, since, JSON.stringify(outbox)],
  );
  return r[0].result;
}

function newRoom() {
  return 'r' + randomUUID().replace(/-/g, '').slice(0, 16);
}

before(async () => {
  db = await PGlite.create();
  await db.exec('CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;');
  const dir = path.resolve('supabase/migrations');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
  assert.equal(files[0], '202612150000_baseline_schema.sql');
  assert.ok(files.includes('202612240006_room_relay.sql'));
  for (const file of files) {
    await db.exec(fs.readFileSync(path.join(dir, file), 'utf8'));
  }
});

after(async () => {
  await db?.close();
});

test('relay constants and isValidRelayRoom enforce expected alphabet and length', () => {
  assert.deepEqual(RELAY_MESSAGE_TYPES, ['hi', 'ready', 'start', 'bound', 'join_failed', 'n', 'final', 'surrender', 'emo']);
  assert.deepEqual(RELAY_EMOJIS, ['🔥', '💪', '😂', '😈', '👏']);
  assert.equal(isValidRelayRoom('abc123'), true);
  assert.equal(isValidRelayRoom('xyz'), true);
  assert.equal(isValidRelayRoom('a'.repeat(24)), true);
  for (const bad of ['ab', 'a'.repeat(25), 'ABC', 'abc-1', 'abc_1', 'abc 1', '', null, undefined, 123]) {
    assert.equal(isValidRelayRoom(bad), false, `room=${String(bad)}`);
  }
});

test('sanitizeRelayMessage whitelists fields and rejects invalid n, _rid, or non-plain objects', () => {
  const raw = { t: 'n', _rid: 'peerA_1:42', n: 7, isAdmin: true, role: 'admin', extra: 'drop-me' };
  const clean = sanitizeRelayMessage(raw);
  assert.deepEqual(clean, { t: 'n', _rid: 'peerA_1:42', n: 7 });
  assert.equal(Object.getPrototypeOf(clean), Object.prototype);
  assert.notEqual(clean, raw);
  assert.deepEqual(Object.keys(clean).sort(), ['_rid', 'n', 't']);

  for (const n of [1.5, NaN, Infinity, -1, 251, '5', null, true]) {
    assert.equal(sanitizeRelayMessage({ t: 'n', _rid: 'peer:1', n }), null, `n=${String(n)}`);
    assert.equal(sanitizeRelayMessage({ t: 'final', _rid: 'peer:1', n }), null, `final n=${String(n)}`);
  }
  assert.equal(sanitizeRelayMessage({ t: 'n', _rid: 'peer:1', n: 0 }).n, 0);
  assert.equal(sanitizeRelayMessage({ t: 'final', _rid: 'peer:1', n: 250 }).n, 250);

  for (const rid of ['ab:1', 'abcd:', 'abcd:12345678901', 'abcd:abc', 'abcd:1:2', 'ab cd:1', 'abcd!ef:1', '', 123]) {
    assert.equal(sanitizeRelayMessage({ t: 'n', _rid: rid, n: 1 }), null, `_rid=${String(rid)}`);
  }
  assert.equal(sanitizeRelayMessage({ t: 'ready', _rid: 'a-b_c:9999999999' })._rid, 'a-b_c:9999999999');

  for (const bad of [null, undefined, [], 'n', 42, new Date(), Object.create({ t: 'ready' })]) {
    assert.equal(sanitizeRelayMessage(bad), null);
  }
  assert.equal(sanitizeRelayMessage({ t: 'unknown', _rid: 'abcd:1' }), null);

  assert.deepEqual(sanitizeRelayMessage({ t: 'surrender', _rid: 'abcd:1' }), { t: 'surrender', _rid: 'abcd:1' });
  assert.deepEqual(sanitizeRelayMessage({ t: 'surrender', _rid: 'abcd:1', n: 12 }), { t: 'surrender', _rid: 'abcd:1', n: 12 });
  assert.equal(sanitizeRelayMessage({ t: 'surrender', _rid: 'abcd:1', n: -1 }), null);
  assert.deepEqual(sanitizeRelayMessage({ t: 'surrender', _rid: 'abcd:1', n: 300, isAdmin: true }), null);
});

test('sanitizeRelayMessage validates mid, start ex, hi fields, and emo values', () => {
  for (const t of ['start', 'bound', 'join_failed']) {
    assert.equal(sanitizeRelayMessage({ t, _rid: 'abcd:1' }), null);
    assert.equal(sanitizeRelayMessage({ t, _rid: 'abcd:1', mid: '' }), null);
    assert.equal(sanitizeRelayMessage({ t, _rid: 'abcd:1', mid: 'x'.repeat(65) }), null);
    assert.equal(sanitizeRelayMessage({ t, _rid: 'abcd:1', mid: 'm-1' }).mid, 'm-1');
  }

  assert.deepEqual(
    sanitizeRelayMessage({ t: 'start', _rid: 'abcd:1', mid: 'm1', ex: 'squat', evil: 1 }),
    { t: 'start', _rid: 'abcd:1', mid: 'm1', ex: 'squat' },
  );
  assert.deepEqual(
    sanitizeRelayMessage({ t: 'start', _rid: 'abcd:1', mid: 'm1', ex: 'plank' }),
    { t: 'start', _rid: 'abcd:1', mid: 'm1' },
  );
  assert.deepEqual(sanitizeRelayMessage({ t: 'ready', _rid: 'abcd:1', mid: 'x'.repeat(65) }), { t: 'ready', _rid: 'abcd:1' });
  assert.equal(sanitizeRelayMessage({ t: 'ready', _rid: 'abcd:1', mid: 'm' }).mid, 'm');

  const hi = sanitizeRelayMessage({
    t: 'hi', _rid: 'abcd:1', name: 'N'.repeat(40), r: 9999, pid: 'p'.repeat(80), room: 'Bad Room!', av: 'http://x.test/a.png', isAdmin: true,
  });
  assert.deepEqual(hi, {
    t: 'hi', _rid: 'abcd:1', name: 'N'.repeat(32), r: 4000, pid: 'p'.repeat(64), av: null, avk: null,
  });
  const hi2 = sanitizeRelayMessage({ t: 'hi', _rid: 'abcd:1', r: -5.4, room: 'ok_room-1', av: 'https://x.test/a.png' });
  assert.deepEqual(hi2, {
    t: 'hi', _rid: 'abcd:1', name: '', r: 0, pid: null, room: 'ok_room-1', av: 'https://x.test/a.png', avk: null,
  });
  const hi3 = sanitizeRelayMessage({ t: 'hi', _rid: 'abcd:1', r: NaN, av: 'https://x.test/' + 'a'.repeat(300) });
  assert.equal('r' in hi3, false);
  assert.equal(hi3.av, null);
  assert.equal(sanitizeRelayMessage({ t: 'hi', _rid: 'abcd:1', r: 12.6 }).r, 13);

  for (const e of RELAY_EMOJIS) {
    assert.deepEqual(sanitizeRelayMessage({ t: 'emo', _rid: 'abcd:1', e, extra: 1 }), { t: 'emo', _rid: 'abcd:1', e });
  }
  assert.equal(sanitizeRelayMessage({ t: 'emo', _rid: 'abcd:1', e: '💩' }), null);
  assert.equal(sanitizeRelayMessage({ t: 'emo', _rid: 'abcd:1' }), null);
});

test('sanitizeRelayOutbox enforces batch size and drops invalid items individually', () => {
  assert.equal(sanitizeRelayOutbox('nope'), null);
  assert.equal(sanitizeRelayOutbox(null), null);
  assert.equal(sanitizeRelayOutbox({}), null);
  assert.equal(sanitizeRelayOutbox(new Array(21).fill({ t: 'ready', _rid: 'abcd:1' })), null);
  assert.deepEqual(sanitizeRelayOutbox([]), []);
  assert.equal(sanitizeRelayOutbox([{ t: 'ready', _rid: 'abcd:1' }, { t: 'ready', _rid: 'abcd:1' }], 1), null);
  assert.deepEqual(sanitizeRelayOutbox([{ t: 'ready', _rid: 'abcd:1' }], 1).length, 1);

  const mixed = sanitizeRelayOutbox([
    { t: 'n', _rid: 'abcd:1', n: 3, role: 'superuser' },
    { t: 'n', _rid: 'abcd:2', n: 999 },
    null,
    'raw string',
    { t: 'emo', _rid: 'abcd:3', e: '🔥' },
  ]);
  assert.deepEqual(mixed, [
    { t: 'n', _rid: 'abcd:1', n: 3 },
    { t: 'emo', _rid: 'abcd:3', e: '🔥' },
  ]);
});

test('room relay RPC: initial baseline skips backlog, excludes own rows, and advances lastId past own inserts', async () => {
  const room = newRoom();
  const alice = randomUUID();
  const bob = randomUUID();

  const aliceFirst = await syncRelay(alice, room, 0, [
    { t: 'n', _rid: 'alice:1', n: 1 },
    { t: 'n', _rid: 'alice:2', n: 2 },
  ]);
  assert.equal(aliceFirst.ok, true);
  assert.deepEqual(aliceFirst.messages, []);
  const baseline1 = Number(aliceFirst.lastId);
  const aliceMaxRow = await rows('SELECT max(id)::bigint AS max_id FROM public.room_relay_messages WHERE room_key = $1 AND user_id = $2', [room, alice]);
  assert.equal(baseline1, Number(aliceMaxRow[0].max_id));
  assert.ok(baseline1 >= 2);

  const bobHi = sanitizeRelayMessage({ t: 'hi', _rid: 'bob1:1', name: 'Bob', av: 'https://cdn.test/bob.png', isAdmin: true });
  const bobFirst = await syncRelay(bob, room, 0, [bobHi]);
  assert.equal(bobFirst.ok, true);
  assert.deepEqual(bobFirst.messages, []);
  assert.ok(Number(bobFirst.lastId) >= baseline1);

  const alicePoll = await syncRelay(alice, room, baseline1, []);
  assert.equal(alicePoll.ok, true);
  assert.equal(alicePoll.messages.length, 1);
  assert.equal(alicePoll.messages[0].msg.t, 'hi');
  assert.equal(alicePoll.messages[0].msg._rid, 'bob1:1');
  assert.equal(alicePoll.messages[0].msg.name, 'Bob');
  assert.equal(alicePoll.messages[0].msg.av, 'https://cdn.test/bob.png');
  assert.equal('isAdmin' in alicePoll.messages[0].msg, false);
  assert.equal(Number(alicePoll.lastId), Number(alicePoll.messages[0].id));

  const nextPoll = await syncRelay(alice, room, Number(alicePoll.lastId), []);
  assert.deepEqual(nextPoll.messages, []);
  assert.equal(Number(nextPoll.lastId), Number(alicePoll.lastId));
});

test('room relay RPC: interleaved own higher-id rows never push lastId past undelivered opponent rows', async () => {
  const room = newRoom();
  const alice = randomUUID();
  const bob = randomUUID();

  const init = await syncRelay(alice, room, 0, [{ t: 'ready', _rid: 'alice:init' }]);
  const base = Number(init.lastId);
  assert.ok(base >= 1);

  await syncRelay(bob, room, base, [{ t: 'n', _rid: 'bob:10', n: 10 }]);
  // Alice's own inserted rows get ids higher than Bob's message, then Bob sends another row.
  const aliceSync = await syncRelay(alice, room, base, [
    { t: 'n', _rid: 'alice:10', n: 10 },
    { t: 'n', _rid: 'alice:11', n: 11 },
  ]);
  assert.equal(aliceSync.messages.length, 1);
  assert.equal(aliceSync.messages[0].msg._rid, 'bob:10');
  const cursor = Number(aliceSync.lastId);
  assert.equal(cursor, Number(aliceSync.messages[0].id));

  await rows(
    `INSERT INTO public.room_relay_messages (room_key, user_id, msg)
     VALUES ($1, $2, '{"t":"n","_rid":"bob:11","n":11}'::jsonb), ($1, $3, '{"t":"n","_rid":"alice:12","n":12}'::jsonb)`,
    [room, bob, alice],
  );
  // Direct SQL above inserted Bob's row (id cursor+1) and then Alice's own row (id cursor+2).
  // If lastId jumped to the room-wide max (cursor+2), Bob's row would be skipped; verify it is not.
  const ownMax = await rows('SELECT max(id)::bigint AS m FROM public.room_relay_messages WHERE room_key = $1 AND user_id = $2', [room, alice]);
  const next = await syncRelay(alice, room, cursor, []);
  assert.equal(next.messages.length, 1);
  assert.equal(next.messages[0].msg._rid, 'bob:11');
  assert.ok(Number(next.lastId) < Number(ownMax[0].m));
});

test('room relay RPC: pagination of >100 opponent rows is contiguous without gaps', async () => {
  const room = newRoom();
  const alice = randomUUID();
  const bob = randomUUID();

  const init = await syncRelay(alice, room, 0, [{ t: 'ready', _rid: 'alice:init' }]);
  await rows(
    `INSERT INTO public.room_relay_messages (room_key, user_id, msg)
     SELECT $1, $2, jsonb_build_object('t', 'n', '_rid', 'bulk:' || g, 'n', g % 250)
     FROM generate_series(1, 105) g`,
    [room, bob],
  );
  // Interleave Alice's own row right after the 100th opponent row to ensure own id is above lastId.
  await rows(`INSERT INTO public.room_relay_messages (room_key, user_id, msg) VALUES ($1, $2, '{"t":"ready","_rid":"al:1"}'::jsonb)`, [room, alice]);

  const page1 = await syncRelay(alice, room, Number(init.lastId), []);
  assert.equal(page1.messages.length, 100);
  assert.equal(Number(page1.lastId), Number(page1.messages[99].id));

  const page2 = await syncRelay(alice, room, Number(page1.lastId), []);
  assert.equal(page2.messages.length, 5);
  const lastIds = [...page1.messages, ...page2.messages].map((m) => m.msg._rid);
  assert.equal(new Set(lastIds).size, 105);
});

test('room relay RPC: deletes rows older than 2 minutes in synced room and keeps fresh rows', async () => {
  const room = newRoom();
  const otherRoom = newRoom();
  const alice = randomUUID();
  const bob = randomUUID();

  await rows(
    `INSERT INTO public.room_relay_messages (room_key, user_id, msg, created_at) VALUES
      ($1, $3, '{"t":"n","_rid":"old:1","n":1}'::jsonb, now() - interval '5 minutes'),
      ($2, $3, '{"t":"n","_rid":"otherold:1","n":1}'::jsonb, now() - interval '5 minutes'),
      ($1, $3, '{"t":"n","_rid":"fresh:1","n":1}'::jsonb, now())`,
    [room, otherRoom, bob],
  );

  await syncRelay(alice, room, 0, []);
  const remaining = await rows('SELECT msg->>\'_rid\' AS rid FROM public.room_relay_messages WHERE room_key IN ($1, $2) ORDER BY id', [room, otherRoom]);
  assert.deepEqual(remaining.map((r) => r.rid), ['otherold:1', 'fresh:1']);
});

test('room relay RPC: validates SQL inputs and filters malformed outbox elements', async () => {
  const alice = randomUUID();
  const room = newRoom();

  await assert.rejects(() => syncRelay(null, room, 0, []), /bad input/);
  for (const badRoom of ['ab', 'A'.repeat(5), 'a'.repeat(25), 'bad-room', '']) {
    await assert.rejects(() => syncRelay(alice, badRoom, 0, []), /bad room/);
  }
  await assert.rejects(
    () => rows('SELECT public.pb_room_relay_sync($1, $2, 0, $3::jsonb)', [alice, room, '{"t":"ready"}']),
    /bad input/,
  );
  await assert.rejects(() => syncRelay(alice, room, 0, new Array(21).fill({ t: 'ready', _rid: 'abcd:1' })), /bad input/);

  const res = await rows(
    `SELECT public.pb_room_relay_sync($1::uuid, $2::text, 0, $3::jsonb) AS result`,
    [alice, room, JSON.stringify([
      42,
      { _rid: 'abcd:1', n: 1 },
      { t: 'n', _rid: 123, n: 1 },
      { t: 'n', _rid: 'x'.repeat(41), n: 1 },
      { t: 'n', _rid: 'ok:1', n: 5 },
    ])],
  );
  assert.equal(res[0].result.ok, true);
  const stored = await rows('SELECT msg FROM public.room_relay_messages WHERE room_key = $1 AND user_id = $2', [room, alice]);
  assert.equal(stored.length, 1);
  assert.equal(stored[0].msg._rid, 'ok:1');
});

test('room relay privileges: RLS enabled, anon/authenticated denied, service_role allowed', async () => {
  const rls = await rows(`SELECT relrowsecurity FROM pg_class WHERE oid = 'public.room_relay_messages'::regclass`);
  assert.equal(rls[0].relrowsecurity, true);

  const room = newRoom();
  const alice = randomUUID();
  for (const role of ['anon', 'authenticated']) {
    await db.exec(`SET ROLE ${role}`);
    try {
      await assert.rejects(() => syncRelay(alice, room, 0, []), /permission denied/);
      await assert.rejects(() => rows('SELECT id FROM public.room_relay_messages LIMIT 1'), /permission denied/);
    } finally {
      await db.exec('RESET ROLE');
    }
  }

  await db.exec('SET ROLE service_role');
  try {
    const res = await syncRelay(alice, room, 0, [{ t: 'ready', _rid: 'srv:1' }]);
    assert.equal(res.ok, true);
    const direct = await rows('SELECT id FROM public.room_relay_messages WHERE room_key = $1', [room]);
    assert.equal(direct.length, 1);
  } finally {
    await db.exec('RESET ROLE');
  }
});

test('room relay membership cap: 2 members exchange normally, 3rd user rejected room_full without leaking or writing', async () => {
  const room = newRoom();
  const u1 = randomUUID();
  const u2 = randomUUID();
  const u3 = randomUUID();

  await rows(
    `INSERT INTO public.room_relay_messages (room_key, user_id, msg) VALUES ($1, $2, '{"t":"n","_rid":"pre:1","n":1}'::jsonb)`,
    [room, u1],
  );

  const s1 = await syncRelay(u1, room, 0, [{ t: 'n', _rid: 'u1:init', n: 1 }]);
  assert.equal(s1.ok, true);
  assert.deepEqual(s1.messages, []);

  const s2 = await syncRelay(u2, room, 0, [{ t: 'hi', _rid: 'u2:hi' }]);
  assert.equal(s2.ok, true);
  assert.deepEqual(s2.messages, [], 'since=0 baseline still skips pre-existing room backlog');

  const u1Poll = await syncRelay(u1, room, Number(s1.lastId), []);
  assert.equal(u1Poll.ok, true);
  assert.equal(u1Poll.messages.length, 1);
  assert.equal(u1Poll.messages[0].msg._rid, 'u2:hi');

  const u3Join = await syncRelay(u3, room, 0, [{ t: 'surrender', _rid: 'u3:evil' }]);
  assert.equal(u3Join.ok, false);
  assert.equal(u3Join.error, 'room_full');
  assert.deepEqual(u3Join.messages, []);
  assert.equal(typeof u3Join.lastId, 'number');

  const u3Read = await syncRelay(u3, room, 0, []);
  assert.equal(u3Read.ok, false);
  assert.equal(u3Read.error, 'room_full');
  assert.deepEqual(u3Read.messages, []);
  assert.equal((await rows('SELECT count(*)::int AS n FROM public.room_relay_messages WHERE room_key = $1 AND user_id = $2', [room, u3]))[0].n, 0);

  const members = await rows('SELECT user_id FROM public.room_relay_participants WHERE room_key = $1 ORDER BY user_id', [room]);
  assert.deepEqual(members.map((r) => r.user_id).sort(), [u1, u2].sort());

  const s2After = await syncRelay(u2, room, Number(s2.lastId), [{ t: 'n', _rid: 'u2:5', n: 5 }]);
  assert.equal(s2After.ok, true);
  const u1After = await syncRelay(u1, room, Number(u1Poll.lastId), []);
  assert.equal(u1After.ok, true);
  assert.ok(u1After.messages.some((m) => m.msg._rid === 'u2:5'));
});

test('room relay membership cap: inactive >30m slot is freed for a new member and evicted member becomes room_full', async () => {
  const room = newRoom();
  const u1 = randomUUID();
  const u2 = randomUUID();
  const u3 = randomUUID();

  const s1 = await syncRelay(u1, room, 0, [{ t: 'hi', _rid: 'u1:first' }]);
  const s2 = await syncRelay(u2, room, 0, []);
  assert.equal(s1.ok, true);
  assert.ok(Number(s1.lastId) > 0);
  assert.equal(s2.ok, true);

  await rows(`UPDATE public.room_relay_participants SET last_seen_at = now() - interval '31 minutes' WHERE room_key = $1 AND user_id = $2`, [room, u2]);
  await rows(`UPDATE public.room_relay_messages SET created_at = now() - interval '3 minutes' WHERE room_key = $1`, [room]);

  const s3 = await syncRelay(u3, room, 0, [{ t: 'ready', _rid: 'u3:ready' }]);
  assert.equal(s3.ok, true);
  const u1Since = Number(s3.lastId);
  const afterU3 = await syncRelay(u3, room, Number(s3.lastId), [{ t: 'n', _rid: 'u3:n7', n: 7 }]);
  assert.equal(afterU3.ok, true);

  const evicted = await syncRelay(u2, room, 0, []);
  assert.equal(evicted.ok, false);
  assert.equal(evicted.error, 'room_full');
  assert.deepEqual(evicted.messages, []);

  const u1Poll = await syncRelay(u1, room, Number(s1.lastId), []);
  assert.equal(u1Poll.ok, true);
  assert.ok(u1Poll.messages.some((m) => m.msg._rid === 'u3:n7'));
  assert.ok(u1Since >= 0);

  const members = await rows('SELECT user_id FROM public.room_relay_participants WHERE room_key = $1', [room]);
  assert.deepEqual(members.map((r) => r.user_id).sort(), [u1, u3].sort());
});

test('room_relay_participants ACL: RLS on, zero policies, service_role full access, anon/authenticated denied', async () => {
  const rls = await rows(`SELECT relrowsecurity FROM pg_class WHERE oid = 'public.room_relay_participants'::regclass`);
  assert.equal(rls[0].relrowsecurity, true);
  const pols = await rows(`SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = 'room_relay_participants'`);
  assert.deepEqual(pols, []);

  const room = newRoom();
  const uid = randomUUID();
  for (const role of ['anon', 'authenticated']) {
    await db.exec(`SET ROLE ${role}`);
    try {
      await assert.rejects(() => rows('SELECT * FROM public.room_relay_participants'), /permission denied/);
      await assert.rejects(() => rows('INSERT INTO public.room_relay_participants (room_key, user_id) VALUES ($1, $2)', [room, uid]), /permission denied/);
    } finally {
      await db.exec('RESET ROLE');
    }
  }

  await db.exec('SET ROLE service_role');
  try {
    await rows('INSERT INTO public.room_relay_participants (room_key, user_id) VALUES ($1, $2)', [room, uid]);
    assert.equal((await rows('SELECT count(*)::int AS n FROM public.room_relay_participants WHERE room_key = $1', [room]))[0].n, 1);
  } finally {
    await db.exec('RESET ROLE');
  }
});
