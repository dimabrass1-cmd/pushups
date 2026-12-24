import { useCallback, useEffect, useRef, useState } from 'react';
import type React from 'react';
import { flushPendingWorkouts, getPendingWorkouts, getRejectedWorkouts, subscribePendingWorkouts } from '../lib/pendingWorkouts';
import type { SetSummary } from '../game/trainUtils';

type UseWorkoutQueueSyncOptions = {
  finishOpen: boolean;
  finishKeyRef: { current: string };
  setSummary: React.Dispatch<React.SetStateAction<SetSummary | null>>;
  setManualSyncOk: React.Dispatch<React.SetStateAction<boolean>>;
  recordWorkout: Parameters<typeof flushPendingWorkouts>[0];
};

export function useWorkoutQueueSync({ finishOpen, finishKeyRef, setSummary, setManualSyncOk, recordWorkout }: UseWorkoutQueueSyncOptions) {
  const [pendingCount, setPendingCount] = useState(() => getPendingWorkouts().length);
  const [rejectedCount, setRejectedCount] = useState(() => getRejectedWorkouts().length);
  const [sendingPending, setSendingPending] = useState(false);
  const sendingPendingRef = useRef(false);

  useEffect(() => {
    const update = () => { setPendingCount(getPendingWorkouts().length); setRejectedCount(getRejectedWorkouts().length); };
    const unsub = subscribePendingWorkouts(update);
    window.addEventListener('online', update);
    return () => { unsub(); window.removeEventListener('online', update); };
  }, []);

  const syncPendingNow = useCallback(async (manual = false) => {
    if (sendingPendingRef.current) return;
    const keyAtStart = finishKeyRef.current;
    sendingPendingRef.current = true;
    setSendingPending(true);
    if (manual) setManualSyncOk(false);
    try {
      const res = await flushPendingWorkouts(recordWorkout as any, { silent: true });
      setRejectedCount(getRejectedWorkouts().length);
      const remainingList = getPendingWorkouts();
      setPendingCount(remainingList.length);

      if (!keyAtStart || finishKeyRef.current !== keyAtStart) return;
      const rejectedList = getRejectedWorkouts();
      const rejectedKeys = res?.rejectedKeys ?? [];
      const isRejected = rejectedList.some((r) => r.key === keyAtStart) || rejectedKeys.includes(keyAtStart);
      if (isRejected) {
        setSummary((s) => (s && finishKeyRef.current === keyAtStart ? { ...s, offline: false, rejected: true } : s));
        return;
      }

      const stillPending = remainingList.some((p) => p.key === keyAtStart);
      if (!res?.skippedOffline && !stillPending) {
        setSummary((s) => (s && s.offline && finishKeyRef.current === keyAtStart ? { ...s, offline: false } : s));
        if (manual && finishKeyRef.current === keyAtStart) setManualSyncOk(true);
      }
    } finally {
      sendingPendingRef.current = false;
      setSendingPending(false);
    }
  }, [finishKeyRef, recordWorkout, setManualSyncOk, setSummary]);

  useEffect(() => {
    if (!finishOpen || pendingCount <= 0) return;
    const onOnline = () => { void syncPendingNow(true); };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [finishOpen, pendingCount, syncPendingNow]);

  return {
    pendingCount, setPendingCount,
    rejectedCount, setRejectedCount,
    sendingPending, setSendingPending,
    sendingPendingRef, syncPendingNow,
  };
}
