import type { Profile } from '../lib/types';
import { selectReusableBotSession } from '../lib/duelProtocol.ts';
import type { BotStartAttempt } from '../lib/duelProtocol';

export type ExerciseKey = 'push' | 'squat' | 'situp';
export type Mode = 'free' | 'daily' | 'duel' | 'ranked' | 'challenge';
export type RoundPhase = 'idle' | 'countdown' | 'active' | 'finished';
export type CamStatus = 'off' | 'model' | 'camera' | 'on';

export interface HudState {
  reps: number;
  bestSet: number;
  curSet: number;
  qualityPct: number;
  depthPct: number;
  phase: string;
  ready: boolean;
  formOk: boolean;
  formIssue: string | null;
  hintKey: string;
}

export interface SetSummary {
  reps: number;
  bestSet: number;
  qualityPct: number;
  durationSec: number;
  offline?: boolean;
  rejected?: boolean;
  saveFailed?: boolean;
}

export interface DuelResultState {
  outcome: 'win' | 'lose' | 'draw';
  title: string;
  subtitle: string;
  myScore: number;
  oppScore: number;
  confirmed: boolean;
  eloPending: boolean;
  eloFailed: boolean;
  delta?: number;
  newElo?: number;
  isBot?: boolean;
  ticketsLeft?: number;
  ticketsDelta?: number;
  dailyFree?: boolean;
  forfeit?: boolean;
}

export interface FlyingEmoji {
  id: number;
  e: string;
  left: number;
}

export const EXERCISES: ExerciseKey[] = ['push', 'squat', 'situp'];
export const MODES: Mode[] = ['free', 'daily', 'duel', 'ranked', 'challenge'];
export const EMOS = ['🔥', '💪', '😂', '😈', '👏'];
export const MILESTONES = [5, 10, 25, 50];
export const RANKED_BOT_FALLBACK_SEC = 25;

export const INITIAL_HUD: HudState = {
  reps: 0, bestSet: 0, curSet: 0, qualityPct: 100, depthPct: 0,
  phase: 'up', ready: false, formOk: true, formIssue: null, hintKey: 'start_cam',
};

export function isExercise(v: string | undefined): v is ExerciseKey {
  return v === 'push' || v === 'squat' || v === 'situp';
}

export function isMode(v: string | undefined): v is Mode {
  return MODES.includes(v as Mode);
}

export function normalizeRoom(v: string | undefined): string {
  const s = String(v || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 20);
  return s.length >= 3 ? s : '';
}

export function sanitizeRoomKey(v: string): string {
  const s = String(v || '').toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 40);
  return s || 'pb-room';
}

export function randomRoomCode(): string {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  let out = '';
  for (let i = 0; i < 6; i++) out += alphabet[Math.floor(Math.random() * alphabet.length)];
  return out;
}

export function getMyElo(profile: Pick<Profile, 'elo' | 'eloPush' | 'eloSquat' | 'eloSitup'> | null | undefined, ex: ExerciseKey): number {
  if (!profile) return 1000;
  const raw = ex === 'push'
    ? profile.eloPush ?? profile.elo ?? 1000
    : ex === 'squat'
      ? profile.eloSquat ?? profile.elo ?? 1000
      : profile.eloSitup ?? profile.elo ?? 1000;
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : 1000;
}

export function genUuid(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  } catch {}
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : ((r & 0x3) | 0x8)).toString(16);
  });
}

const BOT_START_ATTEMPT_STORAGE_KEY = 'pb_bot_start_attempt_v1';

export function readStoredBotStartAttempt(): BotStartAttempt | null {
  try {
    const raw = sessionStorage.getItem(BOT_START_ATTEMPT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<BotStartAttempt> | null;
    if (!parsed || typeof parsed !== 'object' || typeof parsed.ex !== 'string' || typeof parsed.daily !== 'boolean') return null;
    return selectReusableBotSession(parsed, parsed.ex, parsed.daily, Date.now());
  } catch {
    return null;
  }
}

export function writeStoredBotStartAttempt(attempt: BotStartAttempt | null): void {
  try {
    if (attempt) sessionStorage.setItem(BOT_START_ATTEMPT_STORAGE_KEY, JSON.stringify(attempt));
    else sessionStorage.removeItem(BOT_START_ATTEMPT_STORAGE_KEY);
  } catch { /* storage unavailable */ }
}

export function exerciseEngineMismatch(engine: { exercise?: string } | null | undefined, ex: ExerciseKey): boolean {
  return Boolean(engine && (engine as unknown as { exercise: string }).exercise !== ex);
}

export function duelLikeForCanvas(m: Mode): boolean {
  return m === 'duel' || m === 'ranked';
}

export function mergeDuelServerResult(
  prev: DuelResultState,
  r: any,
  opts: {
    confirmed: boolean;
    localSurrender?: boolean;
    timeoutReason?: boolean;
    qualityPct?: number;
    tr?: (key: string, params?: Record<string, string | number>, defaultValue?: string) => string;
  },
): DuelResultState {
  const t = opts.tr ?? ((_key: string, params?: Record<string, string | number>, defaultValue?: string) =>
    String(defaultValue ?? _key).replace(/\{(\w+)\}/g, (m, k) => (params?.[k] !== undefined ? String(params[k]) : m)));
  const srvMy = typeof r?.myScore === 'number' && Number.isFinite(r.myScore) ? Math.max(0, Math.round(r.myScore)) : prev.myScore;
  const rawOpp = r?.oppScore ?? r?.botScore;
  const srvOpp = typeof rawOpp === 'number' && Number.isFinite(rawOpp) ? Math.max(0, Math.round(rawOpp)) : prev.oppScore;
  const nextOutcome = opts.localSurrender
    ? 'lose'
    : r?.myResult === 'win' || r?.myResult === 'lose' || r?.myResult === 'draw'
      ? r.myResult
      : srvMy > srvOpp ? 'win' : srvMy < srvOpp ? 'lose' : 'draw';
  const nextTitle = opts.localSurrender
    ? prev.title
    : nextOutcome === 'win'
      ? t('auto.train.winTitleEmoji', undefined, 'Победа! 💪')
      : nextOutcome === 'lose' ? t('common.lose', undefined, 'Поражение') : t('auto.train.drawTitleBang', undefined, 'Ничья!');
  let subtitle = prev.subtitle;
  if (!opts.localSurrender && (srvMy !== prev.myScore || srvOpp !== prev.oppScore)) {
    const base = t('auto.train.duelScore60s', { a: srvMy, b: srvOpp }, '{a} : {b} за 60 секунд');
    subtitle = t('auto.train.techPctSuffix', { sub: base, q: opts.qualityPct ?? 100 }, '{sub} · техника {q}%');
  }
  return {
    ...prev,
    myScore: srvMy, oppScore: srvOpp, outcome: nextOutcome, title: nextTitle, subtitle,
    forfeit: prev.forfeit || r?.forfeit === true,
    ...(opts.confirmed ? {
      confirmed: true, eloPending: false, eloFailed: false,
      delta: Number(r.delta) || 0,
      newElo: Number(r.newElo) || undefined,
      ticketsLeft: typeof r.duelTickets === 'number' ? r.duelTickets : prev.ticketsLeft,
      ticketsDelta: typeof r.ticketsDelta === 'number' ? r.ticketsDelta : prev.ticketsDelta,
    } : {}),
  };
}
