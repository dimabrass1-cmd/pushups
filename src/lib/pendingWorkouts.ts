export interface PendingWorkout {
  key: string;
  exercise: string;
  reps: number;
  bestSet: number;
  durationSec: number;
  context: string;
  challengeCode?: string;
  savedAt: number;
}

export type WorkoutSender = (
  args: {
    exercise: string;
    reps: number;
    bestSet: number;
    durationSec: number;
    context?: string;
    challengeCode?: string;
  },
  opts?: { silent?: boolean },
) => Promise<any>;

const STORAGE_KEY = 'pb_pending_workouts_v1';
const MAX_ITEMS = 20;

const listeners = new Set<() => void>();
let storageHooked = false;

function notify(): void {
  listeners.forEach((cb) => {
    try { cb(); } catch { /* ignore */ }
  });
}

function writeAll(list: PendingWorkout[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
  } catch { /* storage unavailable */ }
  notify();
}

function isValidItem(v: unknown): v is PendingWorkout {
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  return (
    typeof o.key === 'string' && o.key.length > 0 &&
    typeof o.exercise === 'string' && o.exercise.length > 0 &&
    typeof o.reps === 'number' && Number.isFinite(o.reps) && o.reps >= 1 &&
    typeof o.bestSet === 'number' && Number.isFinite(o.bestSet) &&
    typeof o.durationSec === 'number' && Number.isFinite(o.durationSec) &&
    typeof o.savedAt === 'number' && Number.isFinite(o.savedAt)
  );
}

export function getPendingWorkouts(): PendingWorkout[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(isValidItem)
      .map((o) => ({
        key: o.key,
        exercise: o.exercise,
        reps: o.reps,
        bestSet: o.bestSet,
        durationSec: o.durationSec,
        context: typeof o.context === 'string' && o.context ? o.context : 'free',
        challengeCode: typeof o.challengeCode === 'string' && o.challengeCode ? o.challengeCode : undefined,
        savedAt: o.savedAt,
      }));
  } catch {
    return [];
  }
}

export function enqueuePendingWorkout(item: Omit<PendingWorkout, 'savedAt'>): void {
  try {
    const current = getPendingWorkouts().filter((p) => p.key !== item.key);
    const nextItem: PendingWorkout = {
      key: String(item.key),
      exercise: String(item.exercise),
      reps: Math.max(1, Math.round(Number(item.reps) || 1)),
      bestSet: Math.max(0, Math.round(Number(item.bestSet) || 0)),
      durationSec: Math.max(1, Math.round(Number(item.durationSec) || 1)),
      context: item.context || 'free',
      challengeCode: item.challengeCode || undefined,
      savedAt: Date.now(),
    };
    const next = [...current, nextItem].sort((a, b) => a.savedAt - b.savedAt);
    while (next.length > MAX_ITEMS) next.shift();
    writeAll(next);
  } catch { /* ignore */ }
}

export function removePendingWorkout(key: string): void {
  try {
    const next = getPendingWorkouts().filter((p) => p.key !== key);
    writeAll(next);
  } catch { /* ignore */ }
}

export function subscribePendingWorkouts(cb: () => void): () => void {
  listeners.add(cb);
  if (!storageHooked && typeof window !== 'undefined') {
    storageHooked = true;
    window.addEventListener('storage', (e) => {
      if (e.key === STORAGE_KEY || e.key === null) notify();
    });
  }
  return () => { listeners.delete(cb); };
}

let inFlight: Promise<{ sent: number; remaining: number }> | null = null;

export function flushPendingWorkouts(
  sender: WorkoutSender,
  opts?: { silent?: boolean },
): Promise<{ sent: number; remaining: number }> {
  if (inFlight) return inFlight;

  const run = async (): Promise<{ sent: number; remaining: number }> => {
    let sent = 0;
    try {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        return { sent: 0, remaining: getPendingWorkouts().length };
      }
      const queue = getPendingWorkouts().slice().sort((a, b) => a.savedAt - b.savedAt);
      for (const item of queue) {
        try {
          const res = await sender({
            exercise: item.exercise,
            reps: item.reps,
            bestSet: item.bestSet,
            durationSec: item.durationSec,
            context: item.context,
            challengeCode: item.challengeCode,
          }, { silent: opts?.silent !== false });
          if (res && res.ok) {
            removePendingWorkout(item.key);
            sent += 1;
          } else {
            break;
          }
        } catch {
          break;
        }
      }
    } catch { /* never reject */ }
    return { sent, remaining: getPendingWorkouts().length };
  };

  inFlight = run().finally(() => {
    inFlight = null;
  });
  return inFlight;
}
