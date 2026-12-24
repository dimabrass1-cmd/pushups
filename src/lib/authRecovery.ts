export const INIT_DATA_RELOAD_MIN_INTERVAL_MS = 60_000;

export function shouldAttemptInitDataReload(
  error: unknown,
  hasInitData: boolean,
  lastReloadAt: number | null,
  now: number,
): boolean {
  if (error !== 'bad_init_data' || !hasInitData) return false;
  if (typeof now !== 'number' || !Number.isFinite(now)) return false;
  if (lastReloadAt === null || !Number.isFinite(lastReloadAt)) return true;
  const since = now - lastReloadAt;
  return since < 0 || since >= INIT_DATA_RELOAD_MIN_INTERVAL_MS;
}
