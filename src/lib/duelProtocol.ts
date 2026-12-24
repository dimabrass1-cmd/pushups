export const P2P_MAX_SCORE = 250;
export const BOT_SCHEDULE_MAX_MS = 60000;

export function sanitizeBotSchedule(raw: unknown): number[] | null {
  if (!Array.isArray(raw)) return null;
  const out: number[] = [];
  for (const item of raw) {
    if (typeof item !== 'number' || !Number.isFinite(item) || item < 0 || item > BOT_SCHEDULE_MAX_MS) return null;
    out.push(item);
  }
  return out.sort((a, b) => a - b);
}

export function isPlausibleP2PScore(n: unknown, elapsedActiveSec: number): n is number {
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > P2P_MAX_SCORE) return false;
  if (typeof elapsedActiveSec !== 'number' || !Number.isFinite(elapsedActiveSec) || elapsedActiveSec < 0) return false;
  return n <= Math.floor(elapsedActiveSec * 2 + 6);
}

export function isPlausibleScoreDelta(prevScore: unknown, nextScore: unknown, deltaMs: unknown): boolean {
  if (typeof prevScore !== 'number' || typeof nextScore !== 'number' || typeof deltaMs !== 'number') return false;
  if (!Number.isFinite(prevScore) || !Number.isFinite(nextScore) || !Number.isFinite(deltaMs)) return false;
  if (!Number.isInteger(prevScore) || !Number.isInteger(nextScore)) return false;
  if (prevScore < 0 || nextScore < prevScore || deltaMs < 0) return false;
  return nextScore - prevScore <= Math.ceil((deltaMs / 1000) * 2) + 3;
}

export function isValidMatchId(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 128;
}

export function matchesDuelMid(incomingMid: unknown, boundMid: string | null | undefined, requireMid = false): boolean {
  if (isValidMatchId(incomingMid)) {
    return boundMid ? incomingMid === boundMid : true;
  }
  return !requireMid;
}

export interface BotStartAttempt {
  sessionId: string;
  ex: string;
  daily: boolean;
  savedAt: number;
}

export const BOT_START_ATTEMPT_TTL_MS = 10 * 60 * 1000;

export function selectReusableBotSession(
  saved: unknown,
  ex: string,
  daily: boolean,
  now: number,
): BotStartAttempt | null {
  if (!saved || typeof saved !== 'object' || !Number.isFinite(now)) return null;
  const s = saved as Partial<BotStartAttempt>;
  if (typeof s.sessionId !== 'string' || !s.sessionId.trim()) return null;
  if (typeof s.ex !== 'string' || s.ex !== ex) return null;
  if (typeof s.daily !== 'boolean' || s.daily !== daily) return null;
  if (typeof s.savedAt !== 'number' || !Number.isFinite(s.savedAt)) return null;
  const age = now - s.savedAt;
  if (age >= BOT_START_ATTEMPT_TTL_MS || age < -60_000) return null;
  return { sessionId: s.sessionId, ex: s.ex, daily: s.daily, savedAt: s.savedAt };
}

export function isTransientBotStartFailure(r: unknown): boolean {
  if (!r || typeof r !== 'object') return true;
  const o = r as { ok?: unknown; error?: unknown };
  if (o.ok === true) return false;
  return o.error === undefined || o.error === null || o.error === 'network' || o.error === 'timeout';
}

export function isJoinStatusAcceptable(r: unknown): boolean {
  if (!r || typeof r !== 'object' || (r as { ok?: unknown }).ok !== true) return false;
  const status = (r as { status?: unknown }).status;
  return status === undefined || status === null || status === 'active' || status === 'waiting';
}
