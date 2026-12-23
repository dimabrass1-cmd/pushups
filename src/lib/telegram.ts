export function getTg(): any {
  return (window as any).Telegram?.WebApp || null;
}

function syncTelegramInsets() {
  try {
    const tg = getTg();
    const root = document.documentElement;
    if (!tg) return;
    const s = tg.safeAreaInset || {};
    const c = tg.contentSafeAreaInset || {};
    root.style.setProperty('--tg-top-inset', `${Math.max(s.top || 0, c.top || 0)}px`);
    root.style.setProperty('--tg-bottom-inset', `${Math.max(s.bottom || 0, c.bottom || 0)}px`);
    root.style.setProperty('--tg-left-inset', `${s.left || 0}px`);
    root.style.setProperty('--tg-right-inset', `${s.right || 0}px`);
  } catch {}
}

const FS_RELAUNCH_TS_KEY = 'pb_fs_relaunch_ts';
const FS_HANDOFF_KEY = 'pb_fs_handoff';

function consumeFullscreenHandoff() {
  try {
    const raw = localStorage.getItem(FS_HANDOFF_KEY);
    if (!raw) return;
    localStorage.removeItem(FS_HANDOFF_KEY);
    const data = JSON.parse(raw);
    if (!data || Date.now() - Number(data.ts || 0) > 20000) return;
    if (typeof data.sp === 'string' && data.sp) {
      sessionStorage.setItem('pb_start_param', data.sp);
    }
    if (typeof data.hash === 'string' && data.hash.startsWith('#/') && data.hash !== location.hash) {
      history.replaceState(null, '', location.pathname + (location.search || '') + data.hash);
    }
  } catch {}
}

function setFsDebug(text: string) {
  try {
    let el = document.getElementById('pb-fs-debug') as HTMLDivElement | null;
    if (!text) { el?.remove(); return; }
    if (!el) {
      el = document.createElement('div');
      el.id = 'pb-fs-debug';
      el.style.cssText = 'position:fixed;left:4px;bottom:76px;z-index:9999;font:11px monospace;color:#0f0;background:rgba(0,0,0,.7);padding:2px 5px;border-radius:4px;pointer-events:none';
      document.body.appendChild(el);
    }
    el.textContent = text;
  } catch {}
}

function relaunchToNativeFullscreen(tg: any) {
  try {
    if (!tg || !tg.initData || tg.isFullscreen || typeof tg.openTelegramLink !== 'function') {
      setFsDebug(`rel-skip init=${!!tg?.initData} fs=${tg?.isFullscreen} open=${typeof tg?.openTelegramLink}`);
      return;
    }
    try {
      const last = Number(localStorage.getItem(FS_RELAUNCH_TS_KEY) || '0');
      if (Date.now() - last < 20000) {
        setFsDebug('rel-skip recent ts');
        return;
      }
      localStorage.setItem(FS_RELAUNCH_TS_KEY, String(Date.now()));
    } catch {}

    let sp = '';
    try { sp = tg.initDataUnsafe?.start_param || ''; } catch {}
    if (!sp) {
      try { sp = new URLSearchParams(location.search).get('startapp') || sessionStorage.getItem('pb_start_param') || ''; } catch {}
    }

    try {
      localStorage.setItem(FS_HANDOFF_KEY, JSON.stringify({
        hash: location.hash && location.hash.startsWith('#/') ? location.hash : '',
        sp,
        ts: Date.now(),
      }));
    } catch {}

    const url = sp
      ? `https://t.me/pushupbattleapp_bot?startapp=${encodeURIComponent(sp)}&mode=fullscreen`
      : 'https://t.me/pushupbattleapp_bot?startapp=&mode=fullscreen';

    setFsDebug(`rel-call sp=${sp.slice(0, 12)}`);

    try { tg.onEvent?.('deactivated', () => { setTimeout(() => { try { tg.close(); } catch {} }, 600); }); } catch {}

    try { tg.openTelegramLink(url); setFsDebug('rel-open-called'); } catch (err: any) { setFsDebug('rel-err ' + String(err?.message || err).slice(0, 40)); }
    setTimeout(() => {
      try { if (!tg.isFullscreen) tg.close(); } catch {}
    }, 3500);
  } catch (err: any) {
    setFsDebug('rel-outer-err ' + String(err?.message || err).slice(0, 40));
  }
}

