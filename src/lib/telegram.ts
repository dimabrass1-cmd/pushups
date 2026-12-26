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
    const isFs = Boolean(tg.isFullscreen);
    const sTop = s.top || 0;
    const cTop = c.top || 0;
    const plat = String(tg.platform || '').toLowerCase();
    const topInset = isFs
      ? (plat === 'ios'
        ? Math.max(sTop, cTop, sTop + 48, 92)
        : (plat === 'android' || plat === 'android_x'
          ? Math.max(sTop, cTop, sTop + 44, 72)
          : Math.max(sTop, cTop, 56)))
      : Math.max(sTop, cTop);
    root.style.setProperty('--tg-top-inset', `${topInset}px`);
    root.style.setProperty('--tg-bottom-inset', `${Math.max(s.bottom || 0, c.bottom || 0)}px`);
    root.style.setProperty('--tg-left-inset', `${s.left || 0}px`);
    root.style.setProperty('--tg-right-inset', `${s.right || 0}px`);
    try { document.body.classList.toggle('tg-fullscreen', isFs); } catch {}
  } catch {}
}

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

export function initTelegram() {
  const tg = getTg();
  if (!tg) return;
  try {
    consumeFullscreenHandoff();
    tg.ready();
    tg.expand();
    tg.setHeaderColor?.('#141826');
    tg.setBackgroundColor?.('#141826');
    syncTelegramInsets();
    [200, 800, 2000].forEach((ms) => setTimeout(syncTelegramInsets, ms));
    tg.onEvent?.('safeAreaChanged', syncTelegramInsets);
    tg.onEvent?.('contentSafeAreaChanged', syncTelegramInsets);
    tg.onEvent?.('viewportChanged', syncTelegramInsets);
    tg.onEvent?.('fullscreenChanged', () => {
      syncTelegramInsets();
      [120, 500, 1200].forEach((ms) => setTimeout(syncTelegramInsets, ms));
    });
    tg.onEvent?.('activated', () => {
      syncTelegramInsets();
      [300, 1000].forEach((ms) => setTimeout(syncTelegramInsets, ms));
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

    if (canRequestFs) {
      tg.onEvent?.('fullscreenFailed', (e: any) => {
        if (e?.error === 'UNSUPPORTED') fullscreenUnsupported = true;
      });
      setTimeout(tryFullscreen, 50);
      if (isDesktopClient && !tg.isFullscreen) {
        setTimeout(tryFullscreen, 700);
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

export function openInvoice(url: string, timeoutMs = 120_000): Promise<'paid' | 'cancelled' | 'failed' | 'unsupported'> {
  const tg = getTg();
  try {
    if (!tg || typeof tg.openInvoice !== 'function') return Promise.resolve('unsupported');
    return new Promise((resolve) => {
      let done = false;
      const timer = setTimeout(() => finish('failed'), Math.max(10, timeoutMs));
      function finish(result: 'paid' | 'cancelled' | 'failed' | 'unsupported') {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(result);
      }
      try {
        tg.openInvoice(url, (status: string) => {
          if (status === 'paid' || status === 'cancelled' || status === 'failed') finish(status);
          else finish('failed');
        });
      } catch {
        finish('unsupported');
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

export function setTelegramBackButtonVisible(visible: boolean): void {
  try {
    const bb = getTg()?.BackButton;
    if (!bb) return;
    if (visible) bb.show?.();
    else bb.hide?.();
  } catch {}
}

export function onTelegramBackButton(cb: () => void): () => void {
  try {
    const bb = getTg()?.BackButton;
    if (!bb || typeof bb.onClick !== 'function') return () => {};
    bb.onClick(cb);
    return () => { try { bb.offClick?.(cb); } catch {} };
  } catch { return () => {}; }
}

export function setTelegramClosingConfirmation(enabled: boolean): void {
  try {
    const tg = getTg();
    if (!tg) return;
    if (enabled) tg.enableClosingConfirmation?.();
    else tg.disableClosingConfirmation?.();
  } catch {}
}

export function setVerticalSwipesDisabled(disabled: boolean): void {
  const tg = getTg();
  if (!tg) return;
  try {
    if (disabled) tg.disableVerticalSwipes?.();
    else tg.enableVerticalSwipes?.();
  } catch {}
}

export function onTelegramEvent(event: string, cb: () => void): () => void {
  try {
    const tg = getTg();
    if (!tg || typeof tg.onEvent !== 'function') return () => {};
    tg.onEvent(event, cb);
    return () => { try { tg.offEvent?.(event, cb); } catch {} };
  } catch { return () => {}; }
}

export function getPlatform(): string {
  try {
    const plat = String(getTg()?.platform || '').trim().toLowerCase();
    if (plat && /^[a-z0-9_-]{1,24}$/.test(plat)) return plat;
  } catch {}
  try {
    const ua = typeof navigator !== 'undefined' ? String(navigator.userAgent || '') : '';
    const touchPoints = typeof navigator !== 'undefined' ? Number(navigator?.maxTouchPoints || 0) : 0;
    if (/iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && touchPoints > 1)) return 'ios';
    if (/Android/i.test(ua)) return 'android';
    return 'desktop';
  } catch { return 'desktop'; }
}

export function canAddToHomeScreen(): boolean {
  try {
    const tg = getTg();
    if (typeof tg?.addToHomeScreen !== 'function') return false;
    if (typeof tg.isVersionAtLeast === 'function' && !tg.isVersionAtLeast('8.0')) return false;
    return true;
  } catch { return false; }
}

export function addToHomeScreen(): boolean {
  try {
    if (!canAddToHomeScreen()) return false;
    getTg()!.addToHomeScreen();
    return true;
  } catch { return false; }
}

export function checkHomeScreenStatus(cb: (status: string) => void): void {
  try {
    const tg = getTg();
    if (typeof tg?.checkHomeScreenStatus !== 'function') return;
    tg.checkHomeScreenStatus((st: unknown) => {
      try { cb(typeof st === 'string' && st ? st : 'unknown'); } catch {}
    });
  } catch {}
}

export function onHomeScreenAdded(cb: () => void): () => void {
  try {
    return onTelegramEvent('homeScreenAdded', cb);
  } catch { return () => {}; }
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
