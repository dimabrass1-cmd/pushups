import { useCallback, useEffect, useRef, useState } from 'react';
import { Mascot } from '../game/mascot';
import { EXERCISE_NAMES, EXERCISE_IMG, eloTier } from '../game/config.mjs';
import { useStore } from '../lib/store';
import type { ChallengeInfo } from '../lib/types';
import { copyText, haptic, shareUrl } from '../lib/telegram';

type ExKey = 'push' | 'squat' | 'situp';
type TabKey = 'duels' | 'challenges';

const BOT_BASE = 'https://t.me/pushupbattleapp_bot/pushupbattle';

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
  const [refreshing, setRefreshing] = useState(false);

  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handledStart = useRef(false);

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

  useEffect(() => {
    let alive = true;
    duelHistory().then((rows) => {
      if (!alive) return;
      setHistory(Array.isArray(rows) ? rows : []);
      setHistoryLoaded(true);
    });
    return () => { alive = false; };
  }, [duelHistory]);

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
      if (copyTimer.current) clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopiedKey(null), 2000);
    } else {
      pushToast('Не удалось скопировать — выдели ссылку вручную', 'warn');
    }
  }, [pushToast]);

  const eloForEx = ex === 'push' ? (profile?.eloPush ?? 1000) : ex === 'squat' ? (profile?.eloSquat ?? 1000) : (profile?.eloSitup ?? 1000);
  const tier = eloTier(eloForEx);

  const invLink = invCode ? `${BOT_BASE}?startapp=room_${invCode}` : '';
  const createdLink = createdCh ? `${BOT_BASE}?startapp=${createdCh.code}` : '';

  const handleCreateChallenge = async () => {
    if (!selectedWorkoutId || creating) return;
    setCreating(true);
    haptic('medium');
    const ch = await createChallenge(selectedWorkoutId);
    setCreating(false);
    if (ch) {
      setCreatedCh(ch);
      haptic('success');
      pushToast('Вызов создан — отправляй ссылку другу!', 'good');
    }
  };

  const handleRefreshChallenges = async () => {
    if (refreshing) return;
    setRefreshing(true);
    haptic('light');
    try {
      await refresh();
      pushToast('Вызовы обновлены — проверяем, не ответил ли друг', 'info');
    } finally {
      setRefreshing(false);
    }
  };

  const shareChallenge = (c: ChallengeInfo) => {
    const link = `${BOT_BASE}?startapp=${c.code}`;
    shareUrl(link, `Лови мой вызов: ${exName(c.exercise).toLowerCase()}, результат ${c.creatorReps} повторений! Сможешь сделать больше?`);
  };

  const renderExercisePicker = () => (
    <div className="seg" style={{ marginBottom: 12 }}>
      {([
        ['push', 'Отжимания'],
        ['squat', 'Приседания'],
        ['situp', 'Корпус'],
      ] as Array<[ExKey, string]>).map(([key, label]) => (
        <button
          key={key}
          type="button"
          className={'btn btn-sm' + (ex === key ? ' btn-primary' : '')}
          style={{ flex: 1, ...(ex === key ? {} : { background: 'transparent', color: 'inherit' }) }}
          onClick={() => { haptic('light'); setEx(key); }}
        >
          {label}
        </button>
      ))}
    </div>
  );

  return (
    <div className="page">
      <div className="card" style={{ background: 'linear-gradient(135deg, rgba(34,197,94,0.14), rgba(56,189,248,0.08) 60%, rgba(20,24,38,0.95))', border: '1px solid rgba(56,189,248,0.28)' }}>
        <div className="row between" style={{ gap: 12, alignItems: 'center' }}>
          <div className="col" style={{ flex: 1, minWidth: 0 }}>
            <div className="h1" style={{ fontSize: 23 }}>Сразись и победи!</div>
            <div className="muted small mt8" style={{ lineHeight: 1.45 }}>
              Живая дуэль на 60 секунд, рейтинг ELO или асинхронный вызов другу в удобное время
            </div>
          </div>
          <Mascot equipped={profile?.equipped} size={92} mood="hype" />
        </div>
      </div>

      {incomingChallenge && (
        <div className="card mt12" style={{ border: '2px solid #f59e0b', background: 'linear-gradient(135deg, rgba(245,158,11,0.16), rgba(34,197,94,0.08))' }}>
          <div className="row between mb8" style={{ alignItems: 'center' }}>
            <span className="chip chip-gold">⚔️ Входящий вызов</span>
            <span className="small muted">{exName(incomingChallenge.exercise)}</span>
          </div>
          <div className="row mt8" style={{ gap: 14, alignItems: 'center' }}>
            <img
              src={exImg(incomingChallenge.exercise)}
              alt={exName(incomingChallenge.exercise)}
              style={{ width: 64, height: 64, borderRadius: 14, objectFit: 'cover', flexShrink: 0 }}
            />
            <div className="col" style={{ flex: 1, minWidth: 0 }}>
              {incomingChallenge.creatorId === profile?.id ? (
                <>
                  <div className="bold" style={{ fontSize: 16 }}>Ты создал этот вызов — отправь ссылку другу</div>
                  <div className="muted small mt8">Твой результат: <b>{incomingChallenge.creatorReps}</b> повт.</div>
                </>
              ) : (
                <>
                  <div className="bold" style={{ fontSize: 17 }}>Тебя вызывает {incomingChallenge.creatorName}!!</div>
                  <div className="muted small mt8">Результат соперника: <b style={{ color: '#fbbf24', fontSize: 15 }}>{incomingChallenge.creatorReps}</b> повт. — сможешь больше?</div>
                </>
              )}
            </div>
          </div>
          <div className="row mt12" style={{ gap: 8 }}>
            {incomingChallenge.creatorId === profile?.id ? (
              <button type="button" className="btn btn-gold" style={{ flex: 1 }} onClick={() => shareChallenge(incomingChallenge)}>
                Поделиться ссылкой
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-primary"
                style={{ flex: 1 }}
                onClick={() => {
                  const ch = incomingChallenge;
                  clearIncomingChallenge();
                  go('/train?ex=' + ch.exercise + '&mode=challenge&ch=' + ch.code);
                }}
              >
                Принять вызов и сделать больше
              </button>
            )}
            <button type="button" className="btn btn-secondary" onClick={() => clearIncomingChallenge()}>
              Позже
            </button>
          </div>
        </div>
      )}

      <div className="seg mt12">
        <button
          type="button"
          className={'btn' + (tab === 'duels' ? ' btn-primary' : '')}
          style={{ flex: 1, ...(tab === 'duels' ? {} : { background: 'transparent', color: 'inherit' }) }}
          onClick={() => { haptic('light'); setTab('duels'); }}
        >
          Дуэли
        </button>
        <button
          type="button"
          className={'btn' + (tab === 'challenges' ? ' btn-primary' : '')}
          style={{ flex: 1, ...(tab === 'challenges' ? {} : { background: 'transparent', color: 'inherit' }) }}
          onClick={() => { haptic('light'); setTab('challenges'); }}
        >
          Вызовы{challenges.length ? ` (${challenges.length})` : ''}
        </button>
      </div>

      {tab === 'duels' && (
        <>
          <div className="card mt12" style={{ border: '1px solid rgba(34,197,94,0.55)', background: 'linear-gradient(160deg, rgba(34,197,94,0.12), rgba(56,189,248,0.06))' }}>
            <div className="row between mb8" style={{ alignItems: 'center' }}>
              <div className="h2">🏆 Рейтинговый бой</div>
              <span className="chip" style={{ background: `${tier.color}22`, color: tier.color, border: `1px solid ${tier.color}66` }}>
                {tier.icon} {tier.name}
              </span>
            </div>
            <div className="muted small mb12">Рейтинговый подбор работает по ELO выбранного упражнения</div>
            {renderExercisePicker()}
            <div className="row between center card" style={{ background: 'rgba(0,0,0,0.22)', marginBottom: 14, padding: 12 }}>
              <span className="muted small">Твоё ELO сейчас</span>
              <b style={{ fontSize: 26, color: tier.color }}>{eloForEx}</b>
            </div>
            <button
              type="button"
              className="btn btn-primary btn-block"
              onClick={() => { haptic('medium'); go('/train?ex=' + ex + '&mode=ranked'); }}
            >
              Рейтинговый подбор
            </button>
            <p className="muted small mt8" style={{ margin: '10px 0 0', lineHeight: 1.45 }}>
              Подберём соперника близкого рейтинга. Победа меняет ELO на сервере — только при подтверждении обоих игроков.
            </p>
          </div>

          <div className="card mt12">
            <div className="h2 mb8">⚡ Дуэль с другом в реальном времени</div>
            <p className="muted small mb12" style={{ marginTop: 0 }}>
              Соревнования на 60 секунд в одной комнате: камера считает у обоих, ссылка зовёт друга за пару секунд.
            </p>
            {renderExercisePicker()}
            <div className="row" style={{ gap: 8 }}>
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
                style={code.length < 3 ? { opacity: 0.45 } : undefined}
                onClick={() => { haptic('medium'); go('/train?ex=' + ex + '&mode=duel&room=' + code); }}
              >
                Войти
              </button>
            </div>
            <button
              type="button"
              className="btn btn-dark btn-block mt12"
              onClick={() => {
                haptic('medium');
                const newCode = randomRoomCode();
                go('/train?ex=' + ex + '&mode=duel&room=' + newCode + '&host=1');
              }}
            >
              Создать свою комнату
            </button>

            <div className="mt16" style={{ borderTop: '1px dashed rgba(255,255,255,0.14)', paddingTop: 14 }}>
              <div className="bold small mb8">Сначала отправить ссылку другу</div>
              {!invCode ? (
                <button type="button" className="btn btn-outline btn-block btn-sm" onClick={() => { haptic('light'); setInvCode(randomRoomCode()); }}>
                  Придумать ссылку-приглашение
                </button>
              ) : (
                <div>
                  <div className="small muted mb8">Код комнаты: <b style={{ color: '#38bdf8', letterSpacing: 1 }}>{invCode}</b></div>
                  <div className="small" style={{ wordBreak: 'break-all', background: 'rgba(0,0,0,0.3)', padding: 10, borderRadius: 10, fontFamily: 'monospace' }}>
                    {invLink}
                  </div>
                  <div className="col mt8" style={{ gap: 8 }}>
                    <button
                      type="button"
                      className="btn btn-primary btn-block btn-sm"
                      onClick={() => shareUrl(invLink, 'Сыграем в отжимания на 60 секунд? Камера посчитает честные повторения — кто больше?')}
                    >
                      Отправить другу в Telegram
                    </button>
                    <div className="row" style={{ gap: 8 }}>
                      <button type="button" className="btn btn-secondary btn-sm" style={{ flex: 1 }} onClick={() => copyLink(invLink, 'inv')}>
                        {copiedKey === 'inv' ? 'Скопировано ✓' : 'Скопировать ссылку'}
                      </button>
                      <button
                        type="button"
                        className="btn btn-dark btn-sm"
                        style={{ flex: 1 }}
                        onClick={() => { haptic('medium'); go('/train?ex=' + ex + '&mode=duel&room=' + invCode + '&host=1'); }}
                      >
                        Перейти в комнату
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
            <p className="muted small" style={{ marginBottom: 0, fontSize: 12 }}>
              Ссылку можно открыть и просто в браузере — но лучше всего работает внутри Telegram Mini App.
            </p>
          </div>

          <div className="card mt12">
            <div className="row between mb12" style={{ alignItems: 'center' }}>
              <div className="h2">Последние дуэли</div>
              {history.length > 0 && <span className="small muted">до 8 игр</span>}
            </div>
            {history.length === 0 ? (
              <div className="muted small center" style={{ padding: '10px 0' }}>
                {historyLoaded ? 'Проведи первую дуэль — Огурчик уже точит реванш' : 'Загружаем историю боёв…'}
              </div>
            ) : (
              <div className="col" style={{ gap: 8 }}>
                {history.slice(0, 8).map((h: any, i: number) => {
                  const res = h.result === 'win' ? { label: 'Победа', cls: 'chip chip-green' }
                    : h.result === 'lose' ? { label: 'Поражение', cls: 'chip', style: { color: '#f87171', background: 'rgba(248,113,113,0.12)' } }
                    : { label: 'Ничья', cls: 'chip chip-blue' };
                  const myS = h.myScore ?? h.my_score ?? 0;
                  const opS = h.oppScore ?? h.opp_score ?? 0;
                  return (
                    <div key={h.id || i} className="list-row" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, padding: '10px 0', borderBottom: i === Math.min(history.length, 8) - 1 ? 'none' : undefined }}>
                      <div className="col" style={{ minWidth: 0, flex: 1 }}>
                        <div className="bold small" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          vs {h.opponentName || 'Соперник'}
                        </div>
                        <div className="muted small" style={{ fontSize: 11 }}>
                          {exName(h.ex || h.exercise || 'push')} · {fmtDate(h.finishedAt || h.finished_at)}
                        </div>
                      </div>
                      <div className="bold" style={{ fontSize: 17 }}>{myS} : {opS}</div>
                      <span className={res.cls} style={(res as any).style}>{res.label}</span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </>
      )}

      {tab === 'challenges' && (
        <>
          <div className="row between mt12 mb8" style={{ alignItems: 'center' }}>
            <div className="h2">📨 Вызовы друзей</div>
            <button type="button" className="btn btn-outline btn-sm" disabled={refreshing} onClick={handleRefreshChallenges}>
              {refreshing ? 'Обновляем…' : 'Обновить'}
            </button>
          </div>

          <div className="card mt8">
            <div className="h2 mb8">Создать асинхронный вызов</div>
            <p className="muted small" style={{ marginTop: 0, lineHeight: 1.45 }}>
              Сделай результат на камере — друг получит ссылку и сможет побить тебя в любое время. Огурчик сам уведомит тебя в боте, когда тебя перебьют!
            </p>
            {recentWorkouts.length > 0 ? (
              <>
                <select
                  className="select"
                  value={selectedWorkoutId}
                  onChange={(e) => setSelectedWorkoutId(e.target.value)}
                  style={{ width: '100%', marginBottom: 12 }}
                >
                  {recentWorkouts.map((w) => (
                    <option key={w.id} value={w.id}>
                      {exName(w.exercise)} — {w.reps} повт. ({fmtDate(w.created_at)})
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="btn btn-gold btn-block"
                  disabled={creating || !selectedWorkoutId}
                  style={creating ? { opacity: 0.6 } : undefined}
                  onClick={handleCreateChallenge}
                >
                  {creating ? 'Создаём вызов…' : 'Создать вызов'}
                </button>
              </>
            ) : (
              <div>
                <p className="muted small" style={{ lineHeight: 1.45 }}>
                  Результат вызова берётся только из реальной камерной тренировки — так никто не напишет себе 999 отжиманий! Сделай хотя бы одну короткую сессию, и сразу сможешь бросить вызов.
                </p>
                <button type="button" className="btn btn-primary btn-block" onClick={() => go('/train?ex=push&mode=free')}>
                  Сначала сделать тренировку с камерой
                </button>
              </div>
            )}

            {createdCh && createdLink && (
              <div className="mt12 card" style={{ background: 'rgba(34,197,94,0.1)', border: '1px solid rgba(34,197,94,0.4)' }}>
                <div className="bold small mb8">🥒 Вызов готов! Цель — {createdCh.creatorReps} повт.</div>
                <div className="small" style={{ wordBreak: 'break-all', fontFamily: 'monospace', marginBottom: 10, opacity: 0.85 }}>
                  {createdLink}
                </div>
                <div className="row" style={{ gap: 8 }}>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    style={{ flex: 1 }}
                    onClick={() => shareUrl(createdLink, `Бросаю тебе вызов: ${exName(createdCh.exercise).toLowerCase()} — ${createdCh.creatorReps} повторений. Побьёшь мой результат на камере?`)}
                  >
                    Отправить другу в Telegram
                  </button>
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => copyLink(createdLink, 'created')}>
                    {copiedKey === 'created' ? 'Скопировано ✓' : 'Скопировать'}
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="col mt12" style={{ gap: 10 }}>
            {challenges.length === 0 ? (
              <div className="card muted small center">
                Пока ни одного вызова. Сделай тренировку, отправь ссылку другу — и пусть Огурчик следит за реваншем!
              </div>
            ) : (
              challenges.slice(0, 25).map((c) => {
                const isMine = c.creatorId === profile?.id;
                const st = challengeStatus(c, profile?.id);
                const canBeat = (!isMine && c.status === 'open') || Boolean(c.winnerId && c.winnerId !== profile?.id);
                return (
                  <div key={c.id || c.code} className="card" style={{ marginBottom: 0 }}>
                    <div className="row between mb8" style={{ alignItems: 'center', gap: 8 }}>
                      <span className="bold small" style={{ flex: 1 }}>
                        {isMine ? 'Мой вызов другу' : `Вызов от ${c.creatorName}`}
                      </span>
                      <span className={st.cls}>{st.label}</span>
                    </div>
                    <div className="row between small">
                      <span style={{ color: '#38bdf8', fontWeight: 600 }}>{exName(c.exercise)}</span>
                      <span className="muted" style={{ fontSize: 11 }}>{fmtDate(c.createdAt)}</span>
                    </div>
                    <div className="bold mt8" style={{ fontSize: 15 }}>
                      {isMine
                        ? `Я: ${c.creatorReps} · Друг: ${c.bestOppReps}`
                        : `Цель: ${c.creatorReps} · Мой лучший: ${c.bestOppReps}`}
                    </div>
                    {(isMine && c.status === 'open') || canBeat ? (
                      <div className="row mt12" style={{ gap: 8 }}>
                        {isMine && c.status === 'open' && (
                          <button type="button" className="btn btn-outline btn-sm" style={{ flex: 1 }} onClick={() => shareChallenge(c)}>
                            Поделиться ещё раз
                          </button>
                        )}
                        {canBeat && (
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            style={{ flex: 1 }}
                            onClick={() => { haptic('medium'); go('/train?ex=' + c.exercise + '&mode=challenge&ch=' + c.code); }}
                          >
                            {!isMine && c.status === 'open' ? 'Побить результат' : 'Реванш'}
                          </button>
                        )}
                      </div>
                    ) : null}
                  </div>
                );
              })
            )}
          </div>
        </>
      )}
    </div>
  );
}

export default DuelPage;
