export async function fetchAllPages<T>(
  fetchPage: (from: number, to: number) => Promise<{ data: T[] | null; error: unknown }>,
  { pageSize = 1000, maxPages = 50 }: { pageSize?: number; maxPages?: number } = {},
): Promise<T[]> {
  const items: T[] = [];
  for (let page = 0; page < maxPages; page++) {
    const from = page * pageSize;
    const to = from + pageSize - 1;
    const { data, error } = await fetchPage(from, to);
    if (error) {
      const err = new Error('page_failed');
      (err as Error & { cause?: unknown }).cause = error;
      throw err;
    }
    const rows = data || [];
    items.push(...rows);
    if (rows.length < pageSize) break;
  }
  return items;
}

export interface KeysetPageResult<T> {
  items: T[];
  lastId: string | null;
  completed: boolean;
}

export async function fetchKeysetPages<T extends { id: string }>(
  fetchPage: (afterId: string | null, limit: number) => Promise<{ data: T[] | null; error: unknown }>,
  {
    pageSize = 1000,
    maxPages = 50,
    startAfter = null,
    onPage,
  }: {
    pageSize?: number;
    maxPages?: number;
    startAfter?: string | null;
    onPage?: (lastId: string) => Promise<void> | void;
  } = {},
): Promise<KeysetPageResult<T>> {
  let lastId: string | null = typeof startAfter === 'string' && startAfter ? startAfter : null;
  const items: T[] = [];
  for (let page = 0; page < maxPages; page++) {
    const { data, error } = await fetchPage(lastId, pageSize);
    if (error) {
      throw Object.assign(new Error('page_failed'), { cause: error });
    }
    const rows = data || [];
    items.push(...rows);
    if (rows.length === 0) {
      return { items, lastId, completed: true };
    }
    const pageLastId = String(rows[rows.length - 1].id);
    if (pageLastId === lastId) {
      break;
    }
    lastId = pageLastId;
    if (onPage) await onPage(lastId);
    if (rows.length < pageSize) {
      return { items, lastId, completed: true };
    }
  }
  return { items, lastId, completed: false };
}
