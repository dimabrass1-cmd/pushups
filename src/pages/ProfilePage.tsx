import React, { useEffect, useState } from 'react';
import { useStore } from '../lib/store';
import { openTelegramLink, haptic } from '../lib/telegram';
import { Mascot } from '../game/mascot';
import {
  xpProgress, eloTier, EXERCISE_NAMES, ACHIEVEMENTS, getAchievementProgress,
} from '../game/config.mjs';
import type { Profile } from '../lib/types';

type Tab = 'overview' | 'ach' | 'stats';

const EX_NAMES = EXERCISE_NAMES as unknown as Record<string, string>;
const ACH_LIST = ACHIEVEMENTS as unknown as Array<{
  code: string; title: string; desc: string; coins: number;
}>;

function tabFromSearch(search?: Record<string, string>): Tab {
  if (search?.tab === 'ach' || search?.tab === 'stats') return search.tab;
  return 'overview';
}

function achProgress(code: string, profile: Profile) {
  try {
    const raw: any = getAchievementProgress(code, profile, {
      leagueWins: 0, leagueTop3: 0, challengeWins: 0,
    });
    const cur = Number(raw?.cur ?? 0) || 0;
    const target = Number(raw?.target ?? 1) || 1;
    return { cur, target, done: Boolean(raw?.done), pct: Math.min(100, Math.max(0, (cur / target) * 100)) };
  } catch {
    return { cur: 0, target: 1, done: false, pct: 0 };
  }
}

function exName(ex: string): string {
  return EX_NAMES[ex] || ex;
}

function deviceTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  } catch {
    return '';
  }
}

