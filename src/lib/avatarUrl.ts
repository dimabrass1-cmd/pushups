export const EXPECTED_SUPABASE_HOST = 'jgvzqstclivxjbwjuftp.supabase.co';

export function sanitizePeerAvatarUrl(value: unknown): string | null {
  if (typeof value !== 'string' || !value || value.length > 300) return null;
  let u: URL;
  try { u = new URL(value); } catch { return null; }
  if (u.protocol !== 'https:' || u.username || u.password) return null;
  const host = u.hostname.toLowerCase();
  if (host === 't.me' || host.endsWith('.t.me')) return u.toString();
  if (host === EXPECTED_SUPABASE_HOST && u.pathname.startsWith('/storage/v1/object/public/')) return u.toString();
  return null;
}
