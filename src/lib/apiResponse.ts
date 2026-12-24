export function withHttpStatus<T>(j: T, httpStatus: number): T {
  if (!j || typeof j !== 'object' || Array.isArray(j)) return j;
  const src = j as Record<string, unknown>;
  const out: Record<string, unknown> = { ...src, httpStatus };
  if (!('status' in src)) out.status = httpStatus;
  return out as T;
}
