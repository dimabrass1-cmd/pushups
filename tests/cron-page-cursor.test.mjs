import test from 'node:test';
import assert from 'node:assert/strict';
import { runKeysetPageCursorLoop } from '../supabase/functions/pb-cron/dailyPush.ts';

function hexId(i) {
  return i.toString(16).padStart(32, '0');
}

function makeDb(count) {
  const rows = Array.from({ length: count }, (_, i) => ({ id: hexId(i) }));
  const fetchPage = async (afterId, limit) => {
    const start = afterId ? rows.findIndex((r) => r.id > afterId) : 0;
    const from = start === -1 ? rows.length : start;
    return { data: rows.slice(from, from + limit), error: null };
  };
  return { rows, fetchPage };
}

test('full cycle >50,000 users across runs visits all 52,300 ids exactly once, resets cursor and wraps around', async () => {
  const db = makeDb(52300);
  let cursor = '';
  const visited = [];
  let passes = 0;

  for (let run = 1; run <= 30; run++) {
    const res = await runKeysetPageCursorLoop({
      pageSize: 1000,
      maxPages: 3,
      startAfter: cursor || null,
      fetchPage: db.fetchPage,
      processPage: async (rows) => {
        visited.push(...rows.map((r) => r.id));
        return { pushesSent: rows.length };
      },
      saveCursor: async (v) => { cursor = v; },
    });
    passes++;
    if (res.completed) {
      assert.equal(res.pagesProcessed, 2, 'final pass: 1 full page (1000) + 1 short page (300 rows) = 1300 remaining');
      assert.equal(cursor, '', 'cursor reset on completion');
      break;
    }
    assert.equal(res.completed, false);
    assert.equal(res.pagesProcessed, 3);
    assert.equal(cursor, db.rows[passes * 3000 - 1].id);
  }

  assert.equal(passes, 18, '17 full passes of 3000 + final pass of 1300 = 18 passes');
  assert.equal(visited.length, 52300, 'no duplicates across passes');
  const visitedSet = new Set(visited);
  assert.equal(visitedSet.size, 52300, 'all ids unique');
  for (const row of db.rows) assert.ok(visitedSet.has(row.id), `missing ${row.id}`);
  assert.ok(visitedSet.has(hexId(50000)), 'includes user #50,001');

  const afterWrap = [];
  const next = await runKeysetPageCursorLoop({
    pageSize: 1000,
    maxPages: 3,
    startAfter: cursor || null,
    fetchPage: db.fetchPage,
    processPage: async (rows) => {
      afterWrap.push(...rows.map((r) => r.id));
      return { pushesSent: 0 };
    },
    saveCursor: async (v) => { cursor = v; },
  });
  assert.equal(next.completed, false);
  assert.equal(afterWrap.length, 3000);
  assert.equal(afterWrap[0], hexId(0), 'next pass after completion starts from beginning');
});

test('page 2 fetch failure after page 1 processed: page 1 not lost, cursor at end of page 1, Run 2 resumes cleanly', async () => {
  const db = makeDb(5000);
  let cursor = '';
  const processedIds = new Set();
  let saveCalls = [];

  await assert.rejects(
    runKeysetPageCursorLoop({
      pageSize: 1000,
      maxPages: 5,
      startAfter: cursor || null,
      fetchPage: async (afterId, limit) => {
        if (afterId === hexId(999)) return { data: null, error: new Error('db connection lost') };
        return db.fetchPage(afterId, limit);
      },
      processPage: async (rows) => {
        for (const r of rows) processedIds.add(r.id);
        return { pushesSent: rows.length };
      },
      saveCursor: async (v) => {
        cursor = v;
        saveCalls.push(v);
      },
    }),
    (e) => {
      assert.equal(e.code, 'profiles_page_failed');
      return true;
    },
  );

  assert.equal(processedIds.size, 1000, 'all 1000 page-1 users were processed before failure');
  assert.ok(processedIds.has(hexId(0)));
  assert.ok(processedIds.has(hexId(999)));
  assert.deepEqual(saveCalls, [hexId(999)], 'only page 1 last id persisted');
  assert.equal(cursor, hexId(999));

  saveCalls = [];
  const res2 = await runKeysetPageCursorLoop({
    pageSize: 1000,
    maxPages: 5,
    startAfter: cursor || null,
    fetchPage: db.fetchPage,
    processPage: async (rows) => {
      for (const r of rows) processedIds.add(r.id);
      return { pushesSent: rows.length };
    },
    saveCursor: async (v) => {
      cursor = v;
      saveCalls.push(v);
    },
  });

  assert.equal(res2.completed, true);
  assert.equal(cursor, '');
  assert.equal(processedIds.size, 5000, 'zero missed users after resume');
  assert.ok(processedIds.has(hexId(1000)), 'user #1001 processed on Run 2');
  assert.ok(processedIds.has(hexId(4999)));
});

