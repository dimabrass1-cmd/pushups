export interface KeysetCursorLoopOptions {
  pageSize: number;
  maxPages: number;
  startAfter: string | null;
  fetchPage: (afterId: string | null, limit: number) => Promise<{ data: Array<{ id: string }> | null; error: unknown }>;
  processPage: (rows: Array<Record<string, any>>) => Promise<{ pushesSent: number }>;
  saveCursor: (value: string) => Promise<void>;
}

export interface KeysetCursorLoopResult {
  ok: true;
  pushesSent: number;
  pagesProcessed: number;
  completed: boolean;
}

function codedError(code: string): Error & { code: string } {
  return Object.assign(new Error(code), { code });
}

async function persistCursor(saveCursor: (value: string) => Promise<void>, value: string): Promise<void> {
  try {
    await saveCursor(value);
  } catch {
    throw codedError('cron_cursor_error');
  }
}

export async function runKeysetPageCursorLoop(opts: KeysetCursorLoopOptions): Promise<KeysetCursorLoopResult> {
  let lastId: string | null = opts.startAfter || null;
  let totalSent = 0;
  let pages = 0;

  for (let page = 0; page < opts.maxPages; page++) {
    let data: Array<{ id: string }> | null = null;
    try {
      const res = await opts.fetchPage(lastId, opts.pageSize);
      if (res?.error) throw codedError('profiles_page_failed');
      data = res?.data ?? null;
    } catch (e) {
      if ((e as { code?: string })?.code === 'profiles_page_failed') throw e;
      throw codedError('profiles_page_failed');
    }

    const rows = (data || []) as Array<Record<string, any>>;
    if (rows.length === 0) {
      await persistCursor(opts.saveCursor, '');
      return { ok: true, pushesSent: totalSent, pagesProcessed: pages, completed: true };
    }

    try {
      const r = await opts.processPage(rows);
      totalSent += r?.pushesSent || 0;
    } catch {
      throw codedError('daily_push_page_failed');
    }

    const pageLastId = String(rows[rows.length - 1].id);
    if (pageLastId === lastId) {
      throw codedError('non_advancing_cursor');
    }

    pages++;
    if (rows.length < opts.pageSize) {
      await persistCursor(opts.saveCursor, '');
      return { ok: true, pushesSent: totalSent, pagesProcessed: pages, completed: true };
    }

    await persistCursor(opts.saveCursor, pageLastId);
    lastId = pageLastId;
  }

  return { ok: true, pushesSent: totalSent, pagesProcessed: pages, completed: false };
}
