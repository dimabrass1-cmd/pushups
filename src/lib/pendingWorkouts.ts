export interface PendingWorkout {
  key: string;
  exercise: string;
  reps: number;
  bestSet: number;
  durationSec: number;
  context: string;
  challengeCode?: string;
  savedAt: number;
  attempts?: number;
  lastError?: string;
  lastAttemptAt?: number;
}

export interface RejectedWorkout extends PendingWorkout {
  reason: string;
  rejectedAt: number;
}

export type WorkoutSender = (
  args: {
    exercise: string;
    reps: number;
    bestSet: number;
    durationSec: number;
    context?: string;
    challengeCode?: string;
    clientId?: string;
  },
  opts?: { silent?: boolean },
) => Promise<any>;

export interface FlushWorkoutsResult {
  sent: number;
  remaining: number;
  dropped: number;
  quarantined: number;
  sentKeys: string[];
  rejectedKeys: string[];
  skippedOffline: boolean;
}

const LEGACY_STORAGE_KEY = 'pb_pending_workouts_v1';
const PB_ITEM_PREFIX = 'pb_pending_workout_item_v1:';
const REJECTED_STORAGE_KEY = 'pb_rejected_workouts_v1';
const REJECTED_MAX_ITEMS = 50;
const LOCK_STORAGE_KEY = 'pb_pending_workouts_lock_v1';
const WEB_LOCK_NAME = 'pb-pending-workouts-flush';
const LEASE_MS = 30_000;
export const PENDING_QUEUE_WARN_THRESHOLD = 20;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PERMANENT_ERRORS = new Set([
  'bad reps',
  'bad duration',
  'bad exercise',
  'bad bestSet',
  'bad clientId',
  'bad input',
]);
const GLOBAL_STOP_ERRORS = new Set(['unauthorized', 'bad_init_data', 'profile_error']);

const listeners = new Set<() => void>();
let storageHooked = false;

function getStorage(): Storage | null {
  try {
    return typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : null;
  } catch {
    return null;
  }
}

function itemStorageKey(key: string): string {
  return PB_ITEM_PREFIX + encodeURIComponent(key);
}

function fnv1a(input: string, seed: number): number {
  let h = seed >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
    h ^= h >>> 13;
  }
  return h >>> 0;
}

export function clientWorkoutIdFromKey(key: string): string {
  const raw = String(key);
  if (UUID_RE.test(raw)) return raw;
  const seed = 'pb-workout:' + raw;
  const words = [
    fnv1a(seed, 0x811c9dc5),
    fnv1a(seed, 0x9e3779b1),
    fnv1a('a:' + seed, 0x85ebca77),
    fnv1a(seed + ':b', 0xc2b2ae3d),
  ];
  const bytes: number[] = [];
  for (const w of words) {
    bytes.push((w >>> 24) & 0xff, (w >>> 16) & 0xff, (w >>> 8) & 0xff, w & 0xff);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function notify(): void {
  listeners.forEach((cb) => {
    try { cb(); } catch { /* ignore */ }
  });
}

function isValidItem(v: unknown): v is Record<string, unknown> {
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  return (
    typeof o.key === 'string' && o.key.length > 0 &&
    typeof o.exercise === 'string' && o.exercise.length > 0 &&
    typeof o.reps === 'number' && Number.isFinite(o.reps) && o.reps >= 1
  );
}

function normalizeItem(v: unknown, fallbackSavedAt?: number): PendingWorkout | null {
  if (!isValidItem(v)) return null;
  const exercise = v.exercise as string;
  const reps = Math.min(250, Math.max(1, Math.round(v.reps as number)));
  const minDuration = Math.max(1, Math.ceil(reps * (exercise === 'squat' ? 0.6 : 0.5)));
  const rawBest = typeof v.bestSet === 'number' && Number.isFinite(v.bestSet)
    ? Math.round(v.bestSet)
    : reps;
  const bestSet = Math.min(reps, Math.max(1, rawBest));
  const rawDuration = typeof v.durationSec === 'number' && Number.isFinite(v.durationSec)
    ? Math.round(v.durationSec)
    : minDuration;
  const durationSec = Math.min(3600, Math.max(minDuration, rawDuration));
  const rawSavedAt = typeof v.savedAt === 'number' && Number.isFinite(v.savedAt)
    ? v.savedAt
    : (fallbackSavedAt ?? Date.now());
  const out: PendingWorkout = {
    key: v.key as string,
    exercise,
    reps,
    bestSet,
    durationSec,
    context: typeof v.context === 'string' && v.context ? v.context : 'free',
    savedAt: rawSavedAt,
  };
  if (typeof v.challengeCode === 'string' && v.challengeCode) out.challengeCode = v.challengeCode;
  if (typeof v.attempts === 'number' && Number.isFinite(v.attempts) && v.attempts >= 0) {
    out.attempts = Math.floor(v.attempts);
  }
  if (typeof v.lastError === 'string' && v.lastError) out.lastError = v.lastError;
  if (typeof v.lastAttemptAt === 'number' && Number.isFinite(v.lastAttemptAt)) {
    out.lastAttemptAt = v.lastAttemptAt;
  }
  return out;
}

function migrateLegacy(storage: Storage): void {
  try {
    const raw = storage.getItem(LEGACY_STORAGE_KEY);
    if (raw === null) return;
    let ok = true;
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        for (const entry of parsed) {
          const item = normalizeItem(entry);
          if (!item) continue;
          const sk = itemStorageKey(item.key);
          try {
            if (storage.getItem(sk) === null) storage.setItem(sk, JSON.stringify(item));
          } catch {
            ok = false;
          }
        }
      }
    } catch { /* malformed legacy JSON still removed below */ }
    if (ok) storage.removeItem(LEGACY_STORAGE_KEY);
  } catch { /* storage unavailable */ }
}

