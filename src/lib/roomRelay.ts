export const RELAY_CONTROL_TYPES = ['hi', 'ready', 'start', 'bound', 'join_failed', 'final', 'surrender'] as const;

const RID_RE = /^[a-zA-Z0-9_-]{4,16}:\d{1,10}$/;
const MAX_SEEN = 300;
const MAX_OUTBOX = 30;
const TAG_ALPHABET = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

export const RELAY_BACKGROUND_RESET_MS = 60_000;

export function isRelayControlType(t: unknown): boolean {
  return typeof t === 'string' && (RELAY_CONTROL_TYPES as readonly string[]).includes(t);
}

export function shouldResetRelayAfterBackground(hiddenAtMs: number | null, nowMs: number): boolean {
  return (
    typeof hiddenAtMs === 'number' &&
    Number.isFinite(hiddenAtMs) &&
    typeof nowMs === 'number' &&
    Number.isFinite(nowMs) &&
    nowMs - hiddenAtMs > RELAY_BACKGROUND_RESET_MS
  );
}

export function isRelayRejoinSync(r: unknown): boolean {
  return Boolean(r && typeof r === 'object' && (r as { rejoined?: unknown }).rejoined === true);
}

export function nextRoomFullRetryDelayMs(currentDelayMs: number): number {
  const cur = Number.isFinite(currentDelayMs) && currentDelayMs > 0 ? currentDelayMs : 0;
  return cur ? Math.min(15000, cur * 2) : 5000;
}

export function makeRelaySenderTag(): string {
  const len = 8 + Math.floor(Math.random() * 5);
  let tag = '';
  for (let i = 0; i < len; i++) {
    tag += TAG_ALPHABET[Math.floor(Math.random() * TAG_ALPHABET.length)];
  }
  return tag;
}

export class RoomRelayTransport {
  private senderTag: string;
  private seq = 0;
  private seen = new Set<string>();
  private seenOrder: string[] = [];
  private outbox: Array<Record<string, unknown>> = [];

  constructor(tag?: string) {
    this.senderTag = tag && /^[a-zA-Z0-9_-]{4,16}$/.test(tag) ? tag : makeRelaySenderTag();
  }

  tagWithRid(withMidPayload: Record<string, unknown>): Record<string, unknown> {
    return { ...withMidPayload, _rid: `${this.senderTag}:${++this.seq}` };
  }

  private trimOutbox(max: number): void {
    while (this.outbox.length > max) {
      const dropIdx = this.outbox.findIndex((m) => m.t === 'n' && !isRelayControlType(m.t));
      if (dropIdx >= 0) this.outbox.splice(dropIdx, 1);
      else this.outbox.shift();
    }
  }

  enqueueRelay(outMsg: Record<string, unknown>): void {
    this.outbox.push(outMsg);
    this.trimOutbox(MAX_OUTBOX);
  }

  drainOutbox(max = 20): Array<Record<string, unknown>> {
    const count = Math.max(0, Math.floor(max));
    if (count === 0) return [];
    return this.outbox.splice(0, count);
  }

  dropTicks(): void {
    this.outbox = this.outbox.filter((m) => m && m.t !== 'n');
  }

  reset(): void {
    this.outbox = [];
    this.seen.clear();
    this.seenOrder = [];
  }

  pendingCount(): number {
    return this.outbox.length;
  }

  requeueFailed(items: Record<string, unknown>[], maxOutbox = MAX_OUTBOX): void {
    const cap = Math.max(0, Math.floor(maxOutbox));
    if (!Array.isArray(items) || items.length === 0 || cap === 0) {
      if (cap === 0) this.outbox = [];
      return;
    }
    const combined = [...items, ...this.outbox];
    const seenRids = new Set<string>();
    const deduped: Array<Record<string, unknown>> = [];
    for (const m of combined) {
      const rid = m && typeof m._rid === 'string' ? m._rid : null;
      if (rid) {
        if (seenRids.has(rid)) continue;
        seenRids.add(rid);
      }
      deduped.push(m);
    }
    this.outbox = deduped;
    this.trimOutbox(cap);
  }

  acceptIncoming(raw: unknown): Record<string, unknown> | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const rid = (raw as Record<string, unknown>)._rid;
    if (typeof rid !== 'string' || !RID_RE.test(rid)) return null;
    if (this.seen.has(rid)) return null;

    this.seen.add(rid);
    this.seenOrder.push(rid);
    while (this.seenOrder.length > MAX_SEEN) {
      const oldest = this.seenOrder.shift();
      if (oldest !== undefined) this.seen.delete(oldest);
    }

    const clean = { ...(raw as Record<string, unknown>) };
    delete clean._rid;
    return clean;
  }
}
