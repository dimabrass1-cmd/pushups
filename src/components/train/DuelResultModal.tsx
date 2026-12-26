import { Mascot } from '../../game/mascot';
import { haptic } from '../../lib/telegram';
import { allowedAvatarImgSrc } from '../../lib/avatarUrl';
import type { Profile } from '../../lib/types';
import type { DuelResultState, Mode } from '../../game/trainUtils';
import { ModalShell } from './ModalShell';

type TranslateFn = (key: string, params?: Record<string, string | number>, defaultValue?: string) => string;

interface Props {
  tr: TranslateFn;
  duelResult: DuelResultState;
  profile: Profile | null;
  mode: Mode;
  duelTickets: number;
  streakGrew: boolean;
  streakNow: number;
  xpDelta: number;
  coinsDelta: number;
  myName: string;
  oppDisplayName: string;
  oppAvatarSrc?: string | null;
  clearRoundTimers: () => void;
  prepareAnotherRound: () => void;
  onStartBotMatch: () => Promise<void>;
  destroyConnAndPeer: () => void;
  setOppConnected: (v: boolean) => void;
  setConnState: (state: 'idle') => void;
  setOppName: (v: string) => void;
  setOppAvatar: (v: string | null) => void;
  setOppElo: (v: number | null) => void;
  onStartSearch: () => Promise<void>;
  onBuyTickets: () => void;
  go: (to: string) => void;
}