export function getPendingWorkouts(): PendingWorkout[] {
  const storage = getStorage();
  if (!storage) return [];
  try {
    migrateLegacy(storage);
    const keys: string[] = [];
    const n = storage.length;
    for (let i = 0; i < n; i += 1) {
      const k = storage.key(i);
      if (k !== null && k.startsWith(PB_ITEM_PREFIX)) keys.push(k);
    }
    const out: PendingWorkout[] = [];
    for (const k of keys) {
      try {
        const raw = storage.getItem(k);
        if (raw === null) continue;
        const item = normalizeItem(JSON.parse(raw));
        if (item) out.push(item);
        else storage.removeItem(k);
      } catch {
        try { storage.removeItem(k); } catch { /* ignore */ }
      }
    }
    return out.sort((a, b) => a.savedAt - b.savedAt || a.key.localeCompare(b.key));
  } catch {
    return [];
  }
}

export function enqueuePendingWorkout(item: Omit<PendingWorkout, 'savedAt'>): boolean {
  try {
    if (!item || typeof item.key !== 'string' || item.key.length === 0) return false;
    const storage = getStorage();
    if (!storage) return false;
    migrateLegacy(storage);
    const now = Date.now();
    const sk = itemStorageKey(item.key);
    const existing = storage.getItem(sk);
    let savedAt = now;
    if (existing !== null) {
      try {
        const prev = normalizeItem(JSON.parse(existing));
        if (prev) savedAt = prev.savedAt;
      } catch { /* replace malformed existing entry */ }
    }
    const nextItem = normalizeItem({ ...item, savedAt }, now);
    if (!nextItem) return false;
    storage.setItem(sk, JSON.stringify(nextItem));
    if (storage.getItem(sk) === null) return false;
    notify();
    return true;
  } catch {
    return false;
  }
}

export function removePendingWorkout(key: string): void {
  try {
    const storage = getStorage();
    if (!storage) return;
    migrateLegacy(storage);
    storage.removeItem(itemStorageKey(String(key)));
    notify();
  } catch { /* ignore */ }
}

function readRejectedList(storage: Storage): RejectedWorkout[] {
  try {
    const raw = storage.getItem(REJECTED_STORAGE_KEY);
    if (raw === null) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: RejectedWorkout[] = [];
    for (const entry of parsed) {
      if (!entry || typeof entry !== 'object') continue;
      const e = entry as Record<string, unknown>;
      const base = normalizeItem(e);
      if (!base) continue;
      out.push({
        ...base,
        reason: typeof e.reason === 'string' && e.reason ? e.reason : 'rejected',
        rejectedAt: typeof e.rejectedAt === 'number' && Number.isFinite(e.rejectedAt) ? e.rejectedAt : 0,
      });
    }
    return out.sort((a, b) => a.rejectedAt - b.rejectedAt || a.savedAt - b.savedAt || a.key.localeCompare(b.key));
  } catch {
    return [];
  }
}

