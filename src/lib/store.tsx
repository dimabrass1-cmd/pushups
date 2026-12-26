import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { apiCall } from './api';
import { getPlatform, getStartParam, haptic, isTelegram } from './telegram';
import { pickLine } from '../game/mascotLines.mjs';
import { getLang, translate } from './i18n';
import type {
  ChallengeInfo, Celebration, LeagueData, MascotMood, Profile, Quest,
  ToastMsg, UnlockedAch, WorkoutRec, WorkoutResult,
} from './types';

export interface StoreShape {
  ready: boolean;
  offline: boolean;
  error: string | null;
  isAuthedTg: boolean;
  profile: Profile | null;
  serverDate: string | null;
  yesterdayReps: number;
  achievementStats: { leagueWins: number; leagueTop3: number; challengeWins: number };
  quests: Quest[];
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
  buyFreeze: () => Promise<boolean>;
  useRecovery: () => Promise<boolean>;
  calibrate: (push: number, squat: number, situp: number) => Promise<boolean>;
  saveSettings: (opts: { tz?: string; pushEnabled?: boolean; pushHour?: number }) => Promise<boolean>;
  setAvatar: (avatarKey: string | null) => Promise<boolean>;
  setNickname: (nickname: string) => Promise<{ ok: boolean; error?: string }>;
  uploadAvatar: (dataUrl: string) => Promise<{ ok: boolean; error?: string }>;
  claimChest: () => Promise<any | null>;
  duelTickets: number;
  startDuelSession: (args: { sessionId: string; ex: string; isBot?: boolean; botElo?: number }) => Promise<any>;
  startDailyBotSession: (args: { sessionId: string; ex: string; botElo: number }) => Promise<any>;
  createDuelMatch: (args: { ex: string; matchId?: string; sessionId?: string | null; stake?: boolean }) => Promise<any>;
  joinDuelMatch: (args: { matchId: string; ex?: string; sessionId?: string | null; stake?: boolean }) => Promise<any>;
  reportBotDuel: (args: { sessionId: string; ex: string; myScore: number; botScore: number; durationSec: number; surrender?: boolean }) => Promise<any | null>;
  refundDuelTicket: (sessionId: string) => Promise<any | null>;
  getDuelTickets: () => Promise<number | null>;
  recordWorkout: (args: { exercise: string; reps: number; bestSet: number; durationSec: number; context?: string; challengeCode?: string; clientId?: string }, opts?: { silent?: boolean }) => Promise<WorkoutResult | null>;
  reportDuel: (args: { room: string; ex: string; myScore: number; oppScore: number; oppPid?: string | null; submit?: boolean; sessionId?: string | null; settleTimeout?: boolean; matchId?: string | null; durationSec?: number; surrender?: boolean }) => Promise<any | null>;
  createChallenge: (workoutId: string) => Promise<ChallengeInfo | null>;
  getChallenge: (code: string) => Promise<ChallengeInfo | null>;
  getLeague: (opts?: { force?: boolean; refreshPoints?: boolean; tier?: number | null; cohortId?: string | null }) => Promise<LeagueData | null>;
  duelHistory: (force?: boolean) => Promise<any[]>;
  refresh: () => Promise<void>;
  toasts: ToastMsg[];
  pushToast: (text: string, tone?: 'good' | 'info' | 'warn') => void;
  dismissToast: (id: number) => void;
  celebration: Celebration | null;
  setCelebration: (v: Celebration | null) => void;
  mascotLine: string | null;
  mascotMood: MascotMood;
  mascotSay: (event: string, ctx?: Record<string, unknown>) => void;
  track: (name?: string, props?: Record<string, unknown>) => void;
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

const ERR_KEYS: Record<string, string> = {
  not_enough_coins: 'err.not_enough_coins',
  freeze_full: 'err.freeze_full',
  recovery_limit: 'err.recovery_limit',
  already_done: 'err.already_done',
  already_recovery: 'err.already_recovery',
  chest_not_ready: 'err.chest_not_ready',
  chest_already_claimed: 'err.chest_already_claimed',
  challenge_limit: 'err.challenge_limit',
  'bad duration': 'err.bad_duration',
  daily_bot_limit: 'err.daily_bot_limit',
  match_already_started: 'common.error',
  session_already_used: 'common.error',
  workout_already_challenged: 'err.challenge_limit',
  bot_session_expired_refund: 'common.error',
};

const LEAGUE_CACHE_TTL = 60_000;
const DUEL_HISTORY_TTL = 5 * 60_000;

export function StoreProvider({ children }: { children: React.ReactNode }) {
  const [ready, setReady] = useState(false);
  const [offline, setOffline] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [serverDate, setServerDate] = useState<string | null>(null);
  const [yesterdayReps, setYesterdayReps] = useState(0);
  const [achievementStats, setAchievementStats] = useState({ leagueWins: 0, leagueTop3: 0, challengeWins: 0 });
  const [quests, setQuests] = useState<Quest[]>([]);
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
  const profileRef = useRef<Profile | null>(null);
  profileRef.current = profile;
  const challengesRef = useRef<ChallengeInfo[]>([]);
  challengesRef.current = challenges;
  const leagueCacheRef = useRef<Map<string, { data: LeagueData; ts: number }>>(new Map());
  const leagueInflightRef = useRef<Map<string, Promise<LeagueData | null>>>(new Map());
  const duelHistInflightRef = useRef<Promise<any[]> | null>(null);
  const duelHistoryCacheRef = useRef<{ data: any[]; ts: number } | null>(null);
  const trackLastSentRef = useRef<Map<string, number>>(new Map());
  const initialStartParamRef = useRef<string | null>(null);
  if (initialStartParamRef.current === null) initialStartParamRef.current = getStartParam();

  useEffect(() => {
    const onLang = () => { setMascotLine(null); setMascotMood('idle'); };
    window.addEventListener('pb-lang-change', onLang);
    return () => window.removeEventListener('pb-lang-change', onLang);
  }, []);

  const dismissToast = useCallback((id: number) => {
    setToasts((t) => t.filter((x) => x.id !== id));
  }, []);

  const pushToast = useCallback((text: string, tone: 'good' | 'info' | 'warn' = 'info') => {
    const id = toastId.current++;
    setToasts((t) => [...t.slice(-2), { id, text, tone }]);
    setTimeout(() => dismissToast(id), 3400);
  }, [dismissToast]);

  const mascotSay = useCallback((event: string, ctx: Record<string, unknown> = {}) => {
    const lang = getLang();
    let line: string;
    if (lang !== 'ru') {
      const keyMap: Record<string, string> = {
        first_launch: 'ml.greet', goal_done: 'ml.goalDone', quest_claim: 'ml.goalDone', pr: 'ml.record',
        win: 'ml.win', league_promoted: 'ml.win', lose: 'ml.lose', league_demoted: 'ml.lose',
        streak_7: 'ml.streak', streak_14: 'ml.streak', streak_30: 'ml.streak', streak_risk: 'ml.streak', freeze_saved: 'ml.streak',
        chest_open: 'ml.chest', chest_ready: 'ml.chest', level_up: 'ml.levelUp', achievement: 'ml.levelUp',
        challenge_sent: 'ml.challenge', challenge_incoming: 'ml.challenge',
        recovery_day: 'ml.rest', rest: 'ml.rest', calibrated: 'ml.rest',
      };
      line = translate(keyMap[event] || 'ml.default');
    } else {
      line = pickLine(event, ctx) as string;
    }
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

  const track = useCallback((name?: string, props?: Record<string, unknown>) => {
    try {
      if (typeof name !== 'string' || !name.trim() || name.length > 40) return;
      const now = Date.now();
      const last = trackLastSentRef.current.get(name);
      if (last !== undefined && now - last < 2000) return;
      trackLastSentRef.current.set(name, now);
      if (trackLastSentRef.current.size > 200) {
        for (const [k, ts] of trackLastSentRef.current) {
          if (now - ts > 60_000) trackLastSentRef.current.delete(k);
        }
      }
      void apiCall('track_event', { name, props: props || {} }, 8000).catch(() => {});
    } catch { /* never block UI */ }
  }, []);

  const handleAchievements = useCallback((unlocked?: UnlockedAch[]) => {
    if (!unlocked || !unlocked.length) return;
    setUnlockedAchievements((prev) => Array.from(new Set([...prev, ...unlocked.map((u) => u.code)])));
    setCelebration({
      kind: 'achievements',
      items: unlocked.map((u) => ({
        title: translate('ach.' + u.code + '_t', undefined, u.title),
        subtitle: translate('store.achUnlocked'),
        coins: u.coins,
      })),
    });
  }, []);

  const refresh = useCallback(async () => {
    try {
      const r: any = await apiCall('bootstrap', { platform: getPlatform() });
      if (!r?.ok || !r.profile) {
        setOffline(true);
        setError(r?.error || 'network');
        setReady(true);
        return;
      }
      setProfile(r.profile);
      setServerDate(typeof r.serverDate === 'string' ? r.serverDate : null);
      setYesterdayReps(typeof r.yesterdayReps === 'number' && Number.isFinite(r.yesterdayReps) ? r.yesterdayReps : 0);
      setAchievementStats({
        leagueWins: Number(r.achievementStats?.leagueWins) || 0,
        leagueTop3: Number(r.achievementStats?.leagueTop3) || 0,
        challengeWins: Number(r.achievementStats?.challengeWins) || 0,
      });
      setQuests((r.quests || []).map(normQuest));
      setUnlockedAchievements(r.unlockedAchievements || []);
      setWeekActiveDays(r.weekActiveDays || 0);
      setWeekChestReady(Boolean(r.weekChestReady));
      setWeekChestClaimed(Boolean(r.weekChestClaimed));
      setWeekStart(r.weekStart || '');
      setRecentWorkouts((r.recentWorkouts || []).slice(0, 8));
      const loadedChallenges: ChallengeInfo[] = r.challenges || [];
      challengesRef.current = loadedChallenges;
      setChallenges(loadedChallenges);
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
    let cancelled = false;
    refresh().then(async () => {
      if (cancelled || !spAtMount || !spAtMount.startsWith('ch_')) return;
      const local = challengesRef.current.find((c) => c.code === spAtMount);
      if (local) {
        setIncomingChallenge(local);
        return;
      }
      try {
        const r: any = await apiCall('get_challenge', { code: spAtMount });
        if (!cancelled && r?.ok && r.challenge) setIncomingChallenge(r.challenge);
      } catch {}
    });
    return () => { cancelled = true; };
  }, [refresh]);

  const wrapAction = useCallback(async (fn: () => Promise<any>) => {
    try {
      const r = await fn();
      if (!r || r.ok === false) {
        const code = typeof r?.error === 'string' ? r.error : 'network';
        const errKey = code === 'network' ? 'common.networkError' : ERR_KEYS[code];
        pushToast(errKey ? translate(errKey) : translate('common.error'), 'warn');
        return r || { ok: false };
      }
      applyProfile(r.profile);
      if (r.quests) setQuests(r.quests.map(normQuest));
      if (r.weekActiveDays !== undefined) setWeekActiveDays(r.weekActiveDays);
      if (r.weekChestReady !== undefined) setWeekChestReady(Boolean(r.weekChestReady));
      if (r.weekChestClaimed !== undefined) setWeekChestClaimed(Boolean(r.weekChestClaimed));
      return r;
    } catch {
      pushToast(translate('common.networkError'), 'warn');
      return { ok: false };
    }
  }, [applyProfile, pushToast]);

  const claimQuest = useCallback(async (code: string) => {
    const r = await wrapAction(() => apiCall('claim_quest', { code }));
    if (r?.ok) {
      haptic('success');
      pushToast(translate('store.questClaimed', { xp: r.xpGained || 0, coins: r.coinsGained || 0 }), 'good');
      handleAchievements(r.unlocked);
      mascotSay('quest_claim');
      return true;
    }
    return false;
  }, [wrapAction, pushToast, handleAchievements, mascotSay]);

  const buyFreeze = useCallback(async () => {
    const r = await wrapAction(() => apiCall('buy_freeze'));
    if (r?.ok) {
      pushToast(translate('store.freezeBought'), 'good');
      return true;
    }
    return false;
  }, [wrapAction, pushToast]);

  const useRecovery = useCallback(async () => {
    const r = await wrapAction(() => apiCall('use_recovery'));
    if (r?.ok) {
      mascotSay('recovery_day');
      pushToast(translate('store.recoveryUsed'), 'good');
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
        items: [{ title: translate('store.chestTitle'), subtitle: translate('store.chestSubtitle'), coins: r.chest?.coins || 150 }],
      });
      return r;
    }
    return null;
  }, [wrapAction, mascotSay]);

  const recordWorkout = useCallback(async (args: { exercise: string; reps: number; bestSet: number; durationSec: number; context?: string; challengeCode?: string; clientId?: string }, opts?: { silent?: boolean }) => {
    const payload = {
      exercise: args.exercise, reps: args.reps, bestSet: args.bestSet,
      durationSec: args.durationSec, context: args.context || 'free', challengeCode: args.challengeCode || undefined,
      clientId: args.clientId,
    };
    let r: any;
    if (opts?.silent) {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return null;
      try {
        r = await apiCall('record_workout', payload);
        if (!r || r.ok === false) {
          return {
            ok: false,
            error: typeof r?.error === 'string' ? r.error : 'network',
            status: typeof r?.status === 'number' ? r.status : undefined,
            permanent: r?.permanent === true,
          } as any;
        }
        applyProfile(r.profile);
        if (r.quests) setQuests(r.quests.map(normQuest));
      } catch {
        return null;
      }
    } else {
      r = await wrapAction(() => apiCall('record_workout', payload));
    }
    if (r?.ok) {
      if (r.weekActiveDays !== undefined) setWeekActiveDays(r.weekActiveDays);
      if (r.weekChestReady !== undefined) setWeekChestReady(Boolean(r.weekChestReady));
      if (r.weekChestClaimed !== undefined) setWeekChestClaimed(Boolean(r.weekChestClaimed));
      if (r.workout?.id) {
        const w = r.workout as WorkoutRec;
        setRecentWorkouts((prev) => [w, ...prev.filter((x) => x.id !== w.id)].slice(0, 8));
      }
      if (r.unlocked) handleAchievements(r.unlocked);
      if (args.challengeCode) {
        const code = args.challengeCode;
        const myId = profileRef.current?.id || '';
        const ev = r.challengeEvent;
        const next = challengesRef.current.map((c) => {
          if (c.code !== code) return c;
          const bestOppReps = Math.max(Number(c.bestOppReps) || 0, Number(args.reps) || 0, Number(ev?.oppReps) || 0);
          if (ev?.type === 'opponent_win') {
            return {
              ...c,
              bestOppReps,
              status: 'completed',
              result: 'opponent_win',
              winnerId: myId || c.opponentId,
              opponentId: c.opponentId || myId || null,
            };
          }
          if (ev?.type === 'draw') {
            return {
              ...c,
              bestOppReps,
              status: 'completed',
              result: 'draw',
              winnerId: null,
              opponentId: c.opponentId || myId || null,
            };
          }
          return { ...c, bestOppReps, opponentId: c.opponentId || myId || null };
        });
        challengesRef.current = next;
        setChallenges(next);
      }
      track('workout_complete', { ex: args.exercise, reps: args.reps, context: args.context || 'free' });
    }
    return r as WorkoutResult;
  }, [wrapAction, applyProfile, handleAchievements, track]);

  const updateDuelTickets = useCallback((n: unknown) => {
    if (typeof n === 'number' && Number.isFinite(n)) {
      setProfile((prev) => (prev ? { ...prev, duelTickets: n } : prev));
    }
  }, []);

  const startDuelSession = useCallback(async (args: { sessionId: string; ex: string; isBot?: boolean; botElo?: number }) => {
    try {
      const r: any = await apiCall('start_duel', {
        sessionId: args.sessionId,
        ex: args.ex,
        isBot: args.isBot === true,
        botElo: Math.round(Number(args.botElo) || 1000),
      });
      if (typeof r?.duelTickets === 'number') updateDuelTickets(r.duelTickets);
      return r;
    } catch {
      return { ok: false, error: 'network' };
    }
  }, [updateDuelTickets]);

  const startDailyBotSession = useCallback(async (args: { sessionId: string; ex: string; botElo: number }) => {
    try {
      const r: any = await apiCall('start_daily_bot', {
        sessionId: args.sessionId,
        ex: args.ex,
        botElo: Math.round(Number(args.botElo) || 1000),
      });
      if (typeof r?.duelTickets === 'number') updateDuelTickets(r.duelTickets);
      return r || { ok: false, error: 'network' };
    } catch {
      return { ok: false, error: 'network' };
    }
  }, [updateDuelTickets]);

  const createDuelMatch = useCallback(async (args: { ex: string; matchId?: string; sessionId?: string | null; stake?: boolean }) => {
    try {
      const r: any = await apiCall('create_duel_match', {
        ex: args.ex,
        matchId: args.matchId ?? null,
        sessionId: args.sessionId ?? null,
        stake: args.stake !== false,
      });
      if (typeof r?.duelTickets === 'number') updateDuelTickets(r.duelTickets);
      return r;
    } catch {
      return { ok: false, error: 'network' };
    }
  }, [updateDuelTickets]);

  const joinDuelMatch = useCallback(async (args: { matchId: string; ex?: string; sessionId?: string | null; stake?: boolean }) => {
    try {
      const r: any = await apiCall('join_duel_match', {
        matchId: args.matchId,
        ...(args.ex ? { ex: args.ex } : {}),
        sessionId: args.sessionId ?? null,
        ...(args.stake !== undefined ? { stake: args.stake } : {}),
      });
      if (typeof r?.duelTickets === 'number') updateDuelTickets(r.duelTickets);
      return r;
    } catch {
      return { ok: false, error: 'network' };
    }
  }, [updateDuelTickets]);

  const reportBotDuel = useCallback(async (args: { sessionId: string; ex: string; myScore: number; botScore: number; durationSec: number; surrender?: boolean }) => {
    try {
      const r: any = await apiCall('finish_bot_duel', {
        sessionId: args.sessionId,
        ex: args.ex,
        myScore: args.myScore,
        botScore: args.botScore,
        durationSec: args.durationSec,
        surrender: args.surrender === true,
      });
      if (r?.profile) applyProfile(r.profile);
      if (typeof r?.duelTickets === 'number') updateDuelTickets(r.duelTickets);
      if (r?.ok) duelHistoryCacheRef.current = null;
      return r;
    } catch {
      return null;
    }
  }, [updateDuelTickets]);

  const refundDuelTicket = useCallback(async (sessionId: string) => {
    try {
      const r: any = await apiCall('settle_duel_ticket', { sessionId });
      if (typeof r?.duelTickets === 'number') updateDuelTickets(r.duelTickets);
      return r;
    } catch {
      return null;
    }
  }, [updateDuelTickets]);

  const getDuelTickets = useCallback(async (): Promise<number | null> => {
    try {
      const r: any = await apiCall('get_duel_tickets', {});
      if (r && typeof r.duelTickets === 'number' && Number.isFinite(r.duelTickets)) {
        updateDuelTickets(r.duelTickets);
        return r.duelTickets;
      }
      return null;
    } catch {
      return null;
    }
  }, [updateDuelTickets]);

  const reportDuel = useCallback(async (args: { room: string; ex: string; myScore: number; oppScore: number; oppPid?: string | null; submit?: boolean; sessionId?: string | null; settleTimeout?: boolean; matchId?: string | null; durationSec?: number; surrender?: boolean }) => {
    try {
      const r: any = await apiCall('report_duel', {
        room: args.room, ex: args.ex, myScore: args.myScore, oppScore: args.oppScore,
        oppPid: args.oppPid || null, submit: args.submit !== false,
        sessionId: args.sessionId ?? null, settleTimeout: args.settleTimeout === true,
        matchId: args.matchId ?? null, durationSec: args.durationSec, surrender: args.surrender === true,
      });
      if (r?.profile) {
        applyProfile(typeof r.duelTickets === 'number' ? { ...r.profile, duelTickets: r.duelTickets } : r.profile);
      }
      if (typeof r?.duelTickets === 'number') updateDuelTickets(r.duelTickets);
      if (r?.applied === true || (r?.ok && args.submit !== false)) duelHistoryCacheRef.current = null;
      return r;
    } catch { return null; }
  }, [applyProfile, updateDuelTickets]);

  const createChallenge = useCallback(async (workoutId: string) => {
    const r = await wrapAction(() => apiCall('create_challenge', { workoutId }));
    if (r?.ok && r.challenge) {
      mascotSay('challenge_sent');
      track('challenge_created', { ex: r.challenge.exercise, reps: r.challenge.creator_reps });
      const newCh: ChallengeInfo = {
        id: r.challenge.id,
        code: r.challenge.code,
        exercise: r.challenge.exercise,
        creatorReps: Number(r.challenge.creator_reps ?? r.challenge.creatorReps ?? 0),
        bestOppReps: Number(r.challenge.best_opp_reps ?? r.challenge.bestOppReps ?? 0),
        status: r.challenge.status || 'open',
        result: r.challenge.result ?? null,
        winnerId: r.challenge.winner_id ?? r.challenge.winnerId ?? null,
        creatorId: r.challenge.creator_id ?? r.challenge.creatorId ?? profileRef.current?.id ?? '',
        opponentId: r.challenge.opponent_id ?? r.challenge.opponentId ?? null,
        createdAt: r.challenge.created_at ?? r.challenge.createdAt ?? new Date().toISOString(),
        expiresAt: r.challenge.expires_at ?? r.challenge.expiresAt ?? new Date(Date.now() + 7 * 86400e3).toISOString(),
        creatorName: profileRef.current?.displayName || translate('store.creatorFallback'),
        opponentName: null,
        winnerName: null,
      };
      const next = [newCh, ...challengesRef.current.filter((c) => c.code !== newCh.code)].slice(0, 15);
      challengesRef.current = next;
      setChallenges(next);
      return newCh;
    }
    return null;
  }, [wrapAction, mascotSay, track]);

  const getChallenge = useCallback(async (code: string) => {
    const local = challengesRef.current.find((c) => c.code === code);
    if (local) return local;
    try {
      const r: any = await apiCall('get_challenge', { code });
      return r?.ok ? (r.challenge as ChallengeInfo) : null;
    } catch { return null; }
  }, []);

  const getLeague = useCallback(async (opts?: { force?: boolean; refreshPoints?: boolean; tier?: number | null; cohortId?: string | null }) => {
    const cacheKey = `${opts?.tier ?? 'mine'}:${opts?.cohortId || ''}`;
    const cached = leagueCacheRef.current.get(cacheKey);
    if (!opts?.force && cached && Date.now() - cached.ts < LEAGUE_CACHE_TTL) return cached.data;
    const inflight = leagueInflightRef.current.get(cacheKey);
    if (inflight) return inflight;
    const promise = (async () => {
      try {
        const payload: Record<string, unknown> = {};
        if (opts?.force || opts?.refreshPoints) payload.refreshPoints = true;
        if (typeof opts?.tier === 'number') payload.tier = opts.tier;
        if (typeof opts?.cohortId === 'string' && opts.cohortId) payload.cohortId = opts.cohortId;
        const r: any = Object.keys(payload).length > 0
          ? await apiCall('get_league', payload)
          : await apiCall('get_league');
        if (!r?.ok) return null;
        const data: LeagueData = { ...r, tier: r.tier ?? profileRef.current?.leagueTier ?? 0 };
        leagueCacheRef.current.set(cacheKey, { data, ts: Date.now() });
        if (leagueCacheRef.current.size > 40) {
          for (const k of leagueCacheRef.current.keys()) {
            if (leagueCacheRef.current.size <= 40) break;
            leagueCacheRef.current.delete(k);
          }
        }
        return data;
      } catch { return null; } finally {
        leagueInflightRef.current.delete(cacheKey);
      }
    })();
    leagueInflightRef.current.set(cacheKey, promise);
    return promise;
  }, []);

  const setAvatar = useCallback(async (avatarKey: string | null) => {
    try {
      const r: any = await apiCall('set_avatar', { avatarKey });
      if (r?.ok && r.profile) {
        applyProfile(r.profile);
        if (typeof r.profile.duelTickets === 'number') updateDuelTickets(r.profile.duelTickets);
        leagueCacheRef.current.clear();
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }, [applyProfile, updateDuelTickets]);

  const setNickname = useCallback(async (nickname: string) => {
    try {
      const r: any = await apiCall('set_nickname', { nickname });
      if (r?.ok && r.profile) {
        applyProfile(r.profile);
        if (typeof r.profile.duelTickets === 'number') updateDuelTickets(r.profile.duelTickets);
        leagueCacheRef.current.clear();
        return { ok: true };
      }
      return { ok: false, error: typeof r?.error === 'string' ? r.error : 'server_error' };
    } catch {
      return { ok: false, error: 'network' };
    }
  }, [applyProfile, updateDuelTickets]);

  const uploadAvatar = useCallback(async (dataUrl: string) => {
    try {
      const r: any = await apiCall('upload_avatar', { dataUrl }, 45000);
      if (r?.ok && r.profile) {
        applyProfile(r.profile);
        if (typeof r.profile.duelTickets === 'number') updateDuelTickets(r.profile.duelTickets);
        leagueCacheRef.current.clear();
        return { ok: true };
      }
      return { ok: false, error: typeof r?.error === 'string' ? r.error : 'server_error' };
    } catch {
      return { ok: false, error: 'network' };
    }
  }, [applyProfile, updateDuelTickets]);

  const duelHistory = useCallback(async (force?: boolean) => {
    const cached = duelHistoryCacheRef.current;
    if (!force && cached && Date.now() - cached.ts < DUEL_HISTORY_TTL) return cached.data;
    if (duelHistInflightRef.current) return duelHistInflightRef.current;
    duelHistInflightRef.current = (async () => {
      try {
        const r: any = await apiCall('duel_history');
        if (!r?.ok) return [];
        const rows = r.history || [];
        duelHistoryCacheRef.current = { data: rows, ts: Date.now() };
        return rows;
      } catch { return []; } finally {
        duelHistInflightRef.current = null;
      }
    })();
    return duelHistInflightRef.current;
  }, []);

  const value = useMemo<StoreShape>(() => ({
    ready, offline, error, isAuthedTg: isTelegram(),
    profile, serverDate, yesterdayReps, achievementStats, quests, unlockedAchievements,
    weekActiveDays, weekChestReady, weekChestClaimed, weekStart,
    recentWorkouts, challenges, incomingChallenge,
    clearIncomingChallenge: () => setIncomingChallenge(null),
    claimQuest, buyFreeze, useRecovery, calibrate, saveSettings, setAvatar, setNickname, uploadAvatar,
    claimChest, recordWorkout, reportDuel, createChallenge, getChallenge, getLeague, duelHistory,
    duelTickets: profile ? (profile.duelTickets ?? 3) : 3,
    startDuelSession, startDailyBotSession, createDuelMatch, joinDuelMatch, reportBotDuel, refundDuelTicket, getDuelTickets,
    refresh, toasts, pushToast, dismissToast, celebration, setCelebration,
    mascotLine, mascotMood, mascotSay, track,
  }), [
    ready, offline, error, profile, serverDate, yesterdayReps, achievementStats, quests, unlockedAchievements,
    weekActiveDays, weekChestReady, weekChestClaimed, weekStart, recentWorkouts, challenges, incomingChallenge,
    claimQuest, buyFreeze, useRecovery, calibrate, saveSettings, setAvatar, setNickname, uploadAvatar, claimChest,
    recordWorkout, reportDuel, createChallenge, getChallenge, getLeague, duelHistory,
    startDuelSession, startDailyBotSession, createDuelMatch, joinDuelMatch, reportBotDuel, refundDuelTicket, getDuelTickets, refresh,
    toasts, pushToast, dismissToast, celebration, mascotLine, mascotMood, mascotSay, track,
  ]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
