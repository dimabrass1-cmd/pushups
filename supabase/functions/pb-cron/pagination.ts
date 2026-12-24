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
