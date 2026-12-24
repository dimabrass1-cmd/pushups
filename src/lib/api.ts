import { SUPABASE_ANON_KEY, SUPABASE_URL } from './env';
import { getInitData } from './telegram';
import { getLang } from './i18n';
import { shouldAttemptInitDataReload } from './authRecovery';

const ENDPOINT = `${SUPABASE_URL}/functions/v1/pb-api`;

const SRC_RE = /^[a-zA-Z0-9_-]{1,40}$/;

function getBootSource(): string | null {
  try {
    const saved = sessionStorage.getItem('pb_boot_source');
    if (saved && SRC_RE.test(saved)) return saved;
  } catch {}
  try {
    const w = (window as any).Telegram?.WebApp;
    const raw = String(w?.initDataUnsafe?.start_param || new URLSearchParams(location.search).get('startapp') || '');
    let norm = '';
    if (raw.startsWith('ch_')) norm = 'viral_challenge';
    else if (raw.startsWith('room_')) norm = 'viral_room';
    else if (SRC_RE.test(raw)) norm = raw;
    if (norm) {
      try { sessionStorage.setItem('pb_boot_source', norm); } catch {}
      return norm;
    }
  } catch {}
  return null;
}

export function apiCall<T = any>(action: string, payload: Record<string, unknown> = {}, timeoutMs = 25000): Promise<T> {
  const initData = getInitData();
  const src = action === 'bootstrap' ? getBootSource() : null;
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
        body: JSON.stringify({ action, tz, lang: getLang(), ...(src ? { source: src } : {}), ...payload }),
        signal: ctrl.signal,
      });
      const j = await res.json().catch(() => ({ ok: false, error: 'bad_json' }));
      const out = j && typeof j === 'object' && !Array.isArray(j) ? { ...j, status: res.status } : j;
      if (out?.error === 'bad_init_data' && initData) {
        try {
          const rawLast = sessionStorage.getItem('pb_init_reload_at');
          const lastAt = rawLast !== null ? Number(rawLast) : null;
          if ((window as any).Telegram?.WebApp?.initData && shouldAttemptInitDataReload('bad_init_data', true, lastAt, Date.now())) {
            sessionStorage.setItem('pb_init_reload_at', String(Date.now()));
            window.location.reload();
          }
        } catch {}
      }
      return out as T;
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
