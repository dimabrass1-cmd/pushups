import { useCallback, useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { EXERCISE_NAMES, EXERCISE_IMG, eloTier } from '../game/config.mjs';
import { useStore } from '../lib/store';
import type { ChallengeInfo } from '../lib/types';
import { copyText, haptic, shareUrl } from '../lib/telegram';

type ExKey = 'push' | 'squat' | 'situp';
type TabKey = 'duels' | 'challenges';

const BOT_BASE = 'https://t.me/pushupbattleapp_bot/pushupbattle';

const EX_PICKER: Array<[ExKey, string]> = [
  ['push', 'Отжимания'],
  ['squat', 'Приседания'],
  ['situp', 'Пресс'],
];

function exName(ex: string): string {
  return (EXERCISE_NAMES as Record<string, string>)[ex] || 'Отжимания';
}

function exImg(ex: string): string {
  return (EXERCISE_IMG as Record<string, string>)[ex] || (EXERCISE_IMG as Record<string, string>).push;
}

function fmtDate(iso: string | undefined): string {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

function randomRoomCode(): string {
  return String(Math.floor(100000 + Math.random() * 900000));
}

function challengeStatus(c: ChallengeInfo, myId?: string) {
  const isMine = c.creatorId === myId;
  if (c.status === 'open') {
    if (!c.opponentId && !c.bestOppReps) {
      return { label: 'Ждёт друга', cls: 'chip chip-blue' };
    }
    if (c.bestOppReps > c.creatorReps) {
      return {
        label: isMine ? `Друг перебил: ${c.bestOppReps}!` : `Ты впереди: ${c.bestOppReps}!`,
        cls: isMine ? 'chip chip-gold' : 'chip chip-green',
      };
    }
    return {
      label: isMine
        ? `Друг попробовал ${c.bestOppReps} — твой результат держится`
        : `Мой лучший ${c.bestOppReps} — цель ${c.creatorReps}`,
      cls: isMine ? 'chip chip-green' : 'chip chip-blue',
    };
  }
  if (c.status === 'completed') {
    const iWon = (myId && c.winnerId === myId) || (isMine && c.bestOppReps < c.creatorReps && !c.winnerId);
    if (c.winnerName || c.winnerId) {
      const who = myId && c.winnerId === myId ? 'Победил ты!' : `Победил ${c.winnerName || 'соперник'}`;
      return { label: who, cls: iWon ? 'chip chip-green' : 'chip chip-gold' };
    }
    return { label: c.result === 'draw' ? 'Ничья' : 'Завершён', cls: 'chip' };
  }
  return { label: 'Вызов завершён', cls: 'chip' };
}

export function DuelPage({ go }: { go: (to: string) => void }) {
  const {
    profile, challenges, recentWorkouts, incomingChallenge, clearIncomingChallenge,
    createChallenge, duelHistory, refresh, pushToast,
  } = useStore();

  const [tab, setTab] = useState<TabKey>(() => (incomingChallenge ? 'challenges' : 'duels'));
  const [ex, setEx] = useState<ExKey>('push');
  const [code, setCode] = useState('');
  const [invCode, setInvCode] = useState('');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const [selectedWorkoutId, setSelectedWorkoutId] = useState<string>('');
  const [creating, setCreating] = useState(false);
  const [createdCh, setCreatedCh] = useState<ChallengeInfo | null>(null);

  const [history, setHistory] = useState<any[]>([]);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [chLimit, setChLimit] = useState(8);

  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handledStart = useRef(false);
  const historyRequested = useRef(false);

  useEffect(() => {
    if (handledStart.current) return;
    handledStart.current = true;
    try {
      const qs = new URLSearchParams(window.location.search).get('startapp');
      const saved = sessionStorage.getItem('pb_start_param');
      const sp = qs || saved || '';
      if (sp.startsWith('room_')) {
        const room = sp.slice(5).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 12);
        sessionStorage.removeItem('pb_start_param');
        if (room.length >= 3) {
          go('/train?ex=push&mode=duel&room=' + room);
          return;
        }
      }
      if (sp.startsWith('ch_')) {
        sessionStorage.removeItem('pb_start_param');
        setTab('challenges');
      }
    } catch {}
  }, [go]);

  useEffect(() => {
    if (incomingChallenge) setTab('challenges');
  }, [incomingChallenge]);

  const loadHistory = useCallback(async (force: boolean) => {
    setHistoryLoading(true);
    try {
      const rows = await duelHistory(force);
      setHistory(Array.isArray(rows) ? rows : []);
    } finally {
      setHistoryLoaded(true);
      setHistoryLoading(false);
    }
  }, [duelHistory]);

  useEffect(() => {
    if (tab !== 'duels' || historyRequested.current) return;
    historyRequested.current = true;
    void loadHistory(false);
  }, [tab, loadHistory]);

  useEffect(() => {
    if (!recentWorkouts.length) {
      setSelectedWorkoutId('');
      return;
    }
    if (!recentWorkouts.some((w) => w.id === selectedWorkoutId)) {
      setSelectedWorkoutId(recentWorkouts[0].id);
    }
  }, [recentWorkouts, selectedWorkoutId]);

  useEffect(() => () => {
    if (copyTimer.current) clearTimeout(copyTimer.current);
  }, []);

  const copyLink = useCallback(async (link: string, key: string) => {
    const ok = await copyText(link);
    haptic(ok ? 'success' : 'error');
    if (ok) {
      setCopiedKey(key);
      pushToast('Ссылка скопирована — отправь другу в Telegram', 'good');
      if (copyTimer.current) clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopiedKey(null), 2000);
    } else {
      pushToast('Не удалось скопировать — выдели ссылку вручную', 'warn');
    }
  }, [pushToast]);

  const eloForEx = ex === 'push' ? (profile?.eloPush ?? profile?.elo ?? 1000)
    : ex === 'squat' ? (profile?.eloSquat ?? 1000)
      : (profile?.eloSitup ?? 1000);
  const tier = eloTier(eloForEx);

  const invLink = invCode ? `${BOT_BASE}?startapp=room_${invCode}` : '';
  const createdLink = createdCh ? `${BOT_BASE}?startapp=${createdCh.code}` : '';

  const handleInviteFriend = (fresh = false) => {
    haptic('medium');
    const roomCode = !fresh && invCode ? invCode : randomRoomCode();
    if (roomCode !== invCode) {
      setInvCode(roomCode);
      setCopiedKey(null);
    }
    const link = `${BOT_BASE}?startapp=room_${roomCode}`;
    shareUrl(link, `Сыграем на 60 секунд в Pushup Battle? Камера посчитает честные повторения — кто больше? Заходи по ссылке:`);
  };

  const handleCreateChallenge = async () => {
    if (!selectedWorkoutId || creating) return;
    setCreating(true);
    haptic('medium');
    try {
      const ch = await createChallenge(selectedWorkoutId);
      if (ch) {
        setCreatedCh(ch);
        haptic('success');
        pushToast('Вызов создан — отправляй ссылку другу!', 'good');
      }
    } finally {
      setCreating(false);
    }
  };

  const handleRefreshChallenges = async () => {
    if (refreshing) return;
    setRefreshing(true);
    haptic('light');
    try {
      await refresh();
      pushToast('Вызовы обновлены', 'info');
    } finally {
      setRefreshing(false);
    }
  };

  const shareChallenge = (c: ChallengeInfo) => {
    const link = `${BOT_BASE}?startapp=${c.code}`;
    shareUrl(link, `Лови мой вызов: ${exName(c.exercise).toLowerCase()}, результат ${c.creatorReps} повторений! Сможешь сделать больше?`);
  };

  const renderHistoryRow = (h: any, i: number, last: boolean) => {
    const res: { label: string; cls: string; style?: CSSProperties } = h.result === 'win' ? { label: 'Победа', cls: 'chip chip-green' }
      : h.result === 'lose' ? { label: 'Поражение', cls: 'chip', style: { color: '#f87171', background: 'rgba(248,113,113,0.12)' } }
        : { label: 'Ничья', cls: 'chip chip-blue' };
    const myS = h.myScore ?? h.my_score ?? 0;
    const opS = h.oppScore ?? h.opp_score ?? 0;
    return (
      <div
        key={h.id || i}
        className="list-row"
        style={{
          display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8,
          padding: '10px 0', borderBottom: last ? 'none' : undefined,
        }}
      >
        <div className="col" style={{ minWidth: 0, flex: 1 }}>
          <div className="bold small" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            vs {h.opponentName || 'Соперник'}
          </div>
          <div className="muted small" style={{ fontSize: 11 }}>
            {exName(h.ex || h.exercise || 'push')} · {fmtDate(h.finishedAt || h.finished_at)}
          </div>
        </div>
        <div className="bold" style={{ fontSize: 16 }}>{myS} : {opS}</div>
        <span className={res.cls} style={res.style}>{res.label}</span>
      </div>
    );
  };

  const topFive = history.slice(0, 5);
  const restHistory = history.slice(5);

  return (
    <div className="page">
      <div className="seg">
        <button
          type="button"
          className={tab === 'duels' ? 'active' : ''}
          onClick={() => { haptic('light'); setTab('duels'); }}
        >
          Дуэли
        </button>
        <button
          type="button"
          className={tab === 'challenges' ? 'active' : ''}
          onClick={() => { haptic('light'); setTab('challenges'); }}
        >
          Вызовы{challenges.length ? ` (${challenges.length})` : ''}
        </button>
      </div>

      {incomingChallenge && (
        <div className="card mt12" style={{ border: '2px solid #f59e0b', background: 'linear-gradient(135deg, rgba(245,158,11,0.16), rgba(34,197,94,0.08))' }}>
          <div className="row between mb8" style={{ alignItems: 'center' }}>
            <span className="chip chip-gold">Входящий вызов</span>
            <span className="small muted">{exName(incomingChallenge.exercise)}</span>
          </div>
          <div className="row mt8" style={{ gap: 14, alignItems: 'center' }}>
            <img
              src={exImg(incomingChallenge.exercise)}
              alt={exName(incomingChallenge.exercise)}
              style={{ width: 56, height: 56, borderRadius: 12, objectFit: 'cover', flexShrink: 0 }}
            />
            <div className="col" style={{ flex: 1, minWidth: 0 }}>
              {incomingChallenge.creatorId === profile?.id ? (
                <>
                  <div className="bold" style={{ fontSize: 15 }}>Ты создал этот вызов — отправь ссылку другу</div>
                  <div className="muted small mt8">Твой результат: <b>{incomingChallenge.creatorReps}</b> повт.</div>
                </>
              ) : (
                <>
                  <div className="bold" style={{ fontSize: 16 }}>Тебя вызывает {incomingChallenge.creatorName}</div>
                  <div className="muted small mt8">Результат: <b style={{ color: '#fbbf24' }}>{incomingChallenge.creatorReps}</b> повт. — сможешь больше?</div>
                </>
              )}
            </div>
          </div>
          <div className="row mt12" style={{ gap: 8 }}>
            {incomingChallenge.creatorId === profile?.id ? (
              <button type="button" className="btn btn-gold btn-sm" style={{ flex: 1 }} onClick={() => shareChallenge(incomingChallenge)}>
                Поделиться ссылкой
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                style={{ flex: 1 }}
                onClick={() => {
                  const ch = incomingChallenge;
                  clearIncomingChallenge();
                  go('/train?ex=' + ch.exercise + '&mode=challenge&ch=' + ch.code);
                }}
              >
                Ответить на вызов
              </button>
            )}
            <button type="button" className="btn btn-dark btn-sm" onClick={() => clearIncomingChallenge()}>
              Позже
            </button>
          </div>
        </div>
      )}

      {tab === 'duels' && (
        <>
          <div className="card mt12" style={{ padding: 12 }}>
            <div className="row between mb8" style={{ alignItems: 'center' }}>
              <div className="row" style={{ gap: 8 }}>
                <span className="muted small bold">ELO</span>
                <span className="h2" style={{ fontSize: 22, color: tier.color }}>{eloForEx}</span>
              </div>
              <span className="chip" style={{ background: `${tier.color}22`, color: tier.color, border: `1px solid ${tier.color}55` }}>
                {tier.icon} {tier.name}
              </span>
            </div>
            <div className="seg">
              {EX_PICKER.map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  className={ex === key ? 'active' : ''}
                  style={{ fontSize: 12, padding: '8px 4px' }}
                  onClick={() => { haptic('light'); setEx(key); }}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <button
            type="button"
            className="btn btn-primary btn-block mt12"
            style={{ fontSize: 17, flexDirection: 'column', gap: 5, padding: '18px 16px' }}
            onClick={() => { haptic('medium'); go('/train?ex=' + ex + '&mode=ranked'); }}
          >
            <span>Сыграть сейчас</span>
            <span className="small" style={{ fontWeight: 700, color: 'rgba(8,38,18,0.82)' }}>
              Быстрый подбор соперника на рейтинг · 60 сек
            </span>
          </button>

          <button
            type="button"
            className="btn btn-secondary btn-block mt12"
            style={{ fontSize: 17, flexDirection: 'column', gap: 5, padding: '18px 16px' }}
            onClick={() => handleInviteFriend(false)}
          >
            <span>Позвать друга</span>
            <span className="small" style={{ fontWeight: 700, color: 'rgba(7,36,54,0.85)' }}>
              Ссылка создастся сама — просто отправь в Telegram
            </span>
          </button>

          {invCode && invLink && (
            <div className="card mt12" style={{ padding: 12, border: '1px solid rgba(56,189,248,0.4)', background: 'rgba(56,189,248,0.08)' }}>
              <div className="row between mb12" style={{ alignItems: 'center' }}>
                <span className="small bold">Комната готова:</span>
                <span className="chip chip-blue">Код {invCode}</span>
              </div>
              <div className="row" style={{ gap: 8 }}>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  style={{ flex: 1 }}
                  onClick={() => { haptic('medium'); go('/train?ex=' + ex + '&mode=duel&room=' + invCode + '&host=1'); }}
                >
                  Войти и ждать
                </button>
                <button
                  type="button"
                  className="btn btn-outline btn-sm"
                  style={{ flex: 1 }}
                  onClick={() => { void copyLink(invLink, 'inv'); }}
                >
                  {copiedKey === 'inv' ? 'Скопировано ✓' : 'Скопировать ссылку'}
                </button>
              </div>
              <div className="row between mt8" style={{ alignItems: 'center' }}>
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{ background: 'transparent', color: '#7dd3fc', padding: '4px 0', fontSize: 12 }}
                  onClick={() => shareUrl(invLink, `Сыграем на 60 секунд в Pushup Battle? Заходи в мою комнату ${invCode}:`)}
                >
                  Поделиться ещё раз
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{ background: 'transparent', color: '#94a3b8', padding: '4px 0', fontSize: 12 }}
                  onClick={() => handleInviteFriend(true)}
                >
                  Новая ссылка
                </button>
              </div>
            </div>
          )}

          <details className="card mt12" style={{ padding: '12px 14px' }}>
            <summary className="small bold" style={{ cursor: 'pointer', color: '#cbd5e1' }}>
              У меня есть код комнаты
            </summary>
            <div className="row mt12" style={{ gap: 8 }}>
              <input
                className="input"
                placeholder="Код комнаты, например 482910"
                value={code}
                onChange={(e) => setCode(e.target.value.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 12))}
                style={{ flex: 1, minWidth: 0 }}
                autoCapitalize="none"
                autoCorrect="off"
              />
              <button
                type="button"
                className="btn btn-secondary"
                disabled={code.length < 3}
                onClick={() => { haptic('medium'); go('/train?ex=' + ex + '&mode=duel&room=' + code); }}
              >
                Войти
              </button>
            </div>
          </details>

          <div className="card mt12" style={{ padding: '12px 14px' }}>
            <div className="row between" style={{ alignItems: 'center' }}>
              <div className="h2" style={{ fontSize: 15 }}>Последние матчи</div>
              <button
                type="button"
                className="btn btn-outline btn-sm"
                style={{ padding: '4px 10px', minHeight: 28, fontSize: 11 }}
                disabled={historyLoading}
                onClick={() => { haptic('light'); void loadHistory(true); }}
              >
                {historyLoading ? 'Загрузка…' : 'Обновить'}
              </button>
            </div>
            {topFive.length === 0 ? (
              <div className="muted small center" style={{ padding: '10px 0 4px' }}>
                {historyLoaded ? 'Пока нет матчей — сыграй первую дуэль!' : 'Загружаем историю…'}
              </div>
            ) : (
              <div className="col mt8">
                {topFive.map((h: any, i: number) => renderHistoryRow(h, i, i === topFive.length - 1 && restHistory.length === 0))}
                {restHistory.length > 0 && (
                  <details className="mt8">
                    <summary className="muted small" style={{ cursor: 'pointer' }}>
                      История матчей — показать ещё {restHistory.length}
                    </summary>
                    <div className="mt8">
                      {restHistory.map((h: any, i: number) => renderHistoryRow(h, i + 5, i === restHistory.length - 1))}
                    </div>
                  </details>
                )}
              </div>
            )}
          </div>
        </>
      )}

      {tab === 'challenges' && (
        <>
          <div className="row between mt12 mb8" style={{ alignItems: 'center' }}>
            <div className="h2" style={{ fontSize: 16 }}>Вызовы друзей</div>
            <button type="button" className="btn btn-outline btn-sm" disabled={refreshing} onClick={handleRefreshChallenges}>
              {refreshing ? 'Обновляем…' : 'Обновить'}
            </button>
          </div>

          <div className="card">
            <p className="muted small" style={{ marginTop: 0, marginBottom: 12, lineHeight: 1.45 }}>
              Сделай подход на камеру и брось вызов друзьям — они смогут ответить в любое время
            </p>
            <button
              type="button"
              className="btn btn-primary btn-block"
              style={{ fontSize: 16 }}
              onClick={() => { haptic('medium'); go('/train?ex=push&mode=free'); }}
            >
              Бросить вызов друзьям
            </button>

            {recentWorkouts.length > 0 && (
              <div className="mt12" style={{ borderTop: '1px solid rgba(255,255,255,0.08)', paddingTop: 12 }}>
                <div className="small muted mb8">Или создай вызов из уже сделанного подхода:</div>
                <select
                  className="select"
                  value={selectedWorkoutId}
                  onChange={(e) => setSelectedWorkoutId(e.target.value)}
                  style={{ width: '100%', marginBottom: 8 }}
                >
                  {recentWorkouts.map((w) => (
                    <option key={w.id} value={w.id}>
                      {exName(w.exercise)} — {w.reps} повт. ({fmtDate(w.created_at)})
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="btn btn-gold btn-sm btn-block"
                  disabled={creating || !selectedWorkoutId}
                  onClick={handleCreateChallenge}
                >
                  {creating ? 'Создаём вызов…' : 'Создать вызов из этого результата'}
                </button>
              </div>
            )}

            {createdCh && createdLink && (
              <div className="mt12 card" style={{ background: 'rgba(34,197,94,0.1)', border: '1px solid rgba(34,197,94,0.4)', padding: 12 }}>
                <div className="bold small mb8">Вызов готов! Цель — {createdCh.creatorReps} повт.</div>
                <div className="row" style={{ gap: 8 }}>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    style={{ flex: 1 }}
                    onClick={() => shareUrl(createdLink, `Бросаю тебе вызов: ${exName(createdCh.exercise).toLowerCase()} — ${createdCh.creatorReps} повторений. Побьёшь мой результат на камере?`)}
                  >
                    Отправить в Telegram
                  </button>
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => { void copyLink(createdLink, 'created'); }}>
                    {copiedKey === 'created' ? 'Скопировано ✓' : 'Скопировать'}
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="col mt12" style={{ gap: 10 }}>
            {challenges.length === 0 ? (
              <div className="card muted small center">
                Пока ни одного вызова. Сделай подход на камеру и отправь ссылку другу!
              </div>
            ) : (
              <>
                {challenges.slice(0, chLimit).map((c) => {
                  const isMine = c.creatorId === profile?.id;
                  const st = challengeStatus(c, profile?.id);
                  const canBeat = (!isMine && c.status === 'open') || Boolean(c.winnerId && c.winnerId !== profile?.id);
                  return (
                    <div key={c.id || c.code} className="card" style={{ padding: 12 }}>
                      <div className="row between mb8" style={{ alignItems: 'center', gap: 8 }}>
                        <span className="bold small" style={{ flex: 1, minWidth: 0 }}>
                          {isMine ? 'Мой вызов другу' : `Вызов от ${c.creatorName}`}
                        </span>
                        <span className={st.cls}>{st.label}</span>
                      </div>
                      <div className="row between small">
                        <span style={{ color: '#38bdf8', fontWeight: 700 }}>{exName(c.exercise)}</span>
                        <span className="muted" style={{ fontSize: 11 }}>{fmtDate(c.createdAt)}</span>
                      </div>
                      <div className="bold mt8" style={{ fontSize: 14 }}>
                        {isMine
                          ? `Я: ${c.creatorReps} · Друг: ${c.bestOppReps}`
                          : `Цель: ${c.creatorReps} · Мой лучший: ${c.bestOppReps}`}
                      </div>
                      {(isMine && c.status === 'open') || canBeat ? (
                        <div className="row mt12" style={{ gap: 8 }}>
                          {isMine && c.status === 'open' && (
                            <button type="button" className="btn btn-outline btn-sm" style={{ flex: 1 }} onClick={() => shareChallenge(c)}>
                              Поделиться
                            </button>
                          )}
                          {canBeat && (
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              style={{ flex: 1 }}
                              onClick={() => { haptic('medium'); go('/train?ex=' + c.exercise + '&mode=challenge&ch=' + c.code); }}
                            >
                              Ответить
                            </button>
                          )}
                        </div>
                      ) : null}
                    </div>
                  );
                })}
                {challenges.length > chLimit && (
                  <button
                    type="button"
                    className="btn btn-dark btn-block btn-sm"
                    onClick={() => { haptic('light'); setChLimit((n) => n + 8); }}
                  >
                    Показать ещё ({challenges.length - chLimit})
                  </button>
                )}
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}

export default DuelPage;
