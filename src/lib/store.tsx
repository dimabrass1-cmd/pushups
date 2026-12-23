import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { apiCall } from './api';
import { getStartParam, haptic, isTelegram } from './telegram';
import { pickLine } from '../game/mascotLines.mjs';
import type {
  CatalogItem, ChallengeInfo, Celebration, LeagueData, MascotMood, Profile, Quest,
  ToastMsg, UnlockedAch, WorkoutRec, WorkoutResult,
} from './types';

export interface StoreShape {
  ready: boolean;
  offline: boolean;
  error: string | null;
  isAuthedTg: boolean;
  profile: Profile | null;
  quests: Quest[];
  catalog: CatalogItem[];
  ownedIds: string[];
  unlockedAchievements: string[];
  weekActiveDays: number;
  weekChestReady: boolean;
  weekChestClaimed: boolean;
  weekStart: string;
  recentWorkouts: WorkoutRec[];
  challenges: ChallengeInfo[];
  incomingChallenge: ChallengeInfo | null;
  clearIncomingChallenge: () => void;
  claimQuest: (code: string) => Promise<boolean>;
  buyItem: (itemId: string) => Promise<boolean>;
  equipItem: (slot: string, itemId: string | null) => Promise<boolean>;
  buyFreeze: () => Promise<boolean>;
  useRecovery: () => Promise<boolean>;
  calibrate: (push: number, squat: number, situp: number) => Promise<boolean>;
  saveSettings: (opts: { tz?: string; pushEnabled?: boolean; pushHour?: number }) => Promise<boolean>;
  claimChest: () => Promise<any | null>;
  recordWorkout: (args: { exercise: string; reps: number; bestSet: number; durationSec: number; context?: string; challengeCode?: string }) => Promise<WorkoutResult | null>;
  reportDuel: (args: { room: string; ex: string; myScore: number; oppScore: number; oppPid?: string | null; submit?: boolean }) => Promise<any | null>;
  createChallenge: (workoutId: string) => Promise<ChallengeInfo | null>;
  getChallenge: (code: string) => Promise<ChallengeInfo | null>;
  getLeague: () => Promise<LeagueData | null>;
  duelHistory: () => Promise<any[]>;
  refresh: () => Promise<void>;
  toasts: ToastMsg[];
  pushToast: (text: string, tone?: 'good' | 'info' | 'warn') => void;
  dismissToast: (id: number) => void;
  celebration: Celebration | null;
  setCelebration: (v: Celebration | null) => void;
  mascotLine: string | null;
  mascotMood: MascotMood;
  mascotSay: (event: string, ctx?: Record<string, unknown>) => void;
  track: (name: string, props?: Record<string, unknown>) => void;
}

const Ctx = createContext<StoreShape | null>(null);

export function useStore(): StoreShape {
  const v = useContext(Ctx);
  if (!v) throw new Error('useStore outside StoreProvider');
  return v;
}

function normQuest(q: any): Quest {
  const target = Number(q?.target ?? 0);
  const progress = Number(q?.progress ?? 0);
  return {
    code: q?.code || 'main',
    kind: q?.kind || 'normal',
    exercise: q?.exercise || 'push',
    target,
    progress,
    xpReward: Number(q?.xpReward ?? q?.xp_reward ?? 0),
    coinReward: Number(q?.coinReward ?? q?.coin_reward ?? 0),
    leaguePts: Number(q?.leaguePts ?? q?.league_pts ?? 0),
    claimed: Boolean(q?.claimed),
    completed: Boolean(q?.completed !== undefined ? q.completed : (progress >= target)),
  };
}

const ERR_RU: Record<string, string> = {
  not_enough_coins: 'Не хватает монет — выполни задания дня или выиграй дуэль!',
  already_owned: 'Этот предмет уже в твоём шкафу',
  not_for_sale: 'Этот предмет можно получить только за достижение',
  freeze_full: 'Максимум 2 заморозки в запасе',
  recovery_limit: 'На этой неделе восстановительные дни уже использованы (2 из 2)',
  already_done: 'Цель дня уже закрыта — ты большой молодец!',
  already_recovery: 'Сегодня уже лёгкий восстановительный день',
  chest_not_ready: 'Сундук откроется после 4 активных дней за неделю',
  chest_already_claimed: 'Сундук на этой неделе уже открыт',
  challenge_limit: 'Слишком много вызовов за сутки — попробуй позже',
  'bad duration': 'Слишком быстрый темп — камера перепроверяет честность повторений',
};