export function initTelegram() {
  const tg = getTg();
  if (!tg) return;
  try {
    consumeFullscreenHandoff();
    tg.ready();
    tg.expand();
    tg.setHeaderColor?.('#141826');
    tg.setBackgroundColor?.('#141826');
    tg.disableVerticalSwiping?.();

    syncTelegramInsets();
    tg.onEvent?.('safeAreaChanged', syncTelegramInsets);
    tg.onEvent?.('contentSafeAreaChanged', syncTelegramInsets);
    tg.onEvent?.('viewportChanged', syncTelegramInsets);
    tg.onEvent?.('fullscreenChanged', () => {
      syncTelegramInsets();
      setTimeout(syncTelegramInsets, 450);
    });

    let fullscreenUnsupported = false;
    let tapAttempts = 0;
    const canRequestFs = typeof tg.requestFullscreen === 'function';
    const platform = String(tg.platform || '').toLowerCase();
    const isDesktopClient = platform === 'tdesktop' || platform === 'macos' || platform === 'linux';
    const tryFullscreen = () => {
      if (!canRequestFs || fullscreenUnsupported || tg.isFullscreen) return;
      try { tg.requestFullscreen(); } catch {}
    };

    setFsDebug(`init plat=${platform} canFs=${canRequestFs} fs=${tg.isFullscreen} init=${!!tg.initData}`);

    if (canRequestFs) {
      tg.onEvent?.('fullscreenFailed', (e: any) => {
        if (e?.error === 'UNSUPPORTED') fullscreenUnsupported = true;
        setFsDebug(`fs-fail ${e?.error || 'unknown'} plat=${platform} fs=${tg.isFullscreen}`);
        if (e?.error && e.error !== 'ALREADY_FULLSCREEN' && tg.initData) {
          relaunchToNativeFullscreen(tg);
        }
      });
      setTimeout(tryFullscreen, 50);
      if (isDesktopClient) {
        setFsDebug(`desk-init plat=${platform} fs=${tg.isFullscreen} init=${!!tg.initData}`);
        setTimeout(() => {
          if (!tg.isFullscreen) relaunchToNativeFullscreen(tg);
        }, 900);
      }
      const onTap = () => {
        if (fullscreenUnsupported || tg.isFullscreen) {
          window.removeEventListener('pointerdown', onTap);
          return;
        }
        if (tapAttempts >= 3) {
          window.removeEventListener('pointerdown', onTap);
          return;
        }
        tapAttempts++;
        tryFullscreen();
      };
      window.addEventListener('pointerdown', onTap, { passive: true });
    }

    if (tg.initData) {
      try { sessionStorage.setItem('pb_tg_initdata', tg.initData); } catch {}
    }
  } catch {}
}

export function getInitData(): string {
  const tg = getTg();
  try {
    if (tg?.initData) {
      sessionStorage.setItem('pb_tg_initdata', tg.initData);
      return String(tg.initData);
    }
  } catch {}
  try { return sessionStorage.getItem('pb_tg_initdata') || ''; } catch { return ''; }
}

function isConsumed(sp: string): boolean {
  try { return sessionStorage.getItem('pb_start_consumed') === sp; } catch { return false; }
}

export function getStartParam(): string {
  const tg = getTg();
  let sp = '';
  try {
    const raw = tg?.initDataUnsafe?.start_param;
    if (raw && typeof raw === 'string') sp = raw;
  } catch {}
  if (!sp) {
    try { sp = new URLSearchParams(location.search).get('startapp') || ''; } catch {}
  }
  if (!sp) {
    try { sp = sessionStorage.getItem('pb_start_param') || ''; } catch {}
  }
  if (sp && isConsumed(sp)) return '';
  if (sp) {
    try { sessionStorage.setItem('pb_start_param', sp); } catch {}
  }
  return sp;
}

export function clearStartParam() {
  try {
    const tgSp = (() => { try { return getTg()?.initDataUnsafe?.start_param || ''; } catch { return ''; } })();
    const sp = tgSp || sessionStorage.getItem('pb_start_param') || new URLSearchParams(location.search).get('startapp') || '';
    if (sp) sessionStorage.setItem('pb_start_consumed', sp);
    sessionStorage.removeItem('pb_start_param');
  } catch {}
  try {
    const u = new URL(location.href);
    if (u.searchParams.has('startapp')) {
      u.searchParams.delete('startapp');
      history.replaceState(null, '', u.pathname + u.search + u.hash);
    }
  } catch {}
}

export function isTelegram(): boolean {
  return Boolean(getInitData() || getTg()?.initDataUnsafe?.user?.id);
}

export function tgUserName(): string | null {
  try {
    const u = getTg()?.initDataUnsafe?.user;
    return u ? (u.first_name || u.username || null) : null;
  } catch { return null; }
}

export function haptic(kind: 'light' | 'medium' | 'heavy' | 'success' | 'error' | 'warning' = 'medium') {
  try {
    const hf = getTg()?.HapticFeedback;
    if (!hf) return;
    if (kind === 'success' || kind === 'error' || kind === 'warning') hf.notificationOccurred(kind);
    else hf.impactOccurred(kind);
  } catch {}
}

export function openExternal(url: string) {
  const tg = getTg();
  try {
    if (tg?.openLink) { tg.openLink(url); return; }
  } catch {}
  window.open(url, '_blank');
}

export function openTelegramLink(url: string) {
  const tg = getTg();
  try {
    if (tg?.openTelegramLink) { tg.openTelegramLink(url); return; }
  } catch {}
  openExternal(url);
}

export function openInvoice(url: string): Promise<'paid' | 'cancelled' | 'failed' | 'unsupported'> {
  const tg = getTg();
  try {
    if (!tg || typeof tg.openInvoice !== 'function') return Promise.resolve('unsupported');
    return new Promise((resolve) => {
      try {
        tg.openInvoice(url, (status: string) => {
          if (status === 'paid' || status === 'cancelled' || status === 'failed') resolve(status);
          else resolve('failed');
        });
      } catch {
        resolve('unsupported');
      }
    });
  } catch {
    return Promise.resolve('unsupported');
  }
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch { return false; }
  }
}

export function shareUrl(url: string, text: string) {
  const tg = getTg();
  const full = `https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(text)}`;
  try {
    if (tg?.openTelegramLink) { tg.openTelegramLink(full); return; }
  } catch {}
  try {
    window.open(full, '_blank');
  } catch {}
}