/** Returns a copy sorted by `rejectedAt` ascending (oldest rejection first). Never throws. */
export function getRejectedWorkouts(): RejectedWorkout[] {
  const storage = getStorage();
  if (!storage) return [];
  try {
    return readRejectedList(storage).map((r) => ({ ...r }));
  } catch {
    return [];
  }
}

export function recordRejectedWorkout(item: PendingWorkout, reason: string): void {
  try {
    const storage = getStorage();
    if (!storage || !item || typeof item.key !== 'string') return;
    const normalized = normalizeItem(item, item.savedAt);
    storage.removeItem(itemStorageKey(String(item.key)));
    if (normalized) {
      const list = readRejectedList(storage);
      list.push({
        ...normalized,
        reason: String(reason || 'rejected'),
        rejectedAt: Date.now(),
      });
      const newest = list
        .sort((a, b) => a.rejectedAt - b.rejectedAt)
        .slice(-REJECTED_MAX_ITEMS);
      storage.setItem(REJECTED_STORAGE_KEY, JSON.stringify(newest));
    }
  } catch { /* ignore */ } finally {
    notify();
  }
}

export function clearRejectedWorkouts(): void {
  try {
    const storage = getStorage();
    if (!storage) return;
    storage.removeItem(REJECTED_STORAGE_KEY);
  } catch { /* ignore */ } finally {
    notify();
  }
}

export function subscribePendingWorkouts(cb: () => void): () => void {
  listeners.add(cb);
  if (!storageHooked && typeof window !== 'undefined') {
    storageHooked = true;
    window.addEventListener('storage', (e) => {
      if (e.key === null || e.key === LEGACY_STORAGE_KEY || e.key === REJECTED_STORAGE_KEY || e.key?.startsWith(PB_ITEM_PREFIX)) notify();
    });
  }
  return () => { listeners.delete(cb); };
}

export function isPermanentWorkoutRejection(res: unknown): boolean {
  if (!res || typeof res !== 'object') return false;
  const r = res as Record<string, unknown>;
  if (r.ok !== false) return false;
  if (r.status === 400) return true;
  if (typeof r.error === 'string' && PERMANENT_ERRORS.has(r.error)) return true;
  return r.permanent === true;
}

interface LockLease {
  token: string;
  expiresAt: number;
}

function readLease(storage: Storage): LockLease | null {
  try {
    const raw = storage.getItem(LOCK_STORAGE_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw);
    if (!p || typeof p.token !== 'string' || typeof p.expiresAt !== 'number') return null;
    return p;
  } catch {
    return null;
  }
}

function acquireLease(storage: Storage | null, token: string): boolean {
  if (!storage) return true;
  try {
    const cur = readLease(storage);
    if (cur && cur.expiresAt > Date.now()) return false;
    storage.setItem(LOCK_STORAGE_KEY, JSON.stringify({ token, expiresAt: Date.now() + LEASE_MS }));
    return readLease(storage)?.token === token;
  } catch {
    return true;
  }
}

function renewLease(storage: Storage | null, token: string): boolean {
  if (!storage) return true;
  try {
    const cur = readLease(storage);
    if (!cur || cur.token !== token || cur.expiresAt <= Date.now()) return false;
    storage.setItem(LOCK_STORAGE_KEY, JSON.stringify({ token, expiresAt: Date.now() + LEASE_MS }));
    return true;
  } catch {
    return true;
  }
}

function releaseLease(storage: Storage | null, token: string): void {
  if (!storage) return;
  try {
    if (readLease(storage)?.token === token) storage.removeItem(LOCK_STORAGE_KEY);
  } catch { /* ignore */ }
}

let inFlight: Promise<FlushWorkoutsResult> | null = null;

