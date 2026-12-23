import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../lib/store';
import type { Quest } from '../lib/types';
import { haptic } from '../lib/telegram';
import { Mascot } from '../game/mascot';
import {
  LEAGUE_TIERS, EXERCISE_NAMES, STREAK_FREEZE_COST, MAX_FREEZES, WEEK_CHEST_GOAL_DAYS,
} from '../game/config.mjs';
import { pickLine } from '../game/mascotLines.mjs';

const EX_NAMES = EXERCISE_NAMES as unknown as Record<string, string>;

function exName(ex: string): string {
  return EX_NAMES[ex] || 'Отжимания';
}

function safePick(event: string, ctx?: Record<string, unknown>): string {
  try {
    const s = pickLine(event, ctx) as string;
    return s || 'Каждый подход приближает тебя к цели! 💪';
  } catch {
    return 'Каждый подход приближает тебя к цели! 💪';
  }
}

const CAL_OPTIONS = [
  { label: 'До 5', hint: 'мягкий старт', push: 4, squat: 8, situp: 8 },
  { label: '5–10', hint: 'базовый темп', push: 7, squat: 12, situp: 12 },
  { label: '11–25', hint: 'уверенный уровень', push: 18, squat: 20, situp: 20 },
  { label: 'Больше 25', hint: 'продвинутый', push: 32, squat: 30, situp: 30 },
];


function plPush(n: number): string {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return 'отжимание';
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return 'отжимания';
  return 'отжиманий';
}

