import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../lib/store';
import type { Quest } from '../lib/types';
import { haptic } from '../lib/telegram';
import { Mascot } from '../game/mascot';
import {
  EXERCISE_NAMES, STREAK_FREEZE_COST, MAX_FREEZES, WEEK_CHEST_GOAL_DAYS,
} from '../game/config.mjs';
import { pickLine } from '../game/mascotLines.mjs';

const EX_NAMES = EXERCISE_NAMES as unknown as Record<string, string>;

const EX_OPTIONS = [
  { key: 'push', label: 'Отжимания', icon: '💪' },
  { key: 'squat', label: 'Приседания', icon: '🦵' },
  { key: 'situp', label: 'Скручивания', icon: '🔥' },
];

function exName(ex: string): string {
  return EX_NAMES[ex] || 'Отжимания';
}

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

const CAL_OPTIONS = [
  { label: 'До 5', hint: 'мягкий старт', push: 4, squat: 8, situp: 8 },
  { label: '5–10', hint: 'базовый темп', push: 7, squat: 12, situp: 12 },
  { label: '11–25', hint: 'уверенный уровень', push: 18, squat: 20, situp: 20 },
  { label: 'Больше 25', hint: 'продвинутый', push: 32, squat: 30, situp: 30 },
];

export function HomePage({ go }: { go: (to: string) => void }) {
  const store = useStore();
  const {
    ready, offline, error, profile, quests, recentWorkouts, mascotLine, mascotMood, mascotSay, track,
    claimQuest, buyFreeze, useRecovery, calibrate, claimChest, refresh, pushToast,
    weekActiveDays, weekChestReady, weekChestClaimed, incomingChallenge, clearIncomingChallenge,
  } = store;

  const [busy, setBusy] = useState<string | null>(null);
  const [confirmRecovery, setConfirmRecovery] = useState(false);
  const [showExPicker, setShowExPicker] = useState(false);
  const [freezeBanner, setFreezeBanner] = useState(false);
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

  const yesterdayReps = useMemo(() => {
    const d = new Date();
    d.setDate(d.getDate() - 1);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    return recentWorkouts
      .filter((w) => {
        const d = new Date(w.created_at);
        const wKey = Number.isNaN(d.getTime()) ? '' : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        return w.exercise === mainEx && wKey === key;
      })
      .reduce((sum, w) => sum + (Number(w.reps) || 0), 0);
  }, [recentWorkouts, mainEx]);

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
    if (mainPct >= 50) return safePick('goal_half', { target: main?.target });
    return safePick('idle_home');
  }, [mascotLine, profile, mainDone, mainPct, main?.target]);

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
          <div className="h2 mt12">Огурчик загружается…</div>
          <p className="muted">Готовим твою цель на сегодня</p>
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
          <div className="h2 mt12">Профиль пока недоступен</div>
          <p className="muted mt8">
            Открой мини-приложение в Telegram или проверь связь{error ? ` (${error})` : ''}. Тренировка с камерой уже работает!
          </p>
          <button
            type="button"
            className="btn btn-primary btn-block mt16"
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
            Тренироваться без сервера
          </button>
        </div>
      </div>
    );
  }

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
            <div className="muted small mt8" style={{ marginTop: 3 }}>{q.progress} из {q.target} повторений</div>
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
                {busy === q.code ? '…' : 'Забрать'}
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-outline btn-sm"
                onClick={() => { haptic('light'); go(`/train?ex=${ex}&mode=free`); }}
              >
                Начать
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
          <div className="small bold" style={{ color: '#7dd3fc' }}>Заморозка сработала — серия сохранена!</div>
        </div>
      )}

      {/* Компактный статус дня */}
      <div className="row between" style={{ padding: '2px 2px 0' }}>
        <div>
          <div className="home-eyebrow">СЕГОДНЯШНЯЯ ТРЕНИРОВКА</div>
          <div className="h1 mt8" style={{ fontSize: 25 }}>День {dayNum}</div>
        </div>
      </div>

      {offline && (
        <div className="card row between mt12" style={{ padding: '8px 12px', borderColor: 'rgba(251,191,36,.25)' }}>
          <span className="small muted" style={{ flex: 1 }}>Нет связи — прогресс на устройстве, обновим при сети</span>
          <button
            type="button"
            className="btn btn-outline btn-sm"
            disabled={Boolean(busy)}
            onClick={() => run('refresh', async () => { await refresh(); })}
          >
            {busy === 'refresh' ? '…' : 'Обновить'}
          </button>
        </div>
      )}

      {incomingChallenge && (
        <div className="card mt12" style={{ border: '1px solid rgba(251,191,36,.4)', background: 'linear-gradient(135deg, rgba(251,191,36,.1), rgba(34,197,94,.05)), #222c44' }}>
          <div className="row between">
            <span className="chip chip-gold">⚔️ Входящий вызов</span>
            <button
              type="button"
              aria-label="Закрыть вызов"
              onClick={() => clearIncomingChallenge()}
              style={{ border: 0, background: 'transparent', color: '#94a3b8', fontSize: 18, cursor: 'pointer', padding: '2px 6px' }}
            >
              ✕
            </button>
          </div>
          <div className="bold mt8" style={{ fontSize: 17 }}>{incomingChallenge.creatorName} вызывает тебя!</div>
          <p className="muted small" style={{ margin: '4px 0 0' }}>
            {exName(incomingChallenge.exercise)} · его результат: {incomingChallenge.creatorReps} повт.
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
              Принять
            </button>
            <button type="button" className="btn btn-dark" onClick={() => clearIncomingChallenge()}>
              Закрыть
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

        <div className="mt12" style={{ fontSize: 12, fontWeight: 800, letterSpacing: '.06em', color: '#7dd3fc' }}>ТВОЯ ЦЕЛЬ НА СЕГОДНЯ</div>
        <h2 className="h1" style={{ fontSize: 28, lineHeight: 1.15, marginTop: 3 }}>
          {main?.kind === 'recovery' ? 'День восстановления' : main ? `${main.target} ${main.exercise === 'squat' ? plural(main.target, 'приседание', 'приседания', 'приседаний') : main.exercise === 'situp' ? plural(main.target, 'скручивание', 'скручивания', 'скручиваний') : plural(main.target, 'отжимание', 'отжимания', 'отжиманий')}` : 'Тренировка дня'}
        </h2>
        <p className="muted" style={{ margin: '6px 0 0' }}>
          {main?.kind === 'recovery'
            ? 'Мягкий темп — серия идёт дальше.'
            : yesterdayReps > 0
              ? `Вчера было ${yesterdayReps}. Сегодня немного больше!`
              : 'Огурчик ждёт тебя!'}
        </p>

        {main && (
          <>
            <div className="row between mt16 mb8">
              <span className="bold" style={{ fontSize: 18 }}>
                {main.progress} из {main.target} повторений
              </span>
              <span className="muted small">{Math.round(mainPct)}%</span>
            </div>
            <div className="bar" style={{ height: 16 }}><i style={{ width: `${Math.max(0, mainPct)}%` }} /></div>

            <div className="row between mt12">
              <div className="row" style={{ gap: 6 }}>
                <span className="chip chip-blue">+{main.xpReward} XP</span>
                <span className="chip chip-gold">+{main.coinReward} 💰</span>
              </div>
              {mainClaimed && <span className="chip chip-green">Цель закрыта ✓</span>}
            </div>

            {main.completed && !main.claimed && (
              <button
                type="button"
                className="btn btn-gold btn-block mt12"
                style={{ fontSize: 18, padding: '16px' }}
                disabled={busy === 'main'}
                onClick={() => run('main', async () => { await claimQuest('main'); })}
              >
                {busy === 'main' ? 'Забираем…' : 'Забрать награду'}
              </button>
            )}

            <button
              type="button"
              className="btn btn-primary btn-block mt12"
              style={{ fontSize: 18, padding: '16px' }}
              onClick={() => startDaily(mainEx)}
            >
              {main.progress > 0 ? 'Продолжить тренировку' : 'Начать тренировку'}
            </button>

            <div className="row center mt8" style={{ gap: 6, justifyContent: 'center', flexWrap: 'nowrap' }}>
              <button
                type="button"
                className="btn home-link-btn"
                style={{ color: '#7dd3fc', fontSize: 13.5, padding: '6px 0', whiteSpace: 'nowrap' }}
                onClick={() => setShowExPicker((v) => !v)}
              >
                Изменить упражнение
              </button>
              <span className="muted">·</span>
              <button
                type="button"
                className="btn home-link-btn"
                style={{ color: '#7dd3fc', fontSize: 13.5, padding: '6px 0', whiteSpace: 'nowrap' }}
                onClick={() => { haptic('light'); go(`/train?ex=${mainEx}&mode=free`); }}
              >
                Свободная тренировка
              </button>
            </div>

            {showExPicker && (
              <div className="mt8" style={{ background: 'rgba(12,18,30,.35)', borderRadius: 14, padding: 10 }}>
                <div className="small muted mb8">Что делаем сегодня? Сразу начнём:</div>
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
              <span className="bold" style={{ fontSize: 14.5 }}>Ещё задания дня</span>
              <span className="small muted">{sideQuests.filter((q) => q.claimed).length}/{sideQuests.length}</span>
            </summary>
            {sideQuests.map(renderSideQuest)}
          </details>
        )}
      </div>

      {!profile.onboarded && (
        <div className="card mt12" style={{ padding: 14, border: '1px solid rgba(34,197,94,0.3)' }}>
          <div className="between">
            <div className="bold" style={{ fontSize: 15 }}>Подстроим цель под тебя</div>
            <button
              type="button"
              className="btn btn-sm"
              style={{ background: 'transparent', color: '#94a3b8', textDecoration: 'underline', padding: '4px 6px' }}
              disabled={Boolean(busy)}
              onClick={() => run('cal', async () => { await calibrate(8, 10, 10); })}
            >Пропустить</button>
          </div>
          <div className="grid2 mt8" style={{ gap: 8 }}>
            {CAL_OPTIONS.map((o) => (
              <button
                key={o.label}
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
          <div className="h2">Недельная цель</div>
          <span className="chip">{weekActiveDays} из {goalDays} дней</span>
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
              {busy === 'chest' ? 'Открываем…' : 'Открыть сундук'}
            </button>
          ) : weekChestClaimed ? (
            <div className="chip chip-green">Сундук получен ✓</div>
          ) : (
            <p className="muted small" style={{ margin: 0 }}>
              Тренируйся {goalDays} дня в неделю — получишь сундук с монетами
            </p>
          )}
        </div>
      </div>

      {/* Серия и восстановление */}
      <details className="card home-details mt12">
        <summary className="row between">
          <span className="bold" style={{ fontSize: 15.5 }}>Серия и восстановление</span>
          <span className="small muted">🔥 {profile.streakCurrent} · ❄️ {profile.streakFreezes}</span>
        </summary>

        <div className="grid2 mt12">
          <div style={{ background: 'rgba(251,146,60,.09)', borderRadius: 12, padding: '10px 12px' }}>
            <div className="h2">{profile.streakCurrent} <span className="small muted" style={{ fontWeight: 700 }}>дн.</span></div>
            <div className="muted small">серия · рекорд {profile.streakBest}</div>
          </div>
          <div style={{ background: 'rgba(56,189,248,.09)', borderRadius: 12, padding: '10px 12px' }}>
            <div className="h2">{profile.streakFreezes} / {maxFreezes}</div>
            <div className="muted small">заморозки в запасе</div>
          </div>
        </div>

        <button
          type="button"
          className="btn btn-outline btn-block btn-sm mt12"
          disabled={freezeDisabled}
          onClick={() => run('freeze', async () => {
            const ok = await buyFreeze();
            if (!ok) pushToast('Проверь баланс монет или запас заморозок', 'info');
          })}
        >
          {busy === 'freeze'
            ? 'Покупаем…'
            : profile.streakFreezes >= maxFreezes
              ? `Максимум заморозок (${maxFreezes})`
              : profile.coins < freezeCost
                ? `Заморозка · ${freezeCost} монет (не хватает)`
                : `Купить заморозку · ${freezeCost} 💰`}
        </button>

        <div className="mt12" style={{ borderTop: '1px solid rgba(255,255,255,.07)', paddingTop: 12 }}>
          {main?.kind === 'recovery' ? (
            <p className="muted small" style={{ margin: 0 }}>Сегодня уже лёгкий восстановительный день.</p>
          ) : canRecover ? (
            !confirmRecovery ? (
              <button
                type="button"
                className="btn btn-outline btn-block btn-sm"
                onClick={() => setConfirmRecovery(true)}
              >
                Устал? Восстановительный день
              </button>
            ) : (
              <div>
                <p className="muted small" style={{ margin: 0, lineHeight: 1.4 }}>
                  Цель станет легче — около 45% обычной, серия не прервётся. Доступно до 2 раз в неделю.
                </p>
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
            )
          ) : (
            <p className="muted small" style={{ margin: 0 }}>Восстановление доступно до закрытия цели дня.</p>
          )}
        </div>
      </details>
    </div>
  );
}

export default HomePage;
