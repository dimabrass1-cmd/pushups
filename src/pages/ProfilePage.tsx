import { useEffect, useRef, useState } from 'react';
import { useStore } from '../lib/store';
import { openTelegramLink, haptic } from '../lib/telegram';
import { useI18n, LANGUAGES } from '../lib/i18n';
import { AVATAR_PRESETS, presetAvatarPath, resolveAvatarSrc, sanitizePeerAvatarUrl } from '../lib/avatarUrl';
import { fileToSquareAvatarDataUrl, MAX_AVATAR_SOURCE_BYTES } from '../lib/imageUpload';
import { Mascot } from '../game/mascot';
import {
  xpProgress, eloTier, EXERCISE_NAMES, ACHIEVEMENTS, getAchievementProgress,
} from '../game/config.mjs';
import type { Profile } from '../lib/types';
import { InstallAppCard } from '../components/InstallAppCard';

type Tab = 'character' | 'progress' | 'settings';


const EX_NAMES = EXERCISE_NAMES as unknown as Record<string, string>;
const ACH_LIST = ACHIEVEMENTS as unknown as Array<{
  code: string; title: string; desc: string; coins: number;
}>;

function tabFromSearch(search?: Record<string, string>): Tab {
  const t = search?.tab;
  if (t === 'progress' || t === 'stats') return 'progress';
  if (t === 'settings') return 'settings';
  return 'character';
}

function achProgress(code: string, profile: Profile, extra: { leagueWins: number; leagueTop3: number; challengeWins: number }) {
  try {
    const raw: any = getAchievementProgress(code, profile, extra);
    const cur = Number(raw?.cur ?? 0) || 0;
    const target = Number(raw?.target ?? 1) || 1;
    return { cur, target, done: Boolean(raw?.done), pct: Math.min(100, Math.max(0, (cur / target) * 100)) };
  } catch {
    return { cur: 0, target: 1, done: false, pct: 0 };
  }
}

