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
    sendingPendingRef.current = true;
    setSendingPending(true);
    try {
      await flushPendingWorkouts(recordWorkout as any, { silent: true });
      setRejectedCount(getRejectedWorkouts().length);
      const remainingList = getPendingWorkouts();
      setPendingCount(remainingList.length);
      const stillPendingCurrent = remainingList.some((p) => p.key === finishKeyRef.current);
      if (!stillPendingCurrent) {
        setSummary((s) => (s && s.offline ? { ...s, offline: false } : s));
        if (manual) setManualSyncOk(true);
      }
    } finally {
      sendingPendingRef.current = false;
      setSendingPending(false);
    }
  }, [recordWorkout]);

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
