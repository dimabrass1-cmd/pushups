import { useCallback, useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { EXERCISE_IMG, eloTier } from '../game/config.mjs';
import { useStore } from '../lib/store';
import { useI18n } from '../lib/i18n';
import type { ChallengeInfo } from '../lib/types';
import { copyText, haptic, shareUrl } from '../lib/telegram';
import { DuelShopModal } from '../components/DuelShopModal';
import { BOT_PERSONAS, botPersonaNameKey, isBotPersonaId } from '../lib/botPersonas';

type ExKey = 'push' | 'squat' | 'situp';
type TabKey = 'duels' | 'challenges';
type TranslateFn = (key: string, params?: Record<string, string | number>, defaultValue?: string) => string;

const BOT_BASE = 'https://t.me/pushupbattleapp_bot/pushupbattle';

const EX_PICKER: ExKey[] = ['push', 'squat', 'situp'];

function exName(ex: string, tr: TranslateFn): string {
  if (ex === 'push') return tr('common.exPush');
  if (ex === 'squat') return tr('common.exSquat');
  if (ex === 'situp') return tr('common.exCrunch');
  return ex || tr('common.exPush');
}

function exImg(ex: string): string {
  return (EXERCISE_IMG as Record<string, string>)[ex] || (EXERCISE_IMG as Record<string, string>).push;
}

function fmtDate(iso: string | undefined, locale: string): string {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleString(locale, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

function randomRoomCode(): string {
  return String(Math.floor(100000 + Math.random() * 900000));
}

function challengeStatus(c: ChallengeInfo, myId: string | undefined, tr: TranslateFn) {
  const isMine = c.creatorId === myId;
  if (c.status === 'open') {
    if (!c.opponentId && !c.bestOppReps) {
      return { label: tr('auto.duel.stWaitFriend', undefined, 'Ждёт друга'), cls: 'chip chip-blue' };
    }
    if (c.bestOppReps > c.creatorReps) {
      return {
        label: isMine
          ? tr('auto.duel.stFriendBeat', { n: c.bestOppReps }, 'Друг перебил: {n}!')
          : tr('auto.duel.stYouAhead', { n: c.bestOppReps }, 'Ты впереди: {n}!'),
        cls: isMine ? 'chip chip-gold' : 'chip chip-green',
      };
    }
    return {
      label: isMine
        ? tr('auto.duel.stFriendTried', { n: c.bestOppReps }, 'Друг попробовал {n} — твой результат держится')
        : tr('auto.duel.stMyBestVsGoal', { a: c.bestOppReps, b: c.creatorReps }, 'Мой лучший {a} — цель {b}'),
      cls: isMine ? 'chip chip-green' : 'chip chip-blue',
    };
  }
  if (c.status === 'completed') {
    const iWon = (myId && c.winnerId === myId) || (isMine && c.bestOppReps < c.creatorReps && !c.winnerId);
    if (c.winnerName || c.winnerId) {
      const who = myId && c.winnerId === myId
        ? tr('auto.duel.stWinnerYou', undefined, 'Победил ты!')
        : tr('auto.duel.stWinnerName', { name: c.winnerName || tr('auto.duel.opponentFallback', undefined, 'соперник') }, 'Победил {name}');
      return { label: who, cls: iWon ? 'chip chip-green' : 'chip chip-gold' };
    }
    return { label: c.result === 'draw' ? tr('common.draw') : tr('duel.statusDone'), cls: 'chip' };
  }
  return { label: tr('auto.duel.stChallengeEnded', undefined, 'Вызов завершён'), cls: 'chip' };
}

export function DuelPage({ go }: { go: (to: string) => void }) {
  const { t: tr, lang } = useI18n();
  const {
    profile, challenges, recentWorkouts, incomingChallenge, clearIncomingChallenge,
    createChallenge, duelHistory, refresh, pushToast, duelTickets,
  } = useStore();
  const [shopOpen, setShopOpen] = useState(false);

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
      pushToast(tr('auto.duel.linkCopiedToast', undefined, 'Ссылка скопирована — отправь другу в Telegram'), 'good');
      if (copyTimer.current) clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopiedKey(null), 2000);
    } else {
      pushToast(tr('auto.duel.copyFailedToast', undefined, 'Не удалось скопировать — выдели ссылку вручную'), 'warn');
    }
  }, [pushToast, tr]);

  const dateLocale = lang === 'ru' ? 'ru-RU' : lang;

  const tierName = (name: string): string => {
    if (name === 'Бронза') return tr('tier.bronze', undefined, name);
    if (name === 'Серебро') return tr('tier.silver', undefined, name);
    if (name === 'Золото') return tr('tier.gold', undefined, name);
    if (name === 'Алмаз') return tr('tier.diamond', undefined, name);
    if (name === 'Легенда') return tr('tier.legend', undefined, name);
    if (name === 'Платина') return tr('tier.platinum', undefined, name);
    if (name === 'Бронзовая лига') return tr('tier.leagueBronze', undefined, name);
    if (name === 'Серебряная лига') return tr('tier.leagueSilver', undefined, name);
    if (name === 'Золотая лига') return tr('tier.leagueGold', undefined, name);
    if (name === 'Алмазная лига') return tr('tier.leagueDiamond', undefined, name);
    if (name === 'Легендарная лига') return tr('tier.leagueLegend', undefined, name);
    return name;
  };

  const eloForEx = ex === 'push'
    ? (profile?.eloPush ?? profile?.elo ?? 1000)
    : ex === 'squat'
      ? (profile?.eloSquat ?? profile?.elo ?? 1000)
      : (profile?.eloSitup ?? profile?.elo ?? 1000);
  const tier = eloTier(eloForEx);

  const invLink = invCode ? `${BOT_BASE}?startapp=room_${invCode}&mode=fullscreen` : '';
  const createdLink = createdCh ? `${BOT_BASE}?startapp=${createdCh.code}&mode=fullscreen` : '';

  const handleInviteFriend = (fresh = false) => {
    haptic('medium');
    const roomCode = !fresh && invCode ? invCode : randomRoomCode();
    if (roomCode !== invCode) {
      setInvCode(roomCode);
      setCopiedKey(null);
    }
    const link = `${BOT_BASE}?startapp=room_${roomCode}&mode=fullscreen`;
    shareUrl(link, tr('auto.duel.shareInviteText', undefined, 'Сыграем на 60 секунд в Pushup Battle? Камера посчитает честные повторения — кто больше? Заходи по ссылке:'));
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
        pushToast(tr('auto.duel.challengeCreatedToast', undefined, 'Вызов создан — отправляй ссылку другу!'), 'good');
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
      pushToast(tr('auto.duel.challengesUpdatedToast', undefined, 'Вызовы обновлены'), 'info');
    } finally {
      setRefreshing(false);
    }
  };

  const shareChallenge = (c: ChallengeInfo) => {
    const link = `${BOT_BASE}?startapp=${c.code}&mode=fullscreen`;
    shareUrl(link, tr('auto.duel.shareChallengeText', { ex: exName(c.exercise, tr).toLowerCase(), n: c.creatorReps }, 'Лови мой вызов: {ex}, результат {n} повторений! Сможешь сделать больше?'));
  };

  const renderHistoryRow = (h: any, i: number, last: boolean) => {
    const res: { label: string; cls: string; style?: CSSProperties } = h.result === 'win' ? { label: tr('common.win'), cls: 'chip chip-green' }
      : h.result === 'lose' ? { label: tr('common.lose'), cls: 'chip', style: { color: '#f87171', background: 'rgba(248,113,113,0.12)' } }
        : { label: tr('common.draw'), cls: 'chip chip-blue' };
    const myS = h.myScore ?? h.my_score ?? 0;
    const opS = h.oppScore ?? h.opp_score ?? 0;
    const rawBotPersona: unknown = h.botPersona;
    const botNameKey = h.isBot ? botPersonaNameKey(rawBotPersona) : null;
    const botDisplayName = botNameKey ? tr(botNameKey) : tr('tickets.botName');
    const botAvatarSrc = h.isBot && isBotPersonaId(rawBotPersona) ? BOT_PERSONAS[rawBotPersona].avatarSrc : null;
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
            {botAvatarSrc ? (
              <img src={botAvatarSrc} alt="" style={{ width: 20, height: 20, borderRadius: '50%', objectFit: 'cover', verticalAlign: 'middle', marginRight: 5 }} />
            ) : null}
            vs {h.isBot ? botDisplayName : (h.opponentName || tr('auto.duel.opponentCapital', undefined, 'Соперник'))}
            {h.isBot ? <span className="chip" style={{ marginLeft: 6, fontSize: 10, padding: '1px 6px', verticalAlign: 'middle' }}>{tr('tickets.botBadge')}</span> : null}
          </div>
          <div className="muted small" style={{ fontSize: 11 }}>
            {exName(h.ex || h.exercise || 'push', tr)} · {fmtDate(h.finishedAt || h.finished_at, dateLocale)}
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
          {tr('duel.tabDuels')}
        </button>
        <button
          type="button"
          className={tab === 'challenges' ? 'active' : ''}
          onClick={() => { haptic('light'); setTab('challenges'); }}
        >
          {tr('duel.tabChallenges')}{challenges.length ? ` (${challenges.length})` : ''}
        </button>
      </div>

      {incomingChallenge && (
        <div className="card mt12" style={{ border: '2px solid #f59e0b', background: 'linear-gradient(135deg, rgba(245,158,11,0.16), rgba(34,197,94,0.08))' }}>
          <div className="row between mb8" style={{ alignItems: 'center' }}>
            <span className="chip chip-gold">{tr('duel.incomingTitle')}</span>
            <span className="small muted">{exName(incomingChallenge.exercise, tr)}</span>
          </div>
          <div className="row mt8" style={{ gap: 14, alignItems: 'center' }}>
            <img
              src={exImg(incomingChallenge.exercise)}
              alt={exName(incomingChallenge.exercise, tr)}
              style={{ width: 56, height: 56, borderRadius: 12, objectFit: 'cover', flexShrink: 0 }}
            />
            <div className="col" style={{ flex: 1, minWidth: 0 }}>
              {incomingChallenge.creatorId === profile?.id ? (
                <>
                  <div className="bold" style={{ fontSize: 15 }}>{tr('auto.duel.ownChallengeHint', undefined, 'Ты создал этот вызов — отправь ссылку другу')}</div>
                  <div className="muted small mt8">{tr('auto.duel.yourResultReps', { n: incomingChallenge.creatorReps }, 'Твой результат: {n} повт.')}</div>
                </>
              ) : (
                <>
                  <div className="bold" style={{ fontSize: 16 }}>{tr('auto.duel.challengesYou', { name: incomingChallenge.creatorName }, 'Тебя вызывает {name}')}</div>
                  <div className="muted small mt8">{tr('auto.duel.resultCanBeat', { n: incomingChallenge.creatorReps }, 'Результат: {n} повт. — сможешь больше?')}</div>
                </>
              )}
            </div>
          </div>
          <div className="row mt12" style={{ gap: 8 }}>
            {incomingChallenge.creatorId === profile?.id ? (
              <button type="button" className="btn btn-gold btn-sm" style={{ flex: 1 }} onClick={() => shareChallenge(incomingChallenge)}>
                {tr('auto.duel.shareLinkBtn', undefined, 'Поделиться ссылкой')}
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
                {tr('auto.duel.answerChallengeBtn', undefined, 'Ответить на вызов')}
              </button>
            )}
            <button type="button" className="btn btn-dark btn-sm" onClick={() => clearIncomingChallenge()}>
              {tr('auto.duel.laterBtn', undefined, 'Позже')}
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
                {tier.icon} {tierName(tier.name)}
              </span>
            </div>
            <div className="seg">
              {EX_PICKER.map((key) => (
                <button
                  key={key}
                  type="button"
                  className={ex === key ? 'active' : ''}
                  style={{ fontSize: 12, padding: '8px 4px' }}
                  onClick={() => { haptic('light'); setEx(key); }}
                >
                  {key === 'push' ? tr('common.exPush') : key === 'squat' ? tr('common.exSquat') : tr('common.exSitup')}
                </button>
              ))}
            </div>
          </div>

          <div className="card mt12" style={{ padding: '10px 12px' }}>
            <div className="row between" style={{ alignItems: 'center', gap: 8 }}>
              <span className="chip chip-gold">⚡ {tr('tickets.balanceChip', { n: duelTickets })}</span>
              <button
                type="button"
                onClick={() => { haptic('light'); setShopOpen(true); }}
                style={{ background: 'none', border: 'none', padding: 0, color: '#fcd34d', fontSize: 13, fontWeight: 700, cursor: 'pointer' }}
              >
                {tr('tickets.buyTicketsBtn')}
              </button>
            </div>
            <div className="muted small mt8" style={{ lineHeight: 1.4, fontSize: 11.5 }}>{tr('tickets.ruleShort')}</div>
          </div>

          <button
            type="button"
            className="btn btn-primary btn-block mt12"
            style={{ fontSize: 17, flexDirection: 'column', gap: 5, padding: '18px 16px' }}
            onClick={() => {
              haptic('medium');
              if (duelTickets > 0) {
                go('/train?ex=' + ex + '&mode=ranked');
              } else {
                setShopOpen(true);
                pushToast(tr('tickets.noTicketsToast'), 'info');
              }
            }}
          >
            <span>{tr('duel.playNow')}</span>
            <span className="small" style={{ fontWeight: 700, color: 'rgba(8,38,18,0.82)' }}>
              {tr('duel.playNowSub')}
            </span>
          </button>
          <div className="muted small center mt8" style={{ fontSize: 11.5, lineHeight: 1.4 }}>
            {tr('tickets.botFallbackHint')}
          </div>

          <button
            type="button"
            className="btn btn-secondary btn-block mt12"
            style={{ fontSize: 17, flexDirection: 'column', gap: 5, padding: '18px 16px' }}
            onClick={() => handleInviteFriend(false)}
          >
            <span>{tr('duel.inviteFriend')}</span>
            <span className="small" style={{ fontWeight: 700, color: 'rgba(7,36,54,0.85)' }}>
              {tr('duel.inviteFriendSub')}
            </span>
          </button>

          {invCode && invLink && (
            <div className="card mt12" style={{ padding: 12, border: '1px solid rgba(56,189,248,0.4)', background: 'rgba(56,189,248,0.08)' }}>
              <div className="row between mb12" style={{ alignItems: 'center' }}>
                <span className="small bold">{tr('duel.roomReady')}:</span>
                <span dir="ltr" className="chip chip-blue">{tr('train.roomCodeChip', { code: invCode })}</span>
              </div>
              <div className="row" style={{ gap: 8 }}>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  style={{ flex: 1 }}
                  onClick={() => { haptic('medium'); go('/train?ex=' + ex + '&mode=duel&room=' + invCode + '&host=1'); }}
                >
                  {tr('duel.joinAndWait')}
                </button>
                <button
                  type="button"
                  className="btn btn-outline btn-sm"
                  style={{ flex: 1 }}
                  onClick={() => { void copyLink(invLink, 'inv'); }}
                >
                  {copiedKey === 'inv' ? tr('common.copied') : tr('duel.copyLink')}
                </button>
              </div>
              <div className="row between mt8" style={{ alignItems: 'center' }}>
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{ background: 'transparent', color: '#7dd3fc', padding: '4px 0', fontSize: 12 }}
                  onClick={() => shareUrl(invLink, tr('auto.duel.shareRoomText', { code: invCode }, 'Сыграем на 60 секунд в Pushup Battle? Заходи в мою комнату {code}:'))}
                >
                  {tr('duel.shareAgain')}
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{ background: 'transparent', color: '#94a3b8', padding: '4px 0', fontSize: 12 }}
                  onClick={() => handleInviteFriend(true)}
                >
                  {tr('duel.newLink')}
                </button>
              </div>
            </div>
          )}

          <details className="card mt12" style={{ padding: '12px 14px' }}>
            <summary className="small bold" style={{ cursor: 'pointer', color: '#cbd5e1' }}>
              {tr('duel.haveCode')}
            </summary>
            <div className="row mt12" style={{ gap: 8 }}>
              <input
                dir="ltr"
                className="input"
                placeholder={tr('auto.duel.roomCodePlaceholderEx', undefined, 'Код комнаты, например 482910')}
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
                {tr('train.joinBtn')}
              </button>
            </div>
          </details>

          <div className="card mt12" style={{ padding: '12px 14px' }}>
            <div className="row between" style={{ alignItems: 'center' }}>
              <div className="h2" style={{ fontSize: 15 }}>{tr('duel.lastMatches')}</div>
              <button
                type="button"
                className="btn btn-outline btn-sm"
                style={{ padding: '4px 10px', minHeight: 28, fontSize: 11 }}
                disabled={historyLoading}
                onClick={() => { haptic('light'); void loadHistory(true); }}
              >
                {historyLoading ? tr('common.loading') : tr('common.refresh')}
              </button>
            </div>
            {topFive.length === 0 ? (
              <div className="muted small center" style={{ padding: '10px 0 4px' }}>
                {historyLoaded ? tr('duel.noMatches') : tr('auto.duel.loadingHistory', undefined, 'Загружаем историю…')}
              </div>
            ) : (
              <div className="col mt8">
                {topFive.map((h: any, i: number) => renderHistoryRow(h, i, i === topFive.length - 1 && restHistory.length === 0))}
                {restHistory.length > 0 && (
                  <details className="mt8">
                    <summary className="muted small" style={{ cursor: 'pointer' }}>
                      {tr('auto.duel.showMoreHistory', { n: restHistory.length }, 'История матчей — показать ещё {n}')}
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
            <div className="h2" style={{ fontSize: 16 }}>{tr('auto.duel.friendChallengesTitle', undefined, 'Вызовы друзей')}</div>
            <button type="button" className="btn btn-outline btn-sm" disabled={refreshing} onClick={handleRefreshChallenges}>
              {refreshing ? tr('auto.duel.refreshingBtn', undefined, 'Обновляем…') : tr('common.refresh')}
            </button>
          </div>

          <div className="card">
            <p className="muted small" style={{ marginTop: 0, marginBottom: 12, lineHeight: 1.45 }}>
              {tr('auto.duel.challengeSubLine', undefined, 'Сделай подход на камеру и брось вызов друзьям — они смогут ответить в любое время')}
            </p>
            <button
              type="button"
              className="btn btn-primary btn-block"
              style={{ fontSize: 16 }}
              onClick={() => { haptic('medium'); go('/train?ex=push&mode=free'); }}
            >
              {tr('duel.challengeFriendBtn')}
            </button>

            {recentWorkouts.length > 0 && (
              <div className="mt12" style={{ borderTop: '1px solid rgba(255,255,255,0.08)', paddingTop: 12 }}>
                <div className="small muted mb8">{tr('auto.duel.orFromWorkout', undefined, 'Или создай вызов из уже сделанного подхода:')}</div>
                <select
                  className="select"
                  value={selectedWorkoutId}
                  onChange={(e) => setSelectedWorkoutId(e.target.value)}
                  style={{ width: '100%', marginBottom: 8 }}
                >
                  {recentWorkouts.map((w) => (
                    <option key={w.id} value={w.id}>
                      {exName(w.exercise, tr)} — {tr('auto.duel.repsShort', { n: w.reps }, '{n} повт.')} ({fmtDate(w.created_at, dateLocale)})
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="btn btn-gold btn-sm btn-block"
                  disabled={creating || !selectedWorkoutId}
                  onClick={handleCreateChallenge}
                >
                  {creating ? tr('auto.duel.creatingChallenge', undefined, 'Создаём вызов…') : tr('auto.duel.createFromResultBtn', undefined, 'Создать вызов из этого результата')}
                </button>
              </div>
            )}

            {createdCh && createdLink && (
              <div className="mt12 card" style={{ background: 'rgba(34,197,94,0.1)', border: '1px solid rgba(34,197,94,0.4)', padding: 12 }}>
                <div className="bold small mb8">{tr('auto.duel.challengeReadyGoal', { n: createdCh.creatorReps }, 'Вызов готов! Цель — {n} повт.')}</div>
                <div className="row" style={{ gap: 8 }}>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    style={{ flex: 1 }}
                    onClick={() => shareUrl(createdLink, tr('auto.duel.shareCreatedChText', { ex: exName(createdCh.exercise, tr).toLowerCase(), n: createdCh.creatorReps }, 'Бросаю тебе вызов: {ex} — {n} повторений. Побьёшь мой результат на камере?'))}
                  >
                    {tr('auto.duel.sendToTelegram', undefined, 'Отправить в Telegram')}
                  </button>
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => { void copyLink(createdLink, 'created'); }}>
                    {copiedKey === 'created' ? tr('common.copied') : tr('common.copy')}
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="col mt12" style={{ gap: 10 }}>
            {challenges.length === 0 ? (
              <div className="card muted small center">
                {tr('auto.duel.noChallengesYet', undefined, 'Пока ни одного вызова. Сделай подход на камеру и отправь ссылку другу!')}
              </div>
            ) : (
              <>
                {challenges.slice(0, chLimit).map((c) => {
                  const isMine = c.creatorId === profile?.id;
                  const st = challengeStatus(c, profile?.id, tr);
                  const canBeat = (!isMine && c.status === 'open') || Boolean(c.winnerId && c.winnerId !== profile?.id);
                  return (
                    <div key={c.id || c.code} className="card" style={{ padding: 12 }}>
                      <div className="row between mb8" style={{ alignItems: 'center', gap: 8 }}>
                        <span className="bold small" style={{ flex: 1, minWidth: 0 }}>
                          {isMine ? tr('auto.duel.myChallengeToFriend', undefined, 'Мой вызов другу') : tr('auto.duel.challengeFrom', { name: c.creatorName }, 'Вызов от {name}')}
                        </span>
                        <span className={st.cls}>{st.label}</span>
                      </div>
                      <div className="row between small">
                        <span style={{ color: '#38bdf8', fontWeight: 700 }}>{exName(c.exercise, tr)}</span>
                        <span className="muted" style={{ fontSize: 11 }}>{fmtDate(c.createdAt, dateLocale)}</span>
                      </div>
                      <div className="bold mt8" style={{ fontSize: 14 }}>
                        {isMine
                          ? tr('auto.duel.scoreMeVsFriend', { a: c.creatorReps, b: c.bestOppReps }, 'Я: {a} · Друг: {b}')
                          : tr('auto.duel.scoreGoalVsBest', { a: c.creatorReps, b: c.bestOppReps }, 'Цель: {a} · Мой лучший: {b}')}
                      </div>
                      {(isMine && c.status === 'open') || canBeat ? (
                        <div className="row mt12" style={{ gap: 8 }}>
                          {isMine && c.status === 'open' && (
                            <button type="button" className="btn btn-outline btn-sm" style={{ flex: 1 }} onClick={() => shareChallenge(c)}>
                              {tr('duel.shareBtn')}
                            </button>
                          )}
                          {canBeat && (
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              style={{ flex: 1 }}
                              onClick={() => { haptic('medium'); go('/train?ex=' + c.exercise + '&mode=challenge&ch=' + c.code); }}
                            >
                              {tr('duel.answerBtn')}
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
                    {tr('common.showMore')} ({challenges.length - chLimit})
                  </button>
                )}
              </>
            )}
          </div>
        </>
      )}

      <DuelShopModal open={shopOpen} onClose={() => setShopOpen(false)} />
    </div>
  );
}

export default DuelPage;
