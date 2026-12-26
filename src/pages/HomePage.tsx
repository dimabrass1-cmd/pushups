import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../lib/store';
import type { Quest } from '../lib/types';
import { haptic } from '../lib/telegram';
import { Mascot } from '../game/mascot';
import {
  EXERCISE_NAMES, STREAK_FREEZE_COST, MAX_FREEZES, WEEK_CHEST_GOAL_DAYS,
} from '../game/config.mjs';
import { pickLine } from '../game/mascotLines.mjs';
import { useI18n } from '../lib/i18n';
import { resolveAvatarSrc } from '../lib/avatarUrl';
import { InstallAppCard } from '../components/InstallAppCard';

const EX_NAMES = EXERCISE_NAMES as unknown as Record<string, string>;

function plural(n: number, one: string, few: string, many: string): string {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}

function safePick(event: string, ctx?: Record<string, unknown>): string {
  try {
    const s = pickLine(event, ctx) as string;
    return s || 'Огурчик ждёт тебя!';
  } catch {
    return 'Огурчик ждёт тебя!';
  }
}

export function HomePage({ go }: { go: (to: string) => void }) {
  const { t: tr, lang } = useI18n();
  const store = useStore();
  const {
    ready, offline, error, profile, quests, mascotLine, mascotMood, mascotSay, track,
    claimQuest, buyFreeze, useRecovery: recoverDay, calibrate, claimChest, refresh, pushToast,
    weekActiveDays, weekChestReady, weekChestClaimed, incomingChallenge, clearIncomingChallenge,
    serverDate, yesterdayReps,
  } = store;

  const [busy, setBusy] = useState<string | null>(null);
  const [confirmRecovery, setConfirmRecovery] = useState(false);
  const [showExPicker, setShowExPicker] = useState(false);
  const [freezeBanner, setFreezeBanner] = useState(false);
  const [duelEx, setDuelEx] = useState<'push' | 'squat' | 'situp'>('push');
  const prevFreezes = useRef<number | null>(null);
  const trackedRef = useRef(false);
  const firstSayRef = useRef(false);

  useEffect(() => {
    document.body.classList.add('home-calm');
    return () => { document.body.classList.remove('home-calm'); };
  }, []);

  useEffect(() => {
    if (!trackedRef.current) {
      trackedRef.current = true;
      track('home_view');
    }
  }, [track]);

  useEffect(() => {
    if (!firstSayRef.current && profile && !profile.onboarded) {
      firstSayRef.current = true;
      mascotSay('first_launch');
    }
  }, [profile, mascotSay]);

  useEffect(() => {
    if (!profile) return;
    const cur = profile.streakFreezes;
    if (prevFreezes.current !== null && cur < prevFreezes.current) {
      setFreezeBanner(true);
      mascotSay('freeze_saved');
    }
    prevFreezes.current = cur;
  }, [profile?.streakFreezes, profile, mascotSay]);

  useEffect(() => {
    if (!freezeBanner) return;
    const t = setTimeout(() => setFreezeBanner(false), 6500);
    return () => clearTimeout(t);
  }, [freezeBanner]);

  const main = quests.find((q) => q.code === 'main');
  const mainEx = main?.exercise && EX_NAMES[main.exercise] ? main.exercise : 'push';
  const mainDone = Boolean(main?.completed);
  const mainClaimed = Boolean(main?.claimed);
  const mainPct = main && main.target > 0 ? Math.min(100, (main.progress / main.target) * 100) : 0;
  const sideQuests = quests.filter((q) => q.code !== 'main');

  const homeLine = useMemo(() => {
    if (mascotLine) return mascotLine;
    const todayKey = (() => {
      if (serverDate && /^\d{4}-\d{2}-\d{2}$/.test(serverDate)) return serverDate;
      try {
        const s = new Intl.DateTimeFormat('en-CA', {
          timeZone: profile?.timezone || undefined, year: 'numeric', month: '2-digit', day: '2-digit',
        }).format(new Date());
        if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
      } catch {}
      return new Date().toISOString().slice(0, 10);
    })();
    const lastDay = profile?.lastStreakDay || '';
    const lastMs = lastDay ? Date.parse(`${lastDay.slice(0, 10)}T12:00:00Z`) : NaN;
    const todayMs = Date.parse(`${todayKey}T12:00:00Z`);
    const diffDays = Number.isNaN(lastMs) || Number.isNaN(todayMs) ? 0 : (todayMs - lastMs) / 86400e3;
    const comeback = Boolean(lastDay && !mainDone && lastDay < todayKey && diffDays >= 3);
    if (comeback) return lang === 'ru' ? safePick('comeback') : tr('ml.streak');
    if (lang !== 'ru') return mainDone ? tr('ml.goalDone') : tr('home.mascotDefault');
    if (!profile) return safePick('idle_home');
    if (profile.streakCurrent === 0 && !mainDone) return safePick('idle_home');
    if (mainDone) return safePick('goal_done');
    if (mainPct >= 50) return safePick('goal_half', { target: main?.target });
    return safePick('idle_home');
  }, [mascotLine, profile, mainDone, mainPct, main?.target, lang, tr, serverDate]);

  const exName = (ex: string): string => {
    if (ex === 'squat') return tr('common.exSquat');
    if (ex === 'situp') return tr('common.exCrunch');
    return tr('common.exPush');
  };

  const EX_OPTIONS = [
    { key: 'push', label: tr('common.exPush'), icon: '💪' },
    { key: 'squat', label: tr('common.exSquat'), icon: '🦵' },
    { key: 'situp', label: tr('common.exCrunch'), icon: '🔥' },
  ];

  const CAL_OPTIONS = [
    { label: tr('home.calUpTo5'), hint: tr('home.calSoft'), push: 4, squat: 8, situp: 8 },
    { label: tr('home.cal5to10'), hint: tr('home.calBase'), push: 7, squat: 12, situp: 12 },
    { label: tr('home.cal11to25'), hint: tr('home.calConfident'), push: 18, squat: 20, situp: 20 },
    { label: tr('home.calOver25'), hint: tr('home.calPro'), push: 32, squat: 30, situp: 30 },
  ];

  const run = async (key: string, fn: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(key);
    try {
      await fn();
    } finally {
      setBusy(null);
    }
  };

  const startDaily = (ex: string) => {
    haptic('medium');
    go(`/train?ex=${ex}&mode=daily`);
  };

  if (!ready) {
    return (
      <div className="page home-page">
        <div className="card center mt16" style={{ padding: '40px 20px' }}>
          <Mascot size={120} mood="hype" />
          <div className="h2 mt12">{tr('auto.home.loadingMascot', undefined, 'Огурчик загружается…')}</div>
          <p className="muted">{tr('auto.home.preparingGoal', undefined, 'Готовим твою цель на сегодня')}</p>
          <div className="bar mt12"><i style={{ width: '45%' }} /></div>
        </div>
      </div>
    );
  }

  if (!profile) {
    return (
      <div className="page home-page">
        <div className="card center mt16" style={{ padding: '28px 20px' }}>
          <Mascot size={120} mood={offline ? 'rest' : 'idle'} />
          <div className="h2 mt12">{tr('auto.home.profileUnavailable', undefined, 'Профиль пока недоступен')}</div>
          <p className="muted mt8">
            {tr('auto.home.profileUnavailableHint', { err: error ? ` (${error})` : '' }, 'Открой мини-приложение в Telegram или проверь связь{err}. Тренировка с камерой уже работает!')}
          </p>
          <button
            type="button"
            className="btn btn-primary btn-block mt16"
            disabled={Boolean(busy)}
            onClick={() => run('refresh', async () => { await refresh(); })}
          >
            {busy === 'refresh' ? tr('auto.home.loadingBtn', undefined, 'Загружаем…') : tr('auto.home.retryLoading', undefined, 'Повторить загрузку')}
          </button>
          <button
            type="button"
            className="btn btn-dark btn-block mt12"
            onClick={() => go('/train?ex=push&mode=free')}
          >
            {tr('auto.home.trainOfflineBtn', undefined, 'Тренироваться без сервера')}
          </button>
        </div>
      </div>
    );
  }

  const heroName = profile.displayName || tr('train.youLabel');
  const safeAvatar = resolveAvatarSrc(profile.avatarKey, profile.avatarUrl, profile.customAvatarUrl);
  const duelElo = duelEx === 'push' ? (profile.eloPush ?? profile.elo ?? 1000) : duelEx === 'squat' ? (profile.eloSquat ?? profile.elo ?? 1000) : (profile.eloSitup ?? profile.elo ?? 1000);
  const weekDuels = Math.min(5, Math.max(0, Number(profile.weekDuels ?? 0)));
  const goalDays = Number(WEEK_CHEST_GOAL_DAYS) || 4;
  const maxFreezes = Number(MAX_FREEZES) || 2;
  const freezeCost = Number(STREAK_FREEZE_COST) || 150;
  const dayNum = profile.streakCurrent > 0 ? profile.streakCurrent : 1;
  const freezeDisabled = profile.streakFreezes >= maxFreezes || profile.coins < freezeCost || busy === 'freeze';
  const canRecover = Boolean(main && main.kind !== 'recovery' && !main.completed);

  const renderSideQuest = (q: Quest) => {
    const pct = q.target > 0 ? Math.min(100, (q.progress / q.target) * 100) : 0;
    const ex = EX_NAMES[q.exercise] ? q.exercise : 'push';
    return (
      <div key={q.code} style={{ padding: '10px 0', borderTop: '1px solid rgba(255,255,255,.07)' }}>
        <div className="row between" style={{ alignItems: 'flex-start' }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="bold" style={{ fontSize: 14.5 }}>{exName(q.exercise)}</div>
            <div className="muted small mt8" style={{ marginTop: 3 }}>{tr('auto.home.progressRepsFull', { cur: q.progress, target: q.target }, '{cur} из {target} повторений')}</div>
          </div>
          <div style={{ marginLeft: 8 }}>
            {q.claimed ? (
              <span className="chip chip-green">✓</span>
            ) : q.completed ? (
              <button
                type="button"
                className="btn btn-gold btn-sm"
                disabled={Boolean(busy)}
                onClick={() => run(q.code, async () => { await claimQuest(q.code); })}
              >
                {busy === q.code ? '…' : tr('auto.home.claimShort', undefined, 'Забрать')}
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-outline btn-sm"
                onClick={() => { haptic('light'); go(`/train?ex=${ex}&mode=free`); }}
              >
                {tr('auto.home.startShort', undefined, 'Начать')}
              </button>
            )}
          </div>
        </div>
        <div className="bar mt8" style={{ height: 8 }}><i style={{ width: `${pct}%` }} /></div>
        <div className="row mt8" style={{ gap: 6 }}>
          <span className="chip chip-blue">+{q.xpReward} XP</span>
          <span className="chip chip-gold">+{q.coinReward} 💰</span>
        </div>
      </div>
    );
  };

  return (
    <div className="page home-page">
      {freezeBanner && (
        <div className="card row mb12" style={{ border: '1px solid rgba(56,189,248,0.4)', background: 'rgba(56,189,248,0.1)', padding: '10px 14px' }}>
          <span>❄️</span>
          <div className="small bold" style={{ color: '#7dd3fc' }}>{tr('home.freezeTriggered')}</div>
        </div>
      )}

      {/* Компактный статус дня */}
      <div className="row between" style={{ padding: '2px 2px 0' }}>
        <div>
          <div className="home-eyebrow">{tr('home.eyebrow')}</div>
          <div className="h1 mt8" style={{ fontSize: 25 }}>{tr('home.dayN', { n: dayNum })}</div>
        </div>
      </div>

      {offline && (
        <div className="card row between mt12" style={{ padding: '8px 12px', borderColor: 'rgba(251,191,36,.25)' }}>
          <span className="small muted" style={{ flex: 1 }}>{tr('home.offlineBanner')}</span>
          <button
            type="button"
            className="btn btn-outline btn-sm"
            disabled={Boolean(busy)}
            onClick={() => run('refresh', async () => { await refresh(); })}
          >
            {busy === 'refresh' ? '…' : tr('common.refresh')}
          </button>
        </div>
      )}

      {incomingChallenge && (
        <div className="card mt12" style={{ border: '1px solid rgba(251,191,36,.4)', background: 'linear-gradient(135deg, rgba(251,191,36,.1), rgba(34,197,94,.05)), #222c44' }}>
          <div className="row between">
            <span className="chip chip-gold">⚔️ {tr('duel.incomingTitle')}</span>
            <button
              type="button"
              aria-label={tr('common.close')}
              onClick={() => clearIncomingChallenge()}
              style={{ border: 0, background: 'transparent', color: '#94a3b8', fontSize: 18, cursor: 'pointer', padding: '2px 6px' }}
            >
              ✕
            </button>
          </div>
          <div className="bold mt8" style={{ fontSize: 17 }}>{tr('auto.home.challengesYou', { name: incomingChallenge.creatorName }, '{name} вызывает тебя!')}</div>
          <p className="muted small" style={{ margin: '4px 0 0' }}>
            {tr('auto.home.incomingExScore', { ex: exName(incomingChallenge.exercise), n: incomingChallenge.creatorReps }, '{ex} · его результат: {n} повт.')}
          </p>
          <div className="row mt12">
            <button
              type="button"
              className="btn btn-primary"
              style={{ flex: 1 }}
              onClick={() => {
                const ch = incomingChallenge;
                clearIncomingChallenge();
                haptic('medium');
                go(`/train?ex=${ch.exercise}&mode=challenge&ch=${ch.code}`);
              }}
            >
              {tr('home.accept')}
            </button>
            <button type="button" className="btn btn-dark" onClick={() => clearIncomingChallenge()}>
              {tr('common.close')}
            </button>
          </div>
        </div>
      )}

      {profile && (
        <div
          className="card mt12"
          style={{
            border: '1px solid rgba(74,222,128,.35)',
            background: 'linear-gradient(135deg, rgba(34,197,94,.16), rgba(251,191,36,.08)), #1c2638',
            borderRadius: 24,
            padding: 16,
          }}
        >
          <div className="row between" style={{ alignItems: 'center' }}>
            <span style={{ textTransform: 'uppercase', fontSize: 12, fontWeight: 900, letterSpacing: '.08em', color: '#86efac' }}>
              {tr('daily.heroTitle')}
            </span>
            <span className="chip chip-gold">{tr('daily.minutes60')}</span>
          </div>

          <div className="row" style={{ marginTop: 10, alignItems: 'center', gap: 12 }}>
            <div style={{ fontFamily: "'Rubik', sans-serif", fontWeight: 900, fontSize: 34, color: '#fbbf24', lineHeight: 1, whiteSpace: 'nowrap', flexShrink: 0 }}>
              🔥 {profile.streakCurrent}
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              <span className="small muted">{tr('home.streakLabel')}</span>
              <span style={{ fontWeight: 800, fontSize: 14, color: profile.streakToday ? '#4ade80' : '#fbbf24' }}>
                {profile.streakToday ? tr('daily.streakKeepTitle') : tr('daily.streakNeedDuel')}
              </span>
            </div>
          </div>

          <div className="seg" style={{ marginTop: 12 }}>
            {(['push', 'squat', 'situp'] as const).map((key) => (
              <button
                key={key}
                type="button"
                className={duelEx === key ? 'active' : ''}
                style={{ fontSize: 12, padding: '9px 4px' }}
                aria-pressed={duelEx === key}
                onClick={() => { haptic('light'); setDuelEx(key); }}
              >
                {key === 'push' ? tr('common.exPush') : key === 'squat' ? tr('common.exSquat') : tr('common.exSitup')}
              </button>
            ))}
          </div>

          <div
            style={{
              marginTop: 12, padding: '12px 14px', borderRadius: 18,
              background: 'rgba(8,13,24,.45)', display: 'flex', alignItems: 'center',
              justifyContent: 'space-between', gap: 10,
            }}
          >
            <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
              {safeAvatar ? (
                <img src={safeAvatar} alt="" referrerPolicy="no-referrer" style={{ width: 48, height: 48, borderRadius: '50%', objectFit: 'cover' }} />
              ) : (
                <div
                  style={{
                    width: 48, height: 48, borderRadius: '50%', background: 'rgba(74,222,128,.16)',
                    border: '1px solid rgba(74,222,128,.35)', color: '#86efac', display: 'flex',
                    alignItems: 'center', justifyContent: 'center', fontSize: 20, fontWeight: 900,
                  }}
                >
                  {heroName.slice(0, 1).toUpperCase()}
                </div>
              )}
              <div className="bold" style={{ marginTop: 6, fontSize: 12.5, color: '#fff' }}>{tr('train.youLabel')}</div>
              <div className="muted" style={{ fontSize: 11 }}>ELO {duelElo}</div>
            </div>

            <div style={{ fontFamily: "'Rubik', sans-serif", fontWeight: 900, fontSize: 24, color: '#fbbf24' }}>VS</div>

            <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
              <Mascot size={50} mood="hype" />
              <div className="bold" style={{ marginTop: 4, fontSize: 12.5, color: '#fff' }}>{tr('auto.duel.opponentCapital')}</div>
            </div>
          </div>

          <div style={{ marginTop: 10, padding: '10px 12px', borderRadius: 14, background: 'rgba(255,255,255,.04)' }}>
            <div style={{ textTransform: 'uppercase', fontSize: 10.5, fontWeight: 800, letterSpacing: '.06em', color: '#93c5fd' }}>
              {tr('daily.taskLabel')}
            </div>
            <div className="bold" style={{ marginTop: 2, fontSize: 15 }}>
              {profile.streakToday ? tr('daily.taskTitleDone') : tr('daily.taskTitleTodo')}
            </div>
            <div className="muted" style={{ marginTop: 3, fontSize: 11.5 }}>{tr('daily.taskRule')}</div>
          </div>

          <button
            type="button"
            className="btn btn-gold btn-block mt12"
            style={{ fontSize: 18, padding: '14px 18px' }}
            onClick={() => { haptic('medium'); go(`/train?ex=${duelEx}&mode=ranked&daily=1`); }}
          >
            {tr('daily.ctaFight')}
          </button>

          <div style={{ marginTop: 12 }}>
            <div className="small muted bold">{tr('daily.weekProgress', { cur: weekDuels, goal: 5 })}</div>
            <div className="bar mt8" style={{ height: 10 }}>
              <i style={{ width: `${Math.min(100, (weekDuels / 5) * 100)}%` }} />
            </div>
          </div>

          <div style={{ textAlign: 'center' }}>
            <button
              type="button"
              onClick={() => { haptic('light'); go(`/train?ex=${duelEx}&mode=duel`); }}
              style={{ border: 0, background: 'transparent', color: '#7dd3fc', fontSize: 12, fontWeight: 700, padding: '8px 0 0', cursor: 'pointer' }}
            >
              {tr('daily.inviteFriend')}
            </button>
          </div>
        </div>
      )}

      {/* Главная карточка цели дня */}
      <div className="card card-green mt12">
        <div className="row" style={{ gap: 12, alignItems: 'center' }}>
          <div style={{ flexShrink: 0, lineHeight: 0 }}>
            <Mascot size={104} mood={mascotMood || (mainDone ? 'happy' : 'idle')} />
          </div>
          <div
            style={{
              flex: 1, minWidth: 0, background: 'rgba(255,255,255,.06)', borderRadius: 16,
              padding: '10px 12px', fontSize: 14, fontWeight: 700, lineHeight: 1.35, color: '#e2f0e8',
            }}
          >
            {homeLine}
          </div>
        </div>

        <div className="mt12" style={{ fontSize: 12, fontWeight: 800, letterSpacing: '.06em', color: '#7dd3fc' }}>{tr('home.goalLabel')}</div>
        <h2 className="h1" style={{ fontSize: 28, lineHeight: 1.15, marginTop: 3 }}>
          {main?.kind === 'recovery' ? tr('home.recoveryGoal') : main
            ? (lang === 'ru'
              ? `${main.target} ${main.exercise === 'squat' ? plural(main.target, 'приседание', 'приседания', 'приседаний') : main.exercise === 'situp' ? plural(main.target, 'скручивание', 'скручивания', 'скручиваний') : plural(main.target, 'отжимание', 'отжимания', 'отжиманий')}`
              : tr('auto.home.goalCountEx', { n: main.target, ex: exName(main.exercise) }, '{n} {ex}'))
            : tr('home.goalDefault')}
        </h2>
        <p className="muted" style={{ margin: '6px 0 0' }}>
          {main?.kind === 'recovery'
            ? tr('home.recoveryNote')
            : yesterdayReps > 0
              ? tr('home.yesterdayMore', { n: yesterdayReps })
              : tr('home.waiting')}
        </p>

        {main && (
          <>
            <div className="row between mt16 mb8">
              <span className="bold" style={{ fontSize: 18 }}>
                {tr('auto.home.progressRepsFull', { cur: main.progress, target: main.target }, '{cur} из {target} повторений')}
              </span>
              <span className="muted small">{Math.round(mainPct)}%</span>
            </div>
            <div className="bar" style={{ height: 16 }}><i style={{ width: `${Math.max(0, mainPct)}%` }} /></div>

            <div className="row between mt12">
              <div className="row" style={{ gap: 6 }}>
                <span className="chip chip-blue">+{main.xpReward} XP</span>
                <span className="chip chip-gold">+{main.coinReward} 💰</span>
              </div>
              {mainClaimed && <span className="chip chip-green">{tr('home.claimedChip')}</span>}
            </div>

            {main.completed && !main.claimed && (
              <button
                type="button"
                className="btn btn-gold btn-block mt12"
                style={{ fontSize: 18, padding: '16px' }}
                disabled={busy === 'main'}
                onClick={() => run('main', async () => { await claimQuest('main'); })}
              >
                {busy === 'main' ? tr('home.claiming') : tr('home.getReward')}
              </button>
            )}

            <button
              type="button"
              className="btn btn-primary btn-block mt12"
              style={{ fontSize: 18, padding: '16px' }}
              onClick={() => startDaily(mainEx)}
            >
              {main.progress > 0 ? tr('home.continueTraining') : tr('home.startTraining')}
            </button>

            <div className="row center mt8" style={{ gap: 6, justifyContent: 'center', flexWrap: 'nowrap' }}>
              <button
                type="button"
                className="btn home-link-btn"
                style={{ color: '#7dd3fc', fontSize: 13.5, padding: '6px 0', whiteSpace: 'nowrap' }}
                onClick={() => setShowExPicker((v) => !v)}
              >
                {tr('home.changeExercise')}
              </button>
              <span className="muted">·</span>
              <button
                type="button"
                className="btn home-link-btn"
                style={{ color: '#7dd3fc', fontSize: 13.5, padding: '6px 0', whiteSpace: 'nowrap' }}
                onClick={() => { haptic('light'); go(`/train?ex=${mainEx}&mode=free`); }}
              >
                {tr('home.freeTraining')}
              </button>
            </div>

            {showExPicker && (
              <div className="mt8" style={{ background: 'rgba(12,18,30,.35)', borderRadius: 14, padding: 10 }}>
                <div className="small muted mb8">{tr('home.pickExerciseHint')}</div>
                <div className="col" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {EX_OPTIONS.map((o) => (
                    <button
                      key={o.key}
                      type="button"
                      className="btn btn-dark btn-block"
                      style={{ justifyContent: 'flex-start', fontSize: 14.5, padding: '11px 14px' }}
                      onClick={() => { setShowExPicker(false); startDaily(o.key); }}
                    >
                      <span>{o.icon}</span> {o.label}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </>
        )}

        {sideQuests.length > 0 && (
          <details className="home-details mt12" style={{ borderTop: '1px solid rgba(255,255,255,.08)' }}>
            <summary className="row between" style={{ paddingTop: 12 }}>
              <span className="bold" style={{ fontSize: 14.5 }}>{tr('home.moreQuests')}</span>
              <span className="small muted">{sideQuests.filter((q) => q.claimed).length}/{sideQuests.length}</span>
            </summary>
            {sideQuests.map(renderSideQuest)}
          </details>
        )}
      </div>

      {!profile.onboarded && (
        <div className="card mt12" style={{ padding: 14, border: '1px solid rgba(34,197,94,0.3)' }}>
          <div className="between">
            <div className="bold" style={{ fontSize: 15 }}>{tr('home.calibrateTitle')}</div>
            <button
              type="button"
              className="btn btn-sm"
              style={{ background: 'transparent', color: '#94a3b8', textDecoration: 'underline', padding: '4px 6px' }}
              disabled={Boolean(busy)}
              onClick={() => run('cal', async () => { await calibrate(8, 10, 10); })}
            >{tr('common.skip')}</button>
          </div>
          <div className="grid2 mt8" style={{ gap: 8 }}>
            {CAL_OPTIONS.map((o) => (
              <button
                key={o.push}
                type="button"
                className="btn btn-dark btn-sm"
                style={{ padding: '8px 6px', height: 'auto', flexDirection: 'column', gap: 1 }}
                disabled={Boolean(busy)}
                onClick={() => run('cal', async () => { await calibrate(o.push, o.squat, o.situp); })}
              >
                <span className="bold" style={{ fontSize: 14, color: '#4ade80' }}>{o.label}</span>
                <span className="muted" style={{ fontSize: 11.5 }}>{o.hint}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Недельная цель */}
      <div className="card mt12">
        <div className="row between">
          <div className="h2">{tr('home.weeklyGoal')}</div>
          <span className="chip">{tr('home.weeklyProgress', { cur: weekActiveDays, target: goalDays })}</span>
        </div>
        <div className="bar mt12"><i style={{ width: `${Math.min(100, (weekActiveDays / goalDays) * 100)}%` }} /></div>
        <div className="mt12">
          {weekChestReady ? (
            <button
              type="button"
              className="btn btn-gold btn-block"
              disabled={busy === 'chest'}
              onClick={() => run('chest', async () => { await claimChest(); })}
            >
              {busy === 'chest' ? tr('auto.home.openingChest', undefined, 'Открываем…') : tr('home.chestReady')}
            </button>
          ) : weekChestClaimed ? (
            <div className="chip chip-green">{tr('home.chestClaimed')}</div>
          ) : (
            <p className="muted small" style={{ margin: 0 }}>
              {tr('home.weeklyChestHint', { n: goalDays })}
            </p>
          )}
        </div>
      </div>

      <InstallAppCard />

      {/* Серия и восстановление */}
      <details className="card home-details mt12">
        <summary className="row between">
          <span className="bold" style={{ fontSize: 15.5 }}>{tr('home.streakAndRecovery')}</span>
          <span className="small muted">🔥 {profile.streakCurrent} · ❄️ {profile.streakFreezes}</span>
        </summary>

        <div className="mt12" style={{ background: 'rgba(255,255,255,.03)', borderRadius: 12, padding: '10px 12px' }}>
          <div className="small bold" style={{ color: profile.streakToday ? '#4ade80' : '#fbbf24', fontSize: 12.5 }}>
            {profile.streakToday ? tr('train.streakTodayDone') : tr('train.streakPlayDuel')}
          </div>
          <div className="muted" style={{ fontSize: 11.5, marginTop: 4 }}>{tr('train.streakFromDuelsNote')}</div>
          {!profile.streakToday && (
            <button type="button" className="btn btn-primary btn-sm mt8" onClick={() => { haptic('light'); go('/duel'); }}>
              {tr('duel.playNow')}
            </button>
          )}
        </div>

        <div className="grid2 mt12">
          <div style={{ background: 'rgba(251,146,60,.09)', borderRadius: 12, padding: '10px 12px' }}>
            <div className="h2">{profile.streakCurrent} <span className="small muted" style={{ fontWeight: 700 }}>{tr('auto.home.daysShort', undefined, 'дн.')}</span></div>
            <div className="muted small">{tr('auto.home.streakBestLine', { n: profile.streakBest }, 'серия · рекорд {n}')}</div>
          </div>
          <div style={{ background: 'rgba(56,189,248,.09)', borderRadius: 12, padding: '10px 12px' }}>
            <div className="h2">{profile.streakFreezes} / {maxFreezes}</div>
            <div className="muted small">{tr('auto.home.freezesInStock', undefined, 'заморозки в запасе')}</div>
          </div>
        </div>

        <button
          type="button"
          className="btn btn-outline btn-block btn-sm mt12"
          disabled={freezeDisabled}
          onClick={() => run('freeze', async () => {
            const ok = await buyFreeze();
            if (!ok) pushToast(tr('auto.home.freezeBalanceErr', undefined, 'Проверь баланс монет или запас заморозок'), 'info');
          })}
        >
          {busy === 'freeze'
            ? tr('auto.home.buyingFreeze', undefined, 'Покупаем…')
            : profile.streakFreezes >= maxFreezes
              ? `${tr('home.maxFreezes')} (${maxFreezes})`
              : profile.coins < freezeCost
                ? tr('auto.home.freezeInsufficient', { n: freezeCost }, 'Заморозка · {n} монет (не хватает)')
                : tr('auto.home.freezeBuyBtn', { n: freezeCost }, 'Купить заморозку · {n} 💰')}
        </button>

        <div className="mt12" style={{ borderTop: '1px solid rgba(255,255,255,.07)', paddingTop: 12 }}>
          {main?.kind === 'recovery' ? (
            <p className="muted small" style={{ margin: 0 }}>{tr('auto.home.alreadyRecoveryDay', undefined, 'Сегодня уже лёгкий восстановительный день.')}</p>
          ) : canRecover ? (
            !confirmRecovery ? (
              <button
                type="button"
                className="btn btn-outline btn-block btn-sm"
                onClick={() => setConfirmRecovery(true)}
              >
                {tr('auto.home.tiredRecoveryBtn', undefined, 'Устал? Восстановительный день')}
              </button>
            ) : (
              <div>
                <p className="muted small" style={{ margin: 0, lineHeight: 1.4 }}>
                  {tr('auto.home.recoveryExplain', undefined, 'Цель станет легче — около 45% обычной, серия не прервётся. Доступно до 2 раз в неделю.')}
                </p>
                <div className="row mt8">
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    style={{ flex: 1 }}
                    disabled={busy === 'recovery'}
                    onClick={() => run('recovery', async () => {
                      const ok = await recoverDay();
                      if (ok) setConfirmRecovery(false);
                    })}
                  >
                    {busy === 'recovery' ? tr('auto.home.changingRecovery', undefined, 'Меняем…') : tr('auto.home.yesLightDay', undefined, 'Да, лёгкий день')}
                  </button>
                  <button
                    type="button"
                    className="btn btn-dark btn-sm"
                    style={{ flex: 1 }}
                    disabled={busy === 'recovery'}
                    onClick={() => setConfirmRecovery(false)}
                  >
                    {tr('auto.home.keepAsIs', undefined, 'Оставить как есть')}
                  </button>
                </div>
              </div>
            )
          ) : (
            <p className="muted small" style={{ margin: 0 }}>{tr('auto.home.recoveryUnavailable', undefined, 'Восстановление доступно до закрытия цели дня.')}</p>
          )}
        </div>
      </details>
    </div>
  );
}

export default HomePage;
