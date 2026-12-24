export interface LeaverSurrenderArgs {
  matchId: string | null;
  myScore: number;
  oppScore: number;
  durationSec: number;
  initData: string;
}

export interface LeaverSurrenderPayload {
  action: 'report_duel';
  matchId: string;
  myScore: number;
  oppScore: number;
  durationSec: number;
  surrender: true;
  submit: true;
  settleTimeout: false;
  initData: string;
}

function clampScore(value: unknown): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : 0;
  return Math.max(0, Math.min(250, Math.round(n)));
}

function clampDuration(value: unknown): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : 0;
  return Math.max(0, Math.min(3600, n));
}

export function buildLeaverSurrenderPayload(args: LeaverSurrenderArgs): LeaverSurrenderPayload | null {
  if (!args || typeof args.matchId !== 'string' || !args.matchId || typeof args.initData !== 'string' || !args.initData) {
    return null;
  }
  return {
    action: 'report_duel',
    matchId: args.matchId,
    myScore: clampScore(args.myScore),
    oppScore: clampScore(args.oppScore),
    durationSec: clampDuration(args.durationSec),
    surrender: true,
    submit: true,
    settleTimeout: false,
    initData: args.initData,
  };
}

export function shouldSendLeaverSurrender(args: {
  mode: string;
  roundPhase: string;
  alreadyFinalized: boolean;
  duelMatchId: string | null;
  matchBoundOrStarted: boolean;
}): boolean {
  return (
    args.mode === 'ranked' &&
    (args.roundPhase === 'active' || args.roundPhase === 'countdown') &&
    !args.alreadyFinalized &&
    typeof args.duelMatchId === 'string' &&
    args.duelMatchId.length > 0
  );
}

export function shouldRefundOnPollError(phaseStarted: boolean): boolean {
  return !phaseStarted;
}

export function shouldRetryReportOnError(_err: string | undefined): boolean {
  return true;
}

export function isAllowedRelayControlMessage(type: string, mid: unknown, boundMid: string | null): boolean {
  const hasBoundMid = typeof boundMid === 'string' && boundMid.length > 0;
  if (type === 'surrender' || type === 'final') {
    return hasBoundMid && mid === boundMid;
  }
  if (type === 'start') {
    return typeof mid === 'string' && mid.trim().length > 0 && mid.length <= 128;
  }
  if (type === 'n') {
    if (!hasBoundMid) return true;
    return mid === boundMid;
  }
  return true;
}

export function shouldRetrySettleTimeout(r: unknown): boolean {
  if (!r || typeof r !== 'object') return true;
  const o = r as {
    applied?: unknown; cancelled?: unknown; disputed?: unknown; waiting?: unknown; status?: unknown;
    error?: unknown; httpStatus?: unknown;
  };
  if (o.applied === true || o.cancelled === true || o.disputed === true) return false;
  if (o.waiting === true || o.status === 'waiting') return true;
  if (isTransientMatchJoinError(r)) return true;
  if (o.error === 'server_error' || o.error === 'rate_limited') return true;
  return typeof o.httpStatus === 'number' && (o.httpStatus === 429 || o.httpStatus >= 500);
}

export function createTrackEndedHandler(deps: {
  isActive: () => boolean;
  onStop: () => void;
  onError: () => void;
}): () => void {
  let fired = false;
  return () => {
    if (fired || !deps.isActive()) return;
    fired = true;
    deps.onStop();
    deps.onError();
  };
}

export function isTransientMatchJoinError(r: unknown): boolean {
  if (!r || typeof r !== 'object') return false;
  const o = r as { ok?: unknown; error?: unknown; httpStatus?: unknown; status?: unknown };
  if (o.ok === true) return false;
  const err = typeof o.error === 'string' ? o.error : '';
  if (err === 'network' || err === 'timeout' || err === 'bad_json') return true;
  const hs = typeof o.httpStatus === 'number' ? o.httpStatus : (typeof o.status === 'number' ? o.status : 0);
  return hs >= 500;
}