export function StoreProvider({ children }: { children: React.ReactNode }) {
  const [ready, setReady] = useState(false);
  const [offline, setOffline] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [quests, setQuests] = useState<Quest[]>([]);
  const [catalog, setCatalog] = useState<CatalogItem[]>([]);
  const [ownedIds, setOwnedIds] = useState<string[]>([]);
  const [unlockedAchievements, setUnlockedAchievements] = useState<string[]>([]);
  const [weekActiveDays, setWeekActiveDays] = useState(0);
  const [weekChestReady, setWeekChestReady] = useState(false);
  const [weekChestClaimed, setWeekChestClaimed] = useState(false);
  const [weekStart, setWeekStart] = useState('');
  const [recentWorkouts, setRecentWorkouts] = useState<WorkoutRec[]>([]);
  const [challenges, setChallenges] = useState<ChallengeInfo[]>([]);
  const [incomingChallenge, setIncomingChallenge] = useState<ChallengeInfo | null>(null);
  const [toasts, setToasts] = useState<ToastMsg[]>([]);
  const [celebration, setCelebration] = useState<Celebration | null>(null);
  const [mascotLine, setMascotLine] = useState<string | null>(null);
  const [mascotMood, setMascotMood] = useState<MascotMood>('idle');

  const toastId = useRef(1);
  const lineTimer = useRef<any>(null);
  const eventQueue = useRef<Array<{ name: string; props: Record<string, unknown> }>>([]);
  const profileRef = useRef<Profile | null>(null);
  profileRef.current = profile;
  const initialStartParamRef = useRef<string | null>(null);
  if (initialStartParamRef.current === null) initialStartParamRef.current = getStartParam();

  const dismissToast = useCallback((id: number) => {
    setToasts((t) => t.filter((x) => x.id !== id));
  }, []);

  const pushToast = useCallback((text: string, tone: 'good' | 'info' | 'warn' = 'info') => {
    const id = toastId.current++;
    setToasts((t) => [...t.slice(-2), { id, text, tone }]);
    setTimeout(() => dismissToast(id), 3400);
  }, [dismissToast]);

  const mascotSay = useCallback((event: string, ctx: Record<string, unknown> = {}) => {
    const line = pickLine(event, ctx) as string;
    setMascotLine(line);
    const moodMap: Record<string, MascotMood> = {
      win: 'happy', pr: 'hype', goal_done: 'happy', level_up: 'hype', chest_open: 'happy', streak_7: 'hype', streak_14: 'hype', streak_30: 'hype',
      lose: 'sad', streak_risk: 'sad', recovery_day: 'rest', rest: 'rest',
      challenge_sent: 'hype', challenge_incoming: 'hype', workout_start: 'hype',
    };
    if (moodMap[event]) setMascotMood(moodMap[event]);
    clearTimeout(lineTimer.current);
    lineTimer.current = setTimeout(() => {
      setMascotLine(null);
      setMascotMood('idle');
    }, 7000);
  }, []);

  const applyProfile = useCallback((p?: Profile | null) => {
    if (p) setProfile(p);
  }, []);

  const track = useCallback((name: string, props: Record<string, unknown> = {}) => {
    eventQueue.current.push({ name, props });
    if (eventQueue.current.length > 30) eventQueue.current.splice(0, eventQueue.current.length - 30);
  }, []);

  useEffect(() => {
    const t = setInterval(() => {
      if (!eventQueue.current.length) return;
      const batch = eventQueue.current.splice(0, 15);
      apiCall('events', { events: batch }).catch(() => {});
    }, 4000);
    return () => clearInterval(t);
  }, []);

  const handleAchievements = useCallback((unlocked?: UnlockedAch[]) => {
    if (!unlocked || !unlocked.length) return;
    setUnlockedAchievements((prev) => Array.from(new Set([...prev, ...unlocked.map((u) => u.code)])));
    setCelebration({
      kind: 'achievements',
      items: unlocked.map((u) => ({ title: u.title, subtitle: 'Достижение открыто!', coins: u.coins, itemId: u.itemId, itemTitle: u.itemTitle })),
    });
  }, []);

  const refresh = useCallback(async () => {
    try {
      const r: any = await apiCall('bootstrap');
      if (!r?.ok || !r.profile) {
        setOffline(true);
        setError(r?.error || 'network');
        setReady(true);
        return;
      }
      setProfile(r.profile);
      setQuests((r.quests || []).map(normQuest));
      setCatalog(r.catalog || []);
      setOwnedIds(r.ownedIds || []);
      setUnlockedAchievements(r.unlockedAchievements || []);
      setWeekActiveDays(r.weekActiveDays || 0);
      setWeekChestReady(Boolean(r.weekChestReady));
      setWeekChestClaimed(Boolean(r.weekChestClaimed));
      setWeekStart(r.weekStart || '');
      setRecentWorkouts(r.recentWorkouts || []);
      setChallenges(r.challenges || []);
      setOffline(false);
      setError(null);
      setReady(true);
    } catch (e: any) {
      setOffline(true);
      setError(e?.message || 'network');
      setReady(true);
    }
  }, []);

  useEffect(() => {
    const spAtMount = initialStartParamRef.current || getStartParam();
    refresh().then(async () => {
      if (spAtMount && spAtMount.startsWith('ch_')) {
        try {
          const r: any = await apiCall('get_challenge', { code: spAtMount });
          if (r?.ok && r.challenge) setIncomingChallenge(r.challenge);
        } catch {}
      }
    });
  }, [refresh]);

  const wrapAction = useCallback(async (fn: () => Promise<any>) => {
    try {
      const r = await fn();
      if (!r || r.ok === false) {
        const code = r?.error || 'network';
        pushToast(ERR_RU[code] || 'Не получилось — проверь соединение и попробуй ещё раз', 'warn');
        return r || { ok: false };
      }
      applyProfile(r.profile);
      if (r.quests) setQuests(r.quests.map(normQuest));
      if (r.ownedIds) setOwnedIds(r.ownedIds);
      if (r.weekActiveDays !== undefined) setWeekActiveDays(r.weekActiveDays);
      return r;
    } catch {
      pushToast('Нет связи с сервером. Проверь интернет и попробуй снова', 'warn');
      return { ok: false };
    }
  }, [applyProfile, pushToast]);

  const claimQuest = useCallback(async (code: string) => {
    const r = await wrapAction(() => apiCall('claim_quest', { code }));
    if (r?.ok) {
      haptic('success');
      pushToast(`Получено: +${r.xpGained || 0} XP и +${r.coinsGained || 0} монет!`, 'good');
      handleAchievements(r.unlocked);
      mascotSay('quest_claim');
      return true;
    }
    return false;
  }, [wrapAction, pushToast, handleAchievements, mascotSay]);

  const buyItem = useCallback(async (itemId: string) => {
    const r = await wrapAction(() => apiCall('buy_item', { itemId }));
    if (r?.ok) {
      haptic('success');
      mascotSay('buy_item');
      pushToast('Предмет куплен и сразу надет на Огурчика!', 'good');
      return true;
    }
    return false;
  }, [wrapAction, pushToast, mascotSay]);

  const equipItem = useCallback(async (slot: string, itemId: string | null) => {
    const r = await wrapAction(() => apiCall('equip_item', { slot, itemId }));
    return Boolean(r?.ok);
  }, [wrapAction]);

  const buyFreeze = useCallback(async () => {
    const r = await wrapAction(() => apiCall('buy_freeze'));
    if (r?.ok) {
      pushToast('Заморозка серии куплена — теперь её не страшно пропустить день', 'good');
      return true;
    }
    return false;
  }, [wrapAction, pushToast]);

  const useRecovery = useCallback(async () => {
    const r = await wrapAction(() => apiCall('use_recovery'));
    if (r?.ok) {
      mascotSay('recovery_day');
      pushToast('Сегодня лёгкий день — серия сохраняется без перегрузки', 'good');
      return true;
    }
    return false;
  }, [wrapAction, pushToast, mascotSay]);

  const calibrate = useCallback(async (push: number, squat: number, situp: number) => {
    const r = await wrapAction(() => apiCall('calibrate', { push, squat, situp }));
    if (r?.ok) {
      haptic('success');
      mascotSay('calibrated');
      track('calibrated', { push, squat, situp });
      return true;
    }
    return false;
  }, [wrapAction, mascotSay, track]);

  const saveSettings = useCallback(async (opts: { tz?: string; pushEnabled?: boolean; pushHour?: number }) => {
    const cur = profileRef.current;
    const r = await wrapAction(() => apiCall('save_settings', {
      tz: opts.tz || cur?.timezone || 'Europe/Moscow',
      pushEnabled: opts.pushEnabled ?? cur?.pushEnabled ?? true,
      pushHour: opts.pushHour ?? cur?.pushHour ?? 19,
    }));
    return Boolean(r?.ok);
  }, [wrapAction]);

  const claimChest = useCallback(async () => {
    const r = await wrapAction(() => apiCall('weekly_chest'));
    if (r?.ok) {
      haptic('success');
      setWeekChestClaimed(true);
      setWeekChestReady(false);
      mascotSay('chest_open');
      setCelebration({
        kind: 'chest',
        items: [{ title: 'Сундук недели открыт!', subtitle: r.chest?.itemTitle ? `Приз: ${r.chest.itemTitle}` : 'Все предметы шкафа собраны!', coins: r.chest?.coins || 100, itemId: r.chest?.itemId || null, itemTitle: r.chest?.itemTitle || null }],
      });
      return r;
    }
    return null;
  }, [wrapAction, mascotSay]);

  const recordWorkout = useCallback(async (args: { exercise: string; reps: number; bestSet: number; durationSec: number; context?: string; challengeCode?: string }) => {
    const r = await wrapAction(() => apiCall('record_workout', {
      exercise: args.exercise, reps: args.reps, bestSet: args.bestSet,
      durationSec: args.durationSec, context: args.context || 'free', challengeCode: args.challengeCode || undefined,
    }));
    if (r?.ok) {
      if (args.context !== 'duel' && args.context !== 'ranked') {
        handleAchievements(r.unlocked);
      } else {
        handleAchievements(r.unlocked);
      }
      track('workout_complete', { ex: args.exercise, reps: args.reps, context: args.context || 'free' });
      refresh().catch(() => {});
    }
    return r as WorkoutResult;
  }, [wrapAction, handleAchievements, track, refresh]);

  const reportDuel = useCallback(async (args: { room: string; ex: string; myScore: number; oppScore: number; oppPid?: string | null; submit?: boolean }) => {
    try {
      const r: any = await apiCall('report_duel', {
        room: args.room, ex: args.ex, myScore: args.myScore, oppScore: args.oppScore,
        oppPid: args.oppPid || null, submit: args.submit !== false,
      });
      if (r?.profile) applyProfile(r.profile);
      return r;
    } catch { return null; }
  }, [applyProfile]);

  const createChallenge = useCallback(async (workoutId: string) => {
    const r = await wrapAction(() => apiCall('create_challenge', { workoutId }));
    if (r?.ok && r.challenge) {
      mascotSay('challenge_sent');
      track('challenge_created', { ex: r.challenge.exercise, reps: r.challenge.creator_reps });
      refresh().catch(() => {});
      return {
        id: r.challenge.id, code: r.challenge.code, exercise: r.challenge.exercise,
        creatorReps: r.challenge.creator_reps, bestOppReps: 0, status: 'open', result: null,
        winnerId: null, creatorId: profileRef.current?.id || '', opponentId: null,
        createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 7 * 86400e3).toISOString(),
        creatorName: profileRef.current?.displayName || 'Я', opponentName: null, winnerName: null,
      } as ChallengeInfo;
    }
    return null;
  }, [wrapAction, mascotSay, track, refresh]);

  const getChallenge = useCallback(async (code: string) => {
    try {
      const r: any = await apiCall('get_challenge', { code });
      return r?.ok ? (r.challenge as ChallengeInfo) : null;
    } catch { return null; }
  }, []);

  const getLeague = useCallback(async () => {
    try {
      const r: any = await apiCall('get_league');
      return r?.ok ? (r as LeagueData) : null;
    } catch { return null; }
  }, []);

  const duelHistory = useCallback(async () => {
    try {
      const r: any = await apiCall('duel_history');
      return r?.ok ? (r.history || []) : [];
    } catch { return []; }
  }, []);

  const value = useMemo<StoreShape>(() => ({
    ready, offline, error, isAuthedTg: isTelegram(),
    profile, quests, catalog, ownedIds, unlockedAchievements,
    weekActiveDays, weekChestReady, weekChestClaimed, weekStart,
    recentWorkouts, challenges, incomingChallenge,
    clearIncomingChallenge: () => setIncomingChallenge(null),
    claimQuest, buyItem, equipItem, buyFreeze, useRecovery, calibrate, saveSettings,
    claimChest, recordWorkout, reportDuel, createChallenge, getChallenge, getLeague, duelHistory,
    refresh, toasts, pushToast, dismissToast, celebration, setCelebration,
    mascotLine, mascotMood, mascotSay, track,
  }), [
    ready, offline, error, profile, quests, catalog, ownedIds, unlockedAchievements,
    weekActiveDays, weekChestReady, weekChestClaimed, weekStart, recentWorkouts, challenges, incomingChallenge,
    claimQuest, buyItem, equipItem, buyFreeze, useRecovery, calibrate, saveSettings, claimChest,
    recordWorkout, reportDuel, createChallenge, getChallenge, getLeague, duelHistory, refresh,
    toasts, pushToast, dismissToast, celebration, mascotLine, mascotMood, mascotSay, track,
  ]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