export function ProfilePage({ go, search }: { go: (to: string) => void; search?: Record<string, string> }) {
  const store = useStore();
  const {
    ready, profile, saveSettings, calibrate, pushToast, refresh, recentWorkouts, unlockedAchievements,
  } = store;

  const [tab, setTab] = useState<Tab>(() => tabFromSearch(search));
  const [eloEx, setEloEx] = useState<'push' | 'squat' | 'situp'>('push');
  const [basePush, setBasePush] = useState('8');
  const [baseSquat, setBaseSquat] = useState('10');
  const [baseSitup, setBaseSitup] = useState('10');
  const [busy, setBusy] = useState<string | null>(null);
  const [avatarFailed, setAvatarFailed] = useState(false);

  useEffect(() => {
    setTab(tabFromSearch(search));
  }, [search?.tab]);

  useEffect(() => {
    if (profile?.baselines) {
      setBasePush(String(profile.baselines.push ?? 8));
      setBaseSquat(String(profile.baselines.squat ?? 10));
      setBaseSitup(String(profile.baselines.situp ?? 10));
    }
  }, [profile?.baselines?.push, profile?.baselines?.squat, profile?.baselines?.situp]);

  useEffect(() => {
    setAvatarFailed(false);
  }, [profile?.avatarUrl]);

  if (!profile) {
    return (
      <div className="page">
        <div className="card center mt16" style={{ padding: '32px 20px' }}>
          <Mascot size={150} mood={ready ? 'rest' : 'idle'} />
          <div className="h2 mt12">{ready ? 'Профиль пока недоступен' : 'Загружаем профиль…'}</div>
          <p className="muted small mt8">Попробуй обновить данные или открыть приложение внутри Telegram.</p>
          <button type="button" className="btn btn-primary btn-block mt12" onClick={() => { void refresh(); }}>
            Повторить загрузку
          </button>
        </div>
      </div>
    );
  }

  const xp = xpProgress(profile.xp) as { level: number; intoLevel: number; needed: number; pct: number };
  const rating = eloEx === 'push' ? profile.eloPush : eloEx === 'squat' ? profile.eloSquat : profile.eloSitup;
  const tier: any = (() => {
    try { return eloTier(rating); } catch { return { icon: '🛡️', name: 'Новичок' }; }
  })();
  const winrate = profile.gamesPlayed > 0 ? Math.round((profile.wins / profile.gamesPlayed) * 100) : 0;
  const devTz = deviceTimezone();

  const switchTab = (next: Tab) => {
    haptic('light');
    setTab(next);
  };

  const doSaveSettings = async (key: string, opts: { tz?: string; pushEnabled?: boolean; pushHour?: number }) => {
    if (busy) return;
    setBusy(key);
    try {
      await saveSettings(opts);
    } finally {
      setBusy(null);
    }
  };

  const handleCalibrateSave = async () => {
    if (busy) return;
    const clamp = (s: string, fallback: number) => {
      const n = Math.round(Number(s));
      return Number.isFinite(n) && n > 0 ? Math.min(300, n) : fallback;
    };
    const p = clamp(basePush, 8);
    const sq = clamp(baseSquat, 10);
    const st = clamp(baseSitup, 10);
    setBasePush(String(p));
    setBaseSquat(String(sq));
    setBaseSitup(String(st));
    setBusy('cal');
    try {
      const ok = await calibrate(p, sq, st);
      if (ok) pushToast('Цели пересчитаны под новый уровень', 'good');
    } finally {
      setBusy(null);
    }
  };

  const achRows = ACH_LIST
    .map((a) => {
      const p = achProgress(a.code, profile);
      const open = unlockedAchievements.includes(a.code) || p.done;
      return { a, p, open };
    })
    .sort((x, y) => {
      if (x.open !== y.open) return x.open ? 1 : -1;
      return y.p.pct - x.p.pct;
    });
  const openAchCount = achRows.filter((r) => r.open).length;

  const renderRecentWorkouts = (limit?: number) => {
    const list = limit ? recentWorkouts.slice(0, limit) : recentWorkouts;
    if (list.length === 0) {
      return <p className="muted small">Тренировок пока не было — самое время сделать первую!</p>;
    }
    return list.map((w) => {
      let dateStr = w.created_at;
      try {
        dateStr = new Date(w.created_at).toLocaleString('ru-RU', {
          day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit',
        });
      } catch {}
      return (
        <div key={w.id} className="list-row row between">
          <div className="row">
            <span style={{ fontSize: 20 }}>
              {w.exercise === 'push' ? '💪' : w.exercise === 'squat' ? '🦵' : '🔥'}
            </span>
            <div>
              <div className="bold" style={{ fontSize: 14 }}>{exName(w.exercise)}</div>
              <div className="muted small">{dateStr}</div>
            </div>
          </div>
          <div style={{ textAlign: 'right' }}>
            <div className="bold" style={{ color: '#4ade80' }}>{w.reps} повт.</div>
            <div className="muted small">подход {w.best_set}</div>
          </div>
        </div>
      );
    });
  };

  return (
    <div className="page">
      {/* Шапка профиля */}
      <div className="card">
        <div className="row" style={{ alignItems: 'center', gap: 12 }}>
          <div
            style={{
              position: 'relative', width: 76, height: 76, borderRadius: '50%', overflow: 'hidden',
              background: 'rgba(34,197,94,0.15)', flexShrink: 0, border: '2px solid rgba(34,197,94,0.45)',
            }}
            className="center"
          >
            {(!profile.avatarUrl || avatarFailed) && <Mascot size={64} />}
            {profile.avatarUrl && !avatarFailed && (
              <img
                src={profile.avatarUrl}
                alt={profile.displayName}
                style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover' }}
                onError={() => setAvatarFailed(true)}
              />
            )}
          </div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="h2" style={{ wordBreak: 'break-word' }}>{profile.displayName || 'Игрок'}</div>
            {profile.username && <div className="muted small mt8">@{profile.username}</div>}
            <div className="row mt8" style={{ gap: 6 }}>
              <span className="chip chip-green">Уровень {xp?.level || profile.level}</span>
              <span className="chip chip-gold">💰 {profile.coins}</span>
            </div>
          </div>
          <div className="center" style={{ flexShrink: 0 }}>
            <Mascot size={64} mood="happy" />
          </div>
        </div>
        <div className="row between mt12 mb8">
          <span className="bold small">Уровень {xp?.level || profile.level}</span>
          <span className="muted small">{xp?.intoLevel ?? 0} / {xp?.needed ?? 100} XP</span>
        </div>
        <div className="bar bar-blue"><i style={{ width: `${Math.min(100, Math.max(0, xp?.pct || 0))}%` }} /></div>
      </div>

      <div className="seg mt12">
        {([
          ['overview', 'Обзор'],
          ['ach', 'Достижения'],
          ['stats', 'Статистика'],
        ] as Array<[Tab, string]>).map(([id, label]) => (
          <button
            key={id}
            type="button"
            aria-pressed={tab === id}
            className={tab === id ? 'active' : ''}
            onClick={() => switchTab(id)}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === 'overview' && (
        <>
          {/* ELO и ранг */}
          <div className="card mt12">
            <div className="row between">
              <div className="h2">Рейтинг и ранг</div>
              <span
                className="chip"
                style={{
                  background: 'rgba(250,204,21,0.14)',
                  color: tier?.color || '#facc15',
                  border: '1px solid rgba(250,204,21,0.3)',
                }}
              >
                {tier?.icon || '🛡️'} {tier?.name || 'Новичок'}
              </span>
            </div>
            <div className="seg mt12">
              {([
                ['push', 'Отжимания'],
                ['squat', 'Приседания'],
                ['situp', 'Корпус'],
              ] as const).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  className={eloEx === id ? 'active' : ''}
                  onClick={() => { haptic('light'); setEloEx(id); }}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="row between mt12">
              <div>
                <div className="h1" style={{ fontSize: 34, color: '#38bdf8' }}>{rating}</div>
                <div className="muted small">ELO в режиме «{eloEx === 'push' ? 'Отжимания' : eloEx === 'squat' ? 'Приседания' : 'Корпус'}»</div>
              </div>
              {profile.gamesPlayed > 0 && (
                <div style={{ textAlign: 'right' }}>
                  <div className="h2" style={{ color: '#4ade80' }}>{winrate}%</div>
                  <div className="muted small">винрейт</div>
                </div>
              )}
            </div>
            <div className="grid2 mt12" style={{ gridTemplateColumns: 'repeat(3, 1fr)', display: 'grid', gap: 8 }}>
              <div className="card center" style={{ padding: 10, background: '#171d2d' }}>
                <div className="bold" style={{ fontSize: 18 }}>{profile.gamesPlayed}</div>
                <div className="muted small">игр</div>
              </div>
              <div className="card center" style={{ padding: 10, background: '#171d2d' }}>
                <div className="bold" style={{ fontSize: 18, color: '#4ade80' }}>{profile.wins}</div>
                <div className="muted small">побед</div>
              </div>
              <div className="card center" style={{ padding: 10, background: '#171d2d' }}>
                <div className="bold" style={{ fontSize: 18, color: '#f87171' }}>{profile.losses}</div>
                <div className="muted small">поражений</div>
              </div>
            </div>
          </div>

          {/* Быстрые действия */}
          <div className="grid2 mt12">
            <button type="button" className="btn btn-primary" style={{ height: 50 }} onClick={() => go('/train?ex=push&mode=free')}>
              Тренироваться 💪
            </button>
            <button type="button" className="btn btn-secondary" style={{ height: 50 }} onClick={() => go('/duel')}>
              Дуэль ⚔️
            </button>
          </div>
          <p className="muted small mt8" style={{ margin: '8px 2px 0', lineHeight: 1.4 }}>
            Монеты тратятся на заморозку серии (на главной) — стрики не сгорают в тяжёлые недели
          </p>

          {/* Уведомления и часовой пояс */}
          <div className="card mt16">
            <div className="row between">
              <div className="h2">Напоминания от Огурчика</div>
              <button
                type="button"
                role="switch"
                aria-checked={Boolean(profile.pushEnabled)}
                aria-label="Напоминания о тренировках"
                disabled={busy === 'pushEnabled'}
                onClick={() => { void doSaveSettings('pushEnabled', { pushEnabled: !profile.pushEnabled }); }}
                style={{
                  width: 52, height: 30, borderRadius: 999, border: 'none', cursor: 'pointer',
                  background: profile.pushEnabled ? '#22c55e' : '#334155', position: 'relative', transition: 'background 0.2s',
                  flexShrink: 0,
                }}
              >
                <span
                  style={{
                    position: 'absolute', top: 3, left: profile.pushEnabled ? 25 : 3,
                    width: 24, height: 24, borderRadius: '50%', background: '#fff', transition: 'left 0.2s',
                  }}
                />
              </button>
            </div>
            <div className="muted small mt8">Напоминания о тренировках в личку от бота, чтобы серия не прерывалась.</div>

            <div className="mt12">
              <label className="small muted" htmlFor="push-hour-select">Во сколько присылать напоминание</label>
              <select
                id="push-hour-select"
                className="select mt8"
                style={{ width: '100%' }}
                value={profile.pushHour ?? 19}
                disabled={busy === 'pushHour'}
                onChange={(e) => { void doSaveSettings('pushHour', { pushHour: Number(e.target.value) }); }}
              >
                {Array.from({ length: 14 }, (_, i) => i + 8).map((h) => (
                  <option key={h} value={h}>{`${String(h).padStart(2, '0')}:00`}</option>
                ))}
              </select>
            </div>

            {!profile.botStarted ? (
              <div className="card mt12" style={{ background: 'rgba(56,189,248,0.1)', border: '1px solid rgba(56,189,248,0.3)', padding: 12 }}>
                <div className="small" style={{ lineHeight: 1.45 }}>
                  Нажми Start в боте, чтобы Огурчик мог присылать тебе напоминания в личку. Без этого Telegram не даёт боту писать первым.
                </div>
                <button
                  type="button"
                  className="btn btn-secondary btn-block btn-sm mt12"
                  onClick={() => openTelegramLink('https://t.me/pushupbattleapp_bot')}
                >
                  Открыть бота и нажать /start 🥒
                </button>
              </div>
            ) : (
              <div className="small bold mt12" style={{ color: '#4ade80' }}>✅ Бот подключён и присылает уведомления</div>
            )}

            <div className="list-row mt12" style={{ paddingTop: 12 }}>
              <div className="row between">
                <span className="small muted">Часовой пояс: <b style={{ color: '#e2e8f0' }}>{profile.timezone || 'не задан'}</b></span>
              </div>
              {devTz && devTz !== profile.timezone && (
                <button
                  type="button"
                  className="btn btn-outline btn-sm mt8"
                  disabled={busy === 'tz'}
                  onClick={() => { void doSaveSettings('tz', { tz: devTz }); }}
                >
                  {busy === 'tz' ? 'Сохраняем…' : 'Поставить мой текущий пояс'}
                </button>
              )}
            </div>
          </div>

          {/* Повторная калибровка */}
          <div className="card mt12">
            <div className="row between">
              <div className="h2">Мой уровень силы</div>
              <span className="chip chip-blue">Калибровка</span>
            </div>
            <p className="muted small mt8" style={{ lineHeight: 1.4 }}>
              Укажи, сколько повторений делаешь за один подход — Огурчик подстроит дневные цели. Цели текущего дня пересчитываются, если прогресс по ним ещё 0.
            </p>
            <div className="mt12" style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8 }}>
              <div>
                <label className="small muted" htmlFor="cal-push">Отжимания</label>
                <input
                  id="cal-push"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={300}
                  className="input mt8"
                  style={{ width: '100%' }}
                  value={basePush}
                  onChange={(e) => setBasePush(e.target.value)}
                />
              </div>
              <div>
                <label className="small muted" htmlFor="cal-squat">Приседания</label>
                <input
                  id="cal-squat"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={300}
                  className="input mt8"
                  style={{ width: '100%' }}
                  value={baseSquat}
                  onChange={(e) => setBaseSquat(e.target.value)}
                />
              </div>
              <div>
                <label className="small muted" htmlFor="cal-situp">Корпус</label>
                <input
                  id="cal-situp"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={300}
                  className="input mt8"
                  style={{ width: '100%' }}
                  value={baseSitup}
                  onChange={(e) => setBaseSitup(e.target.value)}
                />
              </div>
            </div>
            <button
              type="button"
              className="btn btn-primary btn-block mt12"
              disabled={busy === 'cal'}
              onClick={() => { void handleCalibrateSave(); }}
            >
              {busy === 'cal' ? 'Пересчитываем…' : 'Сохранить уровень'}
            </button>
          </div>

          {/* Последние тренировки */}
          <div className="card mt12">
            <div className="h2 mb8">Последние тренировки</div>
            {renderRecentWorkouts(5)}
            <button
              type="button"
              className="btn btn-dark btn-block btn-sm mt12"
              onClick={() => { haptic('light'); setTab('stats'); }}
            >
              Вся статистика →
            </button>
          </div>
        </>
      )}

      {tab === 'ach' && (
        <div className="mt12">
          <div className="row between mb8" style={{ padding: '0 2px' }}>
            <div className="h2">Достижения</div>
            <span className="chip chip-green">{openAchCount} / {ACH_LIST.length}</span>
          </div>
          <div className="col" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {achRows.map(({ a, p, open }) => (
              <div
                key={a.code}
                className="card"
                style={{
                  opacity: open ? 1 : 0.88,
                  border: open ? '1px solid rgba(34,197,94,0.45)' : undefined,
                  background: open ? 'linear-gradient(135deg, rgba(34,197,94,0.12), #1c2234 55%)' : undefined,
                }}
              >
                <div className="row between" style={{ alignItems: 'flex-start' }}>
                  <div className="row">
                    <div
                      className="center"
                      style={{
                        width: 40, height: 40, borderRadius: 12, fontSize: 20, flexShrink: 0,
                        background: open ? '#22c55e' : '#252e45',
                      }}
                    >
                      {open ? '✅' : '🏅'}
                    </div>
                    <div>
                      <div className="bold">{a.title}</div>
                      <div className="muted small mt8">{a.desc}</div>
                    </div>
                  </div>
                  {open && <span className="chip chip-green">Получено ✓</span>}
                </div>
                <div className={`bar mt12${open ? ' bar-gold' : ''}`}><i style={{ width: `${p.pct}%` }} /></div>
                <div className="row between mt8">
                  <span className="small muted">{Math.min(p.cur, p.target)} / {p.target}</span>
                  <span className="chip chip-gold">+{a.coins} монет</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {tab === 'stats' && (
        <div className="mt12">
          <div className="grid2">
            {[
              { label: 'Всего повторений', val: profile.totalReps, icon: '💪', accent: '#4ade80' },
              { label: 'Тренировок', val: profile.workoutsCount, icon: '🏋️', accent: '#38bdf8' },
              { label: 'Рекорд отжиманий', val: profile.pushBest, icon: '🔥', accent: '#fb923c' },
              { label: 'Рекорд приседаний', val: profile.squatBest, icon: '🦵', accent: '#a78bfa' },
              { label: 'Рекорд скручиваний', val: profile.situpBest, icon: '⚡', accent: '#facc15' },
              { label: 'Побед в дуэлях', val: profile.wins, icon: '🏆', accent: '#4ade80' },
            ].map((s) => (
              <div key={s.label} className="card">
                <div className="row between">
                  <span style={{ fontSize: 22 }}>{s.icon}</span>
                </div>
                <div className="h1 mt8" style={{ color: s.accent }}>{s.val}</div>
                <div className="muted small mt8">{s.label}</div>
              </div>
            ))}
          </div>
          <div className="card mt12 row between" style={{ background: 'rgba(251,146,60,0.1)', border: '1px solid rgba(251,146,60,0.3)' }}>
            <div className="row">
              <span style={{ fontSize: 26 }}>🔥</span>
              <div>
                <div className="bold">Лучшая серия тренировок</div>
                <div className="muted small">Текущая серия: {profile.streakCurrent} дн.</div>
              </div>
            </div>
            <div className="h2" style={{ color: '#fb923c' }}>{profile.streakBest} дн.</div>
          </div>

          <div className="card mt12">
            <div className="row between mb8">
              <div className="h2">Последние тренировки</div>
              <button type="button" className="btn btn-outline btn-sm" onClick={() => go('/train?ex=push&mode=free')}>+ Тренировка</button>
            </div>
            {renderRecentWorkouts()}
          </div>
        </div>
      )}

      {/* Правила */}
      <div className="row mt16" style={{ justifyContent: 'center', gap: 18, flexWrap: 'wrap' }}>
        <button
          type="button"
          className="btn btn-sm"
          style={{ background: 'transparent', color: '#94a3b8', textDecoration: 'underline' }}
          onClick={() => go('/privacy')}
        >
          Политика конфиденциальности
        </button>
        <button
          type="button"
          className="btn btn-sm"
          style={{ background: 'transparent', color: '#94a3b8', textDecoration: 'underline' }}
          onClick={() => go('/terms')}
        >
          Условия использования
        </button>
      </div>
      <p className="muted small center mt8" style={{ textAlign: 'center' }}>Pushup Battle · сделано с Огурчиком 🥒</p>
    </div>
  );
}

export default ProfilePage;
