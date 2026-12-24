import { useCallback, useEffect, useRef, useState } from 'react';
import { apiCall } from '../lib/api';
import { useI18n } from '../lib/i18n';
import { DEFAULT_POLL_MAX_ATTEMPTS, decideBalancePoll, decideKnownInvoicePoll, purchaseStatusTextKey } from '../lib/purchasePolling';
import { useStore } from '../lib/store';
import { haptic, openInvoice, openTelegramLink } from '../lib/telegram';
import { useBodyScrollLock } from '../hooks/useBodyScrollLock';
import { SAFE_MODAL_MAX_HEIGHT, SAFE_OVERLAY_PADDING_BOTTOM, SAFE_OVERLAY_PADDING_TOP } from './train/ModalShell';

const BOT_LINK = 'https://t.me/pushupbattleapp_bot/pushupbattle?mode=fullscreen';

type BuyStage = 'idle' | 'creating' | 'checking';

interface DuelShopModalProps {
  open: boolean;
  onClose: () => void;
  onBalanceChange?: (n: number) => void;
}

export async function fetchInvoicePaid(payload: string | null): Promise<boolean | undefined> {
  if (!payload) return undefined;
  try {
    const r: any = await apiCall('get_duel_invoice_status', { payload }, 10000);
    if (!r?.ok) return undefined;
    if (r.paid === true) return true;
    if (r.paid === false) return false;
    return undefined;
  } catch {
    return undefined;
  }
}

