import type { PendingWorkout } from './pendingWorkouts.ts';
import { enqueuePendingWorkout, isPermanentWorkoutRejection, recordRejectedWorkout, removePendingWorkout } from './pendingWorkouts.ts';

export const WORKOUT_MIN_TEMPO: Record<string, number> = { push: 0.5, situp: 0.5, squat: 0.6 };

export function minWorkoutDurationSec(exercise: string, reps: number): number {
  return Math.max(3, Math.ceil(Math.max(0, reps) * (WORKOUT_MIN_TEMPO[exercise] ?? 0.5)));
}

export function computeWorkoutDurationSec(exercise: string, reps: number, elapsedMs: number): number {
  return Math.min(
    3600,
    Math.max(Math.round(Math.max(0, elapsedMs) / 1000), minWorkoutDurationSec(exercise, reps)),
  );
}

export type SaveWorkoutOutcome =
  | { status: 'ok'; result: any }
  | { status: 'rejected'; error: string }
  | { status: 'queued'; key: string }
  | { status: 'failed' };

export async function saveWorkoutWithFallback(
  args: {
    key: string;
    exercise: string;
    reps: number;
    bestSet: number;
    durationSec: number;
    context?: string;
    challengeCode?: string;
  },
  recordWorkout: (args: Record<string, unknown>, opts?: { silent?: boolean }) => Promise<any>,
): Promise<SaveWorkoutOutcome> {
  if (args.reps <= 0) return { status: 'ok', result: null };

  const { key, exercise, reps, bestSet, context, challengeCode } = args;
  const durationSec = Math.min(
    3600,
    Math.max(Math.round(args.durationSec), minWorkoutDurationSec(exercise, reps)),
  );
  const payload = {
    exercise,
    reps,
    bestSet,
    durationSec,
    context: context || 'free',
    challengeCode,
    clientId: key,
  };

  let res: any = null;
  let threw = false;
  try {
    res = await recordWorkout(payload, { silent: true });
  } catch {
    threw = true;
  }

  if (!threw && res && res.ok) {
    removePendingWorkout(key);
    return { status: 'ok', result: res };
  }

  if (!threw && isPermanentWorkoutRejection(res)) {
    const reason = String(res?.error || 'rejected');
    const item: PendingWorkout = {
      key,
      exercise,
      reps,
      bestSet: Math.min(reps, Math.max(1, bestSet)),
      durationSec,
      context: context || 'free',
      challengeCode,
      savedAt: Date.now(),
    };
    removePendingWorkout(key);
    recordRejectedWorkout(item, reason);
    return { status: 'rejected', error: reason };
  }

  const persisted = enqueuePendingWorkout({
    key,
    exercise,
    reps,
    bestSet,
    durationSec,
    context: context || 'free',
    challengeCode,
  });
  if (!persisted) return { status: 'failed' };
  return { status: 'queued', key };
}
