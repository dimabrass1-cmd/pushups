export interface Profile {
  id: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  avatarKey?: string | null;
  customAvatarUrl?: string | null;
  nickname?: string | null;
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
  streakToday?: boolean;
  lastStreakDay?: string | null;
  weekDuels?: number;
  streakBest: number;
  streakFreezes: number;
  equipped: Record<string, string | null>;
  timezone: string;
  pushEnabled: boolean;
  pushHour: number;
  botStarted: boolean;
  leagueTier: number;
  weekChestClaimed: string | null;
  duelTickets: number;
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

export interface UnlockedAch {
  code: string;
  title: string;
  coins: number;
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
  level: number;
  isMe: boolean;
  avatarKey?: string | null;
  avatarUrl?: string | null;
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
  myCohortId?: string | null;
  myTier?: number;
  isMyCohort?: boolean;
  isOwnTier?: boolean;
  cohorts?: Array<{ cohortId: string; size: number; isMine: boolean }>;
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
  profile?: Profile | null;
  quests?: Quest[];
  unlocked?: UnlockedAch[];
  weekActiveDays?: number;
  weekChestReady?: boolean;
  weekChestClaimed?: boolean;
  workout?: WorkoutRec;
  streakDelta?: number;
  streakToday?: boolean;
  challengeEvent?: { type: string; creatorId: string; oppReps: number; creatorReps: number; exercise: string; code: string; coins?: number; xp?: number } | null;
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
  profile?: Profile | null;
  error?: string;
}

export interface ToastMsg {
  id: number;
  text: string;
  tone: 'good' | 'info' | 'warn';
}

export interface Celebration {
  kind: 'achievements' | 'chest';
  items: Array<{ title: string; subtitle?: string; coins?: number }>;
}

export type MascotMood = 'idle' | 'happy' | 'sad' | 'hype' | 'rest';