export function DuelShopModal({ open, onClose, onBalanceChange }: DuelShopModalProps) {
  useBodyScrollLock(open);
  const { t: tr } = useI18n();
  const { duelTickets, getDuelTickets } = useStore();

  const [stage, setStage] = useState<BuyStage>('idle');
  const [msg, setMsg] = useState<{ tone: 'error' | 'info' | 'success'; text: string } | null>(null);
  const [showBotBtn, setShowBotBtn] = useState(false);
  const [showRefresh, setShowRefresh] = useState(false);

  const timersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  const runIdRef = useRef(0);
  const startBalanceRef = useRef(duelTickets);
  const balanceRef = useRef(duelTickets);
  const invoicePayloadRef = useRef<string | null>(null);
  const lastInvoicePaidRef = useRef<{ payload: string | null; value: boolean | undefined }>({ payload: null, value: undefined });
  const onCloseRef = useRef(onClose);
  const onBalanceChangeRef = useRef(onBalanceChange);
  const getDuelTicketsRef = useRef(getDuelTickets);
  balanceRef.current = duelTickets;
  onCloseRef.current = onClose;
  onBalanceChangeRef.current = onBalanceChange;
  getDuelTicketsRef.current = getDuelTickets;

  const clearTimers = useCallback(() => {
    timersRef.current.forEach((id) => clearTimeout(id));
    timersRef.current.clear();
  }, []);

  useEffect(() => {
    if (!open) {
      runIdRef.current++;
      invoicePayloadRef.current = null;
      lastInvoicePaidRef.current = { payload: null, value: undefined };
      clearTimers();
      setStage('idle');
      setMsg(null);
      setShowBotBtn(false);
      setShowRefresh(false);
      return;
    }
    startBalanceRef.current = balanceRef.current;
  }, [open, clearTimers]);

  useEffect(() => () => {
    runIdRef.current++;
    clearTimers();
  }, [clearTimers]);

  const handleClose = useCallback(() => {
    runIdRef.current++;
    invoicePayloadRef.current = null;
    lastInvoicePaidRef.current = { payload: null, value: undefined };
    clearTimers();
    setStage('idle');
    setMsg(null);
    setShowBotBtn(false);
    setShowRefresh(false);
    void getDuelTicketsRef.current().then((bal) => {
      if (typeof bal === 'number' && Number.isFinite(bal)) onBalanceChangeRef.current?.(bal);
    }).catch(() => {});
    onCloseRef.current();
  }, [clearTimers]);

  useEffect(() => {
    if (!open || typeof window === 'undefined') return;
    const onKeyDown = (e: KeyboardEvent) => { if (e.key === 'Escape') handleClose(); };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, handleClose]);

  const pollAfterPaid = useCallback(async (runId: number) => {
    setStage('checking');
    setShowBotBtn(false);
    setShowRefresh(false);
    setMsg({ tone: 'info', text: tr(purchaseStatusTextKey('checking', undefined)) });
    let lastInvoicePaid: boolean | undefined = undefined;

    for (let attempt = 1; attempt <= DEFAULT_POLL_MAX_ATTEMPTS; attempt++) {
      await new Promise<void>((resolve) => {
        const id = setTimeout(() => {
          timersRef.current.delete(id);
          resolve();
        }, 1500);
        timersRef.current.add(id);
      });
      if (runIdRef.current !== runId) return;
      const payload = invoicePayloadRef.current;
      const invoicePaid = await fetchInvoicePaid(payload);
      lastInvoicePaid = invoicePaid ?? lastInvoicePaid;
      lastInvoicePaidRef.current = { payload, value: lastInvoicePaid };
      const bal = await getDuelTickets();
      if (runIdRef.current !== runId) return;
      const base = {
        balance: bal,
        startBalance: startBalanceRef.current,
        attempt,
        maxAttempts: DEFAULT_POLL_MAX_ATTEMPTS,
      };
      const decision = payload
        ? decideKnownInvoicePoll({ ...base, invoicePaid, lastInvoicePaid })
        : decideBalancePoll(base);
      if (decision.action === 'success') {
        haptic('success');
        setStage('idle');
        setMsg({ tone: 'success', text: tr('tickets.buySuccess') });
        onBalanceChangeRef.current?.(decision.balance);
        return;
      }
      if (decision.action === 'pending') break;
      setMsg({ tone: 'info', text: tr(purchaseStatusTextKey('checking', lastInvoicePaid)) });
    }

    if (runIdRef.current !== runId) return;
    setStage('idle');
    setMsg({ tone: 'info', text: tr(purchaseStatusTextKey('pending', lastInvoicePaid)) });
    setShowRefresh(true);
  }, [getDuelTickets, tr]);

  const buy = useCallback(async (pack: 5 | 15) => {
    if (stage !== 'idle') return;
    clearTimers();
    const runId = ++runIdRef.current;
    setStage('creating');
    setMsg(null);
    setShowBotBtn(false);
    setShowRefresh(false);
    startBalanceRef.current = balanceRef.current;
    invoicePayloadRef.current = null;
    lastInvoicePaidRef.current = { payload: null, value: undefined };

    let r: any;
    try {
      r = await apiCall('create_duel_invoice', { pack });
    } catch {
      r = null;
    }
    if (runIdRef.current !== runId) return;

    if (!r?.ok || !r.invoiceLink) {
      setStage('idle');
      setMsg({ tone: 'error', text: tr('tickets.buyFailed') });
      return;
    }

    invoicePayloadRef.current = typeof r.payload === 'string' && r.payload ? r.payload : null;
    lastInvoicePaidRef.current = { payload: invoicePayloadRef.current, value: undefined };
    const status = await openInvoice(String(r.invoiceLink));
    if (runIdRef.current !== runId) return;

    if (status === 'unsupported') {
      setStage('idle');
      setShowBotBtn(true);
      setMsg({ tone: 'info', text: tr('tickets.onlyInTg') });
      return;
    }
    if (status === 'cancelled') {
      setStage('idle');
      return;
    }
    if (status === 'failed') {
      setStage('idle');
      setShowRefresh(true);
      setShowBotBtn(false);
      setMsg({ tone: 'error', text: tr('tickets.buyFailed') });
      return;
    }
    void pollAfterPaid(runId);
  }, [clearTimers, pollAfterPaid, stage, tr]);

  const refreshBalance = useCallback(async () => {
    if (stage === 'checking') return;
    const runId = runIdRef.current;
    setStage('checking');
    setMsg({ tone: 'info', text: tr('tickets.checkingPayment') });
    const payload = invoicePayloadRef.current;
    const prevLast = lastInvoicePaidRef.current.payload === payload
      ? lastInvoicePaidRef.current.value
      : undefined;
    const invoicePaid = await fetchInvoicePaid(payload);
    const lastInvoicePaid = invoicePaid ?? prevLast;
    lastInvoicePaidRef.current = { payload, value: lastInvoicePaid };
    const bal = await getDuelTickets();
    if (runIdRef.current !== runId) return;
    setStage('idle');
    const base = {
      balance: bal,
      startBalance: startBalanceRef.current,
      attempt: DEFAULT_POLL_MAX_ATTEMPTS,
      maxAttempts: DEFAULT_POLL_MAX_ATTEMPTS,
    };
    const decision = payload
      ? decideKnownInvoicePoll({ ...base, invoicePaid, lastInvoicePaid })
      : decideBalancePoll(base);
    if (decision.action === 'success') {
      haptic('success');
      setMsg({ tone: 'success', text: tr('tickets.buySuccess') });
      setShowRefresh(false);
      onBalanceChangeRef.current?.(decision.balance);
    } else {
      setMsg({ tone: 'info', text: tr(purchaseStatusTextKey('pending', payload ? lastInvoicePaid : invoicePaid)) });
      setShowRefresh(true);
    }
  }, [getDuelTickets, stage, tr]);

  if (!open) return null;

  const msgColor = msg?.tone === 'success' ? '#4ade80' : msg?.tone === 'error' ? '#fca5a5' : '#fcd34d';

  return (
    <div
      style={{
        position: 'fixed', inset: 0, zIndex: 80, background: 'rgba(8,11,20,.88)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        paddingLeft: 16, paddingRight: 16,
        paddingTop: SAFE_OVERLAY_PADDING_TOP,
        paddingBottom: SAFE_OVERLAY_PADDING_BOTTOM,
        boxSizing: 'border-box', overflowY: 'auto',
      }}
      onClick={(e) => { if (e.target === e.currentTarget) handleClose(); }}
    >
      <div className="card" style={{ position: 'relative', width: '100%', maxWidth: 440, maxHeight: SAFE_MODAL_MAX_HEIGHT, overflowY: 'auto', borderRadius: 22, padding: 20 }}>
        <button
          type="button"
          aria-label={tr('common.close')}
          onClick={handleClose}
          style={{
            position: 'absolute', top: 10, right: 10, width: 34, height: 34, borderRadius: 99,
            border: 'none', background: 'rgba(255,255,255,.08)', color: '#cbd5e1', fontSize: 20,
            cursor: 'pointer', lineHeight: 1,
          }}
        >
          ×
        </button>

        <div className="h2" style={{ fontSize: 20, paddingRight: 36 }}>⚡ {tr('tickets.shopTitle')}</div>

        <div className="row mt12" style={{ alignItems: 'center', gap: 8 }}>
          <span className="chip chip-gold" style={{ fontSize: 14, padding: '6px 12px' }}>
            {tr('tickets.balanceChip', { n: duelTickets })}
          </span>
        </div>

        <p className="small muted mt12" style={{ lineHeight: 1.45, marginBottom: 14 }}>
          {tr('tickets.ruleShort')}
        </p>

        <div className="col" style={{ gap: 10 }}>
          <div
            className="card"
            style={{
              padding: 14, borderRadius: 16, background: 'rgba(251,191,36,.06)',
              border: '1px solid rgba(251,191,36,.3)', display: 'flex', alignItems: 'center',
              justifyContent: 'space-between', gap: 10,
            }}
          >
            <div style={{ minWidth: 0, textAlign: 'start' }}>
              <div className="bold" style={{ fontSize: 17 }}>+5</div>
              <div className="small muted" style={{ marginTop: 2 }}>{tr('tickets.pack5Sub')}</div>
            </div>
            <button
              type="button"
              className="btn btn-gold"
              style={{ padding: '10px 14px', fontSize: 14, whiteSpace: 'nowrap' }}
              disabled={stage !== 'idle'}
              onClick={() => { void buy(5); }}
            >
              {stage === 'creating' ? tr('tickets.payingBtn') : tr('tickets.payBtn', { stars: 50 })}
            </button>
          </div>

          <div
            className="card"
            style={{
              padding: 14, borderRadius: 16, background: 'rgba(34,197,94,.07)',
              border: '1px solid rgba(34,197,94,.38)', position: 'relative',
              display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10,
            }}
          >
            <div style={{ minWidth: 0, textAlign: 'start' }}>
              <div className="row" style={{ gap: 8, alignItems: 'center' }}>
                <span className="bold" style={{ fontSize: 17 }}>+15</span>
                <span className="chip chip-green" style={{ fontSize: 11, padding: '2px 8px' }}>{tr('tickets.bestValue')}</span>
              </div>
              <div className="small muted" style={{ marginTop: 4 }}>{tr('tickets.pack15Sub')}</div>
            </div>
            <button
              type="button"
              className="btn btn-primary"
              style={{ padding: '10px 14px', fontSize: 14, whiteSpace: 'nowrap' }}
              disabled={stage !== 'idle'}
              onClick={() => { void buy(15); }}
            >
              {stage === 'creating' ? tr('tickets.payingBtn') : tr('tickets.payBtn', { stars: 120 })}
            </button>
          </div>
        </div>

        <div className="small muted center mt8" style={{ fontSize: 11.5 }}>{tr('tickets.packPriceNote')}</div>

        {msg && (
          <div
            className="card mt12 center"
            style={{ padding: '10px 12px', borderRadius: 14, background: 'rgba(255,255,255,.04)', border: '1px solid rgba(255,255,255,.1)' }}
          >
            <div className="small bold" style={{ color: msgColor, lineHeight: 1.4 }}>{msg.text}</div>
          </div>
        )}

        {showBotBtn && (
          <button
            type="button"
            className="btn btn-primary btn-block mt12"
            onClick={() => { haptic('medium'); openTelegramLink(BOT_LINK); }}
          >
            {tr('tickets.openBotBtn')}
          </button>
        )}

        {showRefresh && (
          <button
            type="button"
            className="btn btn-gold btn-block mt12"
            disabled={stage !== 'idle'}
            onClick={() => { void refreshBalance(); }}
          >
            {stage === 'checking' ? tr('tickets.checkingPayment') : tr('tickets.refreshBalance')}
          </button>
        )}

        <button
          type="button"
          className="btn btn-dark btn-block mt12"
          onClick={handleClose}
        >
          {msg?.tone === 'success' ? tr('duel.playNow') : tr('common.close')}
        </button>
      </div>
    </div>
  );
}

export default DuelShopModal;