test('fetchPage throwing synchronously/rejecting also maps to profiles_page_failed without advancing cursor', async () => {
  let saved = 0;
  await assert.rejects(
    runKeysetPageCursorLoop({
      pageSize: 100,
      maxPages: 2,
      startAfter: 'abc',
      fetchPage: async () => { throw new Error('network boom'); },
      processPage: async () => ({ pushesSent: 0 }),
      saveCursor: async () => { saved++; },
    }),
    (e) => e.code === 'profiles_page_failed',
  );
  assert.equal(saved, 0);
});

test('processPage failure on page 2 keeps cursor at end of page 1 and idempotent re-run has no lost or duplicate effects', async () => {
  const db = makeDb(3000);
  let cursor = '';
  const sentEffect = new Set();
  let failNextProcess = true;
  let processPage2Attempts = 0;

  const makeProcessPage = () => async (rows) => {
    if (rows[0].id === hexId(1000)) processPage2Attempts++;
    let sent = 0;
    for (const row of rows) {
      if (sentEffect.has(row.id)) continue; // daily flag dedupe
      if (row.id === hexId(1450) && failNextProcess) {
        failNextProcess = false;
        throw new Error('telegram gateway timeout mid-page');
      }
      sentEffect.add(row.id);
      sent++;
    }
    return { pushesSent: sent };
  };

  await assert.rejects(
    runKeysetPageCursorLoop({
      pageSize: 1000,
      maxPages: 5,
      startAfter: cursor || null,
      fetchPage: db.fetchPage,
      processPage: makeProcessPage(),
      saveCursor: async (v) => { cursor = v; },
    }),
    (e) => {
      assert.equal(e.code, 'daily_push_page_failed');
      return true;
    },
  );

  assert.equal(cursor, hexId(999), 'cursor stays at end of page 1 after failed page 2');
  assert.equal(sentEffect.size, 1450, 'partial page 1..450 already applied side effects');

  const res2 = await runKeysetPageCursorLoop({
    pageSize: 1000,
    maxPages: 5,
    startAfter: cursor || null,
    fetchPage: db.fetchPage,
    processPage: makeProcessPage(),
    saveCursor: async (v) => { cursor = v; },
  });

  assert.equal(res2.completed, true);
  assert.equal(res2.pushesSent, 3000 - 1450, 'resend count only counts newly sent users');
  assert.equal(sentEffect.size, 3000, 'every user got exactly one side effect');
  assert.equal(processPage2Attempts, 2, 'page 2 reprocessed from its first item');
  assert.equal(cursor, '');
});

test('saveCursor failure on page 1 rejects with cron_cursor_error and stops fetching further pages', async () => {
  const db = makeDb(5000);
  let fetchCalls = 0;
  let processCalls = 0;

  await assert.rejects(
    runKeysetPageCursorLoop({
      pageSize: 1000,
      maxPages: 5,
      startAfter: null,
      fetchPage: async (afterId, limit) => {
        fetchCalls++;
        return db.fetchPage(afterId, limit);
      },
      processPage: async (rows) => {
        processCalls++;
        return { pushesSent: rows.length };
      },
      saveCursor: async () => { throw new Error('cursor_save_failed'); },
    }),
    (e) => e.code === 'cron_cursor_error',
  );

  assert.equal(fetchCalls, 1);
  assert.equal(processCalls, 1);
});

test('empty page resets cursor once, skips processPage, and reports completed', async () => {
  const saved = [];
  let processCalls = 0;
  const res = await runKeysetPageCursorLoop({
    pageSize: 1000,
    maxPages: 5,
    startAfter: 'deadbeef',
    fetchPage: async () => ({ data: [], error: null }),
    processPage: async () => {
      processCalls++;
      return { pushesSent: 0 };
    },
    saveCursor: async (v) => { saved.push(v); },
  });

  assert.deepEqual(saved, ['']);
  assert.equal(processCalls, 0);
  assert.deepEqual(res, { ok: true, pushesSent: 0, pagesProcessed: 0, completed: true });
});

test('non-advancing cursor throws non_advancing_cursor instead of silently resetting', async () => {
  const saved = [];
  await assert.rejects(
    runKeysetPageCursorLoop({
      pageSize: 1,
      maxPages: 5,
      startAfter: 'same',
      fetchPage: async () => ({ data: [{ id: 'same' }], error: null }),
      processPage: async () => ({ pushesSent: 0 }),
      saveCursor: async (v) => { saved.push(v); },
    }),
    (e) => e.code === 'non_advancing_cursor',
  );
  assert.deepEqual(saved, []);
});
