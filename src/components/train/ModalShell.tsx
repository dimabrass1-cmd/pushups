import type { CSSProperties, ReactNode } from 'react';
import { useBodyScrollLock } from '../../hooks/useBodyScrollLock';

export const SAFE_OVERLAY_PADDING_TOP = 'max(16px, calc(var(--tg-top-inset, 0px) + 8px), calc(env(safe-area-inset-top, 0px) + 8px))';
export const SAFE_OVERLAY_PADDING_BOTTOM = 'max(16px, calc(var(--tg-bottom-inset, 0px) + 8px), calc(env(safe-area-inset-bottom, 0px) + 8px))';
export const SAFE_MODAL_MAX_HEIGHT = 'max(40dvh, calc(100dvh - var(--tg-top-inset, 0px) - var(--tg-bottom-inset, 0px) - 64px))';

export function ModalShell({ children }: { children: ReactNode }) {
  useBodyScrollLock(true);
  const overlayStyle: CSSProperties = {
    position: 'fixed', inset: 0, background: 'rgba(8,11,20,.88)', zIndex: 60,
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    paddingLeft: 16, paddingRight: 16,
    paddingTop: SAFE_OVERLAY_PADDING_TOP,
    paddingBottom: SAFE_OVERLAY_PADDING_BOTTOM,
    boxSizing: 'border-box', overflowY: 'auto',
  };
  return (
    <div style={overlayStyle}>
      <div className="card" style={{ width: '100%', maxWidth: 460, maxHeight: SAFE_MODAL_MAX_HEIGHT, overflowY: 'auto', textAlign: 'center' }}>
        {children}
      </div>
    </div>
  );
}

export function StatTile({ label, value, accent }: { label: string; value: string; accent?: string }) {
  return (
    <div className="card" style={{ padding: '10px 8px', borderRadius: 16, background: 'rgba(255,255,255,.04)' }}>
      <div style={{ fontFamily: "'Rubik', sans-serif", fontSize: 24, fontWeight: 900, color: accent || '#f8fafc' }}>{value}</div>
      <div className="muted small">{label}</div>
    </div>
  );
}
