export interface Profile {
  id: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  telegramId: number | null;
  xp: number;
  level: number;
  coins: number;
  totalReps: number;
  pushBest: number;
  squatBest: number;
  situpBest: number;
  workoutsCount: number;
  elo: number;
  eloPush: number;
  eloSquat: number;
  eloSitup: number;
  gamesPlayed: number;
  wins: number;
  losses: number;
  baselines: { push: number; squat: number; situp: number };
  onboarded: boolean;
  streakCurrent: number;
  streakBest: number;
  streakFreezes: number;
  equipped: Record<string, string | null>;
  timezone: string;
  pushEnabled: boolean;
  pushHour: number;
  botStarted: boolean;
  leagueTier: number;
  weekChestClaimed: string | null;
}

export interface Quest {
  code: 'main' | 'easy' | 'bonus' | string;
  kind: 'normal' | 'recovery' | string;
  exercise: string;
  target: number;
  progress: number;
  xpReward: number;
  coinReward: number;
  leaguePts: number;
  claimed: boolean;
  completed: boolean;
}

export interface CatalogItem {
  id: string;
  slot: string;
  title: string;
  price: number;
  rarity: 'common' | 'rare' | 'epic' | 'legendary' | string;
  unlock_ach: string | null;
  sort: number;
}

export interface UnlockedAch {
  code: string;
  title: string;
  coins: number;
  itemId?: string | null;
  itemTitle?: string | null;
}

export interface ChallengeInfo {
  id: string;
  code: string;
  exercise: string;
  creatorReps: number;
  bestOppReps: number;
  status: 'open' | 'completed' | string;
  result: string | null;
  winnerId: string | null;
  creatorId: string;
  opponentId: string | null;
  createdAt: string;
  expiresAt: string;
  creatorName: string;
  opponentName: string | null;
  winnerName: string | null;
}

export interface LeagueRow {
  userId: string;
  rank: number;
  points: number;
  name: string;
  avatarUrl: string | null;
  level: number;
  equipped: Record<string, string | null>;
  isMe: boolean;
}

export interface LeagueData {
  ok: boolean;
  cohortId: string;
  tier: number;
  rows: LeagueRow[];
  size: number;
  promotionSlots: number;
  demotionSlots: number;
  nextResetAt: string;
  lastResult: { rank: number; cohort_size: number; tier_before: number; tier_after: number; coins_awarded: number } | null;
}

export interface WorkoutRec {
  id: string;
  exercise: string;
  reps: number;
  best_set: number;
  duration_sec: number;
  created_at: string;
}

export interface WorkoutResult {
  ok: boolean;
  workoutId?: string;
  xpGained?: number;
  coinsGained?: number;
  profile?: Profile;
  quests?: Quest[];
  unlocked?: UnlockedAch[];
  streakDelta?: number;
  streakToday?: boolean;
  challengeEvent?: { type: string; creatorId: string; oppReps: number; creatorReps: number; exercise: string; code: string } | null;
  error?: string;
}

export interface DuelReportResult {
  ok: boolean;
  applied: boolean;
  waiting?: boolean;
  myScore: number;
  oppScore: number;
  myResult: 'win' | 'lose' | 'draw' | null;
  delta: number;
  newElo: number;
  capped?: boolean;
  profile?: Profile;
  error?: string;
}

export interface ToastMsg {
  id: number;
  text: string;
  tone: 'good' | 'info' | 'warn';
}

export interface Celebration {
  kind: 'achievements' | 'chest';
  items: Array<{ title: string; subtitle?: string; coins?: number; itemId?: string | null; itemTitle?: string | null }>;
}

export type MascotMood = 'idle' | 'happy' | 'sad' | 'hype' | 'rest';
