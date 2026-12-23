import { SUPABASE_ANON_KEY, SUPABASE_URL } from './env';
import { getInitData } from './telegram';

const ENDPOINT = `${SUPABASE_URL}/functions/v1/pb-api`;

export function apiCall<T = any>(action: string, payload: Record<string, unknown> = {}, timeoutMs = 25000): Promise<T> {
  const initData = getInitData();
  let tz = 'Europe/Moscow';
  try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || tz; } catch {}

  const run = async (): Promise<T> => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'apikey': SUPABASE_ANON_KEY,
        'Authorization': `Bearer ${SUPABASE_ANON_KEY}`,
      };
      if (initData) headers['x-telegram-init-data'] = initData;
      else {
        try {
          const dk = sessionStorage.getItem('pb_dev_key');
          if (dk) headers['x-dev-key'] = dk;
        } catch {}
      }
      const res = await fetch(ENDPOINT, {
        method: 'POST',
        headers,
        body: JSON.stringify({ action, tz, ...payload }),
        signal: ctrl.signal,
      });
      const j = await res.json().catch(() => ({ ok: false, error: 'bad_json' }));
      return j as T;
    } finally {
      clearTimeout(timer);
    }
  };

  if (action === 'bootstrap') {
    return run().catch(async (e) => {
      await new Promise((r) => setTimeout(r, 1200));
      return run();
    });
  }
  return run();
}