export function HomePage({ go }: { go: (to: string) => void }) {
  const store = useStore();
  const {
    ready, offline, error, profile, quests, mascotLine, mascotMood, mascotSay, track,
    claimQuest, buyFreeze, useRecovery, calibrate, claimChest, refresh, pushToast,
    weekActiveDays, weekChestReady, weekChestClaimed,
  } = store;

  const [busy, setBusy] = useState<string | null>(null);
  const [confirmRecovery, setConfirmRecovery] = useState(false);
  const [freezeBanner, setFreezeBanner] = useState(false);
  const prevFreezes = useRef<number | null>(null);
  const trackedRef = useRef(false);
  const firstSayRef = useRef(false);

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
  const mainDone = Boolean(main?.completed);
  const mainPct = main && main.target > 0 ? (main.progress / main.target) * 100 : 0;

  const homeLine = useMemo(() => {
    if (mascotLine) return mascotLine;
    if (!profile) return safePick('idle_home');
    if (profile.streakCurrent === 0 && !mainDone) return safePick('idle_home');
    const lastDay = (profile as unknown as { lastStreakDay?: string | null }).lastStreakDay;
    if (lastDay && !mainDone) {
      const t = Date.parse(lastDay);
      if (!Number.isNaN(t) && Date.now() - t >= 3 * 86400e3) return safePick('comeback');
    }
    if (mainDone) return safePick('goal_done');
    if (mainPct >= 50) return safePick('goal_half');
    return safePick('idle_home');
  }, [mascotLine, profile, mainDone, mainPct]);

  const run = async (key: string, fn: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(key);
    try {
      await fn();
    } finally {
      setBusy(null);
    }
  };

  if (!ready) {
    return (
      <div className="page">
        <style>{`@keyframes pbPulse { 0%,100% { transform: scale(1); } 50% { transform: scale(1.06); } }`}</style>
        <div className="card center mt16" style={{ padding: '40px 20px' }}>
          <div style={{ animation: 'pbPulse 1.8s ease-in-out infinite', display: 'inline-block' }}>
            <Mascot size={150} mood="hype" />
          </div>
          <div className="h2 mt12">Огурчик загружается…</div>
          <p className="muted">Считаем серию, монеты и готовим цель на сегодня</p>
          <div className="bar mt12"><i style={{ width: '45%' }} /></div>
        </div>
      </div>
    );
  }

  if (!profile) {
    return (
      <div className="page">
        <div className="card center mt16" style={{ padding: '28px 20px' }}>
          <Mascot size={150} mood={offline ? 'rest' : 'idle'} />
          <div className="h2 mt12">Открыто вне Telegram или сервер недоступен</div>
          <p className="muted mt8">
            Профиль и облачный прогресс сейчас недоступны{error ? ` (${error})` : ''}. Но отжиматься с камерой можно уже сейчас!
          </p>
          <button
            type="button"
            className="btn btn-primary btn-block mt16"
            style={{ height: 50 }}
            disabled={Boolean(busy)}
            onClick={() => run('refresh', async () => { await refresh(); })}
          >
            {busy === 'refresh' ? 'Загружаем…' : 'Повторить загрузку'}
          </button>
          <button
            type="button"
            className="btn btn-dark btn-block mt12"
            onClick={() => go('/train?ex=push&mode=free')}
          >
            Тренироваться без сервера 💪
          </button>
        </div>
      </div>
    );
  }

  const goalDays = Number(WEEK_CHEST_GOAL_DAYS) || 4;
  const maxFreezes = Number(MAX_FREEZES) || 2;
  const freezeCost = Number(STREAK_FREEZE_COST) || 150;
  const dayNum = mainDone ? Math.max(1, profile.streakCurrent) : profile.streakCurrent + 1;
  const leagueName = (LEAGUE_TIERS as any)?.[profile.leagueTier]?.name || 'Новичок';
  const sideQuests = (['easy', 'bonus'] as const)
    .map((code) => quests.find((q) => q.code === code))
    .filter((q): q is Quest => Boolean(q));

  const renderSideQuest = (q: Quest) => {
    const isEasy = q.code === 'easy';
    const title = isEasy ? `Разминка-быстрик · ${q.target} ${plPush(q.target)}` : exName(q.exercise);
    const pct = q.target > 0 ? Math.min(100, (q.progress / q.target) * 100) : 0;
    return (
      <div key={q.code} className="card">
        <div className="row between" style={{ alignItems: 'flex-start' }}>
          <div className="row" style={{ flex: 1, minWidth: 0 }}>
            <div
              className="center"
              style={{
                width: 42, height: 42, borderRadius: 14, flexShrink: 0, fontSize: 21,
                background: isEasy ? 'rgba(56,189,248,0.16)' : 'rgba(168,85,247,0.16)',
              }}
            >
              {isEasy ? '⚡' : q.exercise === 'squat' ? '🦵' : q.exercise === 'situp' ? '🔥' : '💪'}
            </div>
            <div style={{ minWidth: 0 }}>
              <div className="bold" style={{ fontSize: 14 }}>{title}</div>
              {!isEasy && <div className="muted small">{q.target} повторений · XP и монеты</div>}
              <div className="small muted mt8">{q.progress} / {q.target}</div>
            </div>
          </div>
          <div style={{ marginLeft: 8 }}>
            {q.claimed ? (
              <span className="chip chip-green">✓</span>
            ) : q.completed ? (
              <button
                type="button"
                className="btn btn-gold btn-sm"
                disabled={busy === q.code}
                onClick={() => run(q.code, async () => { await claimQuest(q.code); })}
              >
                {busy === q.code ? '…' : `+Награда`}
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-outline btn-sm"
                onClick={() => {
                  haptic('light');
                  const ex = ['push', 'squat', 'situp'].includes(q.exercise) ? q.exercise : 'push';
                  go(`/train?ex=${ex}&mode=free`);
                }}
              >
                К делу ▶
              </button>
            )}
          </div>
        </div>
        <div className={`bar mt8${isEasy ? ' bar-blue' : ''}`}><i style={{ width: `${pct}%` }} /></div>
        <div className="row mt8" style={{ gap: 6 }}>
          <span className="chip chip-blue">+{q.xpReward} XP</span>
          <span className="chip chip-gold">+{q.coinReward}</span>
        </div>
      </div>
    );
  };

  return (
    <div className="page">
      <style>{`@keyframes pbFloat { 0%,100% { transform: translateY(0); } 50% { transform: translateY(-4px); } }`}</style>

      {freezeBanner && (
        <div className="card row mb12" style={{ border: '1px solid rgba(56,189,248,0.5)', background: 'rgba(56,189,248,0.12)' }}>
          <span style={{ fontSize: 20 }}>❄️</span>
          <div className="small bold" style={{ color: '#7dd3fc' }}>Заморозка серии сработала — серия сохранена!</div>
        </div>
      )}

      {/* Приветствие и маскот */}
      <div
        className="card center"
        style={{
          paddingTop: 92,
          paddingBottom: 18,
          background: 'radial-gradient(120% 90% at 50% 0%, rgba(34,197,94,0.16) 0%, rgba(28,34,52,1) 65%)',
          overflow: 'visible',
        }}
      >
        <Mascot
          size={156}
          mood={mascotMood || (mainDone ? 'happy' : 'idle')}
          line={homeLine}
          popKey={mascotLine || 'home'}
        />
        <div className="row mt12" style={{ justifyContent: 'center' }}>
          <span className="chip chip-green">Уровень {profile.level}</span>
          <span className="chip">🔥 Серия: {profile.streakCurrent}</span>
        </div>
      </div>

      {/* Стартовая калибровка для новичка — аккуратная карточка в потоке */}
      {!profile.onboarded && (
        <div className="card mt12" style={{ border: '2px solid rgba(34,197,94,0.45)' }}>
          <div className="center" style={{ paddingTop: 8 }}>
            <Mascot size={140} mood="hype" />
          </div>
          <h2 className="h2 center mt8" style={{ textAlign: 'center' }}>Ну что, познакомимся?</h2>
          <p className="muted center" style={{ textAlign: 'center', margin: '6px 0 0', lineHeight: 1.4 }}>
            Я Огурчик! Подстрою цели под твой уровень, чтобы тренироваться было комфортно и честно.
          </p>
          <div className="bold mt16 mb8" style={{ fontSize: 15 }}>
            Сколько отжиманий максимум делаешь за один подход сейчас?
          </div>
          <div className="grid2">
            {CAL_OPTIONS.map((o) => (
              <button
                key={o.label}
                type="button"
                className="btn btn-dark"
                style={{ padding: '12px 8px', height: 'auto', flexDirection: 'column', gap: 2, border: '1px solid #34405e' }}
                disabled={Boolean(busy)}
                onClick={() => run('cal', async () => { await calibrate(o.push, o.squat, o.situp); })}
              >
                <span className="bold" style={{ fontSize: 16, color: '#4ade80' }}>{o.label}</span>
                <span className="muted small">{o.hint}</span>
              </button>
            ))}
          </div>
          <button
            type="button"
            className="btn btn-secondary btn-block mt12"
            onClick={() => go('/train?ex=push&mode=free&cal=1')}
          >
            📷 Проверить с камерой
          </button>
          <div className="center mt8">
            <button
              type="button"
              className="btn btn-sm"
              style={{ background: 'transparent', color: '#94a3b8', textDecoration: 'underline' }}
              disabled={Boolean(busy)}
              onClick={() => run('cal', async () => { await calibrate(8, 10, 10); })}
            >
              Пропустить — выбрать позже
            </button>
          </div>
        </div>
      )}

      {/* ГЛАВНАЯ ЦЕЛЬ ДНЯ */}
      {profile.onboarded && (
        <div
          className="card mt12"
          style={{
            border: mainDone ? '2px solid rgba(34,197,94,0.55)' : '2px solid rgba(34,197,94,0.28)',
            boxShadow: '0 8px 28px rgba(34,197,94,0.08)',
          }}
        >
          <div className="row between">
            <span style={{ fontSize: 11, fontWeight: 800, letterSpacing: 1.2, color: '#4ade80', textTransform: 'uppercase' }}>
              Твоя цель на сегодня
            </span>
            <span className="chip chip-green">День {dayNum} серии</span>
          </div>

          <div className="h1 mt12" style={{ fontSize: 23 }}>
            {main
              ? main.kind === 'recovery'
                ? 'Лёгкий день восстановления'
                : `Сделай ${main.target} ${plPush(main.target)}`
              : 'Цель дня уже близко!'}
          </div>
          {main?.kind === 'recovery' && (
            <>
              <div className="card mt8" style={{ padding: 0, overflow: 'hidden' }}>
                <img src="./img/art_rest.jpg" alt="Огурчик отдыхает" style={{ width: '100%', display: 'block', maxHeight: 160, objectFit: 'cover' }} onError={(e) => { e.currentTarget.parentElement!.style.display = 'none'; }} />
              </div>
              <p className="muted small mt8" style={{ margin: '4px 0 0' }}>
                Полсилы, мягкий темп — серия идёт дальше!
              </p>
            </>
          )}

          {main && (
            <>
              <div className="row between mt16 mb8">
                <span className="bold" style={{ fontSize: 15 }}>
                  {main.progress} из {main.target} повторений
                </span>
                <span className="muted small">{Math.round(Math.min(100, mainPct))}%</span>
              </div>
              <div className="bar" style={{ height: 14 }}><i style={{ width: `${Math.min(100, Math.max(0, mainPct))}%` }} /></div>

              <div className="row mt12" style={{ gap: 8 }}>
                <span className="chip chip-blue">+{main.xpReward} XP</span>
                <span className="chip chip-gold">+{main.coinReward} монет</span>
              </div>

              <div className="mt16">
                {!main.completed ? (
                  <button
                    type="button"
                    className="btn btn-primary btn-block"
                    style={{ height: 54, fontSize: 17 }}
                    onClick={() => {
                      haptic('medium');
                      const left = Math.max(1, main.target - main.progress);
                      go(`/train?ex=push&mode=daily&goal=${left}`);
                    }}
                  >
                    {main.progress > 0 ? 'Продолжить тренировку' : 'Начать с камерой'} 📷
                  </button>
                ) : !main.claimed ? (
                  <>
                    <div className="small bold mb8" style={{ color: '#4ade80' }}>✅ Серия за сегодня засчитана!</div>
                    <button
                      type="button"
                      className="btn btn-gold btn-block"
                      style={{ height: 54, fontSize: 16 }}
                      disabled={busy === 'main'}
                      onClick={() => run('main', async () => { await claimQuest('main'); })}
                    >
                      {busy === 'main' ? 'Забираем награду…' : `Забрать +${main.xpReward} XP и +${main.coinReward} монет`}
                    </button>
                  </>
                ) : (
                  <>
                    <div className="small bold mb8" style={{ color: '#4ade80' }}>✅ Задание выполнено · Серия за сегодня засчитана!</div>
                    <button
                      type="button"
                      className="btn btn-dark btn-block"
                      style={{ height: 52 }}
                      onClick={() => go('/train?ex=push&mode=free')}
                    >
                      Сделано сегодня! Ещё подход для души
                    </button>
                  </>
                )}
              </div>

              {main.kind !== 'recovery' && !main.completed && (
                <div className="mt12 center">
                  {!confirmRecovery ? (
                    <button
                      type="button"
                      className="btn btn-sm"
                      style={{ background: 'transparent', color: '#94a3b8' }}
                      onClick={() => setConfirmRecovery(true)}
                    >
                      Устал или болят мышцы? Сделать восстановительный день
                    </button>
                  ) : (
                    <div className="card mt8" style={{ background: '#151b2b', padding: 12 }}>
                      <div className="small muted" style={{ lineHeight: 1.45 }}>
                        Цель станет легче — около 45% обычной, серия не прервётся. Доступно до 2 раз в неделю.
                      </div>
                      <div className="row mt8">
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          style={{ flex: 1 }}
                          disabled={busy === 'recovery'}
                          onClick={() => run('recovery', async () => {
                            const ok = await useRecovery();
                            if (ok) setConfirmRecovery(false);
                          })}
                        >
                          {busy === 'recovery' ? 'Меняем…' : 'Да, лёгкий день'}
                        </button>
                        <button
                          type="button"
                          className="btn btn-dark btn-sm"
                          style={{ flex: 1 }}
                          disabled={busy === 'recovery'}
                          onClick={() => setConfirmRecovery(false)}
                        >
                          Оставить как есть
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* Серия и заморозки */}
      <div className="card mt12">
        <div className="row between" style={{ alignItems: 'stretch', gap: 10 }}>
          <div className="row" style={{ flex: 1, background: 'rgba(251,146,60,0.1)', borderRadius: 14, padding: '10px 12px' }}>
            <span style={{ fontSize: 26 }}>🔥</span>
            <div>
              <div className="h2">{profile.streakCurrent}</div>
              <div className="muted small">серия · рекорд {profile.streakBest}</div>
            </div>
          </div>
          <div className="row" style={{ flex: 1, background: 'rgba(56,189,248,0.1)', borderRadius: 14, padding: '10px 12px' }}>
            <span style={{ fontSize: 24 }}>❄️</span>
            <div>
              <div className="h2">{profile.streakFreezes} / {maxFreezes}</div>
              <div className="muted small">заморозки</div>
            </div>
          </div>
        </div>
        <div className="row between mt12">
          <button
            type="button"
            className="btn btn-outline btn-sm"
            disabled={profile.streakFreezes >= maxFreezes || busy === 'freeze'}
            onClick={() => run('freeze', async () => {
              const ok = await buyFreeze();
              if (!ok) pushToast('Проверь баланс монет или запас заморозок', 'info');
            })}
          >
            {busy === 'freeze' ? 'Покупаем…' : `Купить заморозку · ${freezeCost} монет`}
          </button>
          <span className="chip chip-gold">💰 {profile.coins}</span>
        </div>
        <p className="muted small mt8" style={{ margin: '8px 0 0', lineHeight: 1.4 }}>
          Заморозка сама спасёт серию, если пропустишь день. А восстановительный день сохраняет серию без перегрузки — не нужно каждый день тренироваться до изнеможения.
        </p>
      </div>

      {/* Соседние задания */}
      {sideQuests.length > 0 && (
        <div className="mt16">
          <div className="row between mb8">
            <h3 className="h2" style={{ margin: 0 }}>Ещё задания дня</h3>
            <span className="muted small">дополнительные награды</span>
          </div>
          <div className="col" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {sideQuests.map(renderSideQuest)}
          </div>
        </div>
      )}

      {/* Цель недели и сундук */}
      <div className="card mt16">
        <div className="row between">
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="h2">🎯 Цель недели</div>
            <div className="muted small mt8">{weekActiveDays} из {goalDays} активных дней</div>
          </div>
          <div style={{ position: 'relative', width: 68, height: 68, flexShrink: 0 }} className="center">
            <span style={{ position: 'absolute', fontSize: 50, lineHeight: 1, userSelect: 'none' }}>🎁</span>
            <img
              src="./img/art_chest.png"
              alt="Сундук недели"
              style={{ position: 'relative', zIndex: 1, width: 68, height: 68, objectFit: 'contain' }}
              onError={(e) => { e.currentTarget.style.display = 'none'; }}
            />
          </div>
        </div>
        <div className="row mt12" style={{ justifyContent: 'space-between', gap: 6 }}>
          {['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'].map((d, i) => {
            const active = i < weekActiveDays;
            return (
              <div key={d} className="col center" style={{ alignItems: 'center', gap: 4, flex: 1 }}>
                <div
                  className="center"
                  style={{
                    width: 32, height: 32, borderRadius: '50%', fontWeight: 800, fontSize: 13,
                    background: active ? '#22c55e' : '#232b40',
                    color: active ? '#052e16' : '#94a3b8',
                    border: active ? 'none' : '1px solid #2e3854',
                  }}
                >
                  {active ? '✓' : i + 1}
                </div>
                <span className="muted" style={{ fontSize: 10 }}>{d}</span>
              </div>
            );
          })}
        </div>
        <div className="mt12">
          {weekChestReady ? (
            <button
              type="button"
              className="btn btn-gold btn-block"
              style={{ height: 50, fontSize: 16 }}
              disabled={busy === 'chest'}
              onClick={() => run('chest', async () => { await claimChest(); })}
            >
              {busy === 'chest' ? 'Открываем…' : 'Открыть сундук недели! 🎁'}
            </button>
          ) : weekChestClaimed ? (
            <button type="button" className="btn btn-dark btn-block" disabled>
              Сундук получен — возвращайся в следующий понедельник
            </button>
          ) : (
            <button type="button" className="btn btn-dark btn-block" disabled>
              Осталось активных дней: {Math.max(0, goalDays - weekActiveDays)}
            </button>
          )}
        </div>
      </div>

      {/* Быстрый доступ к дуэлям и лиге */}
      <div className="grid2 mt16">
        <button
          type="button"
          className="card"
          style={{ textAlign: 'left', cursor: 'pointer', color: 'inherit', border: '1px solid #2b3652' }}
          onClick={() => go('/duel')}
        >
          <div style={{ fontSize: 26 }}>⚔️</div>
          <div className="bold mt8">Дуэль с другом</div>
          <div className="muted small mt8">Позови друга по ссылке</div>
        </button>
        <button
          type="button"
          className="card"
          style={{ textAlign: 'left', cursor: 'pointer', color: 'inherit', border: '1px solid rgba(250,204,21,0.28)' }}
          onClick={() => go('/train?ex=push&mode=ranked')}
        >
          <div style={{ fontSize: 26 }}>🏆</div>
          <div className="bold mt8">Рейтинговый бой</div>
          <div className="muted small mt8">Поднимай свой ELO</div>
        </button>
      </div>

      <button
        type="button"
        className="card row between mt12 btn-block"
        style={{ width: '100%', cursor: 'pointer', color: 'inherit', textAlign: 'left' }}
        onClick={() => go('/league')}
      >
        <div className="row">
          <span style={{ fontSize: 22 }}>🛡️</span>
          <div>
            <div className="small muted">Моя лига</div>
            <div className="bold">{leagueName}</div>
          </div>
        </div>
        <span className="chip chip-blue">Таблица лиги →</span>
      </button>
    </div>
  );
}

export default HomePage;
