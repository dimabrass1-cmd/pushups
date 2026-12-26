export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const EXERCISES = ['push', 'squat', 'situp'];
export const CONTEXTS = ['free', 'daily', 'duel', 'ranked', 'challenge'];
export const EVENT_NAME_RE = /^[a-z][a-z0-9_]{1,39}$/;

export function isValidUuid(value) {
  return typeof value === 'string' && UUID_RE.test(value);
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function parseWorkoutRequest(body) {
  if (!isPlainObject(body)) return { ok: false, error: 'bad input' };
  const reps = body.reps;
  if (typeof reps !== 'number' || !Number.isFinite(reps) || !Number.isInteger(reps) || reps < 1 || reps > 250) {
    return { ok: false, error: 'bad reps' };
  }
  if (typeof body.exercise !== 'string' || !EXERCISES.includes(body.exercise)) {
    return { ok: false, error: 'bad exercise' };
  }
  const durationSec = body.durationSec;
  const minTempo = body.exercise === 'squat' ? 0.6 : 0.5;
  if (typeof durationSec !== 'number' || !Number.isFinite(durationSec) ||
      durationSec < Math.max(1, reps * minTempo) || durationSec > 3600) {
    return { ok: false, error: 'bad duration' };
  }
  const bestSet = body.bestSet;
  if (typeof bestSet !== 'number' || !Number.isFinite(bestSet) || !Number.isInteger(bestSet) || bestSet < 1 || bestSet > reps) {
    return { ok: false, error: 'bad bestSet' };
  }
  let clientId = null;
  if (body.clientId !== undefined && body.clientId !== null) {
    if (!isValidUuid(body.clientId)) return { ok: false, error: 'bad clientId' };
    clientId = body.clientId;
  }
  const context = typeof body.context === 'string' && CONTEXTS.includes(body.context) ? body.context : 'free';
  const challengeCode = typeof body.challengeCode === 'string' && body.challengeCode
    ? body.challengeCode.slice(0, 30)
    : null;

  return {
    ok: true,
    value: { reps, exercise: body.exercise, durationSec, bestSet, context, challengeCode, clientId },
  };
}

export function validateDuelScores(myScore, oppScore) {
  if (typeof myScore !== 'number' || !Number.isFinite(myScore) || !Number.isInteger(myScore) || myScore < 0 || myScore > 250 ||
      typeof oppScore !== 'number' || !Number.isFinite(oppScore) || !Number.isInteger(oppScore) || oppScore < 0 || oppScore > 250) {
    return { ok: false, error: 'bad result' };
  }
  return { ok: true, myScore, oppScore };
}

export function parseBotFinishRequest(body) {
  if (!isPlainObject(body)) return { ok: false, error: 'bad input' };
  if (typeof body.myScore !== 'number' || !Number.isFinite(body.myScore) ||
      !Number.isInteger(body.myScore) || body.myScore < 0 || body.myScore > 250) {
    return { ok: false, error: 'bad result' };
  }
  if (typeof body.durationSec !== 'number' || !Number.isFinite(body.durationSec) ||
      body.durationSec < 0 || body.durationSec > 3600) {
    return { ok: false, error: 'bad duration' };
  }
  return { ok: true, value: { myScore: body.myScore, durationSec: body.durationSec, surrender: body.surrender === true } };
}

export function isValidEventName(name) {
  return typeof name === 'string' && EVENT_NAME_RE.test(name);
}

export function sanitizeEventProps(props) {
  if (!isPlainObject(props)) return {};
  const out = {};
  for (const [key, value] of Object.entries(props)) {
    if (Object.keys(out).length >= 10) break;
    if (!/^[a-zA-Z0-9_]{1,40}$/.test(key)) continue;
    if (typeof value === 'string') {
      out[key] = value.slice(0, 120);
    } else if (typeof value === 'number') {
      if (Number.isFinite(value)) out[key] = value;
    } else if (typeof value === 'boolean') {
      out[key] = value;
    }
  }
  while (Object.keys(out).length > 0 && JSON.stringify(out).length > 1500) {
    const lastKey = Object.keys(out).pop();
    delete out[lastKey];
  }
  return out;
}

export const RELAY_MESSAGE_TYPES = ['hi', 'ready', 'start', 'bound', 'join_failed', 'n', 'final', 'surrender', 'emo'];
export const RELAY_EMOJIS = ['🔥', '💪', '😂', '😈', '👏'];
const AVATAR_PRESET_KEYS = new Set(['spark', 'flame', 'bolt', 'crown', 'shield', 'star', 'gem', 'wave', 'leaf', 'rocket', 'sun', 'moon']);

const RELAY_ROOM_RE = /^[a-z0-9]{3,24}$/;
const RELAY_ROOM_INFO_RE = /^[a-z0-9_-]{1,64}$/;
const RELAY_RID_RE = /^[a-zA-Z0-9_-]{4,16}:\d{1,10}$/;

export function isValidRelayRoom(room) {
  return typeof room === 'string' && RELAY_ROOM_RE.test(room);
}

export function sanitizeRelayMessage(raw) {
  if (!isPlainObject(raw)) return null;
  if (typeof raw.t !== 'string' || !RELAY_MESSAGE_TYPES.includes(raw.t)) return null;
  if (typeof raw._rid !== 'string' || !RELAY_RID_RE.test(raw._rid)) return null;

  const clean = { t: raw.t, _rid: raw._rid };
  const type = raw.t;

  if (type === 'start' || type === 'bound' || type === 'join_failed') {
    if (typeof raw.mid !== 'string' || raw.mid.length < 1 || raw.mid.length > 64) return null;
    clean.mid = raw.mid;
  } else if (typeof raw.mid === 'string' && raw.mid.length <= 64) {
    clean.mid = raw.mid;
  }

  if (type === 'n' || type === 'final') {
    if (typeof raw.n !== 'number' || !Number.isInteger(raw.n) || raw.n < 0 || raw.n > 250) return null;
    clean.n = raw.n;
  } else if (type === 'surrender' && raw.n !== undefined) {
    if (typeof raw.n !== 'number' || !Number.isInteger(raw.n) || raw.n < 0 || raw.n > 250) return null;
    clean.n = raw.n;
  }

  if (type === 'start' && typeof raw.ex === 'string' && EXERCISES.includes(raw.ex)) {
    clean.ex = raw.ex;
  }

  if (type === 'hi') {
    clean.name = typeof raw.name === 'string' ? raw.name.slice(0, 32) : '';
    if (typeof raw.r === 'number' && Number.isFinite(raw.r)) {
      clean.r = Math.min(4000, Math.max(0, Math.round(raw.r)));
    }
    clean.pid = typeof raw.pid === 'string' ? raw.pid.slice(0, 64) : null;
    if (typeof raw.room === 'string' && RELAY_ROOM_INFO_RE.test(raw.room)) clean.room = raw.room;
    clean.av = typeof raw.av === 'string' && raw.av.startsWith('https://') && raw.av.length <= 300 ? raw.av : null;
    clean.avk = AVATAR_PRESET_KEYS.has(raw.avk) ? raw.avk : null;
  }

  if (type === 'emo') {
    if (typeof raw.e !== 'string' || !RELAY_EMOJIS.includes(raw.e)) return null;
    clean.e = raw.e;
  }

  return clean;
}

export function sanitizeRelayOutbox(raw, maxItems = 20) {
  if (!Array.isArray(raw) || raw.length > maxItems) return null;
  const out = [];
  for (const item of raw) {
    const clean = sanitizeRelayMessage(item);
    if (clean !== null) out.push(clean);
  }
  return out;
}

export function createEventRateLimiter({ limit = 30, windowMs = 60000 } = {}) {
  const hits = new Map();
  return function allow(uid, now = Date.now()) {
    const recent = (hits.get(uid) || []).filter((t) => now - t < windowMs);
    if (recent.length >= limit) {
      hits.set(uid, recent);
      return false;
    }
    recent.push(now);
    hits.set(uid, recent);
    if (hits.size > 10000) {
      for (const [k, list] of hits) {
        if (!list.length || now - list[list.length - 1] >= windowMs) hits.delete(k);
      }
    }
    return true;
  };
}
