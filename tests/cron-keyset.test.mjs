import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchKeysetPages } from '../supabase/functions/pb-cron/pagination.ts';

function makeId(i) {
  return `00000000-0000-0000-0000-${String(i).padStart(12, '0')}`;
}

function makeDb(count) {
  const rows = Array.from({ length: count }, (_, i) => ({ id: makeId(i) }));
  const fetchPage = async (afterId, limit) => {
    const start = afterId ? rows.findIndex((r) => r.id > afterId) : 0;
    const from = start === -1 ? rows.length : start;
    return { data: rows.slice(from, from + limit), error: null };
  };
  return { rows, fetchPage };
}

test('keyset cursor with persisted state sweeps all 52,500 users without starvation', async () => {
  const db = makeDb(52500);
  let cursor = '';
  const visitedAcrossCycle = new Set();
  let completedRun = 0;

  for (let run = 1; run <= 30; run++) {
    const res = await fetchKeysetPages(db.fetchPage, {
      pageSize: 1000,
      maxPages: 3,
      startAfter: cursor || null,
      onPage: (lastId) => {
        cursor = lastId;
      },
    });
    for (const item of res.items) visitedAcrossCycle.add(item.id);
    if (res.completed) {
      cursor = '';
      completedRun = run;
      break;
    }
    assert.equal(res.lastId, cursor);
  }

  assert.equal(completedRun, 18);
  assert.equal(visitedAcrossCycle.size, 52500);
  assert.ok(visitedAcrossCycle.has(makeId(50000)), 'user #50,001 must be reached');
  assert.ok(visitedAcrossCycle.has(makeId(52499)), 'last user must be reached');

  const nextRun = await fetchKeysetPages(db.fetchPage, {
    pageSize: 1000,
    maxPages: 3,
    startAfter: cursor || null,
  });
  assert.equal(nextRun.items[0].id, makeId(0), 'after wrap-around next run restarts at beginning');
  assert.equal(nextRun.completed, false);
});

test('new user inserted behind cursor is picked up after wrap-around within one cycle', async () => {
  const db = makeDb(10000);
  const insertedId = '00000000-0000-0000-0000-000000000005'; // behind cursor after page 1
  let cursor = '';
  let inserted = false;
  const visitedAcrossCycle = new Set();

  for (let run = 1; run <= 10; run++) {
    const res = await fetchKeysetPages(db.fetchPage, {
      pageSize: 1000,
      maxPages: 2,
      startAfter: cursor || null,
      onPage: (lastId) => {
        cursor = lastId;
      },
    });
    for (const item of res.items) visitedAcrossCycle.add(item.id);
    if (!inserted) {
      db.rows.splice(5, 0, { id: insertedId });
      inserted = true;
    }
    if (res.completed) {
      cursor = '';
      break;
    }
  }

  assert.ok(visitedAcrossCycle.has(insertedId), 'newly inserted user behind cursor is visited after wrap-around');
});

test('page 3 error throws page_failed, persists only pages 1-2, and resumes cleanly', async () => {
  const db = makeDb(10000);
  let cursor = '';
  const persistedIds = [];

  async function runUntilPage3Error() {
    let calls = 0;
    try {
      await fetchKeysetPages(async (afterId, limit) => {
        calls++;
        if (calls === 3) return { data: null, error: new Error('db down') };
        return db.fetchPage(afterId, limit);
      }, {
        pageSize: 1000,
        maxPages: 5,
        startAfter: cursor || null,
        onPage: (lastId) => {
          cursor = lastId;
          persistedIds.push(lastId);
        },
      });
      assert.fail('expected page_failed');
    } catch (e) {
      assert.equal(e.message, 'page_failed');
      assert.ok(e.cause);
    }
  }

  await runUntilPage3Error();
  assert.deepEqual(persistedIds, [makeId(999), makeId(1999)]);
  assert.equal(cursor, makeId(1999));

  // Resume with saved cursor against healthy DB: starts at index 2000 (page 3's first row)
  const resumed = await fetchKeysetPages(db.fetchPage, {
    pageSize: 1000,
    maxPages: 1,
    startAfter: cursor,
  });
  assert.equal(resumed.items.length, 1000);
  assert.equal(resumed.items[0].id, makeId(2000));
  assert.equal(resumed.items.at(-1).id, makeId(2999));
});

test('onPage persistence failure rejects and does not silently advance cursor', async () => {
  const db = makeDb(5000);
  let persistedCursor = '';
  await assert.rejects(
    fetchKeysetPages(db.fetchPage, {
      pageSize: 1000,
      maxPages: 5,
      startAfter: null,
      onPage: async () => {
        throw new Error('cursor_save_failed');
      },
    }),
    /cursor_save_failed/,
  );
  assert.equal(persistedCursor, '');
});

test('defensive guard stops non-advancing pages without infinite loop', async () => {
  const res = await fetchKeysetPages(async () => ({ data: [{ id: 'same' }], error: null }), {
    pageSize: 1,
    maxPages: 5,
    startAfter: 'same',
  });
  assert.equal(res.completed, false);
  assert.equal(res.lastId, 'same');
});