export function DuelResultModal({
  tr, duelResult, profile, mode, duelTickets, streakGrew, streakNow, xpDelta, coinsDelta,
  myName, oppDisplayName, oppAvatarSrc, clearRoundTimers, prepareAnotherRound, onStartBotMatch,
  destroyConnAndPeer, setOppConnected, setConnState, setOppName, setOppAvatar, setOppElo,
  onStartSearch, onBuyTickets, go,
}: Props) {
  const safeOppAvatarSrc = allowedAvatarImgSrc(oppAvatarSrc);
  return (
    <ModalShell>
      <Mascot size={150} mood={duelResult.outcome === 'win' ? 'hype' : duelResult.outcome === 'lose' ? 'sad' : 'happy'} line={duelResult.title} />
      <h2 className="h1 mt12" style={{ color: duelResult.outcome === 'win' ? '#4ade80' : duelResult.outcome === 'lose' ? '#fca5a5' : '#fcd34d' }}>{duelResult.title}</h2>
      <div className="small muted mt8">{duelResult.subtitle}</div>
      {duelResult.forfeit && (
        <div className="small muted mt8" dir="auto" style={{ lineHeight: 1.4, color: '#93c5fd' }}>{tr('auto.train.forfeitReportNote', undefined, 'Соперник не передал свой отчёт — итог засчитан по твоему отчёту (счёт не изменён)')}</div>
      )}

      {duelResult.confirmed && profile?.streakToday && (
        <div
          className="card mt12"
          style={{
            textAlign: 'center', padding: '12px 14px',
            background: 'linear-gradient(135deg, rgba(251,191,36,.16), rgba(34,197,94,.14)), rgba(28,38,56,.95)',
            border: '1px solid rgba(251,191,36,.45)',
          }}
        >
          <div className="bold" style={{ fontSize: 17, color: '#fbbf24' }}>
            {streakGrew ? tr('train.ceremonyStreakGrew', { n: streakNow }) : tr('train.ceremonyStreakKept', { n: streakNow })}
          </div>
          {(xpDelta > 0 || coinsDelta > 0) && (
            <div className="row center mt8" style={{ justifyContent: 'center', gap: 8, flexWrap: 'wrap' }}>
              {xpDelta > 0 && <span className="chip chip-blue">+{xpDelta} XP</span>}
              {coinsDelta > 0 && <span className="chip chip-gold">+{coinsDelta} 💰</span>}
            </div>
          )}
          <div className="small muted" style={{ marginTop: 8 }}>{tr('train.ceremonyTomorrow')}</div>
        </div>
      )}

      <div className="card mt16" style={{ padding: 16, background: 'rgba(255,255,255,.04)' }}>
        <div className="row between">
          <div className="col center" style={{ flex: 1 }}>
            <div className="small muted">{myName}</div>
            <div style={{ fontFamily: "'Rubik', sans-serif", fontSize: 44, fontWeight: 900, color: '#4ade80' }}>{duelResult.myScore}</div>
          </div>
          <div className="h1 muted">:</div>
          <div className="col center" style={{ flex: 1 }}>
            {safeOppAvatarSrc && (
              <img
                src={safeOppAvatarSrc}
                alt=""
                referrerPolicy="no-referrer"
                decoding="async"
                style={{ width: 56, height: 56, borderRadius: '50%', objectFit: 'cover', marginBottom: 6, border: '2px solid rgba(56,189,248,.5)' }}
              />
            )}
            <div className="small muted">{oppDisplayName}</div>
            <div style={{ fontFamily: "'Rubik', sans-serif", fontSize: 44, fontWeight: 900, color: '#38bdf8' }}>{duelResult.oppScore}</div>
          </div>
        </div>
      </div>

      <div className="mt12">
        {duelResult.confirmed && (
          <div>
            <span className="chip chip-green">{tr('auto.train.eloConfirmedByServer', undefined, 'Рейтинг подтверждён сервером')}</span>
            <div className="mt8 bold" style={{ fontSize: 20, color: (duelResult.delta || 0) >= 0 ? '#4ade80' : '#f87171' }}>
              {(duelResult.delta || 0) >= 0 ? `+${duelResult.delta || 0}` : String(duelResult.delta)}
              {duelResult.newElo !== undefined ? ` · ELO ${duelResult.newElo}` : ''}
            </div>
          </div>
        )}
        {duelResult.eloPending && !duelResult.confirmed && (
          <div className="small muted">{tr('auto.train.eloWaitingConfirm', undefined, '⏳ Отправляем счёт и ждём подтверждения соперника (до 15 сек)…')}</div>
        )}
        {duelResult.eloFailed && !duelResult.confirmed && (
          <div className="small" style={{ color: '#fcd34d' }}>{tr('auto.train.eloNotConfirmedYet', undefined, 'Сервер пока не подтвердил рейтинг — результат дуэли записан на экране, проверь историю позже.')}</div>
        )}
      </div>

      {mode === 'ranked' && (
        duelResult.dailyFree ? (
          <div className="card mt12" style={{ padding: '10px 12px', background: 'rgba(255,255,255,.04)' }}>
            <div className="small bold" style={{ color: '#86efac' }}>{tr('train.freeDailyBotNote')}</div>
          </div>
        ) : (
          <div className="card mt12" style={{ padding: '10px 12px', background: 'rgba(251,191,36,.06)', border: '1px solid rgba(251,191,36,.28)' }}>
            {!duelResult.eloPending && (
              <div className="small bold" style={{ color: duelResult.outcome === 'win' ? '#4ade80' : duelResult.outcome === 'lose' ? '#fca5a5' : '#fcd34d' }}>
                {duelResult.outcome === 'win' ? tr('tickets.settleWin') : duelResult.outcome === 'draw' ? tr('tickets.settleDraw') : tr('tickets.settleLose')}
              </div>
            )}
            <div className="small muted mt8" style={{ marginTop: duelResult.eloPending ? 0 : 6 }}>
              {tr('tickets.balanceNow', { n: duelResult.ticketsLeft ?? duelTickets })}
            </div>
          </div>
        )
      )}

      <div className="col mt16" style={{ gap: 8 }}>
        {mode === 'ranked' ? (
          duelResult.dailyFree ? (
            <>
              <button
                className="btn btn-gold btn-block"
                onClick={() => {
                  clearRoundTimers();
                  prepareAnotherRound();
                  void onStartBotMatch();
                }}
              >
                {tr('train.botNowBtn')}
              </button>
              <button
                className="btn btn-secondary btn-block"
                onClick={() => {
                  clearRoundTimers();
                  destroyConnAndPeer();
                  setOppConnected(false);
                  setConnState('idle');
                  prepareAnotherRound();
                  void onStartSearch();
                }}
              >
                {tr('train.findOpponent')}
              </button>
            </>
          ) : (
          <>
            {((duelResult.ticketsLeft ?? duelTickets) > 0) ? (
              <>
                <button
                  className="btn btn-gold btn-block"
                  onClick={() => {
                    clearRoundTimers();
                    destroyConnAndPeer();
                    setOppConnected(false);
                    setConnState('idle');
                    setOppName('');
                    setOppAvatar(null);
                    setOppElo(null);
                    prepareAnotherRound();
                    void onStartSearch();
                  }}
                >
                  {tr('tickets.playAgainTicket')}
                </button>
                {duelResult.isBot && (
                  <button
                    className="btn btn-secondary btn-block"
                    onClick={() => {
                      clearRoundTimers();
                      prepareAnotherRound();
                      void onStartBotMatch();
                    }}
                  >
                    {tr('tickets.rematchBot')}
                  </button>
                )}
              </>
            ) : (
              <button className="btn btn-gold btn-block" onClick={() => { haptic('light'); onBuyTickets(); }}>
                {tr('tickets.buyToPlay')}
              </button>
            )}
          </>
          )
        ) : (
          <button className="btn btn-primary btn-block" onClick={prepareAnotherRound}>{tr('auto.train.anotherRound', undefined, 'Ещё раунд')}</button>
        )}
        <div className="row" style={{ gap: 8 }}>
          <button className="btn btn-dark btn-sm" style={{ flex: 1 }} onClick={() => { destroyConnAndPeer(); go('/duel'); }}>
            {tr('auto.train.toDuelWithFriend', undefined, 'В дуэль с другом')}
          </button>
          <button className="btn btn-dark btn-sm" style={{ flex: 1 }} onClick={() => go('/')}>{tr('train.toHome')}</button>
        </div>
      </div>
    </ModalShell>
  );
}
