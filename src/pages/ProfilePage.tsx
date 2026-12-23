import { useEffect, useState } from 'react';
import { useStore } from '../lib/store';
import { openTelegramLink, haptic } from '../lib/telegram';
import { Mascot } from '../game/mascot';
import {
  xpProgress, eloTier, EXERCISE_NAMES, ACHIEVEMENTS, getAchievementProgress,
} from '../game/config.mjs';
import type { Profile } from '../lib/types';

type Tab = 'character' | 'progress' | 'settings';
type ExKey = 'push' | 'squat' | 'situp';

const EX_NAMES = EXERCISE_NAMES as unknown as Record<string, string>;
const ACH_LIST = ACHIEVEMENTS as unknown as Array<{
  code: string; title: string; desc: string; coins: number;
}>;

const CAL_OPTIONS = [
  { label: 'До 5 отжиманий', hint: 'мягкий старт', push: 4, squat: 8, situp: 8 },
  { label: '5–10', hint: 'базовый темп', push: 7, squat: 12, situp: 12 },
  { label: '11–25', hint: 'уверенно', push: 18, squat: 20, situp: 20 },
  { label: '25+', hint: 'продвинутый', push: 32, squat: 30, situp: 30 },
];

function tabFromSearch(search?: Record<string, string>): Tab {
  const t = search?.tab;
  if (t === 'progress' || t === 'stats') return 'progress';
  if (t === 'settings') return 'settings';
  return 'character';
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

function Toggle({ checked, disabled, onChange, label }: {
  checked: boolean; disabled?: boolean; onChange: () => void; label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={onChange}
      style={{
        width: 52, height: 30, borderRadius: 999, border: 'none', cursor: 'pointer',
        background: checked ? '#22c55e' : '#334155', position: 'relative', transition: 'background 0.2s',
        flexShrink: 0, opacity: disabled ? 0.6 : 1,
      }}
    >
      <span
        style={{
          position: 'absolute', top: 3, left: checked ? 25 : 3,
          width: 24, height: 24, borderRadius: '50%', background: '#fff', transition: 'left 0.2s',
        }}
      />
    </button>
  );
}

export function ProfilePage({ go, search }: { go: (to: string) => void; search?: Record<string, string> }) {
  const {
    ready, profile, saveSettings, calibrate, pushToast, refresh, recentWorkouts,
    unlockedAchievements, weekActiveDays,
  } = useStore();

  const [tab, setTab] = useState<Tab>(() => tabFromSearch(search));
  const [eloEx, setEloEx] = useState<ExKey>('push');
  const [basePush, setBasePush] = useState('8');
  const [baseSquat, setBaseSquat] = useState('10');
  const [baseSitup, setBaseSitup] = useState('10');
  const [busy, setBusy] = useState<string | null>(null);
  const [soundOn, setSoundOn] = useState<boolean>(() => {
    try { return localStorage.getItem('pb_sound_v1') !== '0'; } catch { return true; }
  });
  const [calSaved, setCalSaved] = useState<string | null>(null);
  const [showAllWorkouts, setShowAllWorkouts] = useState(false);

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
  const tier: { icon: string; name: string; color?: string } = (() => {
    try { return eloTier(rating); } catch { return { icon: '🛡️', name: 'Новичок', color: '#38bdf8' }; }
  })();
  const winrate = profile.gamesPlayed > 0 ? Math.round((profile.wins / profile.gamesPlayed) * 100) : 0;
  const devTz = deviceTimezone();

  const switchTab = (next: Tab) => {
    if (next === tab) return;
    haptic('light');
    setTab(next);
    go(next === 'character' ? '/profile' : '/profile?tab=' + next);
  };

  const doSaveSettings = async (key: string, opts: { tz?: string; pushEnabled?: boolean; pushHour?: number }) => {
    if (busy) return;
    setBusy(key);
    haptic('light');
    try {
      const ok = await saveSettings(opts);
      if (ok) pushToast('Настройки сохранены', 'good');
    } finally {
      setBusy(null);
    }
  };

  const runCalibrate = async (p: number, sq: number, st: number, label: string) => {
    if (busy) return;
    setBusy('cal');
    setCalSaved(null);
    try {
      const ok = await calibrate(p, sq, st);
      if (ok) {
        setBasePush(String(p));
        setBaseSquat(String(sq));
        setBaseSitup(String(st));
        setCalSaved(label);
        pushToast('Цели пересчитаны под твой уровень', 'good');
      }
    } finally {
      setBusy(null);
    }
  };

  const handleCalibrateSave = async () => {
    const clamp = (s: string, fallback: number) => {
      const n = Math.round(Number(s));
      return Number.isFinite(n) && n > 0 ? Math.min(300, n) : fallback;
    };
    const p = clamp(basePush, 8);
    const sq = clamp(baseSquat, 10);
    const st = clamp(baseSitup, 10);
    await runCalibrate(p, sq, st, `${p} / ${sq} / ${st}`);
  };

  const toggleSound = () => {
    const next = !soundOn;
    setSoundOn(next);
    try { localStorage.setItem('pb_sound_v1', next ? '1' : '0'); } catch {}
    if (!next && typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try { window.speechSynthesis.cancel(); } catch {}
    }
    haptic('light');
  };

  const achRows = ACH_LIST.map((a) => {
    const p = achProgress(a.code, profile);
    const open = unlockedAchievements.includes(a.code) || p.done;
    return { a, p, open };
  });
  const openAchCount = achRows.filter((r) => r.open).length;

  const shownWorkouts = recentWorkouts.slice(0, showAllWorkouts ? 8 : 5);

  const renderWorkoutRow = (w: (typeof recentWorkouts)[number]) => {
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
          <div className="muted small">лучшая серия {w.best_set}</div>
        </div>
      </div>
    );
  };

  return (
    <div className="page">
      <div className="row between mb12" style={{ padding: '0 2px' }}>
        <div className="h1" style={{ fontSize: 21, wordBreak: 'break-word' }}>{profile.displayName || 'Профиль'}</div>
        {profile.username && <span className="muted small">@{profile.username}</span>}
      </div>

      <div className="seg">
        {([
          ['character', 'Персонаж'],
          ['progress', 'Прогресс'],
          ['settings', 'Настройки'],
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

      {tab === 'character' && (
        <>
          <div className="card mt12 center">
            <Mascot size={120} mood="happy" />
            <div className="bold" style={{ fontSize: 15 }}>«Каждый подход делает нас сильнее!»</div>
            <div className="row between mt12 mb8">
              <span className="chip chip-green">Уровень {profile.level || xp.level}</span>
              <span className="muted small">{xp.intoLevel} / {xp.needed} XP · {xp.pct}%</span>
            </div>
            <div className="bar bar-blue"><i style={{ width: `${Math.min(100, Math.max(0, xp.pct))}%` }} /></div>

            <div className="card mt12" style={{ padding: 12, background: 'rgba(250,204,21,0.08)', border: '1px solid rgba(250,204,21,0.25)' }}>
              <div className="row between" style={{ alignItems: 'center' }}>
                <span className="chip chip-gold">💰 {profile.coins}</span>
                <span className="small muted">Твои монеты</span>
              </div>
              <div className="muted small mt8" style={{ textAlign: 'left' }}>
                Монеты тратятся на заморозку серии на главной
              </div>
            </div>
          </div>

          <div className="row between mt16 mb8" style={{ padding: '0 2px' }}>
            <div className="h2">Достижения</div>
            <span className="chip chip-green">{openAchCount} / {ACH_LIST.length}</span>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8 }}>
            {achRows.map(({ a, p, open }) => (
              <div
                key={a.code}
                className="card"
                style={{
                  padding: 12, display: 'flex', flexDirection: 'column',
                  opacity: open ? 1 : 0.9,
                  border: open ? '1px solid rgba(34,197,94,0.5)' : undefined,
                  background: open ? 'linear-gradient(135deg, rgba(34,197,94,0.14), #1c2234 65%)' : undefined,
                }}
              >
                <div className="row between mb8" style={{ alignItems: 'center' }}>
                  <span style={{ fontSize: 18 }}>{open ? '✅' : '🏅'}</span>
                  <span className="chip chip-gold" style={{ fontSize: 11, padding: '3px 8px' }}>+{a.coins} монет</span>
                </div>
                <div className="bold" style={{ fontSize: 13, lineHeight: 1.25 }}>{a.title}</div>
                <div className="muted" style={{ fontSize: 11, lineHeight: 1.3, marginTop: 4, flex: 1 }}>{a.desc}</div>
                <div className={`bar mt8${open ? ' bar-gold' : ''}`} style={{ height: 6 }}>
                  <i style={{ width: `${p.pct}%` }} />
                </div>
                <div className="small muted mt8" style={{ fontSize: 11 }}>
                  {open ? <b style={{ color: '#4ade80' }}>Получено ✓</b> : `${Math.min(p.cur, p.target)} / ${p.target}`}
                </div>
              </div>
            ))}
          </div>
        </>
      )}

      {tab === 'progress' && (
        <>
          <div className="card mt12">
            <div className="row between mb8">
              <div className="h2">Серии активности</div>
              <span style={{ fontSize: 20 }}>🔥</span>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 8 }}>
              <div className="card center" style={{ padding: 10, background: '#171d2d' }}>
                <div className="h2" style={{ color: '#fb923c' }}>{profile.streakCurrent}</div>
                <div className="muted small">текущая серия</div>
              </div>
              <div className="card center" style={{ padding: 10, background: '#171d2d' }}>
                <div className="h2" style={{ color: '#facc15' }}>{profile.streakBest}</div>
                <div className="muted small">рекорд серии</div>
              </div>
              <div className="card center" style={{ padding: 10, background: '#171d2d' }}>
                <div className="h2" style={{ color: '#4ade80' }}>{weekActiveDays}</div>
                <div className="muted small">дней за неделю</div>
              </div>
            </div>
          </div>

          <div className="card mt12">
            <div className="h2 mb8">Рекорды за один подход</div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 8 }}>
              {[
                { label: 'Отжимания', val: profile.pushBest, icon: '💪', color: '#4ade80' },
                { label: 'Приседания', val: profile.squatBest, icon: '🦵', color: '#38bdf8' },
                { label: 'Пресс', val: profile.situpBest, icon: '⚡', color: '#facc15' },
              ].map((r) => (
                <div key={r.label} className="card center" style={{ padding: 10, background: '#171d2d' }}>
                  <div style={{ fontSize: 20 }}>{r.icon}</div>
                  <div className="h1 mt8" style={{ fontSize: 26, color: r.color }}>{r.val}</div>
                  <div className="muted small mt8">{r.label}</div>
                </div>
              ))}
            </div>
          </div>

          <div className="card mt12">
            <div className="row between mb12">
              <div className="h2">Тренировки и бои</div>
              <span className="chip chip-green">Винрейт {winrate}%</span>
            </div>
            <div className="grid2">
              {[
                { label: 'Всего повторений', val: profile.totalReps },
                { label: 'Тренировок', val: profile.workoutsCount },
                { label: 'Побед', val: profile.wins },
                { label: 'Поражений', val: profile.losses },
              ].map((s) => (
                <div key={s.label} className="card" style={{ padding: 10, background: '#171d2d' }}>
                  <div className="h2" style={{ fontSize: 20 }}>{s.val}</div>
                  <div className="muted small">{s.label}</div>
                </div>
              ))}
            </div>
            <div className="muted small mt8">Сыграно матчей: {profile.gamesPlayed}</div>

            <div style={{ borderTop: '1px solid rgba(255,255,255,0.08)', marginTop: 12, paddingTop: 12 }}>
              <div className="row between mb8">
                <span className="bold small">Рейтинг ELO</span>
                <span className="chip" style={{ color: tier.color || '#38bdf8', background: 'rgba(56,189,248,0.12)' }}>
                  {tier.icon} {tier.name}
                </span>
              </div>
              <div className="seg">
                {([
                  ['push', 'Отжимания'],
                  ['squat', 'Приседания'],
                  ['situp', 'Пресс'],
                ] as Array<[ExKey, string]>).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    className={eloEx === id ? 'active' : ''}
                    style={{ fontSize: 12, padding: '8px 4px' }}
                    onClick={() => { haptic('light'); setEloEx(id); }}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="row between mt8">
                <span className="muted small">{exName(eloEx)}</span>
                <span className="h2" style={{ color: '#38bdf8', fontSize: 20 }}>{rating}</span>
              </div>
            </div>
          </div>

          <div className="card mt12">
            <div className="row between mb8">
              <div className="h2">Последние тренировки</div>
              <button type="button" className="btn btn-outline btn-sm" onClick={() => go('/train?ex=push&mode=free')}>+ Тренировка</button>
            </div>
            {shownWorkouts.length === 0 ? (
              <p className="muted small">Тренировок пока не было — самое время сделать первую!</p>
            ) : (
              shownWorkouts.map(renderWorkoutRow)
            )}
            {recentWorkouts.length > 5 && (
              <button
                type="button"
                className="btn btn-dark btn-block btn-sm mt12"
                onClick={() => { haptic('light'); setShowAllWorkouts((v) => !v); }}
              >
                {showAllWorkouts ? 'Скрыть' : `Показать все (${Math.min(8, recentWorkouts.length)})`}
              </button>
            )}
          </div>
        </>
      )}

      {tab === 'settings' && (
        <>
          <div className="card mt12">
            <div className="row between">
              <div className="h2">Уведомления</div>
              <Toggle
                checked={Boolean(profile.pushEnabled)}
                disabled={busy === 'pushEnabled'}
                label="Напоминания о тренировках"
                onChange={() => { void doSaveSettings('pushEnabled', { pushEnabled: !profile.pushEnabled }); }}
              />
            </div>
            <div className="muted small mt8">Напоминания присылает бот в личку, чтобы твоя серия не прерывалась.</div>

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

            <div className="list-row mt12" style={{ paddingTop: 12 }}>
              <div className="row between" style={{ width: '100%' }}>
                <span className="small muted">Пояс: <b style={{ color: '#e2e8f0' }}>{profile.timezone || 'не задан'}</b></span>
                {devTz && (
                  <button
                    type="button"
                    className="btn btn-outline btn-sm"
                    disabled={busy === 'tz' || devTz === profile.timezone}
                    onClick={() => { void doSaveSettings('tz', { tz: devTz }); }}
                  >
                    {busy === 'tz' ? 'Сохраняем…' : 'Мой текущий пояс'}
                  </button>
                )}
              </div>
            </div>

            {!profile.botStarted ? (
              <div className="card mt12" style={{ background: 'rgba(56,189,248,0.1)', border: '1px solid rgba(56,189,248,0.3)', padding: 12 }}>
                <div className="small" style={{ lineHeight: 1.45 }}>
                  Открой бота и нажми Start — иначе Telegram не разрешает боту писать первым.
                </div>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm mt12"
                  onClick={() => openTelegramLink('https://t.me/pushupbattleapp_bot')}
                >
                  Открыть бота, чтобы получать напоминания
                </button>
              </div>
            ) : (
              <div className="small bold mt12" style={{ color: '#4ade80' }}>✅ Бот подключён и присылает уведомления</div>
            )}
          </div>

          <div className="card mt12">
            <div className="row between">
              <div className="col">
                <div className="h2">Звук и голос</div>
                <div className="muted small mt8">Голосовые подсказки и звук отсчёта во время тренировки.</div>
              </div>
              <Toggle
                checked={soundOn}
                label="Звук и голосовые подсказки"
                onChange={toggleSound}
              />
            </div>
          </div>

          <div className="card mt12">
            <div className="h2">Калибровка целей</div>
            <p className="muted small mt8" style={{ lineHeight: 1.45 }}>
              Подскажи, сколько примерно делаешь за подход — Огурчик подберёт посильную цель дня.
            </p>
            <div className="grid2 mt12">
              {CAL_OPTIONS.map((o) => (
                <button
                  key={o.label}
                  type="button"
                  className="btn btn-dark"
                  style={{ padding: '12px 8px', minHeight: 62, flexDirection: 'column', gap: 3 }}
                  disabled={Boolean(busy)}
                  onClick={() => { void runCalibrate(o.push, o.squat, o.situp, o.label); }}
                >
                  <span className="bold" style={{ fontSize: 14, color: '#4ade80' }}>{o.label}</span>
                  <span className="muted small">{o.hint}</span>
                </button>
              ))}
            </div>
            {busy === 'cal' && <div className="muted small mt8">Сохраняем и пересчитываем цели…</div>}
            {calSaved && busy !== 'cal' && (
              <div className="mt8"><span className="chip chip-green">Сохранено ✓ {calSaved}</span></div>
            )}

            <details className="mt12">
              <summary className="small muted" style={{ cursor: 'pointer' }}>Точные значения вручную</summary>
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
                  <label className="small muted" htmlFor="cal-situp">Пресс</label>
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
                className="btn btn-primary btn-block btn-sm mt12"
                disabled={busy === 'cal'}
                onClick={() => { void handleCalibrateSave(); }}
              >
                {busy === 'cal' ? 'Пересчитываем…' : 'Сохранить точные значения'}
              </button>
            </details>
          </div>

          <div className="card mt12" style={{ padding: '8px 14px' }}>
            <button
              type="button"
              className="list-row"
              style={{ width: '100%', background: 'none', border: 0, color: 'inherit', cursor: 'pointer', textAlign: 'left' }}
              onClick={() => go('/privacy')}
            >
              <span className="bold small">Политика конфиденциальности</span>
              <span className="muted">›</span>
            </button>
            <button
              type="button"
              className="list-row"
              style={{ width: '100%', background: 'none', border: 0, color: 'inherit', cursor: 'pointer', textAlign: 'left' }}
              onClick={() => go('/terms')}
            >
              <span className="bold small">Условия использования</span>
              <span className="muted">›</span>
            </button>
            <p className="muted small" style={{ margin: '10px 0 6px', lineHeight: 1.4 }}>
              Камера считает повторения на телефоне, видео никуда не отправляется
            </p>
          </div>
        </>
      )}
    </div>
  );
}

export default ProfilePage;
