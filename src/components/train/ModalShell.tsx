import type { ReactNode } from 'react';

export function ModalShell({ children }: { children: ReactNode }) {
  return (
    <div
      style={{
        position: 'fixed', inset: 0, background: 'rgba(8,11,20,.88)', zIndex: 60,
        display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16,
      }}
    >
      <div className="card" style={{ width: '100%', maxWidth: 460, maxHeight: '92dvh', overflowY: 'auto', textAlign: 'center' }}>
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
