export const DEFAULT_INIT_DATA_MAX_AGE_SEC = 86400;

export function resolveInitDataMaxAgeSec(raw) {
  const n = typeof raw === 'number'
    ? raw
    : (typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_INIT_DATA_MAX_AGE_SEC;
  const floored = Math.floor(n);
  return floored > 0 ? floored : DEFAULT_INIT_DATA_MAX_AGE_SEC;
}

export function isAuthDateFresh(authDate, nowSec, maxAgeSec = DEFAULT_INIT_DATA_MAX_AGE_SEC) {
  if (!Number.isInteger(authDate) || authDate <= 0 || !Number.isFinite(nowSec)) return false;
  const maxAge = Number.isFinite(maxAgeSec) && maxAgeSec > 0 ? maxAgeSec : DEFAULT_INIT_DATA_MAX_AGE_SEC;
  return authDate - nowSec <= 600 && nowSec - authDate <= maxAge;
}