function exName(ex: string, tr: (k: string) => string): string {
  if (ex === 'push') return tr('common.exPush');
  if (ex === 'squat') return tr('common.exSquat');
  if (ex === 'situp') return tr('common.exCrunch');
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
  const { t: tr, lang, setLang, isRtl } = useI18n();
  const {
    ready, profile, saveSettings, setAvatar, setNickname, uploadAvatar, calibrate, pushToast, refresh, recentWorkouts,
    unlockedAchievements, weekActiveDays, achievementStats,
  } = useStore();

  const [tab, setTab] = useState<Tab>(() => tabFromSearch(search));
  const [showAvatarPicker, setShowAvatarPicker] = useState(false);
  const [avatarSaving, setAvatarSaving] = useState(false);
  const [nickDraft, setNickDraft] = useState(() => profile?.displayName || '');
  const [nickSaving, setNickSaving] = useState(false);
  const [avatarUploading, setAvatarUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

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

  useEffect(() => {
    setNickDraft(profile?.displayName || '');
  }, [profile?.id, profile?.displayName]);

  if (!profile) {
    return (
      <div className="page">
        <div className="card center mt16" style={{ padding: '32px 20px' }}>
          <Mascot size={150} mood={ready ? 'rest' : 'idle'} />
          <div className="h2 mt12">{ready ? tr('auto.profile.unavailableTitle', undefined, 'Профиль пока недоступен') : tr('auto.profile.loadingTitle', undefined, 'Загружаем профиль…')}</div>
          <p className="muted small mt8">{tr('auto.profile.unavailableHint', undefined, 'Попробуй обновить данные или открыть приложение внутри Telegram.')}</p>
          <button type="button" className="btn btn-primary btn-block mt12" onClick={() => { void refresh(); }}>
            {tr('auto.profile.reloadBtn', undefined, 'Повторить загрузку')}
          </button>
        </div>
      </div>
    );
  }

  const xp = xpProgress(profile.xp) as { level: number; intoLevel: number; needed: number; pct: number };
  const rating = profile.elo ?? 1000;
  const tier: { icon: string; name: string; color?: string } = (() => {
    try { return eloTier(rating); } catch { return { icon: '🛡️', name: 'Новичок', color: '#38bdf8' }; }
  })();
  const winrate = profile.gamesPlayed > 0 ? Math.round((profile.wins / profile.gamesPlayed) * 100) : 0;
  const devTz = deviceTimezone();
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
    if (name === 'Новичок') return tr('auto.profile.tierNovice', undefined, 'Новичок');
    return name;
  };

  const A = Object.fromEntries(ACH_LIST.map((a) => [a.code, a])) as Record<string, { title: string; desc: string } | undefined>;
  const achText: Record<string, { t: string; d: string }> = {
    first_workout: { t: tr('ach.first_workout_t', undefined, A.first_workout?.title || 'Первые шаги'), d: tr('ach.first_workout_d', undefined, A.first_workout?.desc || '') },
    reps_100: { t: tr('ach.reps_100_t', undefined, A.reps_100?.title || 'Сотня'), d: tr('ach.reps_100_d', undefined, A.reps_100?.desc || '') },
    reps_1000: { t: tr('ach.reps_1000_t', undefined, A.reps_1000?.title || 'Тысяча силой'), d: tr('ach.reps_1000_d', undefined, A.reps_1000?.desc || '') },
    reps_5000: { t: tr('ach.reps_5000_t', undefined, A.reps_5000?.title || 'Огурчик-машина'), d: tr('ach.reps_5000_d', undefined, A.reps_5000?.desc || '') },
    streak_7: { t: tr('ach.streak_7_t', undefined, A.streak_7?.title || 'Упорный'), d: tr('ach.streak_7_d', undefined, A.streak_7?.desc || '') },
    streak_14: { t: tr('ach.streak_14_t', undefined, A.streak_14?.title || 'Две недели силы'), d: tr('ach.streak_14_d', undefined, A.streak_14?.desc || '') },
    streak_30: { t: tr('ach.streak_30_t', undefined, A.streak_30?.title || 'Месяц характера'), d: tr('ach.streak_30_d', undefined, A.streak_30?.desc || '') },
    workouts_30: { t: tr('ach.workouts_30_t', undefined, A.workouts_30?.title || 'Железный характер'), d: tr('ach.workouts_30_d', undefined, A.workouts_30?.desc || '') },
    wins_5: { t: tr('ach.wins_5_t', undefined, A.wins_5?.title || 'Соперник'), d: tr('ach.wins_5_d', undefined, A.wins_5?.desc || '') },
    wins_20: { t: tr('ach.wins_20_t', undefined, A.wins_20?.title || 'Гроза дуэлей'), d: tr('ach.wins_20_d', undefined, A.wins_20?.desc || '') },
    level_10: { t: tr('ach.level_10_t', undefined, A.level_10?.title || 'Десятый уровень'), d: tr('ach.level_10_d', undefined, A.level_10?.desc || '') },
    league_win: { t: tr('ach.league_win_t', undefined, A.league_win?.title || 'Победитель лиги'), d: tr('ach.league_win_d', undefined, A.league_win?.desc || '') },
    league_top3: { t: tr('ach.league_top3_t', undefined, A.league_top3?.title || 'Призёр лиги'), d: tr('ach.league_top3_d', undefined, A.league_top3?.desc || '') },
    challenger: { t: tr('ach.challenger_t', undefined, A.challenger?.title || 'Вызов принят'), d: tr('ach.challenger_d', undefined, A.challenger?.desc || '') },
  };

  const calOptions = [
    { id: 'c1', label: tr('auto.profile.calUpTo5', undefined, 'До 5 отжиманий'), hint: tr('home.calSoft'), push: 4, squat: 8, situp: 8 },
    { id: 'c2', label: tr('auto.profile.cal5to10', undefined, '5–10'), hint: tr('home.calBase'), push: 7, squat: 12, situp: 12 },
    { id: 'c3', label: tr('auto.profile.cal11to25', undefined, '11–25'), hint: tr('auto.profile.calHintConfident', undefined, 'уверенно'), push: 18, squat: 20, situp: 20 },
    { id: 'c4', label: '25+', hint: tr('home.calPro'), push: 32, squat: 30, situp: 30 },
  ];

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
      if (ok) pushToast(tr('auto.profile.settingsSaved', undefined, 'Настройки сохранены'), 'good');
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
        pushToast(tr('auto.profile.goalsRecalculated', undefined, 'Цели пересчитаны под твой уровень'), 'good');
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
    haptic('light');
  };

  const achRows = ACH_LIST.map((a) => {
    const p = achProgress(a.code, profile, {
      leagueWins: achievementStats.leagueWins,
      leagueTop3: achievementStats.leagueTop3,
      challengeWins: achievementStats.challengeWins,
    });
    const open = unlockedAchievements.includes(a.code) || p.done;
    return { a, p, open };
  });
  const openAchCount = achRows.filter((r) => r.open).length;

  const shownWorkouts = recentWorkouts.slice(0, showAllWorkouts ? 8 : 5);
  const customAvatarSrc = sanitizePeerAvatarUrl(profile.customAvatarUrl);
  const currentAvatarSrc = resolveAvatarSrc(profile.avatarKey, profile.avatarUrl, profile.customAvatarUrl);
  const tgAvatarSrc = sanitizePeerAvatarUrl(profile.avatarUrl);
  const fallbackLetter = (profile.displayName || tr('nav.profile')).slice(0, 1).toUpperCase();

  const cleanNick = nickDraft.trim().replace(/\s+/gu, ' ');
  const nickLen = [...cleanNick].length;
  // eslint-disable-next-line no-control-regex
  const nickValid = nickLen >= 1 && nickLen <= 24 && !/[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF<>]/u.test(cleanNick);
  const nickChanged = nickValid && cleanNick !== (profile.displayName || '');

  const nickErrorText = (code?: string): string => {
    if (code === 'bad nickname') return tr('profile.nickBad');
    if (code === 'rate_limited') return tr('err.rate_limited');
    if (code === 'network') return tr('common.networkError');
    return tr('common.error');
  };

  const handleSaveNickname = async () => {
    if (nickSaving || avatarSaving || avatarUploading) return;
    if (!nickValid) {
      pushToast(tr('profile.nickBad'), 'warn');
      return;
    }
    setNickSaving(true);
    haptic('light');
    try {
      const r = await setNickname(cleanNick);
      if (r.ok) {
        pushToast(tr('profile.nickSaved'), 'good');
      } else {
        pushToast(nickErrorText(r.error), 'warn');
      }
    } catch {
      pushToast(tr('common.error'), 'warn');
    } finally {
      setNickSaving(false);
    }
  };

  const handleAvatarFile = async (file: File | null) => {
    if (!file || avatarSaving || avatarUploading) return;
    if (typeof file.type !== 'string' || (file.type !== '' && !file.type.startsWith('image/')) || file.size <= 0 || file.size > MAX_AVATAR_SOURCE_BYTES) {
      pushToast(tr('profile.avatarUploadError'), 'warn');
      return;
    }
    setAvatarUploading(true);
    haptic('light');
    try {
      const dataUrl = await fileToSquareAvatarDataUrl(file, 256, 0.85);
      const r = await uploadAvatar(dataUrl);
      if (r.ok) {
        pushToast(tr('profile.avatarSaved'), 'good');
        setShowAvatarPicker(false);
      } else {
        pushToast(
          r.error === 'rate_limited' ? tr('err.rate_limited') : r.error === 'network' ? tr('common.networkError') : tr('profile.avatarUploadError'),
          'warn',
        );
      }
    } catch {
      pushToast(tr('profile.avatarUploadError'), 'warn');
    } finally {
      setAvatarUploading(false);
    }
  };

  const handleSelectAvatar = async (key: string | null) => {
    if (avatarSaving || avatarUploading) return;
    setAvatarSaving(true);
    haptic('light');
    const ok = await setAvatar(key);
    setAvatarSaving(false);
    if (ok) {
      pushToast(tr('profile.avatarSaved'), 'good');
      setShowAvatarPicker(false);
    } else {
      pushToast(tr('common.error'), 'warn');
    }
  };

  const renderWorkoutRow = (w: (typeof recentWorkouts)[number]) => {
    let dateStr = w.created_at;
    try {
      dateStr = new Date(w.created_at).toLocaleString(dateLocale, {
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
            <div className="bold" style={{ fontSize: 14 }}>{exName(w.exercise, tr)}</div>
            <div className="muted small">{dateStr}</div>
          </div>
        </div>
        <div style={{ textAlign: 'end' }}>
          <div className="bold" style={{ color: '#4ade80' }}>{tr('auto.profile.repsShort', { n: w.reps }, '{n} повт.')}</div>
          <div className="muted small">{tr('auto.profile.bestSetLabel', { n: w.best_set }, 'лучшая серия {n}')}</div>
        </div>
      </div>
    );
  };

  return (
    <div className="page">
      <div className="row between mb12" style={{ padding: '0 2px' }}>
        <div className="h1" dir="auto" style={{ fontSize: 21, wordBreak: 'break-word', overflowWrap: 'anywhere', minWidth: 0 }}>{profile.displayName || tr('nav.profile')}</div>
        {profile.username && <span className="muted small" dir="ltr">@{profile.username}</span>}
      </div>

      <div className="card" style={{ marginTop: 12, padding: 14 }}>
        <div className="row between" style={{ alignItems: 'center', gap: 12 }}>
          <div className="row" style={{ alignItems: 'center', gap: 12, minWidth: 0 }}>
            {currentAvatarSrc ? (
              <img
                src={currentAvatarSrc}
                alt=""
                referrerPolicy="no-referrer"
                style={{ width: 76, height: 76, borderRadius: '50%', objectFit: 'cover', border: '3px solid #4ade80', flexShrink: 0 }}
              />
            ) : (
              <div
                style={{
                  width: 76, height: 76, borderRadius: '50%', background: 'rgba(74,222,128,.16)',
                  border: '3px solid #4ade80', color: '#86efac', display: 'flex',
                  alignItems: 'center', justifyContent: 'center', fontSize: 30, fontWeight: 900, flexShrink: 0,
                }}
              >
                {fallbackLetter}
              </div>
            )}
            <div style={{ minWidth: 0 }}>
              <div className="bold" style={{ fontSize: 15 }}>{tr('profile.avatarTitle')}</div>
              <div className="muted small" dir="auto" style={{ overflowWrap: 'anywhere' }}>{profile.displayName}</div>
            </div>
          </div>
          <button
            type="button"
            className="btn btn-primary"
            style={{ minHeight: 44, flexShrink: 0 }}
            aria-expanded={showAvatarPicker}
            onClick={() => setShowAvatarPicker((v) => !v)}
          >
            {tr('profile.avatarEdit')}
          </button>
        </div>

        <div style={{ marginTop: 12, paddingTop: 12, borderTop: '1px solid rgba(255,255,255,0.08)' }}>
          <label htmlFor="profile-nickname-input" className="small bold" style={{ display: 'block', marginBottom: 6 }}>{tr('profile.nickTitle')}</label>
          <div className="row" style={{ gap: 8, alignItems: 'stretch' }}>
            <input
              id="profile-nickname-input"
              className="input"
              type="text"
              dir="auto"
              value={nickDraft}
              maxLength={48}
              placeholder={tr('profile.nickPlaceholder')}
              disabled={nickSaving}
              onChange={(e) => setNickDraft(e.target.value)}
              style={{ flex: 1, minWidth: 0 }}
            />
            <button
              type="button"
              className="btn btn-primary"
              style={{ flexShrink: 0, minHeight: 44 }}
              disabled={nickSaving || avatarSaving || avatarUploading || !nickChanged}
              onClick={() => { void handleSaveNickname(); }}
            >
              {tr('common.save')}
            </button>
          </div>
          <div className="muted small" style={{ marginTop: 5, fontSize: 11.5 }}>{tr('profile.nickHint')}</div>
          {cleanNick.length > 0 && !nickValid && (
            <div style={{ color: '#f87171', fontSize: 11.5, marginTop: 4 }}>{tr('profile.nickBad')}</div>
          )}
        </div>

        {showAvatarPicker && (
          <div className="card mt12" style={{ padding: 14, background: 'rgba(8,13,24,.45)' }}>
            <div className="row between mb12" style={{ alignItems: 'center' }}>
              <div className="h2" style={{ fontSize: 16 }}>{tr('profile.avatarTitle')}</div>
              {(avatarSaving || avatarUploading) && <span className="muted small">…</span>}
            </div>

            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              onChange={(e) => {
                const f = e.target.files?.[0] || null;
                e.target.value = '';
                void handleAvatarFile(f);
              }}
              style={{ position: 'absolute', width: 1, height: 1, opacity: 0, overflow: 'hidden', pointerEvents: 'none' }}
              aria-hidden="true"
              tabIndex={-1}
            />
            <button
              type="button"
              className="btn btn-primary btn-block"
              disabled={avatarSaving || avatarUploading}
              onClick={() => { haptic('light'); fileInputRef.current?.click(); }}
              style={{ marginBottom: 10, minHeight: 46 }}
            >
              <span aria-hidden="true" style={{ marginInlineEnd: 6 }}>🖼️</span>
              {avatarUploading ? tr('profile.avatarUploading') : tr('profile.avatarUploadBtn')}
            </button>

            {customAvatarSrc && (
              <button
                type="button"
                aria-current="true"
                aria-pressed={!profile.avatarKey && Boolean(customAvatarSrc)}
                disabled={avatarSaving || avatarUploading}
                onClick={() => setShowAvatarPicker(false)}
                style={{
                  width: '100%', minHeight: 56, display: 'flex', alignItems: 'center', gap: 12,
                  padding: '10px 12px', borderRadius: 16, cursor: 'pointer', textAlign: 'start',
                  marginBottom: 8,
                  background: 'rgba(74,222,128,0.08)',
                  border: `2px solid ${!profile.avatarKey && customAvatarSrc ? '#4ade80' : 'rgba(255,255,255,0.14)'}`,
                }}
              >
                <img
                  src={customAvatarSrc}
                  alt=""
                  referrerPolicy="no-referrer"
                  style={{ width: 40, height: 40, borderRadius: '50%', objectFit: 'cover', flexShrink: 0 }}
                />
                <span className="bold" style={{ fontSize: 14, color: '#fff' }}>{tr('profile.avatarCustom')}</span>
              </button>
            )}

            <button
              type="button"
              disabled={avatarSaving || avatarUploading}
              aria-pressed={!profile.avatarKey && !customAvatarSrc}
              onClick={() => { void handleSelectAvatar(null); }}
              style={{
                width: '100%', minHeight: 56, display: 'flex', alignItems: 'center', gap: 12,
                padding: '10px 12px', borderRadius: 16, cursor: 'pointer', textAlign: 'start',
                background: 'rgba(255,255,255,0.05)',
                border: `2px solid ${!profile.avatarKey && !customAvatarSrc ? '#4ade80' : 'rgba(255,255,255,0.14)'}`,
              }}
            >
              {tgAvatarSrc ? (
                <img
                  src={tgAvatarSrc}
                  alt=""
                  referrerPolicy="no-referrer"
                  style={{ width: 40, height: 40, borderRadius: '50%', objectFit: 'cover', flexShrink: 0 }}
                />
              ) : (
                <div
                  style={{
                    width: 40, height: 40, borderRadius: '50%', background: 'rgba(74,222,128,.16)',
                    color: '#86efac', display: 'flex', alignItems: 'center', justifyContent: 'center',
                    fontSize: 17, fontWeight: 900, flexShrink: 0,
                  }}
                >
                  {fallbackLetter}
                </div>
              )}
              <span className="bold" style={{ fontSize: 14, color: '#fff' }}>{tr('profile.avatarTelegram')}</span>
            </button>

            <div className="mt12" style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 10 }}>
              {AVATAR_PRESETS.map((k) => {
                const selected = profile.avatarKey === k;
                return (
                  <button
                    key={k}
                    type="button"
                    disabled={avatarSaving || avatarUploading}
                    aria-pressed={selected}
                    onClick={() => { void handleSelectAvatar(k); }}
                    style={{
                      padding: 3, minHeight: 44, aspectRatio: 1, borderRadius: 18, cursor: 'pointer',
                      background: 'rgba(255,255,255,0.04)',
                      border: `2px solid ${selected ? '#4ade80' : 'rgba(255,255,255,0.14)'}`,
                    }}
                  >
                    <img
                      src={presetAvatarPath(k) || ''}
                      alt=""
                      style={{ width: '100%', height: '100%', objectFit: 'cover', borderRadius: 13, display: 'block' }}
                    />
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      <div className="seg">
        {([
          ['character', tr('profile.tabPersona')],
          ['progress', tr('profile.tabProgress')],
          ['settings', tr('profile.tabSettings')],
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
            <div className="bold" style={{ fontSize: 15 }}>«{tr('profile.personaLine')}»</div>
            <div className="row between mt12 mb8">
              <span className="chip chip-green">{tr('profile.levelChip', { n: profile.level || xp.level })}</span>
              <span className="muted small">{xp.intoLevel} / {xp.needed} XP · {xp.pct}%</span>
            </div>
            <div className="bar bar-blue"><i style={{ width: `${Math.min(100, Math.max(0, xp.pct))}%` }} /></div>

            <div className="card mt12" style={{ padding: 12, background: 'rgba(250,204,21,0.08)', border: '1px solid rgba(250,204,21,0.25)' }}>
              <div className="row between" style={{ alignItems: 'center' }}>
                <span className="chip chip-gold">💰 {profile.coins}</span>
                <span className="small muted">{tr('profile.coinsTitle')}</span>
              </div>
              <div className="muted small mt8" style={{ textAlign: 'start' }}>
                {tr('profile.coinsNote')}
              </div>
            </div>
          </div>

          <div className="row between mt16 mb8" style={{ padding: '0 2px' }}>
            <div className="h2">{tr('profile.achievements')}</div>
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
                  <span className="chip chip-gold" style={{ fontSize: 11, padding: '3px 8px' }}>{tr('profile.rewardCoins', { n: a.coins })}</span>
                </div>
                <div className="bold" style={{ fontSize: 13, lineHeight: 1.25 }}>{achText[a.code]?.t || a.title}</div>
                <div className="muted" style={{ fontSize: 11, lineHeight: 1.3, marginTop: 4, flex: 1 }}>{achText[a.code]?.d || a.desc}</div>
                <div className={`bar mt8${open ? ' bar-gold' : ''}`} style={{ height: 6 }}>
                  <i style={{ width: `${open ? 100 : p.pct}%` }} />
                </div>
                <div className="small muted mt8" style={{ fontSize: 11 }}>
                  {open ? <b style={{ color: '#4ade80' }}>{tr('auto.profile.achDone', undefined, 'Получено ✓')}</b> : `${Math.min(p.cur, p.target)} / ${p.target}`}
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
              <div className="h2">{tr('auto.profile.streaksTitle', undefined, 'Серии активности')}</div>
              <span style={{ fontSize: 20 }}>🔥</span>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 8 }}>
              <div className="card center" style={{ padding: 10, background: '#171d2d' }}>
                <div className="h2" style={{ color: '#fb923c' }}>{profile.streakCurrent}</div>
                <div className="muted small">{tr('auto.profile.currentStreakShort', undefined, 'текущая серия')}</div>
              </div>
              <div className="card center" style={{ padding: 10, background: '#171d2d' }}>
                <div className="h2" style={{ color: '#facc15' }}>{profile.streakBest}</div>
                <div className="muted small">{tr('auto.profile.bestStreakShort', undefined, 'рекорд серии')}</div>
              </div>
              <div className="card center" style={{ padding: 10, background: '#171d2d' }}>
                <div className="h2" style={{ color: '#4ade80' }}>{weekActiveDays}</div>
                <div className="muted small">{tr('auto.profile.daysThisWeek', undefined, 'дней за неделю')}</div>
              </div>
            </div>
          </div>

          <div className="card mt12">
            <div className="h2 mb8">{tr('auto.profile.recordsSetTitle', undefined, 'Рекорды за один подход')}</div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 8 }}>
              {[
                { label: tr('common.exPush'), val: profile.pushBest, icon: '💪', color: '#4ade80' },
                { label: tr('common.exSquat'), val: profile.squatBest, icon: '🦵', color: '#38bdf8' },
                { label: tr('common.exSitup'), val: profile.situpBest, icon: '⚡', color: '#facc15' },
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
              <div className="h2">{tr('profile.statsTitle')}</div>
              <span className="chip chip-green">{tr('profile.winRate')} {winrate}%</span>
            </div>
            <div className="grid2">
              {[
                { label: tr('auto.profile.totalRepsShort', undefined, 'Всего повторений'), val: profile.totalReps },
                { label: tr('profile.workoutsCount'), val: profile.workoutsCount },
                { label: tr('profile.wins'), val: profile.wins },
                { label: tr('profile.losses'), val: profile.losses },
              ].map((s) => (
                <div key={s.label} className="card" style={{ padding: 10, background: '#171d2d' }}>
                  <div className="h2" style={{ fontSize: 20 }}>{s.val}</div>
                  <div className="muted small">{s.label}</div>
                </div>
              ))}
            </div>
            <div className="muted small mt8">{tr('auto.profile.gamesPlayedLine', { n: profile.gamesPlayed }, 'Сыграно матчей: {n}')}</div>

            <div style={{ borderTop: '1px solid rgba(255,255,255,0.08)', marginTop: 12, paddingTop: 12 }}>
              <div className="row between mb8">
                <span className="bold small">{tr('auto.profile.eloRating', undefined, 'Рейтинг ELO')}</span>
                <span className="chip" style={{ color: tier.color || '#38bdf8', background: `${tier.color || '#38bdf8'}22` }}>
                  {tier.icon} {tierName(tier.name)}
                </span>
              </div>
              <div className="row between mt8">
                <span className="muted small">ELO</span>
                <span className="h2" style={{ color: '#38bdf8', fontSize: 24 }}>{rating}</span>
              </div>
            </div>
          </div>

          <div className="card mt12">
            <div className="row between mb8">
              <div className="h2">{tr('profile.history')}</div>
              <button type="button" className="btn btn-outline btn-sm" onClick={() => go('/train?ex=push&mode=free')}>{tr('auto.profile.addWorkout', undefined, '+ Тренировка')}</button>
            </div>
            {shownWorkouts.length === 0 ? (
              <p className="muted small">{tr('auto.profile.noWorkoutsYet', undefined, 'Тренировок пока не было — самое время сделать первую!')}</p>
            ) : (
              shownWorkouts.map(renderWorkoutRow)
            )}
            {recentWorkouts.length > 5 && (
              <button
                type="button"
                className="btn btn-dark btn-block btn-sm mt12"
                onClick={() => { haptic('light'); setShowAllWorkouts((v) => !v); }}
              >
                {showAllWorkouts ? tr('auto.profile.hideBtn', undefined, 'Скрыть') : tr('auto.profile.showAllN', { n: Math.min(8, recentWorkouts.length) }, 'Показать все ({n})')}
              </button>
            )}
          </div>
        </>
      )}

      {tab === 'settings' && (
        <>
          <div className="card mt12">
            <div className="h2">{tr('profile.langTitle')}</div>
            <div className="small muted mt8">{tr('profile.langSub')}</div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8, marginTop: 12 }}>
              {LANGUAGES.map((item) => {
                const active = lang === item.code;
                return (
                  <button
                    key={item.code}
                    type="button"
                    className="btn btn-dark"
                    aria-pressed={active}
                    style={active ? {
                      border: '2px solid #22c55e',
                      background: 'rgba(34,197,94,.16)',
                      color: '#4ade80',
                      fontWeight: 700,
                    } : undefined}
                    onClick={() => { setLang(item.code); void saveSettings({}).catch(() => {}); haptic('light'); }}
                  >
                    {item.native}{active ? ' ✓' : ''}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="card mt12">
            <div className="row between">
              <div className="h2">{tr('profile.notifications')}</div>
              <Toggle
                checked={Boolean(profile.pushEnabled)}
                disabled={busy === 'pushEnabled'}
                label={tr('profile.remindOn')}
                onChange={() => { void doSaveSettings('pushEnabled', { pushEnabled: !profile.pushEnabled }); }}
              />
            </div>
            <div className="muted small mt8">{tr('auto.profile.notifBotDesc', undefined, 'Напоминания присылает бот в личку, чтобы твоя серия не прерывалась.')}</div>

            <div className="mt12">
              <label className="small muted" htmlFor="push-hour-select">{tr('auto.profile.notifHourLabel', undefined, 'Во сколько присылать напоминание')}</label>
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
                <span className="small muted">{tr('auto.profile.tzPrefix', undefined, 'Пояс:')} <b style={{ color: '#e2e8f0' }}>{profile.timezone || tr('auto.profile.tzNotSet', undefined, 'не задан')}</b></span>
                {devTz && (
                  <button
                    type="button"
                    className="btn btn-outline btn-sm"
                    disabled={busy === 'tz' || devTz === profile.timezone}
                    onClick={() => { void doSaveSettings('tz', { tz: devTz }); }}
                  >
                    {busy === 'tz' ? tr('common.saving') : tr('profile.myTzBtn')}
                  </button>
                )}
              </div>
            </div>

            {!profile.botStarted ? (
              <div className="card mt12" style={{ background: 'rgba(56,189,248,0.1)', border: '1px solid rgba(56,189,248,0.3)', padding: 12 }}>
                <div className="small" style={{ lineHeight: 1.45 }}>
                  {tr('auto.profile.botStartHint', undefined, 'Открой бота и нажми Start — иначе Telegram не разрешает боту писать первым.')}
                </div>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm mt12"
                  onClick={() => openTelegramLink('https://t.me/pushupbattleapp_bot')}
                >
                  {tr('profile.openBot')}
                </button>
              </div>
            ) : (
              <div className="small bold mt12" style={{ color: '#4ade80' }}>{tr('auto.profile.botConnected', undefined, '✅ Бот подключён и присылает уведомления')}</div>
            )}
          </div>

          <InstallAppCard />

          <div className="card mt12">
            <div className="row between">
              <div className="col">
                <div className="h2">{tr('profile.soundTitle')}</div>
                <div className="muted small mt8">{tr('auto.profile.soundSubShort', undefined, 'Голосовые подсказки и звук отсчёта во время тренировки.')}</div>
              </div>
              <Toggle
                checked={soundOn}
                label={tr('auto.profile.soundToggleLabel', undefined, 'Звук и голосовые подсказки')}
                onChange={toggleSound}
              />
            </div>
          </div>

          <div className="card mt12">
            <div className="h2">{tr('profile.calTitle')}</div>
            <p className="muted small mt8" style={{ lineHeight: 1.45 }}>
              {tr('auto.profile.calSubDot', undefined, 'Подскажи, сколько примерно делаешь за подход — Огурчик подберёт посильную цель дня.')}
            </p>
            <div className="grid2 mt12">
              {calOptions.map((o) => (
                <button
                  key={o.id}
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
            {busy === 'cal' && <div className="muted small mt8">{tr('auto.profile.calBusy', undefined, 'Сохраняем и пересчитываем цели…')}</div>}
            {calSaved && busy !== 'cal' && (
              <div className="mt8"><span className="chip chip-green">{tr('profile.calSaved')} {calSaved}</span></div>
            )}

            <details className="mt12">
              <summary className="small muted" style={{ cursor: 'pointer' }}>{tr('profile.calManual')}</summary>
              <div className="mt12" style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8 }}>
                <div>
                  <label className="small muted" htmlFor="cal-push">{tr('common.exPush')}</label>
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
                  <label className="small muted" htmlFor="cal-squat">{tr('common.exSquat')}</label>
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
                  <label className="small muted" htmlFor="cal-situp">{tr('common.exSitup')}</label>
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
                {busy === 'cal' ? tr('auto.profile.calRecalculating', undefined, 'Пересчитываем…') : tr('auto.profile.calSaveExact', undefined, 'Сохранить точные значения')}
              </button>
            </details>
          </div>

          <div className="card mt12" style={{ padding: '8px 14px' }}>
            <button
              type="button"
              className="list-row"
              style={{ width: '100%', background: 'none', border: 0, color: 'inherit', cursor: 'pointer', textAlign: 'start' }}
              onClick={() => go('/privacy')}
            >
              <span className="bold small">{tr('profile.privacyPolicy')}</span>
              <span className="muted">{isRtl ? '‹' : '›'}</span>
            </button>
            <button
              type="button"
              className="list-row"
              style={{ width: '100%', background: 'none', border: 0, color: 'inherit', cursor: 'pointer', textAlign: 'start' }}
              onClick={() => go('/terms')}
            >
              <span className="bold small">{tr('profile.terms')}</span>
              <span className="muted">{isRtl ? '‹' : '›'}</span>
            </button>
            <p className="muted small" style={{ margin: '10px 0 6px', lineHeight: 1.4 }}>
              {tr('profile.privacyNote')}
            </p>
          </div>
        </>
      )}
    </div>
  );
}

export default ProfilePage;