export function flushPendingWorkouts(
  sender: WorkoutSender,
  opts?: { silent?: boolean },
): Promise<FlushWorkoutsResult> {
  if (inFlight) return inFlight;

  const emptyResult = (skippedOffline = false): FlushWorkoutsResult => ({
    sent: 0,
    remaining: getPendingWorkouts().length,
    dropped: 0,
    quarantined: 0,
    sentKeys: [],
    rejectedKeys: [],
    skippedOffline,
  });

  const runItems = async (beforeItem?: () => boolean): Promise<FlushWorkoutsResult> => {
    let sent = 0;
    let quarantined = 0;
    let consecutiveNetworkErrors = 0;
    const sentKeys: string[] = [];
    const rejectedKeys: string[] = [];
    const isOffline = () => typeof navigator !== 'undefined' && navigator.onLine === false;
    try {
      if (isOffline()) return emptyResult(true);
      const queue = getPendingWorkouts()
        .slice()
        .sort((a, b) => a.savedAt - b.savedAt || a.key.localeCompare(b.key));
      for (const queued of queue) {
        if (beforeItem && !beforeItem()) break;
        if (isOffline()) break;
        const item = getPendingWorkouts().find((p) => p.key === queued.key);
        if (!item) continue;

        let res: any = null;
        let threw = false;
        try {
          res = await sender({
            exercise: item.exercise,
            reps: item.reps,
            bestSet: item.bestSet,
            durationSec: item.durationSec,
            context: item.context,
            challengeCode: item.challengeCode,
            clientId: clientWorkoutIdFromKey(item.key),
          }, { silent: opts?.silent !== false });
        } catch {
          threw = true;
        }

        const errCode = res && typeof res.error === 'string' ? res.error : '';
        const isTransportFailure = threw || res == null || errCode === 'network';
        if (isTransportFailure) {
          consecutiveNetworkErrors += 1;
        } else if (res && typeof res.ok === 'boolean') {
          consecutiveNetworkErrors = 0;
        }

        if (!threw && res && res.ok) {
          removePendingWorkout(item.key);
          sent += 1;
          sentKeys.push(item.key);
          consecutiveNetworkErrors = 0;
          continue;
        }
        if (!threw && isPermanentWorkoutRejection(res)) {
          recordRejectedWorkout(item, errCode || 'rejected');
          quarantined += 1;
          rejectedKeys.push(item.key);
          consecutiveNetworkErrors = 0;
          continue;
        }
        if (!threw && res && typeof res === 'object' && (GLOBAL_STOP_ERRORS.has(errCode) || res.status === 401)) {
          break;
        }
        if (!threw && res && typeof res === 'object' && (errCode === 'rate_limited' || res.status === 429)) {
          break;
        }

        const lastError = errCode || 'network';
        try {
          const storage = getStorage();
          if (storage) {
            const updated: PendingWorkout = {
              ...item,
              attempts: (item.attempts || 0) + 1,
              lastError,
              lastAttemptAt: Date.now(),
            };
            storage.setItem(itemStorageKey(item.key), JSON.stringify(updated));
          }
        } catch { /* ignore metadata write failures */ }

        if (isTransportFailure && consecutiveNetworkErrors >= 3) break;
      }
    } catch { /* never reject */ }
    return {
      sent,
      remaining: getPendingWorkouts().length,
      dropped: quarantined,
      quarantined,
      sentKeys,
      rejectedKeys,
      skippedOffline: false,
    };
  };

  const run = async (): Promise<FlushWorkoutsResult> => {
    try {
      const locks = typeof navigator !== 'undefined' ? (navigator as any).locks : null;
      if (locks && typeof locks.request === 'function') {
        try {
          return await locks.request(WEB_LOCK_NAME, { mode: 'exclusive' }, () => runItems());
        } catch { /* fall back to storage lease */ }
      }
      const storage = getStorage();
      const token = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
      if (!acquireLease(storage, token)) {
        return emptyResult();
      }
      try {
        return await runItems(() => renewLease(storage, token));
      } finally {
        releaseLease(storage, token);
      }
    } catch {
      return emptyResult();
    }
  };

  const p = run();
  inFlight = p;
  void p.finally(() => {
    if (inFlight === p) inFlight = null;
  }).catch(() => {});
  return p;
}
