import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PoseLandmarker } from '@mediapipe/tasks-vision';
import { Peer } from 'peerjs';
import type { DataConnection } from 'peerjs';
import { RepEngine } from '../pose/engine.mjs';
import { HINT_TEXTS, eloTier } from '../game/config.mjs';
import { Mascot } from '../game/mascot';
import { useStore } from '../lib/store';
import { haptic, shareUrl, copyText, tgUserName, getInitData, onTelegramEvent, setTelegramClosingConfirmation, setVerticalSwipesDisabled } from '../lib/telegram';
import { SUPABASE_URL } from '../lib/env';
import {
  buildLeaverSurrenderPayload, createTrackEndedHandler, isAllowedRelayControlMessage,
  isTransientMatchJoinError, shouldRefundOnPollError, shouldRetryReportOnError, shouldRetrySettleTimeout, shouldSendLeaverSurrender,
} from '../lib/matchExit';
import type { ChallengeInfo, Quest, WorkoutResult } from '../lib/types';
import { getSharedLandmarker, preloadPoseModel } from '../lib/posePreload';
import { clearRejectedWorkouts, getPendingWorkouts, getRejectedWorkouts } from '../lib/pendingWorkouts';
import { isPlausibleScoreDelta, isJoinStatusAcceptable, isPlausibleP2PScore, isTransientBotStartFailure, isValidMatchId, matchesDuelMid, sanitizeBotSchedule, selectReusableBotSession } from '../lib/duelProtocol';
import { computeWorkoutDurationSec, saveWorkoutWithFallback } from '../lib/workoutSync';
import { apiCall } from '../lib/api';
import { PEER_OPTIONS, ROOM_PEER_CONNECT_TIMEOUT_MS, ROOM_PEER_RETRY_DELAY_MS } from '../lib/peerConfig';
import {
  RoomRelayTransport, isRelayControlType, isRelayRejoinSync,
  nextRoomFullRetryDelayMs, shouldResetRelayAfterBackground,
} from '../lib/roomRelay';
import { buildRoomInviteLink } from '../lib/roomInvite';
import type { BotStartAttempt } from '../lib/duelProtocol';
import { CameraGuide } from './CameraGuide';
import { useI18n } from '../lib/i18n';
import { useAudioFeedback } from '../hooks/useAudioFeedback';
import { useWorkoutQueueSync } from '../hooks/useWorkoutQueueSync';
import { useBodyScrollLock } from '../hooks/useBodyScrollLock';
import { DuelShopModal } from '../components/DuelShopModal';
import {
  EXERCISES, EMOS, INITIAL_HUD, MILESTONES, RANKED_BOT_FALLBACK_SEC,
  duelLikeForCanvas, exerciseEngineMismatch, genUuid, getMyElo, isExercise, isMode,
  normalizeRoom, randomRoomCode, readStoredBotStartAttempt, sanitizeRoomKey, writeStoredBotStartAttempt,
} from '../game/trainUtils';
import type {
  CamStatus, DuelResultState, ExerciseKey, FlyingEmoji, HudState, Mode, RoundPhase, SetSummary,
} from '../game/trainUtils';
import { drawPose } from '../pose/drawPose';
import type { DetectResult } from '../pose/drawPose';
import { camErrorText, isModelLoadError, openCameraStream, stopMediaStream } from '../pose/cameraController';
import { WorkoutResultModal } from '../components/train/WorkoutResultModal';
import { DuelResultModal } from '../components/train/DuelResultModal';
import { allowedAvatarImgSrc, resolveAvatarPhotoUrl, resolveAvatarSrc } from '../lib/avatarUrl';
import { BOT_PERSONAS, isBotPersonaId } from '../lib/botPersonas';

export function TrainPage({ search, go }: { search: Record<string, string>; go: (to: string) => void }) {
  const { t: tr, isRtl } = useI18n();
  const trRef = useRef(tr);
  trRef.current = tr;
  const {
    profile, quests, challenges, getChallenge, recordWorkout, reportDuel, createChallenge, claimQuest, calibrate, mascotSay, track, pushToast,
    duelTickets, startDuelSession, startDailyBotSession, createDuelMatch, joinDuelMatch, reportBotDuel, refundDuelTicket, getDuelTickets,
  } = useStore();
  const challengesLiveRef = useRef(challenges);
  challengesLiveRef.current = challenges;

  const isDailyDuel = search.daily === '1';
  const dailyDuelRef = useRef(isDailyDuel);
  dailyDuelRef.current = isDailyDuel;
  const roomFromUrl = useMemo(() => normalizeRoom(search.room), [search.room]);
  const [mode, setMode] = useState<Mode>(() => {
    if (isMode(search.mode)) return search.mode;
    if (search.room) return 'duel';
    if (search.ch) return 'challenge';
    if (search.mm === '1') return 'ranked';
    return 'daily';
  });
  const [ex, setEx] = useState<ExerciseKey>(() => (isExercise(search.ex) ? search.ex : 'push'));
  const exNameOf = (key: string, full = false): string => {
    if (key === 'push') return tr('common.exPush');
    if (key === 'squat') return tr('common.exSquat');
    return full ? tr('common.exCrunch') : tr('common.exSitup');
  };
  const exPickedManuallyRef = useRef(isExercise(search.ex));
  const [roomCode, setRoomCode] = useState(() => roomFromUrl || randomRoomCode());
  const [isHost, setIsHost] = useState(() => search.host === '1' || search.host === 'true' || !roomFromUrl);
  const [peerNonce, setPeerNonce] = useState(0);

  const chCode = String(search.ch || '').trim();
  const [challenge, setChallenge] = useState<ChallengeInfo | null>(null);
  const [challengeLoading, setChallengeLoading] = useState(false);
  const [challengeFailed, setChallengeFailed] = useState(false);

  const [cameraOn, setCameraOn] = useState(false);
  const cameraOnRef = useRef(false);
  const [camStatus, setCamStatus] = useState<CamStatus>('off');
  const [camError, setCamError] = useState<string | null>(null);
  const {
    soundOn, toggleSound, unlockAudio, playTone,
    playRepChime, playCountdownTick, playStartCue, playFinishCue,
  } = useAudioFeedback();

  const [hud, setHud] = useState<HudState>(INITIAL_HUD);
  const [goalDone, setGoalDone] = useState(false);
  const goalTarget = useMemo(() => {
    const n = Number(search.goal);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  }, [search.goal]);

  const [finishOpen, setFinishOpen] = useState(false);
  const finishOpenRef = useRef(false);
  const [summary, setSummary] = useState<SetSummary | null>(null);
  const [workoutResult, setWorkoutResult] = useState<WorkoutResult | null>(null);
  const [finishing, setFinishing] = useState(false);
  const [rewardClaimed, setRewardClaimed] = useState(false);
  const [claimingReward, setClaimingReward] = useState(false);
  const [createdChallenge, setCreatedChallenge] = useState<ChallengeInfo | null>(null);
  const [creatingChallenge, setCreatingChallenge] = useState(false);
  const [copied, setCopied] = useState(false);
  const [calSaving, setCalSaving] = useState(false);
  const [calDone, setCalDone] = useState(false);
  const [exMenuOpen, setExMenuOpen] = useState(false);
  const [viewHelpOpen, setViewHelpOpen] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const exMenuRef = useRef<HTMLDivElement | null>(null);
  const [manualSyncOk, setManualSyncOk] = useState(false);
  const finishKeyRef = useRef('');
  const {
    pendingCount, setPendingCount, rejectedCount, setRejectedCount,
    sendingPending, syncPendingNow,
  } = useWorkoutQueueSync({ finishOpen, finishKeyRef, setSummary, setManualSyncOk, recordWorkout });
  const userStoppedCamRef = useRef(false);
  const autoCamTriedRef = useRef(false);

  const [connState, setConnState] = useState<'idle' | 'creating' | 'waiting' | 'connecting' | 'connected' | 'closed' | 'error'>('idle');
  const [statusText, setStatusText] = useState(() => tr('train.modeFree'));
  const [oppConnected, setOppConnected] = useState(false);
  const [oppName, setOppName] = useState('');
  const [oppAvatar, setOppAvatar] = useState<string | null>(null);
  const [oppElo, setOppElo] = useState<number | null>(null);
  const [oppReps, setOppReps] = useState(0);
  const [oppReady, setOppReady] = useState(false);
  const [myReady, setMyReady] = useState(false);
  const [isHostInRound, setIsHostInRound] = useState(() => isHost);

  const [roundPhase, setRoundPhase] = useState<RoundPhase>('idle');
  const [countdownNum, setCountdownNum] = useState<number | null>(null);
  const [timeLeft, setTimeLeft] = useState(60);
  const [surrenderConfirm, setSurrenderConfirm] = useState(false);
  const [backConfirm, setBackConfirm] = useState(false);
  const [duelResult, setDuelResult] = useState<DuelResultState | null>(null);
  const [emojis, setEmojis] = useState<FlyingEmoji[]>([]);

  const [searching, setSearching] = useState(false);
  const [searchElapsed, setSearchElapsed] = useState(0);
  const [searchAttempt, setSearchAttempt] = useState(0);
  const [shopOpen, setShopOpen] = useState(false);
  const [isBotMatch, setIsBotMatch] = useState(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const bgVideoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const camTrackCleanupRef = useRef<Array<() => void>>([]);
  const lastPlayAttemptRef = useRef(0);
  const landmarkerRef = useRef<PoseLandmarker | null>(null);
  const rafRef = useRef<number | null>(null);
  const loopRunningRef = useRef(false);
  const lastVideoTimeRef = useRef(-1);
  const tsRef = useRef(0);
  const inFlightRef = useRef(false);
  const latestLmRef = useRef<Array<{ x: number; y: number; visibility?: number }> | null>(null);
  const pushView = 'side' as const;
  const [videoAspect, setVideoAspect] = useState(3 / 4);
  const engineRef = useRef<InstanceType<typeof RepEngine> | null>(null);
  if (!engineRef.current) {
    engineRef.current = new RepEngine(ex);
    try { (engineRef.current as any).setViewMode?.('side'); } catch {}
  }

  const startedAtRef = useRef<number | null>(null);
  const prevEngineRepsRef = useRef(0);
  const prevCurSetRef = useRef(0);
  const milestonesRef = useRef<Set<number>>(new Set());
  const recordedRef = useRef(false);
  const goalNotifiedRef = useRef(false);
  const hudCacheRef = useRef<HudState>(INITIAL_HUD);
  const unmountedRef = useRef(false);
  const camStartAbortRef = useRef<AbortController | null>(null);

  const peerRef = useRef<Peer | null>(null);
  const connRef = useRef<DataConnection | null>(null);
  const oppPidRef = useRef<string | null>(null);
  const roomKeyRef = useRef('');
  const oppRepsRef = useRef(0);
  const lastOppScorePerfRef = useRef(0);
  const oppFinishedRef = useRef(false);
  const roleRef = useRef<'roomHost' | 'roomGuest' | 'queueHost' | 'queueClient' | null>(null);
  const isHostRoundRef = useRef(isHostInRound);
  isHostRoundRef.current = isHostInRound;
  const exRef = useRef(ex);
  exRef.current = ex;
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const profileRef = useRef(profile);
  profileRef.current = profile;
  const myEloRef = useRef(getMyElo(profile, ex));
  myEloRef.current = getMyElo(profile, ex);
  const myRepsRef = useRef(0);
  const lastEmoSentRef = useRef(0);
  const lastEmoShownRef = useRef(0);
  const lastNetSentRef = useRef(0);

  const roundPhaseRef = useRef<RoundPhase>('idle');
  const roundStartPerfRef = useRef(0);
  const roundEndPerfRef = useRef(0);
  const activeStartPerfRef = useRef(0);
  const lastCountdownSecRef = useRef(0);
  const lastTimeLeftRef = useRef(60);
  const roundFinalizedRef = useRef(false);
  const roundWorkoutSentRef = useRef(false);
  const endWaitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const surrenderTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const backTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const eloPollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const autoStartTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchClockRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const emojiTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  const searchCancelRef = useRef(false);
  const searchGenRef = useRef(0);
  const searchingRef = useRef(false);
  const tempPeerRef = useRef<Peer | null>(null);
  const reconnectRoomRef = useRef<(() => void) | null>(null);
  const botMatchRef = useRef(false);
  const botScheduleRef = useRef<number[]>([]);
  const botRepIdxRef = useRef(0);
  const botStartInflightRef = useRef(false);
  const ticketSessionIdRef = useRef<string | null>(null);
  const ticketSessionPromiseRef = useRef<Promise<any> | null>(null);
  const duelMatchIdRef = useRef<string | null>(null);
  const leaverSentRef = useRef(false);
  const pendingBotReportRef = useRef<{ sessionId: string; ex: string; myScore: number; botScore: number; durationSec: number; surrender: boolean } | null>(null);
  const pendingPvpReportRef = useRef<Record<string, unknown> | null>(null);
  const exitBotSentRef = useRef(false);
  const exitPvpFinalSentRef = useRef(false);
  const handleBackRef = useRef<() => void>(() => {});
  const sendLeaverExitKeepaliveRef = useRef<() => void>(() => {});
  const duelMatchPromiseRef = useRef<{ key: string; promise: Promise<any> } | null>(null);
  const roundStartInflightRef = useRef(false);
  const roundStartSeqRef = useRef(0);
  const hostWaitingBoundRef = useRef<string | null>(null);
  const boundWaitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const matchBoundPerfRef = useRef(0);
  const duelSettledRef = useRef(true);
  const beginCountdownRef = useRef<(sendStart?: boolean) => void>(() => {});
  const pollDuelNowRef = useRef<(() => void) | null>(null);
  const botStartAttemptRef = useRef<BotStartAttempt | null>(readStoredBotStartAttempt());
  const workoutClientIdRef = useRef<string | null>(null);
  const startBotMatchRef = useRef<() => Promise<void>>(async () => {});
  const dailyFreeBotRef = useRef(false);
  const preRoundStatsRef = useRef<{ xp: number; coins: number; streak: number } | null>(null);

  const itRef = useRef<(fromRemote?: boolean, remoteMatchId?: string) => void>(() => {});
  const setupConnRef = useRef<(conn: DataConnection, roomKeyHint?: string) => void>(() => {});
  const [relayTransport] = useState(() => new RoomRelayTransport());
  const roomCodeRef = useRef(roomCode);
  roomCodeRef.current = roomCode;
  const relaySinceRef = useRef(0);
  const relayInitializedRef = useRef(false);
  const relayPeerSeenAtRef = useRef(0);
  const relayFlushNowRef = useRef<(() => void) | null>(null);
  const hiddenAtRef = useRef<number | null>(null);
  const relayTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const relayInflightRef = useRef(false);
  const lastRelayHeartbeatRef = useRef(0);
  const duelHudRef = useRef<HTMLDivElement | null>(null);
  const topBarRef = useRef<HTMLDivElement | null>(null);
  const bottomBarRef = useRef<HTMLDivElement | null>(null);
  const [duelSafeBox, setDuelSafeBox] = useState<{ top: number; height: number } | null>(null);

  useEffect(() => {
    if (!roomFromUrl) return;
    setRoomCode((prev) => (prev === roomFromUrl ? prev : roomFromUrl));
    const nextHost = search.host === '1' || search.host === 'true';
    setIsHost((prev) => (prev === nextHost ? prev : nextHost));
    setMode((prev) => (prev === 'duel' ? prev : 'duel'));
    modeRef.current = 'duel';
  }, [roomFromUrl, search.host, search.room]);
  const handleDataRef = useRef<(e: unknown, conn: DataConnection | null) => void>(() => {});
  const roundTickRef = useRef<(nowPerf: number) => void>(() => {});
  const finalizeRoundRef = useRef<(opts?: { forcedOutcome?: 'win' | 'lose' | 'draw'; reason?: string }) => void>(() => {});

  const resetDuelMatchBinding = useCallback(() => {
    roundStartSeqRef.current += 1;
    roundStartInflightRef.current = false;
    if (boundWaitTimerRef.current) { clearTimeout(boundWaitTimerRef.current); boundWaitTimerRef.current = null; }
    hostWaitingBoundRef.current = null;
    matchBoundPerfRef.current = 0;
    duelSettledRef.current = true;
    pollDuelNowRef.current = null;
    duelMatchIdRef.current = null;
    duelMatchPromiseRef.current = null;
    ticketSessionIdRef.current = null;
    ticketSessionPromiseRef.current = null;
    pendingPvpReportRef.current = null;
  }, []);

  const abandonDuelMatchBinding = useCallback(() => {
    const pendingHostMid = hostWaitingBoundRef.current;
    const pendingHostSid = pendingHostMid ? ticketSessionIdRef.current : null;
    resetDuelMatchBinding();
    if (pendingHostSid) void refundDuelTicket(pendingHostSid);
  }, [refundDuelTicket, resetDuelMatchBinding]);

  const sendPeer = useCallback((payload: Record<string, unknown>) => {
    const withMid = payload.t === 'hi' || payload.t === 'start' || payload.t === 'n' || payload.t === 'final'
      || payload.t === 'surrender' || payload.t === 'bound' || payload.t === 'join_failed'
      ? { ...payload, mid: payload.mid !== undefined ? payload.mid : duelMatchIdRef.current || undefined }
      : payload;
    if (modeRef.current === 'duel') {
      const tagged = relayTransport.tagWithRid(withMid);
      const c = connRef.current;
      const p2pOpen = Boolean(c && c.open);
      if (p2pOpen) {
        try { c?.send(tagged); } catch { /* ignore */ }
      }
      const now = Date.now();
      const heartbeatDue = tagged.t === 'n' && now - lastRelayHeartbeatRef.current > 1000;
      if (!p2pOpen || isRelayControlType(tagged.t) || heartbeatDue) {
        if (heartbeatDue) lastRelayHeartbeatRef.current = now;
        relayTransport.enqueueRelay(tagged);
        relayFlushNowRef.current?.();
      }
      return;
    }
    const c = connRef.current;
    if (c && c.open) {
      try { c.send(withMid); } catch { /* ignore */ }
    }
  }, [relayTransport]);

  const spawnEmoji = useCallback((e: string) => {
    const item: FlyingEmoji = { id: Date.now() + Math.random(), e, left: 16 + Math.random() * 62 };
    setEmojis((list) => [...list.slice(-11), item]);
    const timer = setTimeout(() => {
      emojiTimersRef.current.delete(timer);
      setEmojis((list) => list.filter((x) => x.id !== item.id));
    }, 1500);
    emojiTimersRef.current.add(timer);
  }, []);

  const pushHud = useCallback((next: HudState, force = false) => {
    const prev = hudCacheRef.current;
    if (
      !force &&
      prev.reps === next.reps && prev.bestSet === next.bestSet && prev.curSet === next.curSet &&
      prev.qualityPct === next.qualityPct && prev.depthPct === next.depthPct && prev.phase === next.phase &&
      prev.ready === next.ready && prev.formOk === next.formOk && prev.formIssue === next.formIssue &&
      prev.hintKey === next.hintKey
    ) return;
    hudCacheRef.current = next;
    setHud(next);
  }, []);

  const resetLocalCounter = useCallback((alsoEngine = true) => {
    if ((modeRef.current === 'duel' || modeRef.current === 'ranked') && (roundPhaseRef.current === 'active' || roundPhaseRef.current === 'countdown')) return;
    const eng = engineRef.current;
    if (eng && alsoEngine) eng.reset(false);
    prevEngineRepsRef.current = 0;
    prevCurSetRef.current = 0;
    milestonesRef.current = new Set();
    startedAtRef.current = null;
    recordedRef.current = false;
    goalNotifiedRef.current = false;
    myRepsRef.current = 0;
    finishKeyRef.current = '';
    setGoalDone(false);
    pushHud({ ...INITIAL_HUD, hintKey: cameraOnRef.current ? 'hold_still' : 'start_cam' }, true);
  }, [pushHud]);

  const setRoundPhaseBoth = useCallback((p: RoundPhase) => {
    roundPhaseRef.current = p;
    setRoundPhase(p);
  }, []);

  const clearEloPoll = useCallback(() => {
    if (eloPollRef.current) { clearTimeout(eloPollRef.current); eloPollRef.current = null; }
  }, []);

  const clearRoundTimers = useCallback(() => {
    if (endWaitTimerRef.current) { clearTimeout(endWaitTimerRef.current); endWaitTimerRef.current = null; }
    if (autoStartTimerRef.current) { clearTimeout(autoStartTimerRef.current); autoStartTimerRef.current = null; }
    clearEloPoll();
  }, [clearEloPoll]);

  const stopLoop = useCallback(() => {
    loopRunningRef.current = false;
    if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
  }, []);

  const clearCamTrackListeners = useCallback(() => {
    const cleanups = camTrackCleanupRef.current;
    camTrackCleanupRef.current = [];
    for (const cleanup of cleanups) {
      try { cleanup(); } catch { /* ignore */ }
    }
  }, []);

  const stopCamera = useCallback(() => {
    camStartAbortRef.current?.abort();
    camStartAbortRef.current = null;
    clearCamTrackListeners();
    stopLoop();
    cameraOnRef.current = false;
    setCameraOn(false);
    setCamStatus('off');
    stopMediaStream(streamRef.current);
    streamRef.current = null;
    const v = videoRef.current;
    if (v) {
      try { v.pause(); } catch { /* ignore */ }
      v.srcObject = null;
    }
    latestLmRef.current = null;
    const c = canvasRef.current;
    if (c) {
      const ctx = c.getContext('2d');
      if (ctx) ctx.clearRect(0, 0, c.width, c.height);
    }
  }, [clearCamTrackListeners, stopLoop]);

  const ensureLandmarker = useCallback((): Promise<PoseLandmarker> => {
    if (landmarkerRef.current) return Promise.resolve(landmarkerRef.current);
    return getSharedLandmarker().then((lm) => {
      landmarkerRef.current = lm;
      return lm;
    });
  }, []);

  const loopBody = useCallback((nowPerf: number) => {
    try {
      const video = videoRef.current;
      const canvas = canvasRef.current;
      const lmEngine = landmarkerRef.current;

      if (video && canvas) {
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        const bw = Math.max(1, Math.round(video.clientWidth * dpr));
        const bh = Math.max(1, Math.round(video.clientHeight * dpr));
        if (canvas.width !== bw || canvas.height !== bh) { canvas.width = bw; canvas.height = bh; }
      }

      if (video && cameraOnRef.current && video.paused && nowPerf - lastPlayAttemptRef.current > 1500) {
        lastPlayAttemptRef.current = nowPerf;
        void video.play().catch(() => {});
      }

      if (video && canvas && lmEngine && video.readyState >= 2 && !inFlightRef.current) {
        if (video.currentTime !== lastVideoTimeRef.current) {
          lastVideoTimeRef.current = video.currentTime;
          const ts = performance.now();
          tsRef.current = Math.max(tsRef.current + 1, ts);
          inFlightRef.current = true;
          let res: DetectResult | null = null;
          try {
            res = lmEngine.detectForVideo(video, tsRef.current) as unknown as DetectResult;
          } catch { res = null; } finally {
            inFlightRef.current = false;
          }
          const lm = res?.landmarks?.[0] || null;
          const world = res?.worldLandmarks?.[0] || null;
          latestLmRef.current = lm;

          const phaseNow = roundPhaseRef.current;
          const duelLike = modeRef.current === 'duel' || modeRef.current === 'ranked';
          const canFeedEngine = !finishOpenRef.current && (
            duelLike
              ? phaseNow === 'active' && nowPerf >= roundStartPerfRef.current && nowPerf < roundEndPerfRef.current
              : true
          );

          if (canFeedEngine && engineRef.current) {
            try {
              const aspect = video.videoWidth && video.videoHeight ? video.videoWidth / video.videoHeight : 3 / 4;
              const out = engineRef.current.pushFrame(lm, lm ? (world || lm) : null, tsRef.current, aspect) as any;
              const engReps = Number(out.reps) || 0;
              const curSet = Number(out.curSet) || 0;
              if (engReps > prevEngineRepsRef.current) {
                prevEngineRepsRef.current = engReps;
                myRepsRef.current = engReps;
                if (!startedAtRef.current) startedAtRef.current = Date.now();
                playRepChime();
                haptic('light');
                if (curSet < prevCurSetRef.current) milestonesRef.current = new Set();
                prevCurSetRef.current = curSet;
                for (const m of MILESTONES) {
                  if (curSet >= m && !milestonesRef.current.has(m)) {
                    milestonesRef.current.add(m);
                    setStatusText(trRef.current('auto.train.milestoneInRow', { n: m }, 'Уже {n} подряд!'));
                  }
                }
                if (duelLike && roundPhaseRef.current === 'active') sendPeer({ t: 'n', n: engReps });
              }
              pushHud({
                reps: engReps,
                bestSet: Number(out.bestSet) || 0,
                curSet,
                qualityPct: Number(out.qualityPct) || 0,
                depthPct: Number(out.depthPct) || 0,
                phase: String(out.phase || 'up'),
                ready: Boolean(out.ready),
                formOk: out.formOk !== false,
                formIssue: out.formIssue ? String(out.formIssue) : null,
                hintKey: String(out.hintKey || 'hold_still'),
              });
            } catch { /* keep loop alive on a bad frame */ }
          }
        }

        const ctx = canvas.getContext('2d');
        if (ctx) {
          const showIssue = roundPhaseRef.current === 'active' || !duelLikeForCanvas(modeRef.current);
          drawPose(
            ctx, canvas, latestLmRef.current, video.videoWidth, video.videoHeight,
            showIssue ? hudCacheRef.current.formOk : true,
            showIssue ? hudCacheRef.current.formIssue : null,
            'contain',
          );
        }
      }
    } finally {
      if (loopRunningRef.current) rafRef.current = requestAnimationFrame((t) => loopBody(t));
    }
  }, [playRepChime, pushHud, sendPeer]);

  const startLoop = useCallback(() => {
    if (loopRunningRef.current) return;
    loopRunningRef.current = true;
    rafRef.current = requestAnimationFrame((t) => loopBody(t));
  }, [loopBody]);

  const startCamera = useCallback(async (): Promise<boolean> => {
    if (cameraOnRef.current) return true;
    if (camStartAbortRef.current) return false;
    unlockAudio();
    setCamError(null);
    const controller = new AbortController();
    camStartAbortRef.current = controller;
    const modelAlreadyReady = Boolean(landmarkerRef.current);
    setCamStatus(modelAlreadyReady ? 'camera' : 'model');
    let acquired: MediaStream | null = null;
    let modelDone = modelAlreadyReady;
    let streamPromise: Promise<MediaStream> | null = null;
    try {
      const modelPromise = ensureLandmarker().then(() => {
        modelDone = true;
        if (!controller.signal.aborted && !unmountedRef.current) {
          setCamStatus((s) => (s === 'model' ? 'camera' : s));
        }
      });
      streamPromise = openCameraStream({ signal: controller.signal }).then((s) => {
        if (controller.signal.aborted || unmountedRef.current) {
          stopMediaStream(s);
        }
        acquired = s;
        return s;
      });
      const [, stream] = await Promise.all([modelPromise, streamPromise]);
      acquired = stream;
      if (unmountedRef.current || controller.signal.aborted) {
        stopMediaStream(stream);
        if (streamRef.current === stream) streamRef.current = null;
        return false;
      }
      clearCamTrackListeners();
      streamRef.current = stream;
      for (const trackItem of stream.getVideoTracks()) {
        const onEnded = createTrackEndedHandler({
          isActive: () => !unmountedRef.current && !userStoppedCamRef.current && streamRef.current === stream,
          onStop: () => { stopCamera(); },
          onError: () => { setCamError(camErrorText({ name: 'NotReadableError' }, trRef.current)); },
        });
        if (typeof trackItem.addEventListener === 'function') {
          trackItem.addEventListener('ended', onEnded);
          camTrackCleanupRef.current.push(() => trackItem.removeEventListener('ended', onEnded));
        } else {
          trackItem.onended = onEnded;
          camTrackCleanupRef.current.push(() => { if (trackItem.onended === onEnded) trackItem.onended = null; });
        }
      }
      const video = videoRef.current;
      if (!video) throw new Error('no_video_element');
      video.srcObject = stream;
      video.muted = true;
      video.playsInline = true;
      try { await video.play(); } catch { /* video.play may resolve on next frame */ }
      lastVideoTimeRef.current = -1;
      cameraOnRef.current = true;
      setCameraOn(true);
      setCamStatus('on');
      if (exerciseEngineMismatch(engineRef.current, exRef.current)) engineRef.current?.setExercise(exRef.current);
      startLoop();
      track('camera_on', { ex: exRef.current });
      return true;
    } catch (err) {
      const wasAborted = controller.signal.aborted;
      controller.abort();
      clearCamTrackListeners();
      if (streamPromise) void streamPromise.then((s) => stopMediaStream(s), () => {});
      stopMediaStream(acquired);
      const aborted = wasAborted || (err as any)?.name === 'AbortError';
      if (!unmountedRef.current && !aborted) {
        streamRef.current = null;
        cameraOnRef.current = false;
        setCameraOn(false);
        setCamStatus('off');
        try { console.warn('Camera start failed:', (err as any)?.name, (err as any)?.message, { modelDone }); (window as any).__pbCamLastErr = { name: (err as any)?.name, message: (err as any)?.message, modelDone, ts: Date.now() }; } catch {}
        const modelErr = isModelLoadError(err, modelDone);
        setCamError(modelErr
          ? trRef.current('auto.train.modelLoadError', undefined, 'Не удалось загрузить модель зрения Огурчика. Проверь интернет и нажми «Попробовать снова»')
          : camErrorText(err, trRef.current));
      }
      return false;
    } finally {
      if (camStartAbortRef.current === controller) camStartAbortRef.current = null;
    }
  }, [clearCamTrackListeners, ensureLandmarker, startLoop, stopCamera, track, unlockAudio]);

  useEffect(() => { if (!cameraOn) pushHud({ ...hudCacheRef.current, hintKey: hudCacheRef.current.reps ? hudCacheRef.current.hintKey : 'start_cam' }); }, [cameraOn, pushHud]);

  // Preload shared vision model in background & auto-start camera only if permission is already granted
  useEffect(() => {
    unmountedRef.current = false;
    if (autoCamTriedRef.current) return;
    autoCamTriedRef.current = true;
    if (modeRef.current !== 'daily' && modeRef.current !== 'free') return;
    void preloadPoseModel();
    (async () => {
      try {
        if (typeof navigator === 'undefined' || !navigator.permissions?.query) return;
        const status = await navigator.permissions.query({ name: 'camera' as PermissionName });
        if (status.state === 'granted' && !cameraOnRef.current && !userStoppedCamRef.current && !unmountedRef.current) {
          void startCamera();
        }
      } catch { /* permissions query not supported */ }
    })();
  }, [startCamera]);

  // Keep exercise synced to main daily quest until user picks manually or passes ?ex=
  const mainDailyExercise = useMemo(() => quests.find((q) => q.code === 'main')?.exercise, [quests]);
  useEffect(() => {
    if (mode !== 'daily' || isExercise(search.ex) || exPickedManuallyRef.current) return;
    if (isExercise(mainDailyExercise) && mainDailyExercise !== exRef.current) {
      exPickedManuallyRef.current = true;
      engineRef.current?.setExercise(mainDailyExercise);
      setEx(mainDailyExercise);
      exRef.current = mainDailyExercise;
      resetLocalCounter(false);
    }
  }, [mode, search.ex, mainDailyExercise, resetLocalCounter]);

  // Exercise dropdown: close on busy/searching or outside click
  useEffect(() => {
    if (roundPhase === 'countdown' || roundPhase === 'active' || searching) setExMenuOpen(false);
  }, [roundPhase, searching]);

  useEffect(() => {
    if (!exMenuOpen) return;
    const onDown = (e: PointerEvent) => {
      if (exMenuRef.current && !exMenuRef.current.contains(e.target as Node)) setExMenuOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [exMenuOpen]);

  // Challenge preload + forced exercise (reuse store list before network)
  useEffect(() => {
    if (mode !== 'challenge' || !chCode) return;
    let alive = true;
    const local = challengesLiveRef.current.find((c) => c.code === chCode);
    if (local) {
      setChallenge(local);
      setChallengeLoading(false);
      setChallengeFailed(false);
      if (isExercise(local.exercise) && local.exercise !== exRef.current) {
        engineRef.current?.setExercise(local.exercise);
        setEx(local.exercise);
        resetLocalCounter(false);
      }
      return () => { alive = false; };
    }
    setChallengeLoading(true);
    setChallengeFailed(false);
    getChallenge(chCode).then((c) => {
      if (!alive) return;
      setChallengeLoading(false);
      if (c) {
        setChallenge(c);
        if (isExercise(c.exercise) && c.exercise !== exRef.current) {
          engineRef.current?.setExercise(c.exercise);
          setEx(c.exercise);
          resetLocalCounter(false);
        }
      } else setChallengeFailed(true);
    }).catch(() => {
      if (alive) { setChallengeLoading(false); setChallengeFailed(true); }
    });
    return () => { alive = false; };
  }, [mode, chCode, getChallenge, resetLocalCounter]);

  // Daily mini-goal celebration
  useEffect(() => {
    if (mode !== 'free' && mode !== 'daily') return;
    if (goalTarget > 0 && hud.reps >= goalTarget && !goalNotifiedRef.current) {
      goalNotifiedRef.current = true;
      setGoalDone(true);
      mascotSay('goal_done');
      haptic('success');
      playTone(660, 1320, 0.22, 0.16);
    }
  }, [hud.reps, goalTarget, mode, mascotSay, playTone]);

  useEffect(() => {
    if (!isExercise(search.ex) || search.ex === exRef.current) return;
    if (roundPhaseRef.current === 'active' || roundPhaseRef.current === 'countdown') return;
    engineRef.current?.setExercise(search.ex);
    setEx(search.ex);
    exRef.current = search.ex;
    resetLocalCounter(false);
  }, [search.ex, resetLocalCounter]);

  const selectExercise = (nextEx: ExerciseKey) => {
    if (nextEx === ex || roundPhase === 'countdown' || roundPhase === 'active' || searching) return;
    if (mode === 'challenge' && challenge) {
      pushToast(tr('auto.train.challengeFixedEx', { ex: exNameOf(challenge.exercise, true) }, 'В этом вызове упражнение: {ex}'), 'info');
      return;
    }
    exPickedManuallyRef.current = true;
    setExMenuOpen(false);
    engineRef.current?.setExercise(nextEx);
    setEx(nextEx);
    exRef.current = nextEx;
    resetLocalCounter(false);
    setFinishOpen(false);
    finishOpenRef.current = false;
  };

  const switchMode = (next: Mode) => {
    if (next === mode || next === 'challenge') return;
    if (roundPhase === 'countdown' || roundPhase === 'active' || searching) return;
    clearRoundTimers();
    if (mode === 'duel' || mode === 'ranked') {
      searchCancelRef.current = true;
      searchingRef.current = false;
      setSearching(false);
      clearSearchClock();
      destroyConnAndPeer();
      setOppConnected(false);
      setOppName('');
      setOppAvatar(null);
      botMatchRef.current = false;
      setIsBotMatch(false);
      botScheduleRef.current = [];
      botRepIdxRef.current = 0;
      abandonDuelMatchBinding();
    }
    resetLocalCounter();
    setDuelResult(null);
    setFinishOpen(false);
    finishOpenRef.current = false;
    setRoundPhaseBoth('idle');
    setOppReps(0);
    oppRepsRef.current = 0;
    setMode(next);
    modeRef.current = next;
  };

  const destroyConnAndPeer = useCallback(() => {
    const c = connRef.current;
    const p = peerRef.current;
    connRef.current = null;
    peerRef.current = null;
    tempPeerRef.current = null;
    abandonDuelMatchBinding();
    if (c) { try { c.close(); } catch { /* ignore */ } }
    if (p) { try { p.destroy(); } catch { /* ignore */ } }
  }, [abandonDuelMatchBinding]);

  const clearSearchClock = useCallback(() => {
    if (searchClockRef.current) { clearInterval(searchClockRef.current); searchClockRef.current = null; }
  }, []);

  const cancelSearch = useCallback(() => {
    searchGenRef.current += 1;
    searchCancelRef.current = true;
    searchingRef.current = false;
    setSearching(false);
    clearSearchClock();
    const tp = tempPeerRef.current;
    tempPeerRef.current = null;
    if (tp && tp !== peerRef.current) { try { tp.destroy(); } catch { /* ignore */ } }
    if (!connRef.current?.open) destroyConnAndPeer();
    if (peerRef.current && !connRef.current) {
      try { peerRef.current.destroy(); } catch { /* ignore */ }
      peerRef.current = null;
    }
    if (!botMatchRef.current && roundPhaseRef.current === 'idle') {
      abandonDuelMatchBinding();
    }
    setStatusText(trRef.current('auto.train.searchStopped', undefined, 'Поиск соперника остановлен'));
  }, [abandonDuelMatchBinding, clearSearchClock, destroyConnAndPeer]);

  const spawnFoundBanner = useCallback(() => {
    setSearching(false);
    searchingRef.current = false;
    clearSearchClock();
    setConnState('connected');
    setStatusText(trRef.current('auto.train.oppFoundReady', undefined, 'Соперник найден! Приготовься к раунду'));
  }, [clearSearchClock]);

  // PeerJS connection wiring shared by room duels and ranked matchmaking
  const setupConn = useCallback((conn: DataConnection, roomKeyHint?: string) => {
    if (connRef.current && connRef.current !== conn) {
      try { connRef.current.close(); } catch { /* ignore */ }
    }
    connRef.current = conn;
    if (roomKeyHint) roomKeyRef.current = sanitizeRoomKey(roomKeyHint);
    setOppReps(0);
    oppRepsRef.current = 0;
    oppFinishedRef.current = false;
    setOppAvatar(null);
    setOppReady(false);
    setMyReady(false);
    setDuelResult(null);
    setConnState(conn.open ? 'connected' : 'connecting');
    setStatusText(conn.open
      ? trRef.current('auto.train.oppOnline', undefined, 'Соперник на связи!')
      : trRef.current('auto.train.connectingOpp', undefined, 'Устанавливаем соединение с соперником…'));

    let opened = false;
    let closeHandled = false;
    const onOpen = () => {
      if (opened || unmountedRef.current || connRef.current !== conn) return;
      opened = true;
      const rk = roomKeyRef.current || sanitizeRoomKey(conn.peer || roomCode);
      roomKeyRef.current = rk;
      setConnState('connected');
      setStatusText(trRef.current('auto.train.oppOnline', undefined, 'Соперник на связи!'));
      setOppConnected(true);
      if (modeRef.current === 'ranked') spawnFoundBanner();
      oppPidRef.current = null;
      sendPeer({
        t: 'hi',
        name: profileRef.current?.displayName || tgUserName() || trRef.current('auto.train.athleteDefault', undefined, 'Спортсмен'),
        r: myEloRef.current,
        pid: profileRef.current?.id || null,
        room: rk,
        av: resolveAvatarPhotoUrl(profileRef.current?.avatarUrl, profileRef.current?.customAvatarUrl),
        avk: profileRef.current?.avatarKey || null,
      });
      sendPeer({ t: 'n', n: myRepsRef.current });

      if (modeRef.current === 'ranked') {
        sendPeer({ t: 'ready' });
        setMyReady(true);
        if (isHostRoundRef.current) {
          if (autoStartTimerRef.current) clearTimeout(autoStartTimerRef.current);
          autoStartTimerRef.current = setTimeout(() => {
            autoStartTimerRef.current = null;
            if (unmountedRef.current || connRef.current !== conn || !conn.open) return;
            if (roundPhaseRef.current !== 'idle' && roundPhaseRef.current !== 'finished') return;
            if (cameraOnRef.current) {
              itRef.current();
            } else {
              setStatusText(trRef.current('auto.train.enableCamAndPressStart', undefined, 'Включи камеру и нажми «Начать раунд», чтобы начать бой'));
            }
          }, 1500);
        }
      }
    };

    conn.on('open', onOpen);
    conn.on('data', (e: unknown) => { if (connRef.current === conn) handleDataRef.current(e, conn); });
    conn.on('close', () => {
      if (closeHandled || connRef.current !== conn) return;
      closeHandled = true;
      connRef.current = null;
      const relayAlive = modeRef.current === 'duel' && (Date.now() - relayPeerSeenAtRef.current < 15000);
      if (relayAlive) {
        setOppConnected(true);
        setConnState('connected');
        setStatusText(trRef.current('auto.train.oppOnline', undefined, 'Соперник на связи!'));
        relayFlushNowRef.current?.();
      } else {
        setOppConnected(false);
        setConnState('closed');
        setStatusText(trRef.current('auto.train.oppDisconnected', undefined, 'Соперник отключился'));
        if (roundPhaseRef.current === 'countdown' || roundPhaseRef.current === 'active') {
          finalizeRoundRef.current({ reason: 'disconnect' });
        }
      }
      reconnectRoomRef.current?.();
    });
    conn.on('error', () => {
      if (connRef.current !== conn || unmountedRef.current) return;
      if (modeRef.current === 'duel') {
        connRef.current = null;
        const relayAlive = Date.now() - relayPeerSeenAtRef.current < 15000;
        setOppConnected(relayAlive);
        setConnState(relayAlive ? 'connected' : 'connecting');
        setStatusText(relayAlive
          ? trRef.current('auto.train.oppOnline', undefined, 'Соперник на связи!')
          : trRef.current('auto.train.joiningRoom', { code: roomCodeRef.current }, 'Подключаемся к комнате…'));
        reconnectRoomRef.current?.();
        relayFlushNowRef.current?.();
        return;
      }
      setStatusText(trRef.current('auto.train.connErrorOpp', undefined, 'Ошибка связи с соперником — проверь интернет'));
    });
    if (conn.open) onOpen();
  }, [roomCode, sendPeer, spawnFoundBanner]);
  setupConnRef.current = setupConn;

  // Room duel peer lifecycle (lazy: created in effect only in duel mode)
  useEffect(() => {
    if (mode !== 'duel') return;
    let disposed = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let pending: DataConnection | null = null;
    const code = roomCode;
    const hostPeerId = 'goypadal-' + code;
    const rk = sanitizeRoomKey(hostPeerId);
    roomKeyRef.current = rk;
    roleRef.current = isHost ? 'roomHost' : 'roomGuest';
    isHostRoundRef.current = isHost;
    setIsHostInRound(isHost);
    setOppConnected(false);
    setOppReps(0);
    setOppName('');
    setOppAvatar(null);
    setConnState('creating');
    setStatusText(isHost
      ? trRef.current('auto.train.creatingRoom', { code }, 'Создаём комнату {code}…')
      : trRef.current('auto.train.joiningRoom', { code }, 'Подключаемся к комнате {code}…'));

    const p = isHost ? new Peer(hostPeerId, PEER_OPTIONS) : new Peer(PEER_OPTIONS);
    peerRef.current = p;

    const connectGuest = () => {
      if (disposed || p.destroyed || connRef.current?.open) return;
      if (pending) return;
      setConnState('connecting');
      setStatusText(trRef.current('auto.train.joiningRoom', { code }, 'Подключаемся к комнате {code}…'));
      let conn: DataConnection;
      try {
        conn = p.connect(hostPeerId, { reliable: true });
      } catch {
        setConnState('waiting');
        setStatusText(trRef.current('auto.train.waitingOpp', undefined, 'Ждём соперника…'));
        return;
      }
      pending = conn;
      const timeout = setTimeout(() => {
        if (!conn.open) { try { conn.close(); } catch { /* ignore */ } }
      }, ROOM_PEER_CONNECT_TIMEOUT_MS);
      conn.on('open', () => { clearTimeout(timeout); if (pending === conn) pending = null; });
      conn.on('close', () => { clearTimeout(timeout); if (pending === conn) pending = null; });
      conn.on('error', () => { clearTimeout(timeout); if (pending === conn) pending = null; });
      setupConnRef.current(conn, rk);
    };

    const scheduleGuestRetry = () => {
      if (disposed || retryTimer || connRef.current?.open) return;
      setConnState('waiting');
      setStatusText(trRef.current('auto.train.waitingOpp', undefined, 'Ждём соперника…'));
      retryTimer = setTimeout(() => {
        retryTimer = null;
        connectGuest();
      }, ROOM_PEER_RETRY_DELAY_MS);
    };

    reconnectRoomRef.current = () => { if (!isHost) scheduleGuestRetry(); };

    p.on('open', () => {
      if (disposed) return;
      if (isHost) {
        setConnState('waiting');
        setStatusText(trRef.current('auto.train.roomReadyWait', { code }, 'Комната {code} готова. Ждём соперника…'));
      } else {
        connectGuest();
      }
    });
    p.on('connection', (incoming: DataConnection) => {
      if (disposed) { try { incoming.close(); } catch { /* ignore */ } return; }
      if (connRef.current?.open) {
        incoming.on('open', () => { try { incoming.close(); } catch { /* ignore */ } });
        return;
      }
      setupConnRef.current(incoming, rk);
    });
    p.on('error', (err: any) => {
      if (disposed) return;
      const type = String(err?.type || '');
      if (type === 'peer-unavailable' && !isHost) { scheduleGuestRetry(); return; }
      if (type === 'unavailable-id') {
        setConnState('error');
        setStatusText(trRef.current('auto.train.roomCodeTaken', undefined, 'Код комнаты уже занят. Нажми «Переподключиться» или выбери новый код.'));
        return;
      }
      if (type === 'network' || type === 'server-error' || type === 'socket-error') {
        setConnState('error');
        setStatusText(trRef.current('auto.train.duelServerDown', undefined, 'Сервер дуэлей недоступен — проверь интернет и переподключись'));
      }
    });

    return () => {
      disposed = true;
      reconnectRoomRef.current = null;
      if (retryTimer) clearTimeout(retryTimer);
      if (connRef.current && peerRef.current === p) {
        try { connRef.current.close(); } catch { /* ignore */ }
        connRef.current = null;
      }
      if (peerRef.current === p) {
        peerRef.current = null;
        try { p.destroy(); } catch { /* ignore */ }
      }
      abandonDuelMatchBinding();
    };
  }, [mode, roomCode, isHost, peerNonce, abandonDuelMatchBinding]);

  // Server relay channel for room duels: runs alongside PeerJS with _rid dedup so NAT/ICE drops never break the round
  useEffect(() => {
    if (mode !== 'duel') return;
    let disposed = false;
    relayTransport.reset();
    relaySinceRef.current = 0;
    relayInitializedRef.current = false;
    relayPeerSeenAtRef.current = 0;
    let retryDelayMs = 0;
    let roomFullNotified = false;
    let wasRoomFull = false;

    const scheduleNext = (ms: number) => {
      if (disposed) return;
      if (relayTimerRef.current) clearTimeout(relayTimerRef.current);
      relayTimerRef.current = setTimeout(() => {
        relayTimerRef.current = null;
        void flush();
      }, ms);
    };

    const sendRelayHi = () => {
      sendPeer({
        t: 'hi',
        name: profileRef.current?.displayName || tgUserName() || trRef.current('auto.train.athleteDefault', undefined, 'Спортсмен'),
        r: myEloRef.current,
        pid: profileRef.current?.id || null,
        room: sanitizeRoomKey('goypadal-' + roomCodeRef.current),
        av: resolveAvatarPhotoUrl(profileRef.current?.avatarUrl, profileRef.current?.customAvatarUrl),
        avk: profileRef.current?.avatarKey || null,
      });
    };

    const flush = async (): Promise<void> => {
      if (disposed) return;
      if (relayInflightRef.current) {
        scheduleNext(300);
        return;
      }
      relayInflightRef.current = true;
      const batch = relayTransport.drainOutbox(20);
      try {
        const sinceId = relayInitializedRef.current ? relaySinceRef.current : 0;
        const r: any = await apiCall('room_relay_sync', {
          room: roomCodeRef.current,
          sinceId,
          outbox: batch,
        }, 10000);
        if (disposed) return;
        if (r && r.ok) {
          retryDelayMs = 0;
          roomFullNotified = false;
          relayInitializedRef.current = true;
          if (isRelayRejoinSync(r)) {
            wasRoomFull = false;
            relaySinceRef.current = Number(r.lastId) || 0;
            relayPeerSeenAtRef.current = 0;
            if (!connRef.current?.open) setOppConnected(false);
            relayTransport.dropTicks();
            sendRelayHi();
          } else {
            if (wasRoomFull) {
              wasRoomFull = false;
              sendRelayHi();
            }
            const lastId = Number(r.lastId);
            if (Number.isFinite(lastId) && lastId >= 0) {
              relaySinceRef.current = Math.max(relaySinceRef.current, lastId);
            }
            const list = Array.isArray(r.messages) ? r.messages : [];
            for (const item of list) {
              if (item && typeof item.id === 'number' && Number.isFinite(item.id)) {
                relaySinceRef.current = Math.max(relaySinceRef.current, item.id);
              }
              if (item && item.msg && typeof item.msg === 'object') {
                handleDataRef.current(item.msg, null);
              }
            }
          }
        } else if (r?.error === 'room_full') {
          relayTransport.reset();
          wasRoomFull = true;
          relayInitializedRef.current = false;
          relaySinceRef.current = 0;
          const hadRelayPeer = relayPeerSeenAtRef.current > 0;
          relayPeerSeenAtRef.current = 0;
          if (hadRelayPeer && !connRef.current?.open) setOppConnected(false);
          retryDelayMs = nextRoomFullRetryDelayMs(retryDelayMs);
          if (!roomFullNotified && !disposed) {
            roomFullNotified = true;
            setStatusText(trRef.current('auto.train.roomCodeTaken'));
            pushToast(trRef.current('auto.train.roomCodeTaken'), 'warn');
          }
        } else if (!r || r?.error === 'network' || r?.error === 'timeout' || r?.error === 'rate_limited' || r?.error === 'server_error' || (typeof r?.httpStatus === 'number' && (r.httpStatus === 429 || r.httpStatus >= 500))) {
          if (batch.length) relayTransport.requeueFailed(batch);
          retryDelayMs = retryDelayMs ? Math.min(8000, Math.round(retryDelayMs * 1.5)) : 1000;
        } else {
          retryDelayMs = 2000;
        }
      } catch {
        if (batch.length) relayTransport.requeueFailed(batch);
        retryDelayMs = retryDelayMs ? Math.min(8000, Math.round(retryDelayMs * 1.5)) : 1000;
      } finally {
        relayInflightRef.current = false;
      }
      if (!disposed) {
        const p2pOpen = Boolean(connRef.current?.open);
        const delay = retryDelayMs || (relayTransport.pendingCount() > 0 ? 200 : (p2pOpen ? 1400 : 650));
        scheduleNext(delay);
      }
    };

    relayFlushNowRef.current = () => {
      if (disposed) return;
      if (relayInflightRef.current) {
        scheduleNext(200);
        return;
      }
      if (relayTimerRef.current) { clearTimeout(relayTimerRef.current); relayTimerRef.current = null; }
      void flush();
    };

    sendRelayHi();
    void flush();

    return () => {
      disposed = true;
      if (relayTimerRef.current) { clearTimeout(relayTimerRef.current); relayTimerRef.current = null; }
      relayFlushNowRef.current = null;
      relayInitializedRef.current = false;
      relaySinceRef.current = 0;
      relayTransport.reset();
    };
  }, [mode, roomCode, peerNonce, relayTransport, sendPeer]);

  // Round clock runs independently of the camera RAF loop so camera loss never freezes countdown, bot pace, or round end.
  useEffect(() => {
    const tick = () => roundTickRef.current(performance.now());
    const id = window.setInterval(tick, 100);
    const onVis = () => { if (!document.hidden) tick(); };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, []);

  useEffect(() => {
    const activeRound = roundPhase === 'countdown' || roundPhase === 'active';
    setTelegramClosingConfirmation(activeRound);
    return () => setTelegramClosingConfirmation(false);
  }, [roundPhase]);

  useEffect(() => {
    const activeRound = roundPhase === 'countdown' || roundPhase === 'active';
    setVerticalSwipesDisabled(activeRound);
    return () => setVerticalSwipesDisabled(false);
  }, [roundPhase]);

  useEffect(() => {
    const resumeFromBackground = () => {
      const now = Date.now();
      const hiddenAt = hiddenAtRef.current;
      hiddenAtRef.current = null;
      roundTickRef.current(performance.now());
      if (shouldResetRelayAfterBackground(hiddenAt, now)) {
        relaySinceRef.current = 0;
        relayInitializedRef.current = false;
        relayTransport.dropTicks();
      }
      relayFlushNowRef.current?.();
    };
    const onVisibility = () => {
      if (document.hidden) {
        hiddenAtRef.current = Date.now();
      } else {
        resumeFromBackground();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    const offActivated = onTelegramEvent('activated', resumeFromBackground);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      offActivated();
    };
  }, [relayTransport]);

  // Round timer & scoring tick driven by the dedicated round-clock interval
  roundTickRef.current = (nowPerf: number) => {
    const phase = roundPhaseRef.current;
    if (phase === 'countdown') {
      const rem = roundStartPerfRef.current - nowPerf;
      if (rem <= 0) {
        engineRef.current?.reset(false);
        prevEngineRepsRef.current = 0;
        prevCurSetRef.current = 0;
        milestonesRef.current = new Set();
        myRepsRef.current = 0;
        pushHud({ ...INITIAL_HUD, hintKey: 'ready' }, true);
        activeStartPerfRef.current = roundStartPerfRef.current;
        lastOppScorePerfRef.current = nowPerf;
        lastTimeLeftRef.current = 60;
        setTimeLeft(60);
        setCountdownNum(null);
        setRoundPhaseBoth('active');
        playTone(660, 1320, 0.25, 0.2);
        playStartCue();
        return;
      }
      const sec = Math.max(1, Math.ceil(rem / 1000));
      if (sec !== lastCountdownSecRef.current) {
        lastCountdownSecRef.current = sec;
        setCountdownNum(sec);
        playTone(640, 640, 0.07, 0.14);
        playCountdownTick();
      }
      return;
    }
    if (phase === 'active') {
      if (botMatchRef.current && botScheduleRef.current.length > 0) {
        const elapsed = Math.max(0, Math.min(60000, nowPerf - activeStartPerfRef.current));
        const sched = botScheduleRef.current;
        let nextIdx = botRepIdxRef.current;
        while (nextIdx < sched.length && sched[nextIdx] <= elapsed) nextIdx++;
        if (nextIdx !== botRepIdxRef.current) {
          botRepIdxRef.current = nextIdx;
          oppRepsRef.current = nextIdx;
          setOppReps(nextIdx);
        }
      }
      if (nowPerf >= roundEndPerfRef.current) {
        sendPeer({ t: 'final', n: myRepsRef.current });
        setRoundPhaseBoth('finished');
        setTimeLeft(0);
        playTone(520, 880, 0.3, 0.18);
        playFinishCue();
        if (oppFinishedRef.current || !connRef.current?.open) {
          finalizeRoundRef.current({ reason: 'time' });
        } else {
          endWaitTimerRef.current = setTimeout(() => {
            endWaitTimerRef.current = null;
            finalizeRoundRef.current({ reason: 'time' });
          }, 1800);
        }
        return;
      }
      const secLeft = Math.max(0, Math.ceil((roundEndPerfRef.current - nowPerf) / 1000));
      if (secLeft !== lastTimeLeftRef.current) {
        lastTimeLeftRef.current = secLeft;
        setTimeLeft(secLeft);
        if (secLeft <= 10 && secLeft > 0) playTone(secLeft <= 3 ? 920 : 740, 740, 0.05, 0.1);
      }
      if (nowPerf - lastNetSentRef.current > 350) {
        lastNetSentRef.current = nowPerf;
        sendPeer({ t: 'n', n: myRepsRef.current });
      }
    }
  };

  // Start 60s round (5s countdown). Non-bot P2P binds a server match and waits for guest join before host countdown.
  const it = useCallback((fromRemote = false, remoteMatchId?: string) => {
    if (roundPhaseRef.current === 'countdown' || roundPhaseRef.current === 'active') return;
    if (hostWaitingBoundRef.current) return;
    const duelLike = modeRef.current === 'duel' || modeRef.current === 'ranked';
    const isBotRound = botMatchRef.current === true;
    const connOpen = Boolean(connRef.current?.open);
    const relayLinkOpen = modeRef.current === 'duel' && (Date.now() - relayPeerSeenAtRef.current < 15000);
    if (duelLike && !connOpen && !isBotRound && !relayLinkOpen) {
      setStatusText(trRef.current('auto.train.connectToDuelFirst', undefined, 'Подключись к сопернику, чтобы начать дуэль'));
      return;
    }
    if (isBotRound) botRepIdxRef.current = 0;
    if (!cameraOnRef.current && !fromRemote) {
      setStatusText(trRef.current('auto.train.enableCamForBody', undefined, 'Сначала включи камеру — Огурчик должен видеть тело'));
      pushToast(trRef.current('auto.train.enableCamBeforeRound', undefined, 'Включи камеру перед стартом раунда'), 'warn');
      return;
    }

    const beginCountdown = (sendStart = true) => {
      if (duelLike && !isBotRound && !isValidMatchId(duelMatchIdRef.current)) return;
      preRoundStatsRef.current = {
        xp: Number(profileRef.current?.xp ?? 0),
        coins: Number(profileRef.current?.coins ?? 0),
        streak: Number(profileRef.current?.streakCurrent ?? 0),
      };
      unlockAudio();
      clearRoundTimers();
      clearEloPoll();
      setDuelResult(null);
      setFinishOpen(false);
      finishOpenRef.current = false;
      engineRef.current?.reset(false);
      prevEngineRepsRef.current = 0;
      prevCurSetRef.current = 0;
      milestonesRef.current = new Set();
      myRepsRef.current = 0;
      startedAtRef.current = null;
      oppRepsRef.current = 0;
      oppFinishedRef.current = false;
      roundFinalizedRef.current = false;
      leaverSentRef.current = false;
      duelSettledRef.current = false;
      pollDuelNowRef.current = null;
      roundWorkoutSentRef.current = false;
      pendingBotReportRef.current = null;
      pendingPvpReportRef.current = null;
      exitBotSentRef.current = false;
      exitPvpFinalSentRef.current = false;
      workoutClientIdRef.current = genUuid();
      activeStartPerfRef.current = 0;
      lastOppScorePerfRef.current = 0;
      setOppReps(0);
      setOppReady(false);
      setMyReady(true);
      setSurrenderConfirm(false);
      pushHud({ ...INITIAL_HUD, hintKey: 'ready' }, true);
      const now = performance.now();
      roundStartPerfRef.current = now + 5000;
      roundEndPerfRef.current = now + 65000;
      lastCountdownSecRef.current = 5;
      lastTimeLeftRef.current = 60;
      setCountdownNum(5);
      setTimeLeft(60);
      setRoundPhaseBoth('countdown');
      sendPeer({ t: 'n', n: 0 });
      if (sendStart && duelLike && !isBotRound && isHostRoundRef.current && !fromRemote) {
        sendPeer({ t: 'start', ex: exRef.current, mid: duelMatchIdRef.current });
      }
      if (!cameraOnRef.current && fromRemote) {
        pushToast(trRef.current('auto.train.roundStartsEnableCam', undefined, 'Раунд стартует! Быстрее включи камеру'), 'warn');
      }
      playTone(640, 640, 0.07, 0.14);
      playCountdownTick();
    };
    beginCountdownRef.current = (sendStart = true) => beginCountdown(sendStart);

    if (duelLike && !isBotRound) {
      if (roundStartInflightRef.current) return;
      const stake = modeRef.current === 'ranked';
      const isMatchCreator = isHostRoundRef.current;
      let candidateMid: string;
      if (isMatchCreator) {
        candidateMid = genUuid();
      } else {
        if (!isValidMatchId(remoteMatchId)) {
          setStatusText(trRef.current('common.networkError'));
          pushToast(trRef.current('common.networkError'), 'warn');
          return;
        }
        candidateMid = remoteMatchId;
      }

      if (autoStartTimerRef.current) { clearTimeout(autoStartTimerRef.current); autoStartTimerRef.current = null; }
      const seq = ++roundStartSeqRef.current;
      roundStartInflightRef.current = true;
      duelMatchIdRef.current = candidateMid;
      ticketSessionIdRef.current = null;
      ticketSessionPromiseRef.current = null;
      const candidateSessionId = isMatchCreator && stake ? genUuid() : null;
      const trackedPromise = Promise.resolve().then(async () => {
        if (isMatchCreator) {
          return createDuelMatch({
            ex: exRef.current,
            matchId: candidateMid,
            ...(candidateSessionId ? { sessionId: candidateSessionId } : {}),
            stake,
          });
        }
        let r: any = await joinDuelMatch({ matchId: candidateMid, ex: exRef.current, stake });
        for (let attempt = 1; attempt < 3 && !isJoinStatusAcceptable(r) && isTransientMatchJoinError(r); attempt++) {
          if (unmountedRef.current || seq !== roundStartSeqRef.current) break;
          await new Promise<void>((resolve) => setTimeout(resolve, 600));
          if (unmountedRef.current || seq !== roundStartSeqRef.current) break;
          r = await joinDuelMatch({ matchId: candidateMid, ex: exRef.current, stake });
        }
        return r;
      });
      duelMatchPromiseRef.current = { key: `${isMatchCreator ? 'create' : 'join'}:${candidateMid}`, promise: trackedPromise };

      void (async () => {
        try {
          const r = await trackedPromise;
          if (unmountedRef.current || seq !== roundStartSeqRef.current) {
            const orphanSid = r && typeof r.sessionId === 'string' && r.sessionId
              ? r.sessionId
              : candidateSessionId;
            if (orphanSid) void refundDuelTicket(orphanSid);
            return;
          }
          const readyToBind = isMatchCreator ? Boolean(r && r.ok) : isJoinStatusAcceptable(r);
          if (!readyToBind) {
            const refundSid = r && typeof r.sessionId === 'string' && r.sessionId
              ? r.sessionId
              : candidateSessionId;
            if (!isMatchCreator && remoteMatchId) sendPeer({ t: 'join_failed', mid: candidateMid, reason: typeof r?.error === 'string' ? r.error.slice(0, 40) : 'network' });
            resetDuelMatchBinding();
            if (refundSid) void refundDuelTicket(refundSid);
            setRoundPhaseBoth('idle');
            if (r?.error === 'no_duel_tickets') {
              setShopOpen(true);
              pushToast(trRef.current('tickets.noTicketsToast'), 'info');
            } else {
              pushToast(trRef.current('common.networkError'), 'warn');
            }
            setStatusText(trRef.current('common.networkError'));
            return;
          }
          const boundMid = isValidMatchId(r.matchId) ? r.matchId : candidateMid;
          duelMatchIdRef.current = boundMid;
          ticketSessionIdRef.current = typeof r.sessionId === 'string' && r.sessionId ? r.sessionId : null;
          ticketSessionPromiseRef.current = null;
          matchBoundPerfRef.current = performance.now();
          if (isMatchCreator) {
            hostWaitingBoundRef.current = boundMid;
            roundStartInflightRef.current = false;
            setStatusText(trRef.current('auto.train.oppConfirmingMatch', undefined, 'Соперник подтверждает участие в матче…'));
            sendPeer({ t: 'start', ex: exRef.current, mid: boundMid });
            if (boundWaitTimerRef.current) clearTimeout(boundWaitTimerRef.current);
            boundWaitTimerRef.current = setTimeout(() => {
              boundWaitTimerRef.current = null;
              if (unmountedRef.current || hostWaitingBoundRef.current !== boundMid || roundPhaseRef.current !== 'idle') return;
              const hostSid = ticketSessionIdRef.current;
              const refundAttempt = hostSid ? refundDuelTicket(hostSid).catch(() => null) : Promise.resolve(null);
              void refundAttempt.then((rr: any) => {
                if (unmountedRef.current || hostWaitingBoundRef.current !== boundMid || roundPhaseRef.current !== 'idle') return;
                if (rr?.error === 'match_already_started') {
                  if (boundWaitTimerRef.current) { clearTimeout(boundWaitTimerRef.current); boundWaitTimerRef.current = null; }
                  hostWaitingBoundRef.current = null;
                  beginCountdownRef.current(false);
                  return;
                }
                const confirmedRefund = Boolean(
                  rr && rr.ok === true && (rr.matchCancelled === true || (typeof rr.ticketsDelta === 'number' && rr.ticketsDelta > 0)),
                );
                resetDuelMatchBinding();
                setRoundPhaseBoth('idle');
                if (!confirmedRefund) void getDuelTickets();
                setStatusText(trRef.current('auto.train.oppConfirmTimeout', undefined, 'Соперник не подтвердил матч — ожидание отменено'));
              });
            }, 10_000);
          } else {
            sendPeer({ t: 'bound', mid: boundMid });
            beginCountdown(false);
          }
        } catch {
          if (!unmountedRef.current && seq === roundStartSeqRef.current) {
            const refundSid = candidateSessionId;
            if (!isMatchCreator && remoteMatchId) sendPeer({ t: 'join_failed', mid: candidateMid, reason: 'network' });
            resetDuelMatchBinding();
            if (refundSid) void refundDuelTicket(refundSid);
            setRoundPhaseBoth('idle');
            pushToast(trRef.current('common.networkError'), 'warn');
            setStatusText(trRef.current('common.networkError'));
          }
        } finally {
          if (duelMatchPromiseRef.current?.promise === trackedPromise) duelMatchPromiseRef.current = null;
          if (seq === roundStartSeqRef.current) roundStartInflightRef.current = false;
        }
      })();
      return;
    }

    beginCountdown(true);
  }, [clearEloPoll, clearRoundTimers, createDuelMatch, getDuelTickets, joinDuelMatch, playCountdownTick, pushHud, pushToast, refundDuelTicket, resetDuelMatchBinding, sendPeer, setRoundPhaseBoth, unlockAudio]);
  itRef.current = it;

  // Expose host start without sending duplicate start from guest auto actions
  const hostStartRound = () => {
    if ((modeRef.current === 'duel' || modeRef.current === 'ranked') && !botMatchRef.current && !isHostRoundRef.current) {
      if (autoStartTimerRef.current == null && !myReady) {
        sendPeer({ t: 'ready' });
      }
      setStatusText(trRef.current('auto.train.guestWaitHostNote', undefined, 'Ты в роли гостя — создатель комнаты запустит раунд.'));
      return;
    }
    itRef.current();
  };

  finalizeRoundRef.current = (opts) => {
    if (roundFinalizedRef.current || roundPhaseRef.current === 'idle') return;
    roundFinalizedRef.current = true;
    clearRoundTimers();
    if (endWaitTimerRef.current) { clearTimeout(endWaitTimerRef.current); endWaitTimerRef.current = null; }
    if (roundPhaseRef.current === 'active' || roundPhaseRef.current === 'countdown') setRoundPhaseBoth('finished');
    setSurrenderConfirm(false);
    setCountdownNum(null);
    setTimeLeft(0);

    const myScore = Math.max(0, myRepsRef.current | 0);
    const oppScore = Math.max(0, oppRepsRef.current | 0);
    const wasBot = botMatchRef.current;
    let outcome: 'win' | 'lose' | 'draw';
    if (opts?.forcedOutcome) outcome = opts.forcedOutcome;
    else outcome = myScore > oppScore ? 'win' : myScore < oppScore ? 'lose' : 'draw';

    let title = outcome === 'win'
      ? tr('auto.train.winTitleEmoji', undefined, 'Победа! 💪')
      : outcome === 'lose'
        ? tr('common.lose')
        : tr('auto.train.drawTitleBang', undefined, 'Ничья!');
    let subtitle = tr('auto.train.duelScore60s', { a: myScore, b: oppScore }, '{a} : {b} за 60 секунд');
    const isLocalSurrender = opts?.reason === 'surrender_me' || opts?.reason === 'surrender_me_offline';
    const isPeerSurrender = opts?.reason === 'surrender_opp';
    if (isLocalSurrender) {
      outcome = 'lose';
      title = tr('auto.train.surrenderMeTitle', undefined, 'Ты сдался');
      subtitle = tr('auto.train.surrenderMeSub', undefined, 'В следующий раз держи темп до конца — Огурчик верит в тебя!');
    } else if (opts?.reason === 'surrender_opp') {
      outcome = 'win';
      title = tr('auto.train.surrenderOppTitle', undefined, 'Победа! Соперник сдался');
      subtitle = tr('auto.train.duelGoodFight', { a: myScore, b: oppScore }, '{a} : {b} — отличный бой!');
    } else if (opts?.reason === 'disconnect') {
      subtitle = tr('auto.train.disconnectScore', { a: myScore, b: oppScore }, 'Соперник отключился. Счёт на момент обрыва: {a} : {b}');
    }

    const exNow = exRef.current;
    const quality = engineRef.current?.qualityPct ? engineRef.current.qualityPct() : 100;
    const bestSet = engineRef.current?.bestSet || myScore;
    const nowPerf = performance.now();
    const endPerf = roundEndPerfRef.current ? Math.min(nowPerf, roundEndPerfRef.current) : nowPerf;
    const activeSec = activeStartPerfRef.current ? Math.max(0, (endPerf - activeStartPerfRef.current) / 1000) : 0;
    const rawDurationSec = Math.max(1, Math.round(activeSec));
    const durationSec = isLocalSurrender
      ? Math.min(300, rawDurationSec)
      : Math.min(300, Math.max(40, rawDurationSec));
    const roundToken = roundStartPerfRef.current;
    const isCurrentRound = () => !unmountedRef.current && roundStartPerfRef.current === roundToken;

    setDuelResult({
      outcome, title, subtitle: opts?.reason === 'disconnect' ? subtitle : tr('auto.train.techPctSuffix', { sub: subtitle, q: quality }, '{sub} · техника {q}%'),
      myScore, oppScore, confirmed: false, eloPending: true, eloFailed: false,
      isBot: wasBot,
      dailyFree: wasBot && dailyFreeBotRef.current,
    });
    if (outcome === 'win') { mascotSay('win'); haptic('success'); } else if (outcome === 'lose') { mascotSay('lose'); }

    if (!roundWorkoutSentRef.current && myScore >= 1 && activeSec >= 5) {
      roundWorkoutSentRef.current = true;
      const workoutClientId = workoutClientIdRef.current || (workoutClientIdRef.current = genUuid());
      recordWorkout({
        exercise: exNow, reps: myScore, bestSet,
        durationSec: computeWorkoutDurationSec(exNow, myScore, activeSec * 1000), context: modeRef.current === 'ranked' ? 'ranked' : 'duel',
        clientId: workoutClientId,
      }, { silent: true }).then(() => {}).catch(() => {});
    }

    const roomKey = roomKeyRef.current || sanitizeRoomKey('goypadal-' + roomCode);
    const sid = ticketSessionIdRef.current || null;
    const args = {
      room: roomKey, ex: exNow, myScore, oppScore, oppPid: oppPidRef.current || undefined,
      sessionId: sid, matchId: duelMatchIdRef.current, durationSec,
      surrender: isLocalSurrender,
      settleTimeout: opts?.reason === 'disconnect',
    };
    const mergeServerScores = (prev: DuelResultState, r: any, confirmed: boolean): DuelResultState => {
      const srvMy = typeof r?.myScore === 'number' && Number.isFinite(r.myScore) ? Math.max(0, Math.round(r.myScore)) : prev.myScore;
      const rawOpp = r?.oppScore ?? r?.botScore;
      const srvOpp = typeof rawOpp === 'number' && Number.isFinite(rawOpp) ? Math.max(0, Math.round(rawOpp)) : prev.oppScore;
      const nextOutcome = isLocalSurrender
        ? 'lose'
        : r?.myResult === 'win' || r?.myResult === 'lose' || r?.myResult === 'draw'
          ? r.myResult
          : srvMy > srvOpp ? 'win' : srvMy < srvOpp ? 'lose' : 'draw';
      const nextTitle = isLocalSurrender
        ? prev.title
        : nextOutcome === 'win'
          ? tr('auto.train.winTitleEmoji', undefined, 'Победа! 💪')
          : nextOutcome === 'lose' ? tr('common.lose') : tr('auto.train.drawTitleBang', undefined, 'Ничья!');
      return {
        ...prev,
        myScore: srvMy, oppScore: srvOpp, outcome: nextOutcome, title: nextTitle,
        ...(confirmed ? {
          confirmed: true, eloPending: false, eloFailed: false,
          delta: Number(r.delta) || 0,
          newElo: Number(r.newElo) || undefined,
          ticketsLeft: typeof r.duelTickets === 'number' ? r.duelTickets : prev.ticketsLeft,
          ticketsDelta: typeof r.ticketsDelta === 'number' ? r.ticketsDelta : prev.ticketsDelta,
        } : {}),
      };
    };
    const applyServer = (r: any) => {
      if (!isCurrentRound() || duelSettledRef.current) return true;
      if (r?.applied === true) {
        duelSettledRef.current = true;
        pendingBotReportRef.current = null;
        pendingPvpReportRef.current = null;
        pollDuelNowRef.current = null;
        clearEloPoll();
        setDuelResult((prev) => prev ? mergeServerScores(prev, r, true) : prev);
        return true;
      }
      if (r?.disputed || r?.cancelled === true) {
        duelSettledRef.current = true;
        pendingBotReportRef.current = null;
        pendingPvpReportRef.current = null;
        pollDuelNowRef.current = null;
        clearEloPoll();
        setDuelResult((prev) => prev ? {
          ...prev,
          eloPending: false, eloFailed: true, confirmed: false,
          ticketsLeft: typeof r.duelTickets === 'number' ? r.duelTickets : prev.ticketsLeft,
          ticketsDelta: typeof r.ticketsDelta === 'number' ? r.ticketsDelta : prev.ticketsDelta,
        } : prev);
        return true;
      }
      return false;
    };

    if (wasBot) {
      const botArgs = {
        sessionId: ticketSessionIdRef.current || '',
        ex: exNow, myScore, botScore: oppScore, durationSec, surrender: isLocalSurrender,
      };
      pendingBotReportRef.current = botArgs;
      const botDeadlinePerf = performance.now() + 80_000;
      let botDelay = 1600;
      const failBotReport = () => {
        if (!isCurrentRound() || duelSettledRef.current) return;
        duelSettledRef.current = true;
        pendingBotReportRef.current = null;
        setDuelResult((prev) => prev ? { ...prev, eloPending: false, eloFailed: true } : prev);
        void getDuelTickets();
      };
      const scheduleBotAttempt = (delay: number) => {
        if (!isCurrentRound() || duelSettledRef.current) return;
        if (eloPollRef.current) clearTimeout(eloPollRef.current);
        eloPollRef.current = setTimeout(() => {
          eloPollRef.current = null;
          void runBotAttempt();
        }, delay);
      };
      const runBotAttempt = async (): Promise<void> => {
        if (!isCurrentRound() || duelSettledRef.current) return;
        if (performance.now() >= botDeadlinePerf) { failBotReport(); return; }
        try {
          const r: any = await reportBotDuel(botArgs);
          if (applyServer(r)) return;
        } catch {
          // transient network failure — keep retrying until deadline
        }
        if (!isCurrentRound() || duelSettledRef.current) return;
        if (performance.now() >= botDeadlinePerf) { failBotReport(); return; }
        scheduleBotAttempt(botDelay);
        botDelay = Math.min(6000, Math.round(botDelay * 1.5));
      };
      void runBotAttempt();
      return;
    }

    let refundRequested = false;
    const failWithRefund = () => {
      if (!isCurrentRound() || duelSettledRef.current) return;
      duelSettledRef.current = true;
      pendingPvpReportRef.current = null;
      pollDuelNowRef.current = null;
      clearEloPoll();
      setDuelResult((prev) => prev ? { ...prev, eloPending: false, eloFailed: true } : prev);
      if (sid && !refundRequested) {
        refundRequested = true;
        void refundDuelTicket(sid).then((rr: any) => {
          if (rr && typeof rr.duelTickets === 'number' && isCurrentRound()) {
            setDuelResult((prev) => prev ? { ...prev, ticketsLeft: rr.duelTickets } : prev);
          }
        });
      }
    };

    const submitOnPoll = !isPeerSurrender;
    pendingPvpReportRef.current = { ...args, submit: submitOnPoll };
    const pollBasePerf = matchBoundPerfRef.current || roundStartPerfRef.current;
    const pollDeadlinePerf = pollBasePerf + 80_000;
    let pollInFlight = false;
    const scheduleNext = (delay: number) => {
      if (!isCurrentRound() || duelSettledRef.current) return;
      if (eloPollRef.current) clearTimeout(eloPollRef.current);
      eloPollRef.current = setTimeout(() => {
        eloPollRef.current = null;
        void runCheck();
      }, delay);
    };
    let deadlineInFlight = false;
    let deadlineAttempts = 0;
    const deadlineHardStopPerf = pollDeadlinePerf + 100_000;
    const finishPollFailed = () => {
      if (!isCurrentRound() || duelSettledRef.current) return;
      duelSettledRef.current = true;
      pendingPvpReportRef.current = null;
      pollDuelNowRef.current = null;
      clearEloPoll();
      setDuelResult((prev) => prev ? { ...prev, eloPending: false, eloFailed: true } : prev);
      void getDuelTickets();
    };
    const handlePollDeadline = async (): Promise<void> => {
      if (deadlineInFlight || duelSettledRef.current || !isCurrentRound()) return;
      deadlineInFlight = true;
      try {
        const phaseStarted = Boolean(
          duelMatchIdRef.current &&
          (startedAtRef.current || activeStartPerfRef.current || roundPhaseRef.current === 'active' || roundPhaseRef.current === 'finished')
        );
        if (shouldRefundOnPollError(phaseStarted)) {
          failWithRefund();
          return;
        }
        let retryable = false;
        try {
          const r: any = await reportDuel({
            ...args, myScore, oppScore: oppRepsRef.current, submit: true, settleTimeout: true, surrender: false,
          });
          if (applyServer(r)) return;
          retryable = shouldRetrySettleTimeout(r);
        } catch {
          retryable = true;
        }
        if (!isCurrentRound() || duelSettledRef.current) return;
        deadlineAttempts += 1;
        if (retryable && deadlineAttempts < 12 && performance.now() < deadlineHardStopPerf) {
          scheduleNext(5000);
          return;
        }
        finishPollFailed();
      } finally {
        deadlineInFlight = false;
      }
    };
    const runCheck = async (): Promise<void> => {
      if (pollInFlight || duelSettledRef.current || !isCurrentRound()) return;
      if (eloPollRef.current) { clearTimeout(eloPollRef.current); eloPollRef.current = null; }
      if (performance.now() >= pollDeadlinePerf) { void handlePollDeadline(); return; }
      pollInFlight = true;
      try {
        const r: any = await reportDuel({ ...args, myScore, oppScore: oppRepsRef.current, submit: submitOnPoll });
        if (applyServer(r)) return;
        if (r?.error && !shouldRetryReportOnError(r.error)) {
          await handlePollDeadline();
          return;
        }
      } catch {
        // transient network failure — retry until deadline
      } finally {
        pollInFlight = false;
      }
      if (!isCurrentRound() || duelSettledRef.current) return;
      if (performance.now() >= pollDeadlinePerf) { void handlePollDeadline(); return; }
      scheduleNext(2500);
    };
    pollDuelNowRef.current = () => { void runCheck(); };
    void runCheck();
  };

  handleDataRef.current = (raw: unknown, conn: DataConnection | null) => {
    if (modeRef.current === 'duel') {
      if (conn !== null && connRef.current !== conn) return;
      if (conn === null) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
        const rmsg = raw as Record<string, unknown>;
        if (!isAllowedRelayControlMessage(String(rmsg.t || ''), rmsg.mid, duelMatchIdRef.current)) return;
      }
      const clean = relayTransport.acceptIncoming(raw);
      if (!clean) return;
      raw = clean;
      if (conn === null) {
        const msg = clean as Record<string, unknown>;
        const t = String(msg.t || '');
        const boundMid = duelMatchIdRef.current;
        if ((t === 'n' || t === 'final' || t === 'surrender') && !matchesDuelMid(msg.mid, boundMid, boundMid !== null)) return;
        relayPeerSeenAtRef.current = Date.now();
        if (!connRef.current?.open) {
          setOppConnected(true);
          setConnState('connected');
          setStatusText(trRef.current('auto.train.oppOnline', undefined, 'Соперник на связи!'));
        }
      }
    } else if (!raw || typeof raw !== 'object' || connRef.current !== conn) return;
    const e = raw as Record<string, any>;
    switch (e.t) {
      case 'hi': {
        setOppName(String(e.name || '').slice(0, 24));
        setOppAvatar(resolveAvatarSrc(e.avk, e.av));
        if (Number.isFinite(e.r)) setOppElo(Math.max(0, Math.min(4000, e.r | 0)));
        oppPidRef.current = typeof e.pid === 'string' && e.pid ? e.pid : null;
        if (typeof e.room === 'string' && e.room.trim()) roomKeyRef.current = sanitizeRoomKey(e.room);
        if (roundPhaseRef.current === 'idle' && modeRef.current === 'duel' && isHostRoundRef.current) {
          setStatusText(oppReady
            ? tr('auto.train.oppReadyToStart', undefined, 'Соперник готов — можно стартовать!')
            : tr('auto.train.oppOnlinePressStart', undefined, 'Соперник на связи! Нажми «Старт раунда»'));
        }
        break;
      }
      case 'n': {
        if (roundFinalizedRef.current || (roundPhaseRef.current !== 'active' && roundPhaseRef.current !== 'countdown')) break;
        const boundMid = duelMatchIdRef.current;
        if (!matchesDuelMid(e.mid, boundMid, boundMid !== null)) break;
        const nowPerf = performance.now();
        const endPerf = roundEndPerfRef.current ? Math.min(nowPerf, roundEndPerfRef.current) : nowPerf;
        const startAnchor = activeStartPerfRef.current || roundStartPerfRef.current;
        const elapsedSec = startAnchor ? Math.max(0, (endPerf - startAnchor) / 1000) : 0;
        if (!isPlausibleP2PScore(e.n, elapsedSec)) break;
        if (!isPlausibleScoreDelta(oppRepsRef.current, e.n, Math.max(0, nowPerf - (lastOppScorePerfRef.current || startAnchor)))) break;
        if (e.n <= oppRepsRef.current) break;
        oppRepsRef.current = e.n;
        lastOppScorePerfRef.current = nowPerf;
        setOppReps(e.n);
        break;
      }
      case 'ready': {
        setOppReady(true);
        break;
      }
      case 'start': {
        if (roundPhaseRef.current === 'countdown' || roundPhaseRef.current === 'active') break;
        if (roundStartInflightRef.current || hostWaitingBoundRef.current) break;
        if (!isValidMatchId(e.mid)) {
          if (modeRef.current === 'ranked') setStatusText(tr('common.networkError'));
          break;
        }
        if (duelMatchIdRef.current === e.mid && roundFinalizedRef.current) break;
        if (isExercise(e.ex) && e.ex !== exRef.current) {
          engineRef.current?.setExercise(e.ex);
          setEx(e.ex);
          exRef.current = e.ex;
        }
        searchingRef.current = false;
        setSearching(false);
        clearSearchClock();
        setDuelResult(null);
        itRef.current(true, e.mid);
        break;
      }
      case 'bound': {
        if (!isValidMatchId(e.mid)) break;
        if (!isHostRoundRef.current || hostWaitingBoundRef.current !== e.mid) break;
        if (roundPhaseRef.current !== 'idle' || duelMatchIdRef.current !== e.mid) break;
        if (boundWaitTimerRef.current) { clearTimeout(boundWaitTimerRef.current); boundWaitTimerRef.current = null; }
        hostWaitingBoundRef.current = null;
        beginCountdownRef.current(false);
        break;
      }
      case 'join_failed': {
        if (!isValidMatchId(e.mid)) break;
        if (!isHostRoundRef.current || hostWaitingBoundRef.current !== e.mid) break;
        if (roundPhaseRef.current !== 'idle') break;
        const sid = ticketSessionIdRef.current;
        resetDuelMatchBinding();
        if (sid) void refundDuelTicket(sid);
        setRoundPhaseBoth('idle');
        if (e.reason === 'no_duel_tickets') {
          pushToast(tr('tickets.noTicketsToast'), 'info');
          setStatusText(tr('tickets.noTicketsToast'));
        } else {
          pushToast(tr('common.networkError'), 'warn');
          setStatusText(tr('common.networkError'));
        }
        break;
      }
      case 'final': {
        if (roundFinalizedRef.current && duelSettledRef.current) break;
        if (roundPhaseRef.current !== 'active' && roundPhaseRef.current !== 'finished' && roundPhaseRef.current !== 'countdown') break;
        const boundMid = duelMatchIdRef.current;
        if (!matchesDuelMid(e.mid, boundMid, boundMid !== null)) break;
        const nowPerf = performance.now();
        const endPerf = roundEndPerfRef.current ? Math.min(nowPerf, roundEndPerfRef.current) : nowPerf;
        const startAnchor = activeStartPerfRef.current || roundStartPerfRef.current;
        const elapsedSec = startAnchor ? Math.max(0, (endPerf - startAnchor) / 1000) : 0;
        if (!isPlausibleP2PScore(e.n, elapsedSec)) break;
        if (e.n >= oppRepsRef.current) {
          if (!isPlausibleScoreDelta(oppRepsRef.current, e.n, Math.max(0, nowPerf - (lastOppScorePerfRef.current || startAnchor)))) break;
          oppRepsRef.current = e.n;
          lastOppScorePerfRef.current = nowPerf;
          setOppReps(e.n);
        }
        oppFinishedRef.current = true;
        if (roundFinalizedRef.current) {
          if (!duelSettledRef.current) pollDuelNowRef.current?.();
        } else if (roundPhaseRef.current === 'finished') {
          finalizeRoundRef.current({ reason: 'time' });
        }
        break;
      }
      case 'surrender': {
        const boundMid = duelMatchIdRef.current;
        if (!matchesDuelMid(e.mid, boundMid, boundMid !== null)) break;
        if (roundPhaseRef.current === 'active' && activeStartPerfRef.current && e.n !== undefined) {
          const nowPerf = performance.now();
          const endPerf = roundEndPerfRef.current ? Math.min(nowPerf, roundEndPerfRef.current) : nowPerf;
          const elapsedSec = Math.max(0, (endPerf - activeStartPerfRef.current) / 1000);
          if (isPlausibleP2PScore(e.n, elapsedSec) && e.n > oppRepsRef.current
              && isPlausibleScoreDelta(oppRepsRef.current, e.n, Math.max(0, nowPerf - (lastOppScorePerfRef.current || activeStartPerfRef.current)))) {
            oppRepsRef.current = e.n;
            lastOppScorePerfRef.current = nowPerf;
            setOppReps(e.n);
          }
        }
        if (roundPhaseRef.current === 'countdown' || roundPhaseRef.current === 'active') {
          setRoundPhaseBoth('finished');
          sendPeer({ t: 'final', n: myRepsRef.current });
          finalizeRoundRef.current({ forcedOutcome: 'win', reason: 'surrender_opp' });
        }
        break;
      }
      case 'emo': {
        if (typeof e.e === 'string' && EMOS.includes(e.e)) {
          const nowMs = Date.now();
          if (nowMs - lastEmoShownRef.current > 100) {
            lastEmoShownRef.current = nowMs;
            spawnEmoji(e.e);
          }
        }
        break;
      }
      default: break;
    }
  };

  const surrenderRound = () => {
    if (roundPhaseRef.current !== 'countdown' && roundPhaseRef.current !== 'active') return;
    if (!surrenderConfirm) {
      setSurrenderConfirm(true);
      if (surrenderTimerRef.current) clearTimeout(surrenderTimerRef.current);
      surrenderTimerRef.current = setTimeout(() => setSurrenderConfirm(false), 3500);
      return;
    }
    if (surrenderTimerRef.current) clearTimeout(surrenderTimerRef.current);
    setSurrenderConfirm(false);
    const hadLink = Boolean(connRef.current?.open || duelMatchIdRef.current || relayPeerSeenAtRef.current > 0);
    sendPeer({ t: 'surrender', n: myRepsRef.current });
    sendPeer({ t: 'final', n: myRepsRef.current });
    const isSurrenderReason = hadLink || botMatchRef.current;
    finalizeRoundRef.current({ forcedOutcome: 'lose', reason: isSurrenderReason ? 'surrender_me' : 'surrender_me_offline' });
  };

  const guestReady = () => {
    if (!oppConnected) return;
    setMyReady(true);
    sendPeer({ t: 'ready' });
  };

  const sendEmoji = (e: string) => {
    const nowMs = Date.now();
    if (nowMs - lastEmoSentRef.current < 500) return;
    lastEmoSentRef.current = nowMs;
    sendPeer({ t: 'emo', e });
    spawnEmoji(e);
  };

  const startBotMatch = useCallback(async () => {
    if (botMatchRef.current || botStartInflightRef.current || unmountedRef.current) return;
    if (modeRef.current !== 'ranked') return;
    const hasReusableAttempt = Boolean(selectReusableBotSession(
      botStartAttemptRef.current || readStoredBotStartAttempt(), exRef.current, dailyDuelRef.current, Date.now(),
    ));
    if (!hasReusableAttempt && (profileRef.current?.duelTickets ?? 0) <= 0 && !dailyDuelRef.current) {
      cancelSearch();
      setShopOpen(true);
      pushToast(trRef.current('tickets.noTicketsToast'), 'info');
      return;
    }
    botStartInflightRef.current = true;
    try {
      searchGenRef.current += 1;
      searchCancelRef.current = true;
      clearSearchClock();
      const tp = tempPeerRef.current;
      tempPeerRef.current = null;
      if (tp && tp !== peerRef.current) { try { tp.destroy(); } catch { /* ignore */ } }
      destroyConnAndPeer();
      searchingRef.current = false;
      setSearching(false);
      setConnState('idle');

      const botEloHint = myEloRef.current;
      botScheduleRef.current = [];
      botRepIdxRef.current = 0;
      const exNow = exRef.current;
      const useDailyBot = dailyDuelRef.current;
      const nowMs = Date.now();
      const savedAttempt = botStartAttemptRef.current || readStoredBotStartAttempt();
      const reusable = selectReusableBotSession(savedAttempt, exNow, useDailyBot, nowMs);
      const sessionId = reusable ? reusable.sessionId : genUuid();
      const attempt: BotStartAttempt = {
        sessionId, ex: exNow, daily: useDailyBot, savedAt: reusable ? reusable.savedAt : nowMs,
      };
      botStartAttemptRef.current = attempt;
      writeStoredBotStartAttempt(attempt);
      const clearBotAttempt = () => {
        botStartAttemptRef.current = null;
        writeStoredBotStartAttempt(null);
      };

      dailyFreeBotRef.current = false;
      let r: any;
      try {
        r = useDailyBot
          ? await startDailyBotSession({ sessionId, ex: exNow, botElo: botEloHint })
          : await startDuelSession({ sessionId, ex: exNow, isBot: true, botElo: botEloHint });
      } catch {
        r = { ok: false, error: 'network' };
      }
      if (unmountedRef.current) return;
      if (!r || !r.ok) {
        if (!isTransientBotStartFailure(r)) clearBotAttempt();
        ticketSessionIdRef.current = null;
        ticketSessionPromiseRef.current = null;
        if (r?.error === 'daily_bot_limit') {
          pushToast(trRef.current('train.botLimitToast'), 'warn');
          setRoundPhaseBoth('idle');
          return;
        }
        if (r?.error === 'no_duel_tickets') {
          setShopOpen(true);
          pushToast(trRef.current('tickets.noTicketsToast'), 'info');
        } else {
          pushToast(trRef.current('common.networkError'), 'warn');
        }
        setRoundPhaseBoth('idle');
        return;
      }

      const serverSchedule = sanitizeBotSchedule(r.schedule);
      if (!serverSchedule) {
        clearBotAttempt();
        const failedSid = typeof r.sessionId === 'string' && r.sessionId ? r.sessionId : sessionId;
        if (!useDailyBot) void refundDuelTicket(failedSid);
        botMatchRef.current = false;
        setIsBotMatch(false);
        dailyFreeBotRef.current = false;
        botScheduleRef.current = [];
        botRepIdxRef.current = 0;
        ticketSessionIdRef.current = null;
        ticketSessionPromiseRef.current = null;
        pushToast(trRef.current('common.networkError'), 'warn');
        setStatusText(trRef.current('common.networkError'));
        setRoundPhaseBoth('idle');
        return;
      }
      botScheduleRef.current = serverSchedule;
      if (useDailyBot) dailyFreeBotRef.current = true;

      ticketSessionIdRef.current = r.sessionId || sessionId;
      clearBotAttempt();
      ticketSessionPromiseRef.current = null;
      botMatchRef.current = true;
      setIsBotMatch(true);
      roomKeyRef.current = sanitizeRoomKey('bot-' + sessionId);
      oppPidRef.current = null;
      oppRepsRef.current = 0;
      oppFinishedRef.current = false;
      setOppReps(0);
      setOppReady(true);
      setOppElo(Number(r.botElo) || botEloHint);
      const rawBotPersona: unknown = r?.botPersona;
      const pid = isBotPersonaId(rawBotPersona) ? rawBotPersona : null;
      const botName = pid
        ? trRef.current(BOT_PERSONAS[pid].nameKey)
        : trRef.current('tickets.botName', undefined, 'Бот Огурчик');
      setOppName(botName);
      setOppAvatar(pid ? BOT_PERSONAS[pid].avatarSrc : null);
      roleRef.current = null;
      isHostRoundRef.current = true;
      setIsHostInRound(true);
      setOppConnected(true);
      setConnState('connected');
      setStatusText(trRef.current('tickets.botStatus', { name: botName }, 'Живой соперник не нашёлся — сразись с {name}!'));
      resetLocalCounter();
      setRoundPhaseBoth('idle');
      setDuelResult(null);

      if (!cameraOnRef.current) {
        const camOk = await startCamera();
        if (!camOk || unmountedRef.current) return;
      }
      itRef.current();
    } finally {
      botStartInflightRef.current = false;
    }
  }, [cancelSearch, clearSearchClock, destroyConnAndPeer, pushToast, refundDuelTicket, resetLocalCounter, setRoundPhaseBoth, startCamera, startDuelSession, startDailyBotSession]);
  startBotMatchRef.current = startBotMatch;

  // Ranked matchmaking: probe buckets -> queue host -> expand ELO spread
  const startSearch = useCallback(async () => {
    dailyFreeBotRef.current = false;
    if (searchingRef.current || unmountedRef.current) return;
    if ((profileRef.current?.duelTickets ?? 0) <= 0) {
      if (dailyDuelRef.current) {
        void startBotMatchRef.current();
        return;
      }
      setShopOpen(true);
      pushToast(trRef.current('tickets.noTicketsToast'), 'info');
      return;
    }
    if (!cameraOnRef.current) {
      setStatusText(trRef.current('auto.train.enableCamForRanked', undefined, 'Сначала включи камеру — в рейтинг играют только с подсчётом'));
      return;
    }
    unlockAudio();
    clearRoundTimers();
    destroyConnAndPeer();
    resetLocalCounter();
    setRoundPhaseBoth('idle');
    setDuelResult(null);
    setOppConnected(false);
    setOppName('');
    setOppAvatar(null);
    setOppElo(null);
    setOppReps(0);
    oppRepsRef.current = 0;
    roomKeyRef.current = '';
    botMatchRef.current = false;
    setIsBotMatch(false);
    botScheduleRef.current = [];
    botRepIdxRef.current = 0;
    ticketSessionIdRef.current = null;
    ticketSessionPromiseRef.current = null;

    const searchEx = exRef.current;
    const myElo = myEloRef.current;
    const NS = 'goypadal-q-' + searchEx + '-';
    const B = Math.max(0, Math.floor(myElo / 150));
    let rd = 0;
    let found = false;
    let botTriggered = false;

    const gen = ++searchGenRef.current;
    searchCancelRef.current = false;
    searchingRef.current = true;
    setSearching(true);
    setSearchAttempt(0);
    setSearchElapsed(0);
    clearSearchClock();
    const startedMs = Date.now();
    searchClockRef.current = setInterval(() => {
      if (gen !== searchGenRef.current) return;
      setSearchElapsed(Math.floor((Date.now() - startedMs) / 1000));
      if (!botTriggered && Date.now() - startedMs >= RANKED_BOT_FALLBACK_SEC * 1000) {
        if (gen !== searchGenRef.current || searchCancelRef.current || botMatchRef.current || found || connRef.current?.open || modeRef.current !== 'ranked') return;
        botTriggered = true;
        void startBotMatchRef.current();
      }
    }, 500);
    setStatusText(trRef.current('auto.train.searchingLevel', undefined, 'Ищем соперника твоего уровня…'));

    const cancelled = () => gen !== searchGenRef.current || searchCancelRef.current || unmountedRef.current || modeRef.current !== 'ranked';
    const sleep = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

    const makePeer = (id?: string, timeoutMs = 8000): Promise<Peer | null> => new Promise((resolve) => {
      let settled = false;
      let p: Peer;
      try { p = id ? new Peer(id, PEER_OPTIONS) : new Peer(PEER_OPTIONS); } catch { resolve(null); return; }
      const finish = (v: Peer | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try { p.removeListener('error', onError); } catch { /* ignore */ }
        resolve(v);
      };
      const onError = () => { try { p.destroy(); } catch { /* ignore */ } finish(null); };
      const timer = setTimeout(() => { try { p.destroy(); } catch { /* ignore */ } finish(null); }, timeoutMs);
      p.on('open', () => finish(p));
      p.on('error', onError);
    });

    const probe = (p: Peer, id: string): Promise<DataConnection | null> => new Promise((resolve) => {
      let done = false;
      let conn: DataConnection;
      try { conn = p.connect(id, { reliable: true }); } catch { resolve(null); return; }
      const finish = (v: DataConnection | null) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        clearInterval(poll);
        try { p.removeListener('error', onPeerErr); } catch { /* ignore */ }
        if (!v) { try { conn.close(); } catch { /* ignore */ } }
        resolve(v);
      };
      const onPeerErr = (err: any) => {
        if (err?.type === 'peer-unavailable' && (!err.message || String(err.message).includes(id))) finish(null);
      };
      const timer = setTimeout(() => finish(null), 4500);
      const poll = setInterval(() => { if (cancelled()) finish(null); }, 150);
      p.on('error', onPeerErr);
      conn.on('open', () => finish(conn));
      conn.on('error', () => finish(null));
    });

    while (!cancelled() && !found) {
      const spread = Math.min(1 + rd, 6);
      const buckets: number[] = [B];
      for (let i = 1; i <= spread; i++) { buckets.push(B - i, B + i); }
      const offsets = buckets.filter((b) => b >= 0);

      const p = await makePeer(undefined, 8000);
      if (cancelled()) { if (p) try { p.destroy(); } catch { /* ignore */ } break; }
      if (!p) { rd++; setSearchAttempt(rd); await sleep(1200); continue; }
      tempPeerRef.current = p;
      peerRef.current = p;

      for (const b of offsets) {
        if (cancelled() || connRef.current?.open) break;
        const id = NS + b;
        setStatusText(trRef.current('auto.train.searchLeagueElo', { elo: myElo }, 'Ищем соперника твоего уровня… проверяю лигу около {elo} ELO'));
        const conn = await probe(p, id);
        if (cancelled()) {
          if (conn) { try { conn.close(); } catch { /* ignore */ } }
          break;
        }
        if (conn) {
          found = true;
          tempPeerRef.current = null;
          roleRef.current = 'queueClient';
          isHostRoundRef.current = false;
          setIsHostInRound(false);
          roomKeyRef.current = sanitizeRoomKey(id);
          setupConnRef.current(conn, roomKeyRef.current);
          break;
        }
      }

      if (found || cancelled()) {
        if (!found && !cancelled()) { /* noop */ }
        if (!found && cancelled()) {
          if (tempPeerRef.current === p) {
            tempPeerRef.current = null;
            if (peerRef.current === p) { peerRef.current = null; try { p.destroy(); } catch { /* ignore */ } }
          }
        }
        break;
      }
      try { p.destroy(); } catch { /* ignore */ }
      if (peerRef.current === p) peerRef.current = null;

      const hostId = NS + String(B);
      const hp = await makePeer(hostId, 8000);
      if (cancelled()) { if (hp) try { hp.destroy(); } catch { /* ignore */ } break; }
      if (!hp) { rd++; setSearchAttempt(rd); await sleep(900); continue; }
      tempPeerRef.current = hp;
      peerRef.current = hp;
      roleRef.current = 'queueHost';
      isHostRoundRef.current = true;
      setIsHostInRound(true);
      roomKeyRef.current = sanitizeRoomKey(hp.id || hostId);

      const incBox: { current: DataConnection | null } = { current: null };
      const onIncoming = (c: DataConnection) => {
        if (incBox.current || cancelled()) {
          c.on('open', () => { try { c.close(); } catch { /* ignore */ } });
          return;
        }
        incBox.current = c;
        const drop = () => { if (incBox.current === c) incBox.current = null; };
        c.on('close', drop);
        c.on('error', drop);
      };
      hp.on('connection', onIncoming);
      setConnState('waiting');
      setStatusText(trRef.current('auto.train.queueActiveNearElo', undefined, 'Очередь активна — ждём соперника рядом с твоим ELO…'));
      const waitUntil = Date.now() + 5000 + Math.random() * 3000;
      while ((!incBox.current || !incBox.current.open) && !cancelled() && Date.now() < waitUntil) await sleep(200);
      try { (hp as any).removeListener('connection', onIncoming); } catch { /* ignore */ }

      if (cancelled()) {
        if (incBox.current) { try { incBox.current.close(); } catch { /* ignore */ } }
        if (tempPeerRef.current === hp) tempPeerRef.current = null;
        try { hp.destroy(); } catch { /* ignore */ }
        if (peerRef.current === hp) peerRef.current = null;
        break;
      }
      if (incBox.current && incBox.current.open) {
        found = true;
        tempPeerRef.current = null;
        setupConnRef.current(incBox.current, roomKeyRef.current);
        break;
      }
      try { hp.destroy(); } catch { /* ignore */ }
      tempPeerRef.current = null;
      if (peerRef.current === hp) peerRef.current = null;
      rd++;
      setSearchAttempt(rd);
      await sleep(800);
    }

    if (gen !== searchGenRef.current) return;
    clearSearchClock();
    if (!found) {
      searchingRef.current = false;
      setSearching(false);
    }
  }, [clearRoundTimers, clearSearchClock, destroyConnAndPeer, pushToast, resetLocalCounter, setRoundPhaseBoth, unlockAudio]);

  const prepareAnotherRound = () => {
    clearRoundTimers();
    setDuelResult(null);
    setOppReps(0);
    oppRepsRef.current = 0;
    setOppReady(false);
    setMyReady(false);
    setTimeLeft(60);
    setCountdownNum(null);
    setSurrenderConfirm(false);
    botMatchRef.current = false;
    setIsBotMatch(false);
    botScheduleRef.current = [];
    botRepIdxRef.current = 0;
    abandonDuelMatchBinding();
    workoutClientIdRef.current = null;
    setRoundPhaseBoth('idle');
    resetLocalCounter();
  };

  const restartRoomConnection = () => {
    clearRoundTimers();
    setDuelResult(null);
    setRoundPhaseBoth('idle');
    destroyConnAndPeer();
    setOppConnected(false);
    setPeerNonce((n) => n + 1);
  };

  const finishSet = async () => {
    if (recordedRef.current || finishing) return;
    const eng = engineRef.current;
    const myReps = Number(eng?.reps ?? hud.reps) || 0;
    const bestSet = Number(eng?.bestSet ?? hud.bestSet) || 0;
    const quality = eng?.qualityPct ? eng.qualityPct() : hud.qualityPct;
    const startMs = startedAtRef.current || Date.now();
    const durationSec = computeWorkoutDurationSec(ex, myReps, Date.now() - startMs);
    const key = finishKeyRef.current || genUuid();
    finishKeyRef.current = key;
    const context = mode === 'challenge' ? 'challenge' : mode === 'daily' ? 'daily' : 'free';
    const challengeCode = mode === 'challenge' ? chCode : undefined;
    recordedRef.current = true;
    setSummary({ reps: myReps, bestSet, qualityPct: quality, durationSec, rejected: false, saveFailed: false });
    setWorkoutResult(null);
    setCreatedChallenge(null);
    setRewardClaimed(false);
    setCalDone(false);
    setCopied(false);
    setManualSyncOk(false);
    finishOpenRef.current = true;
    setFinishOpen(true);
    if (myReps === 0) return;

    setFinishing(true);
    try {
      const outcome = await saveWorkoutWithFallback(
        { key, exercise: ex, reps: myReps, bestSet, durationSec, context, challengeCode },
        (args, opts) => recordWorkout(args as any, opts),
      );
      if (outcome.status === 'ok') {
        if (outcome.result) setWorkoutResult(outcome.result as WorkoutResult);
        setSummary((s) => (s ? { ...s, offline: false, rejected: false, saveFailed: false } : s));
      } else if (outcome.status === 'rejected') {
        setWorkoutResult(null);
        setSummary((s) => (s ? { ...s, offline: false, rejected: true, saveFailed: false } : s));
      } else if (outcome.status === 'failed') {
        setWorkoutResult(null);
        setSummary((s) => (s ? { ...s, offline: false, saveFailed: true, rejected: false } : s));
      } else {
        setWorkoutResult(null);
        setSummary((s) => (s ? { ...s, offline: true, rejected: false, saveFailed: false } : s));
      }
    } finally {
      setPendingCount(getPendingWorkouts().length);
      setRejectedCount(getRejectedWorkouts().length);
      setFinishing(false);
    }
  };

  const startAnotherSet = () => {
    setFinishOpen(false);
    finishOpenRef.current = false;
    finishKeyRef.current = '';
    setManualSyncOk(false);
    resetLocalCounter();
    if (!cameraOnRef.current) void startCamera();
  };

  const sendLeaverSurrenderKeepalive = useCallback((): boolean => {
    if (botMatchRef.current || leaverSentRef.current) return false;
    if (!shouldSendLeaverSurrender({
      mode: modeRef.current,
      roundPhase: roundPhaseRef.current,
      alreadyFinalized: roundFinalizedRef.current,
      duelMatchId: duelMatchIdRef.current,
      matchBoundOrStarted: Boolean(matchBoundPerfRef.current || activeStartPerfRef.current || startedAtRef.current),
    })) return false;
    const body = buildLeaverSurrenderPayload({
      matchId: duelMatchIdRef.current,
      myScore: myRepsRef.current,
      oppScore: oppRepsRef.current,
      durationSec: activeStartPerfRef.current ? Math.max(0, (performance.now() - activeStartPerfRef.current) / 1000) : 0,
      initData: getInitData(),
    });
    if (!body) return false;
    leaverSentRef.current = true;
    try {
      void fetch(`${SUPABASE_URL}/functions/v1/pb-api`, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: JSON.stringify(body),
        keepalive: true,
      }).catch(() => {});
    } catch { /* best effort */ }
    return true;
  }, []);

  const sendBotExitKeepalive = useCallback((): boolean => {
    if (!botMatchRef.current || duelSettledRef.current || exitBotSentRef.current) return false;
    const initData = getInitData();
    if (!initData) return false;
    let payload: Record<string, unknown> | null = null;
    if (pendingBotReportRef.current) {
      payload = { action: 'finish_bot_duel', ...pendingBotReportRef.current, initData };
    } else if ((roundPhaseRef.current === 'countdown' || roundPhaseRef.current === 'active') && ticketSessionIdRef.current) {
      const dur = activeStartPerfRef.current
        ? Math.max(0, Math.min(300, Math.round((performance.now() - activeStartPerfRef.current) / 1000)))
        : 0;
      payload = {
        action: 'finish_bot_duel',
        sessionId: ticketSessionIdRef.current,
        ex: exRef.current,
        myScore: Math.max(0, Math.min(250, Math.round(myRepsRef.current))),
        botScore: Math.max(0, Math.min(250, Math.round(oppRepsRef.current))),
        durationSec: dur,
        surrender: true,
        initData,
      };
    }
    if (!payload) return false;
    exitBotSentRef.current = true;
    try {
      void fetch(`${SUPABASE_URL}/functions/v1/pb-api`, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: JSON.stringify(payload),
        keepalive: true,
      }).catch(() => {});
    } catch { /* best effort */ }
    return true;
  }, []);

  const sendFinalizedPvpKeepalive = useCallback((): boolean => {
    if (botMatchRef.current || !roundFinalizedRef.current || duelSettledRef.current || exitPvpFinalSentRef.current || !pendingPvpReportRef.current) return false;
    const initData = getInitData();
    if (!initData) return false;
    exitPvpFinalSentRef.current = true;
    try {
      void fetch(`${SUPABASE_URL}/functions/v1/pb-api`, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: JSON.stringify({ action: 'report_duel', ...pendingPvpReportRef.current, initData }),
        keepalive: true,
      }).catch(() => {});
    } catch { /* best effort */ }
    return true;
  }, []);

  const sendExitKeepalives = useCallback(() => {
    sendLeaverSurrenderKeepalive();
    sendBotExitKeepalive();
    sendFinalizedPvpKeepalive();
  }, [sendBotExitKeepalive, sendFinalizedPvpKeepalive, sendLeaverSurrenderKeepalive]);
  sendLeaverExitKeepaliveRef.current = sendExitKeepalives;

  useEffect(() => {
    const onPageExit = () => { sendExitKeepalives(); };
    window.addEventListener('pagehide', onPageExit);
    window.addEventListener('beforeunload', onPageExit);
    return () => {
      window.removeEventListener('pagehide', onPageExit);
      window.removeEventListener('beforeunload', onPageExit);
    };
  }, [sendExitKeepalives]);

  const handleBack = () => {
    if (roundPhase === 'countdown' || roundPhase === 'active') {
      if (!backConfirm) {
        setBackConfirm(true);
        if (backTimerRef.current) clearTimeout(backTimerRef.current);
        backTimerRef.current = setTimeout(() => setBackConfirm(false), 4500);
        return;
      }
      sendExitKeepalives();
      sendPeer({ t: 'surrender', n: myRepsRef.current });
    }
    sendFinalizedPvpKeepalive();
    searchGenRef.current += 1;
    searchCancelRef.current = true;
    stopCamera();
    destroyConnAndPeer();
    go(mode === 'duel' || mode === 'ranked' ? '/duel' : '/');
  };
  handleBackRef.current = handleBack;

  useEffect(() => {
    const onTgBack = () => { handleBackRef.current(); };
    window.addEventListener('pb-telegram-back', onTgBack);
    return () => window.removeEventListener('pb-telegram-back', onTgBack);
  }, []);

  // Full unmount cleanup — camera tracks, RAF, peers, timers (audio cleaned up in useAudioFeedback, shared model stays alive)
  useEffect(() => {
    return () => {
      sendLeaverExitKeepaliveRef.current();
      unmountedRef.current = true;
      setTelegramClosingConfirmation(false);
      camStartAbortRef.current?.abort();
      camStartAbortRef.current = null;
      clearCamTrackListeners();
      searchGenRef.current += 1;
      searchCancelRef.current = true;
      loopRunningRef.current = false;
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      stopMediaStream(streamRef.current);
      streamRef.current = null;
      if (connRef.current) { try { connRef.current.close(); } catch { /* ignore */ } connRef.current = null; }
      if (peerRef.current) { try { peerRef.current.destroy(); } catch { /* ignore */ } peerRef.current = null; }
      if (tempPeerRef.current) { try { tempPeerRef.current.destroy(); } catch { /* ignore */ } tempPeerRef.current = null; }
      if (endWaitTimerRef.current) clearTimeout(endWaitTimerRef.current);
      if (surrenderTimerRef.current) clearTimeout(surrenderTimerRef.current);
      if (backTimerRef.current) clearTimeout(backTimerRef.current);
      if (eloPollRef.current) clearInterval(eloPollRef.current);
      if (autoStartTimerRef.current) clearTimeout(autoStartTimerRef.current);
      if (boundWaitTimerRef.current) clearTimeout(boundWaitTimerRef.current);
      if (hostWaitingBoundRef.current && ticketSessionIdRef.current) {
        void refundDuelTicket(ticketSessionIdRef.current);
      }
      if (searchClockRef.current) clearInterval(searchClockRef.current);
      emojiTimersRef.current.forEach((id) => clearTimeout(id));
      emojiTimersRef.current.clear();
      landmarkerRef.current = null;
    };
  }, []);

  const myElo = getMyElo(profile, ex);
  const tier = typeof eloTier === 'function' ? eloTier(myElo) : null;
  const titleByMode: Record<Mode, string> = {
    free: tr('train.modeFree'),
    daily: tr('train.modeDaily'),
    duel: tr('auto.train.modeDuel60', undefined, 'Дуэль на 60 секунд'),
    ranked: tr('auto.train.modeRankedFight', undefined, 'Рейтинговый бой'),
    challenge: tr('auto.train.modeFriendChallenge', undefined, 'Вызов друга'),
  };
  const tierName = tier
    ? (tier.name === 'Бронза' ? tr('tier.bronze', undefined, 'Бронза')
      : tier.name === 'Серебро' ? tr('tier.silver', undefined, 'Серебро')
        : tier.name === 'Золото' ? tr('tier.gold', undefined, 'Золото')
          : tier.name === 'Алмаз' ? tr('tier.diamond', undefined, 'Алмаз')
            : tr('tier.legend', undefined, 'Легенда'))
    : '';
  const oppDisplayName = oppName || tr('auto.train.opponentFallback', undefined, 'Соперник');
  const safeOppAvatarSrc = allowedAvatarImgSrc(oppAvatar);
  const duelLike = mode === 'duel' || mode === 'ranked';
  const roundBusy = roundPhase === 'countdown' || roundPhase === 'active';
  const duelFullscreenCam = mode === 'duel' ? cameraOn : (duelLike && roundBusy && cameraOn);
  useBodyScrollLock(duelFullscreenCam);
  useEffect(() => {
    const bg = bgVideoRef.current;
    if (!duelFullscreenCam || !bg) return;
    const s = streamRef.current;
    if (s) {
      bg.srcObject = s;
      bg.muted = true;
      bg.playsInline = true;
      void bg.play().catch(() => {});
    }
    return () => {
      try { bg.pause(); bg.srcObject = null; } catch { /* ignore */ }
    };
  }, [duelFullscreenCam, cameraOn]);
  const myName = profile?.displayName || tgUserName() || tr('train.youLabel');
  const ropePct = hud.reps + oppReps > 0 ? Math.max(4, Math.min(96, (hud.reps / (hud.reps + oppReps)) * 100)) : 50;
  const mainQuest: Quest | undefined = quests.find((q) => q.code === 'main');
  const goalLeft = goalTarget > 0 ? Math.max(0, goalTarget - hud.reps) : 0;
  const dailyChipProgress = mainQuest ? Math.min(mainQuest.progress, mainQuest.target) : 0;
  const dailyGoalTarget = mainQuest?.target || goalTarget || 0;
  const dailyGoalLeft = dailyGoalTarget > 0
    ? Math.max(0, dailyGoalTarget - (mainQuest ? mainQuest.progress : 0) - hud.reps)
    : goalLeft;
  const cameraIdleOff = !cameraOn && camStatus === 'off';
  const modalGoalProgress = mainQuest
    ? Math.min(mainQuest.target, summary && summary.offline ? mainQuest.progress + summary.reps : mainQuest.progress)
    : 0;
  const handleStopCameraClick = () => {
    userStoppedCamRef.current = true;
    stopCamera();
  };

  const hintText = useMemo(() => {
    const knownHint = Boolean((HINT_TEXTS as Record<string, string>)[hud.hintKey]);
    if (duelLike && roundPhase === 'idle') {
      if (!hud.formIssue) return tr('hints.duelIdle');
      return knownHint ? tr('hints.' + hud.hintKey, undefined, tr('hints.checkBody')) : tr('hints.checkBody');
    }
    if (knownHint) return tr('hints.' + hud.hintKey);
    if (!hud.ready) return tr('hints.getReady');
    return hud.phase === 'down' ? tr('hints.moveAndPush') : tr('hints.keepForm');
  }, [hud.hintKey, hud.formIssue, hud.ready, hud.phase, duelLike, roundPhase, tr]);

  const phaseLabel = ex === 'situp'
    ? (hud.phase === 'lifted' ? tr('train.phaseSqueeze') : tr('train.phaseRest'))
    : (hud.phase === 'down' ? tr('train.phaseDown') : tr('train.phaseUp'));
  const hintGood = hud.hintKey === 'counted' || hud.hintKey === 'ready';
  const hintBannerStyle: React.CSSProperties = hintGood
    ? { background: 'rgba(22, 163, 74, .88)', borderColor: 'rgba(74, 222, 128, .85)', color: '#f0fdf4' }
    : hud.formIssue || !hud.formOk
      ? { background: 'rgba(154, 52, 18, .88)', borderColor: 'rgba(251, 146, 60, .85)', color: '#fff7ed' }
      : { background: 'rgba(3, 105, 161, .86)', borderColor: 'rgba(56, 189, 248, .7)', color: '#f0f9ff' };

  const hexClip = 'polygon(50% 0%, 100% 25%, 100% 75%, 50% 100%, 0% 75%, 0% 25%)';
  const renderShield = (fill: string) => (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" style={{ flexShrink: 0 }}>
      <path d="M12 2.5l7.5 3.2v5.8c0 4.8-3.2 8.2-7.5 9.8-4.3-1.6-7.5-5-7.5-9.8V5.7L12 2.5z" fill={fill} />
    </svg>
  );
  const renderHexAvatar = (src: string | null | undefined, ring: string, fallback: string) => {
    const safeSrc = allowedAvatarImgSrc(src);
    return (
      <div style={{ width: 68, height: 76, background: ring, clipPath: hexClip, padding: 3, boxSizing: 'border-box', flexShrink: 0 }}>
        <div style={{ width: '100%', height: '100%', background: '#1f2433', clipPath: hexClip, overflow: 'hidden', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          {safeSrc ? (
            <img src={safeSrc} alt="" referrerPolicy="no-referrer" decoding="async" style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} />
          ) : (
            <span style={{ fontFamily: "'Rubik', sans-serif", fontWeight: 800, fontSize: 26, color: '#f8fafc' }}>{fallback}</span>
          )}
        </div>
      </div>
    );
  };
  const clockText = roundPhase === 'countdown'
    ? '1:00'
    : `${Math.floor(timeLeft / 60)}:${String(timeLeft % 60).padStart(2, '0')}`;

  const connDotColor = connState === 'connected' ? '#22c55e' : connState === 'waiting' || connState === 'connecting' || connState === 'creating' ? '#fbbf24' : connState === 'idle' ? '#64748b' : '#94a3b8';
  const targetReps = challenge?.creatorReps ?? 0;
  const inviteLink = buildRoomInviteLink(roomCode);

  const finalMascot = useMemo(() => {
    if (!summary) return { mood: 'hype' as const, line: tr('auto.train.mGo', undefined, 'Погнали считать!') };
    if (summary.reps === 0) return { mood: 'sad' as const, line: tr('train.mZero') };
    if (mode === 'challenge') {
      if (summary.reps > targetReps) return { mood: 'hype' as const, line: tr('train.mWin', { a: summary.reps, b: targetReps }) };
      if (summary.reps === targetReps) return { mood: 'happy' as const, line: tr('train.mDraw', { a: summary.reps }) };
      return { mood: 'sad' as const, line: tr('train.mClose', { n: targetReps - summary.reps }) };
    }
    if (goalDone || (goalTarget > 0 && summary.reps >= goalTarget) || mainQuest?.completed) {
      return { mood: 'hype' as const, line: tr('train.mGoalDone') };
    }
    return { mood: 'happy' as const, line: tr('train.mGood', { n: summary.reps }) };
  }, [summary, mode, targetReps, goalDone, goalTarget, mainQuest?.completed, tr]);

  const streakNow = Number(profile?.streakCurrent ?? 0);
  const streakBefore = preRoundStatsRef.current?.streak ?? streakNow;
  const streakGrew = streakNow > streakBefore;
  const xpDelta = preRoundStatsRef.current ? Math.max(0, Number(profile?.xp ?? 0) - preRoundStatsRef.current.xp) : 0;
  const coinsDelta = preRoundStatsRef.current ? Math.max(0, Number(profile?.coins ?? 0) - preRoundStatsRef.current.coins) : 0;

  const duelHudVisible = duelLike && (roundPhase === 'countdown' || roundPhase === 'active' || (oppConnected && !duelResult && roundPhase !== 'finished'));
  useEffect(() => {
    if (!duelFullscreenCam) { setDuelSafeBox(null); return; }
    let rafId = 0;
    const measure = () => {
      const vh = window.innerHeight || 800;
      const headerBottom = topBarRef.current ? topBarRef.current.getBoundingClientRect().bottom : 100;
      const hudBottom = duelHudRef.current ? duelHudRef.current.getBoundingClientRect().bottom : 0;
      const topEdge = Math.round(Math.max(headerBottom, hudBottom)) + 8;
      const barTop = bottomBarRef.current ? bottomBarRef.current.getBoundingClientRect().top : vh - 120;
      const bottomEdge = Math.round(barTop) - 8;
      const height = Math.max(100, bottomEdge - topEdge);
      setDuelSafeBox((prev) => (prev && Math.abs(prev.top - topEdge) < 1 && Math.abs(prev.height - height) < 1 ? prev : { top: topEdge, height }));
    };
    const scheduleMeasure = () => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(measure);
    };
    measure();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(scheduleMeasure) : null;
    if (ro) {
      if (duelHudRef.current) ro.observe(duelHudRef.current);
      if (topBarRef.current) ro.observe(topBarRef.current);
      if (bottomBarRef.current) ro.observe(bottomBarRef.current);
    }
    window.addEventListener('resize', scheduleMeasure);
    const t1 = setTimeout(measure, 150);
    const t2 = setTimeout(measure, 600);
    return () => {
      cancelAnimationFrame(rafId);
      clearTimeout(t1);
      clearTimeout(t2);
      if (ro) ro.disconnect();
      window.removeEventListener('resize', scheduleMeasure);
    };
  }, [duelFullscreenCam, duelHudVisible, roundBusy, statusText, oppConnected, mode]);

  return (
    <div className="page" style={{ paddingTop: duelFullscreenCam ? 0 : 'max(12px, calc(var(--tg-top-inset, 0px) + 6px))', paddingBottom: 28, position: 'relative', animation: duelFullscreenCam ? 'none' : undefined }}>
      <style>{`
        @keyframes pbFlyEmo { 0% { transform: translateY(0) scale(.7); opacity: 0; } 15% { opacity: 1; transform: translateY(-20px) scale(1.25); } 100% { transform: translateY(-230px) scale(1.05); opacity: 0; } }
        @keyframes pbPulseSoft { 0%,100% { transform: scale(1); } 50% { transform: scale(1.05); } }
      `}</style>

      {duelFullscreenCam ? (
        <div ref={topBarRef} style={{ position: 'fixed', top: 'max(6px, var(--tg-top-inset, 0px))', left: 10, right: 10, zIndex: 30, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <button className="btn btn-dark btn-sm" style={{ minHeight: 44, minWidth: 44, border: '1px solid rgba(255,255,255,.16)', background: 'rgba(8,13,24,.78)', backdropFilter: 'blur(6px)' }} onClick={handleBack}>{tr('common.back')}</button>
          <button className="btn btn-dark btn-sm" style={{ minHeight: 44, minWidth: 44, border: '1px solid rgba(255,255,255,.16)', background: 'rgba(8,13,24,.78)', backdropFilter: 'blur(6px)' }} onClick={toggleSound} title={tr('profile.soundTitle')}>{soundOn ? '🔊' : '🔇'}</button>
        </div>
      ) : (
      <div className="row between mb12" style={{ alignItems: 'center' }}>
        <div className="row" style={{ gap: 8, minWidth: 0 }}>
          <button className="btn btn-dark btn-sm" onClick={handleBack}>{tr('common.back')}</button>
          <div style={{ minWidth: 0 }}>
            <h1 className="h2" style={{ fontSize: 18, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{titleByMode[mode]}</h1>
            <div className="small muted" style={{ fontSize: 12 }}>{duelLike ? `${exNameOf(ex, true)} · ${myElo} ELO` : exNameOf(ex, true)}</div>
          </div>
        </div>
        <div className="row" style={{ gap: 6 }}>
          {duelLike && tier ? <span className="chip chip-blue" style={{ color: tier.color }}>{tier.icon} {tierName} · ELO</span> : null}
          <button className="btn btn-dark btn-sm" style={{ minWidth: 42 }} onClick={toggleSound} title={tr('profile.soundTitle')}>{soundOn ? '🔊' : '🔇'}</button>
        </div>
      </div>
      )}

      {backConfirm && (
        <div
          className="card mb12"
          style={duelFullscreenCam
            ? { position: 'fixed', top: '50%', left: 16, right: 16, transform: 'translateY(-50%)', zIndex: 50, marginBottom: 0, padding: 12, background: '#1c2234', borderColor: 'rgba(251,191,36,.6)' }
            : { padding: 12, borderColor: 'rgba(251,191,36,.6)' }}
        >
          <div className="bold small">{tr('auto.train.surrenderTitle', undefined, 'Идёт раунд! Выйти и остановить таймер?')}</div>
          <div className="row mt8">
            <button className="btn btn-danger btn-sm" style={{ flex: 1 }} onClick={handleBack}>{tr('train.exitBtn')}</button>
            <button className="btn btn-secondary btn-sm" style={{ flex: 1 }} onClick={() => setBackConfirm(false)}>{tr('train.stayBtn')}</button>
          </div>
        </div>
      )}

      {pendingCount > 0 && (
        <div className="card mb8" style={{ padding: '8px 12px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, background: 'rgba(251,191,36,.08)', borderColor: 'rgba(251,191,36,.3)' }}>
          <span className="small" style={{ color: '#fde68a' }}>{tr('train.pendingBanner', { n: pendingCount })}</span>
          <button className="btn btn-dark btn-sm" disabled={sendingPending} onClick={() => void syncPendingNow(true)}>
            {sendingPending ? tr('train.sendingNow') : tr('train.send')}
          </button>
        </div>
      )}

      {rejectedCount > 0 && (
        <div className="card mb8" style={{ padding: '8px 12px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, background: 'rgba(248,113,113,.08)', borderColor: 'rgba(248,113,113,.3)' }}>
          <span className="small" style={{ color: '#fca5a5' }}>{tr('train.rejectedBanner', { n: rejectedCount })}</span>
          <button className="btn btn-dark btn-sm" onClick={() => { clearRejectedWorkouts(); setRejectedCount(0); }}>{tr('common.close')}</button>
        </div>
      )}

      {mode === 'challenge' && (
        <div className="card mb12" style={{ padding: 14 }}>
          {challengeLoading && <div className="small muted">{tr('train.challengeLoading')}</div>}
          {challengeFailed && !challengeLoading && (
            <div className="small" style={{ color: '#fca5a5' }}>{tr('auto.train.challengeLoadFail', undefined, 'Не удалось загрузить вызов. Можно потренироваться, но для серверного зачёта проверь код ссылки.')}</div>
          )}
          {challenge && (
            <>
              <div className="row between">
                <div className="bold" style={{ fontSize: 15 }}>{tr('train.challengeBeatName', { name: challenge.creatorName })}</div>
                <span className="chip chip-gold">{tr('auto.train.repsShortChip', { n: challenge.creatorReps }, '{n} повт.')}</span>
              </div>
              <div className="small muted mt8">{tr('train.challengeRule', { n: challenge.creatorReps })} {tr('auto.train.exFixedByChallenge', undefined, 'Упражнение зафиксировано вызовом.')}</div>
              {profile?.id && challenge.creatorId === profile.id && (
                <div className="mt8" style={{ fontSize: 12, color: '#7dd3fc', background: 'rgba(56,189,248,.1)', padding: '8px 10px', borderRadius: 12 }}>
                  {tr('train.ownChallenge')}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {(mode === 'free' || mode === 'daily') && (
        <div className="row between mb8" style={{ gap: 8, alignItems: 'center' }}>
          <div ref={exMenuRef} style={{ position: 'relative' }}>
            <button
              type="button"
              className="chip"
              disabled={roundBusy || searching}
              onClick={() => setExMenuOpen((o) => !o)}
              style={{ cursor: 'pointer', border: '1px solid rgba(255,255,255,.14)', background: '#1c2234', color: '#f1f5f9', padding: '8px 12px', fontSize: 12.5 }}
            >
              {tr('train.exMenuBtn', { ex: exNameOf(ex) })} ▾
            </button>
            {exMenuOpen && (
              <div className="card" style={{ position: 'absolute', top: 'calc(100% + 6px)', left: 0, zIndex: 45, width: 252, padding: 10, background: '#1c2234', boxShadow: '0 14px 34px rgba(0,0,0,.5)' }}>
                <div className="col" style={{ gap: 4 }}>
                  {EXERCISES.map((key) => (
                    <button
                      key={key}
                      type="button"
                      className={`btn ${ex === key ? 'btn-primary' : 'btn-dark'}`}
                      style={{ padding: '9px 12px', fontSize: 13.5, justifyContent: 'space-between' }}
                      onClick={() => { setExMenuOpen(false); selectExercise(key); }}
                    >
                      <span>{exNameOf(key, true)}</span>
                      {ex === key && <span>✓</span>}
                    </button>
                  ))}
                </div>
                <div style={{ height: 1, background: 'rgba(255,255,255,.09)', margin: '10px 0' }} />
                <div className="seg" style={{ padding: 3 }}>
                  <button
                    type="button"
                    style={{ fontSize: 11.5, padding: '7px 4px' }}
                    className={mode === 'daily' ? 'active' : ''}
                    onClick={() => { setExMenuOpen(false); switchMode('daily'); }}
                  >{tr('train.modeDaily')}</button>
                  <button
                    type="button"
                    style={{ fontSize: 11.5, padding: '7px 4px' }}
                    className={mode === 'free' ? 'active' : ''}
                    onClick={() => { setExMenuOpen(false); switchMode('free'); }}
                  >{tr('train.modeFree')}</button>
                </div>
              </div>
            )}
          </div>
          {mode === 'daily' ? (
            <span className={`chip ${mainQuest?.completed ? 'chip-gold' : 'chip-green'}`}>
              {mainQuest ? tr('train.goalChip', { cur: dailyChipProgress, target: mainQuest.target }) : tr('train.modeDaily')}
            </span>
          ) : (
            <span className="chip">{tr('train.modeFreeShort')}</span>
          )}
        </div>
      )}

      {(mode === 'free' || mode === 'daily') && (
        <div className="mb8" style={{ fontSize: 12, color: '#94a3b8' }}>
          {mode === 'daily'
            ? (dailyGoalTarget <= 0
              ? tr('auto.train.goalAutoCount', undefined, 'Огурчик посчитает повторения для цели дня')
              : dailyGoalLeft > 0 && !mainQuest?.completed
                ? tr('train.toGoalLeft', { n: dailyGoalLeft })
                : tr('train.goalClosed'))
            : tr('train.freeNote')}
        </div>
      )}

      <div className="row mb8" style={{ gap: 14, alignItems: 'center', flexWrap: 'wrap' }}>
        {ex === 'push' && (
          <button
            type="button"
            onClick={() => setViewHelpOpen((o) => !o)}
            style={{ background: 'none', border: 0, padding: 0, color: '#7dd3fc', fontSize: 12, fontWeight: 700, cursor: 'pointer' }}
          >
            {tr('train.viewTrouble')} {viewHelpOpen ? '▴' : '▾'}
          </button>
        )}
        <button
          type="button"
          onClick={() => setGuideOpen((o) => !o)}
          style={{ background: 'none', border: 0, padding: 0, color: '#94a3b8', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}
        >
          {tr('train.howToPlace')}
        </button>
      </div>

      {ex === 'push' && viewHelpOpen && (
        <div className="card mb8" style={{ padding: '10px 12px' }}>
          <div className="small muted" style={{ fontSize: 12 }}>{tr('train.viewHintSide')}</div>
          <div className="small mt8" style={{ fontSize: 11.5, color: '#7dd3fc', fontWeight: 600 }}>{tr('hints.push_show_legs')}</div>
        </div>
      )}

      {guideOpen && (cameraOn || camStatus !== 'off') && (
        <div className="card mb8" style={{ padding: 8 }}>
          <CameraGuide ex={ex} viewMode={pushView} />
        </div>
      )}

      {/* Room / matchmaking lobby controls (hidden during an active round) */}
      {duelLike && !roundBusy && !duelFullscreenCam && (
        <div className="card mb12" style={{ padding: 12 }}>
          <div className="row between">
            <div className="row" style={{ gap: 8 }}>
              <span style={{ width: 10, height: 10, borderRadius: 99, background: connDotColor, display: 'inline-block', flexShrink: 0 }} />
              <span className="bold small">{statusText}</span>
            </div>
            {(mode === 'duel' && !oppConnected) && (
              <button className="btn btn-dark btn-sm" onClick={restartRoomConnection}>{tr('train.reconnect')}</button>
            )}
          </div>

          {mode === 'duel' && (
            <div className="row between mt8" style={{ flexWrap: 'wrap', gap: 6 }}>
              <div className="row" style={{ gap: 6 }}>
                <span className="chip chip-blue" dir="ltr">{tr('train.roomCodeChip', { code: roomCode })}</span>
                <span className="chip">{isHost ? tr('train.youCreator') : tr('train.viaCode')}</span>
              </div>
              <div className="row" style={{ gap: 6 }}>
                <button
                  className="btn btn-outline btn-sm"
                  onClick={async () => { const ok = await copyText(inviteLink); if (ok) { setCopied(true); setTimeout(() => setCopied(false), 2000); } }}
                >{copied ? tr('common.copied') : tr('train.copyInvite')}</button>
                <button
                  className="btn btn-dark btn-sm"
                  onClick={() => shareUrl(inviteLink, tr('auto.train.inviteShareRoom', { code: roomCode }, 'Заходи в дуэль на 60 секунд в Pushup Battle! Код комнаты: {code}'))}
                >Telegram</button>
              </div>
            </div>
          )}

          {!roomFromUrl && mode === 'duel' && !roundBusy && !oppConnected && (
            <div className="row mt8" style={{ gap: 8 }}>
              <input
                className="input"
                style={{ flex: 1, padding: '8px 10px', fontSize: 14 }}
                value={roomCode}
                maxLength={20}
                dir="ltr"
                onChange={(ev) => setRoomCode(ev.target.value.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 20))}
                placeholder={tr('duel.roomCodePlaceholder')}
              />
              <button className="btn btn-dark btn-sm" onClick={() => { if (roomCode.length < 3) { pushToast(tr('auto.train.roomCodeMin3', undefined, 'Код минимум 3 символа'), 'warn'); return; } setIsHost(false); setPeerNonce((n) => n + 1); }}>{tr('train.joinBtn')}</button>
              <button className="btn btn-dark btn-sm" onClick={() => { const c = randomRoomCode(); setIsHost(true); setRoomCode(c); }}>{tr('train.newRoomBtn')}</button>
            </div>
          )}

          {(oppConnected || roundPhase !== 'idle') && (
            <div className="mt12">
              <div className="row between small bold">
                <span>{myName} ({myElo}) · <b style={{ fontSize: 20, color: '#4ade80' }}>{hud.reps}</b></span>
                <span className="chip chip-gold" style={{ fontSize: 14, padding: '4px 10px' }}>
                  {timeLeft} {tr('common.sec')}
                </span>
                <span>
                  <b style={{ fontSize: 20, color: '#f87171' }}>{oppReps}</b> · {oppDisplayName}{oppElo ? ` (${oppElo})` : ''}
                  {isBotMatch && <span className="chip chip-blue" style={{ marginLeft: 5, fontSize: 10, padding: '1px 6px' }}>{tr('tickets.botBadge')}</span>}
                </span>
              </div>
              <div className="row mt8" style={{ height: 12, background: '#0f172a', borderRadius: 99, overflow: 'hidden', gap: 0 }}>
                <div style={{ width: `${ropePct}%`, height: '100%', background: 'linear-gradient(90deg,#16a34a,#4ade80)', transition: 'width .25s ease' }} />
                <div style={{ flex: 1, height: '100%', background: 'linear-gradient(90deg,#dc2626,#ef4444)' }} />
              </div>
            </div>
          )}

        </div>
      )}

      {duelLike && roundBusy && connState !== 'connected' && !isBotMatch && (
        <div
          className="card mb8 row between"
          style={duelFullscreenCam
            ? { position: 'fixed', top: 'calc(max(8px, var(--tg-top-inset, 0px)) + 266px)', left: 10, right: 10, zIndex: 29, marginBottom: 0, padding: '8px 12px', background: 'rgba(20,22,31,.94)', borderColor: 'rgba(251,191,36,.45)', gap: 8 }
            : { padding: '8px 12px', borderColor: 'rgba(251,191,36,.45)', gap: 8 }}
        >
          <span className="small bold" style={{ color: '#fcd34d', flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{statusText}</span>
          {mode === 'duel' && (
            <button className="btn btn-dark btn-sm" onClick={restartRoomConnection}>{tr('train.reconnect')}</button>
          )}
        </div>
      )}

      {/* Camera stage: video + canvas mirrored together; HUD outside mirror wrapper */}
      <div
        className="cam-stage"
        style={duelFullscreenCam ? {
          position: 'fixed', inset: 0, zIndex: 20, width: '100vw', height: '100dvh',
          background: '#070b14', borderRadius: 0, overflow: 'hidden', border: 'none',
        } : {
          position: 'relative', width: '100%',
          aspectRatio: cameraIdleOff ? 'auto' : String(videoAspect || 3 / 4),
          height: cameraIdleOff ? 172 : undefined,
          maxHeight: cameraIdleOff ? 180 : duelLike ? '70dvh' : '62dvh',
          minHeight: cameraIdleOff ? 0 : 250,
          background: '#070b14', borderRadius: 24, overflow: 'hidden',
          border: '1px solid rgba(255,255,255,.09)',
        }}
      >
        {duelFullscreenCam && (
          <video
            ref={bgVideoRef}
            playsInline
            muted
            style={{
              position: 'absolute', top: -40, left: -40, width: 'calc(100% + 80px)', height: 'calc(100% + 80px)',
              objectFit: 'cover', filter: 'blur(26px) brightness(0.78)', transform: 'scaleX(-1)', pointerEvents: 'none',
            }}
          />
        )}
        <div
          style={duelFullscreenCam
            ? {
              position: 'absolute', left: 0, right: 0,
              top: (duelSafeBox?.top ?? 200),
              height: (duelSafeBox?.height ?? 280),
              transition: 'top .18s ease, height .18s ease',
              transform: 'scaleX(-1)',
            }
            : { position: 'absolute', inset: 0, transform: 'scaleX(-1)' }}
        >
          <video
            ref={videoRef}
            playsInline
            muted
            onLoadedMetadata={(e) => {
              const v = e.currentTarget;
              if (v.videoWidth && v.videoHeight) setVideoAspect(v.videoWidth / v.videoHeight);
            }}
            style={{
              position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'contain',
              borderRadius: duelFullscreenCam ? 18 : 0, background: duelFullscreenCam ? 'transparent' : '#070b14',
              boxShadow: duelFullscreenCam ? '0 10px 30px rgba(0,0,0,.35)' : undefined,
            }}
          />
          <canvas ref={canvasRef} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }} />
        </div>

        {duelFullscreenCam && (
          <div style={{ position: 'absolute', top: 0, left: 0, right: 0, height: 300, zIndex: 2, pointerEvents: 'none', background: 'linear-gradient(180deg, rgba(4,8,18,.52) 0%, rgba(4,8,18,0) 100%)' }} />
        )}

        {/* Score HUD top-left (solo only — duel uses the scoreboard card) */}
        {!cameraIdleOff && !duelLike && (
          <div style={{ position: 'absolute', top: 10, left: 10, zIndex: 3, pointerEvents: 'none', background: 'rgba(8,13,24,.66)', borderRadius: 18, padding: '8px 14px 10px', backdropFilter: 'blur(6px)' }}>
            <div style={{ fontSize: 10, fontWeight: 900, letterSpacing: '.08em', color: '#93c5fd' }}>{tr('train.repsWord')}</div>
            <div style={{ fontFamily: "'Rubik', sans-serif", fontWeight: 900, fontSize: 56, lineHeight: 1.02, color: hud.formIssue && hud.reps > 0 ? '#fde68a' : '#ffffff' }}>{hud.reps}</div>
            <div style={{ fontSize: 11, color: '#cbd5e1', fontWeight: 700 }}>{tr('train.maxSeries', { n: hud.bestSet })}</div>
          </div>
        )}

        {/* Mascot top-right corner, small so torso/elbows stay visible */}
        {cameraOn && !duelLike && (
          <div style={{ position: 'absolute', top: 8, right: 10, zIndex: 3, pointerEvents: 'none', background: 'rgba(8,13,24,.55)', borderRadius: 99, padding: 2 }}>
            <Mascot size={60} mood={hud.reps > 0 && hud.hintKey === 'counted' ? 'hype' : 'happy'} popKey={hud.reps} />
          </div>
        )}

        {roundPhase === 'countdown' && (
          <div className="center" style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', zIndex: 4, background: 'rgba(4,8,18,.28)', pointerEvents: 'none' }}>
            <div style={{ fontFamily: "'Rubik', sans-serif", fontWeight: 900, fontSize: 112, lineHeight: 1, color: '#4ade80', textShadow: '0 8px 32px rgba(0,0,0,.7)' }}>{countdownNum || 5}</div>
            <div className="bold" style={{ fontSize: 18, marginTop: 8, textShadow: '0 2px 8px #000' }}>{tr('auto.train.getReadyCountdown', undefined, 'Приготовься… счёт пойдёт после сигнала')}</div>
          </div>
        )}

        {/* Duel scoreboard card (outside mirror wrapper) */}
        {duelHudVisible && (
          <div ref={duelHudRef} style={{ position: 'absolute', top: duelFullscreenCam ? 'calc(max(8px, var(--tg-top-inset, 0px)) + 56px)' : 10, left: 10, right: 10, maxWidth: 520, marginLeft: 'auto', marginRight: 'auto', zIndex: 4, pointerEvents: 'none', background: 'rgba(20,22,31,.95)', borderRadius: 24, border: '1px solid rgba(255,255,255,.09)', padding: '10px 14px 12px', boxShadow: '0 10px 28px rgba(0,0,0,.42)' }}>
            <div style={{ textAlign: 'center', textTransform: 'uppercase', letterSpacing: isRtl ? 0 : '.14em', fontSize: 11, fontWeight: 700, color: '#9ca3af' }}>
              {mode === 'ranked' ? titleByMode.ranked : titleByMode.duel}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 8 }}>
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', minWidth: 0, flex: 1 }}>
                {renderHexAvatar(profile ? resolveAvatarSrc(profile.avatarKey, profile.avatarUrl, profile.customAvatarUrl) : null, '#4ade80', myName.trim().slice(0, 1).toUpperCase())}
                <div style={{ fontWeight: 700, fontSize: 12.5, color: '#ffffff', maxWidth: 105, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', marginTop: 4 }}>{myName}</div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12, fontWeight: 700, color: '#fbbf24', marginTop: 1 }}>
                  {renderShield('#fbbf24')}
                  <span>{myElo}</span>
                </div>
                {tier && (
                  <div style={{ fontSize: 10, fontWeight: 600, color: tier.color || '#9ca3af', marginTop: 1, maxWidth: 110, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {tier.icon} {tierName}
                  </div>
                )}
              </div>

              <div style={{ fontFamily: "'Rubik', sans-serif", fontWeight: 900, fontSize: 32, color: timeLeft <= 10 && roundPhase === 'active' ? '#f87171' : '#ffffff', lineHeight: 1, flexShrink: 0 }}>
                {clockText}
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', minWidth: 0, flex: 1 }}>
                {renderHexAvatar(oppAvatar, '#ef4444', isBotMatch ? '🤖' : (oppDisplayName.trim().slice(0, 1).toUpperCase() || 'Б'))}
                <div style={{ fontWeight: 700, fontSize: 12.5, color: '#ffffff', maxWidth: 105, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', marginTop: 4 }}>
                  {oppDisplayName}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12, fontWeight: 700, color: '#d1d5db', marginTop: 1 }}>
                  {renderShield('#f87171')}
                  <span>{oppElo ?? '—'}</span>
                </div>
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 10 }}>
              <div style={{ fontFamily: "'Rubik', sans-serif", fontWeight: 900, fontSize: 26, color: '#4ade80', minWidth: 36, textAlign: 'start', lineHeight: 1 }}>{hud.reps}</div>
              <div style={{ position: 'relative', height: 11, borderRadius: 999, overflow: 'hidden', flex: 1, display: 'flex', background: '#262b38' }}>
                <div style={{ width: `${ropePct}%`, height: '100%', background: 'linear-gradient(90deg,#16a34a,#4ade80)', transition: 'width .25s ease' }} />
                <div style={{ flex: 1, height: '100%', background: 'linear-gradient(90deg,#dc2626,#ef4444)' }} />
                {hud.reps === oppReps && (
                  <div style={{ position: 'absolute', left: '50%', top: 0, bottom: 0, width: 2, background: '#ffffff', transform: 'translateX(-50%)' }} />
                )}
              </div>
              <div style={{ fontFamily: "'Rubik', sans-serif", fontWeight: 900, fontSize: 26, color: '#ef4444', minWidth: 36, textAlign: 'end', lineHeight: 1 }}>{oppReps}</div>
            </div>
          </div>
        )}

        {/* Slim vertical depth meter on right edge during active duel */}
        {cameraOn && duelLike && roundPhase === 'active' && (
          <div style={{ position: 'absolute', right: 8, top: '52%', zIndex: 3, pointerEvents: 'none', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4 }}>
            <div style={{ fontSize: 9, fontWeight: 800, color: '#cbd5e1', textShadow: '0 1px 4px rgba(0,0,0,.8)' }}>{hud.depthPct}%</div>
            <div style={{ position: 'relative', height: 130, width: 8, borderRadius: 999, background: 'rgba(8,13,24,.6)', overflow: 'hidden' }}>
              <div style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: `${Math.max(0, Math.min(100, hud.depthPct))}%`, background: 'linear-gradient(0deg,#16a34a,#4ade80)', borderRadius: 999 }} />
            </div>
          </div>
        )}

        {/* Depth bar + technique hint near bottom, above controls */}
        {cameraOn && !duelFullscreenCam && (
        <div style={{ position: 'absolute', left: 10, right: 10, bottom: 10, zIndex: 3, pointerEvents: 'none' }}>
          {!(duelLike && roundBusy) && (
            <div style={{ background: 'rgba(8,13,24,.72)', borderRadius: 14, padding: '7px 10px', marginBottom: 8 }}>
              <div className="between" style={{ fontSize: 10, fontWeight: 800, color: '#cbd5e1', marginBottom: 4 }}>
                <span>{!hud.ready && cameraOn ? tr('train.readyGo') : tr('train.phasePrefix', { p: phaseLabel })}</span>
                <span>{ex === 'situp' ? tr('train.amplitude') : tr('train.depth')} {hud.depthPct}%</span>
              </div>
              <div className="bar bar-blue" style={{ height: 9 }}><i style={{ width: `${hud.depthPct}%` }} /></div>
            </div>
          )}
          <div style={{ ...hintBannerStyle, border: '1px solid', borderRadius: 16, padding: '10px 12px', fontWeight: 800, fontSize: 13.5, lineHeight: 1.3, textAlign: 'center', boxShadow: '0 6px 20px rgba(0,0,0,.35)' }}>
            {cameraOn ? hintText : (hud.reps > 0 ? tr('train.camOffCountSaved', { n: hud.reps }) : tr('train.camOffFollow'))}
          </div>
        </div>
        )}

        {/* Loading model / camera overlay */}
        {(camStatus === 'model' || camStatus === 'camera') && (
          <div className="center" style={{ position: 'absolute', inset: 0, zIndex: 5, background: 'rgba(7,11,20,.86)', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: 20 }}>
            <div style={{ animation: 'pbPulseSoft 1.1s ease-in-out infinite' }}><Mascot size={120} mood="hype" /></div>
            <div className="bold mt12" style={{ fontSize: 17 }}>{camStatus === 'model' ? tr('train.modelLoading') : tr('train.camTurningOn')}</div>
            <div className="small muted mt8" style={{ textAlign: 'center' }}>
              {camStatus === 'model' ? tr('train.modelLoadingSub') : tr('auto.train.privacyShort', undefined, 'Видео обрабатывается только на твоём телефоне')}
            </div>
          </div>
        )}

        {/* Camera off placeholder with vector setup guide */}
        {cameraIdleOff && (
          <div style={{ position: 'absolute', inset: 0, zIndex: 2 }}>
            <CameraGuide ex={ex} viewMode={pushView} compact />
          </div>
        )}
      </div>

      {/* Flying emojis over stage */}
      <div style={{ position: 'fixed', inset: 0, pointerEvents: 'none', zIndex: 55, overflow: 'hidden' }}>
        {emojis.map((item) => (
          <span key={item.id} style={{ position: 'absolute', bottom: '32%', left: `${item.left}%`, fontSize: 42, animation: 'pbFlyEmo 1.5s ease-out forwards' }}>{item.e}</span>
        ))}
      </div>

      {/* Primary controls below camera */}
      <div
        ref={bottomBarRef}
        className="mt12 col"
        style={duelFullscreenCam
          ? { position: 'fixed', left: 12, right: 12, bottom: 'max(10px, env(safe-area-inset-bottom, 0px), var(--tg-bottom-inset, 0px))', maxWidth: 520, marginLeft: 'auto', marginRight: 'auto', zIndex: 30, gap: 8, marginTop: 0 }
          : { gap: 10 }}
      >
        {cameraOn && duelFullscreenCam && (
          <div style={{ ...hintBannerStyle, border: '1px solid', borderRadius: 14, padding: '8px 12px', fontWeight: 800, fontSize: 13, lineHeight: 1.3, textAlign: 'center', boxShadow: '0 6px 20px rgba(0,0,0,.35)' }}>
            {hintText}
          </div>
        )}

        {mode === 'duel' && duelFullscreenCam && !roundBusy && (
          <div className="card" style={{ padding: '9px 10px', background: 'rgba(18,22,34,.92)', borderColor: 'rgba(255,255,255,.12)', backdropFilter: 'blur(8px)' }}>
            <div className="row between" style={{ gap: 8 }}>
              <div className="row" style={{ gap: 7, flex: 1, minWidth: 0 }}>
                <span style={{ width: 9, height: 9, borderRadius: 99, background: connDotColor, flexShrink: 0 }} />
                <span className="small bold" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{statusText}</span>
              </div>
              <span className="chip chip-blue" dir="ltr" style={{ fontSize: 11, padding: '3px 8px', flexShrink: 0 }}>{roomCode}</span>
            </div>
            <div className="row between" style={{ marginTop: 7, gap: 6, flexWrap: 'wrap' }}>
              <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                <button
                  className="btn btn-outline btn-sm"
                  style={{ fontSize: 12, padding: '6px 10px' }}
                  onClick={async () => { const ok = await copyText(inviteLink); if (ok) { setCopied(true); setTimeout(() => setCopied(false), 2000); } }}
                >{copied ? tr('common.copied') : tr('train.copyInvite')}</button>
                <button
                  className="btn btn-dark btn-sm"
                  style={{ fontSize: 12, padding: '6px 10px' }}
                  onClick={() => shareUrl(inviteLink, tr('auto.train.inviteShareRoom', { code: roomCode }, 'Заходи в дуэль на 60 секунд в Pushup Battle! Код комнаты: {code}'))}
                >Telegram</button>
              </div>
              {!oppConnected && (
                <button className="btn btn-dark btn-sm" style={{ fontSize: 12, padding: '6px 10px' }} onClick={restartRoomConnection}>{tr('train.reconnect')}</button>
              )}
            </div>
            {!roomFromUrl && !oppConnected && (
              <div className="row" style={{ marginTop: 7, gap: 6 }}>
                <input
                  className="input"
                  style={{ flex: 1, minWidth: 0, padding: '6px 9px', fontSize: 13 }}
                  value={roomCode}
                  maxLength={20}
                  dir="ltr"
                  onChange={(ev) => setRoomCode(ev.target.value.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 20))}
                  placeholder={tr('duel.roomCodePlaceholder')}
                />
                <button className="btn btn-dark btn-sm" style={{ fontSize: 12, padding: '6px 10px' }} onClick={() => { if (roomCode.length < 3) { pushToast(tr('auto.train.roomCodeMin3', undefined, 'Код минимум 3 символа'), 'warn'); return; } setIsHost(false); setPeerNonce((n) => n + 1); }}>{tr('train.joinBtn')}</button>
              </div>
            )}
          </div>
        )}
        {!cameraOn && camStatus === 'off' && mode !== 'ranked' && (
          <div className="card" style={{ padding: 14, borderColor: camError ? 'rgba(239,68,68,.55)' : undefined }}>
            <div className="row" style={{ gap: 10, alignItems: 'center' }}>
              <Mascot size={44} mood={camError ? 'sad' : 'happy'} />
              <div style={{ minWidth: 0 }}>
                <div className="bold">{camError ? tr('train.camErrorTitle') : tr('train.camReadyTitle')}</div>
                <div className="small muted" style={{ fontSize: 12.5 }}>{camError || (hud.reps > 0 ? tr('train.camRepsSaved', { n: hud.reps }) : tr('train.camOffSub'))}</div>
              </div>
            </div>
            <div className="small" style={{ marginTop: 10, fontSize: 11.5, lineHeight: 1.35, color: '#a7f3d0', background: 'rgba(34,197,94,.08)', borderRadius: 10, padding: '7px 10px' }}>
              🔒 {tr('train.privacyCamNote')}{' '}
              <button
                type="button"
                onClick={() => go('/privacy')}
                style={{ background: 'none', border: 0, padding: 0, color: '#7dd3fc', fontSize: 11.5, textDecoration: 'underline', cursor: 'pointer' }}
              >
                {tr('train.learnMore')}
              </button>
            </div>
            <button className="btn btn-primary btn-block mt12" style={{ fontSize: 17, padding: '15px 18px' }} onClick={() => void startCamera()}>
              {camError ? tr('common.retry') : hud.reps > 0 ? tr('train.camStartContinue') : tr('train.camStart')}
            </button>
          </div>
        )}

        {mode === 'ranked' && !searching && !oppConnected && !roundBusy && !duelResult && (
          <div className="card center" style={{ padding: 16, borderColor: 'rgba(251,191,36,.4)' }}>
            {isDailyDuel && (
              <div
                className="small bold"
                style={{
                  marginBottom: 10, fontSize: 12.5, lineHeight: 1.4, color: '#86efac',
                  background: 'rgba(34,197,94,.12)', border: '1px solid rgba(74,222,128,.35)',
                  borderRadius: 12, padding: '9px 12px',
                }}
              >
                {tr('train.dailyReadyLine')}
              </div>
            )}
            <Mascot size={116} mood="hype" line={tr('auto.train.rankedMascotLine', undefined, 'Готов к честному бою на рейтинг? Камера следит за техникой — побеждает сильнейший!')} />
            <div className="h2 mt8">{tr('train.rankedTitle', { ex: exNameOf(ex) })}</div>
            <div className="small muted mt8">{tr('auto.train.yourEloRating', { elo: myElo }, 'Твой рейтинг: {elo} ELO')}{tier ? ` · ${tierName}` : ''}</div>
            <div className="row center mt8" style={{ justifyContent: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span className="chip chip-gold">⚡ {tr('tickets.balanceChip', { n: duelTickets })}</span>
              <button type="button" className="btn btn-outline btn-sm" style={{ padding: '5px 10px', fontSize: 12 }} onClick={() => { haptic('light'); setShopOpen(true); }}>
                {tr('tickets.buyTicketsBtn')}
              </button>
            </div>
            <div className="small muted mt8" style={{ fontSize: 11.5, lineHeight: 1.4 }}>{tr('tickets.botFallbackHint')}</div>
            {camError && !cameraOn && <div className="small mt8" style={{ color: '#fca5a5' }}>{camError}</div>}
            <button
              className="btn btn-gold btn-block mt12"
              disabled={camStatus === 'model' || camStatus === 'camera'}
              onClick={async () => {
                if (!cameraOn) { const ok = await startCamera(); if (!ok) return; }
                void startSearch();
              }}
            >
              {isDailyDuel
                ? tr('daily.ctaFight')
                : cameraOn
                  ? tr('train.findOpponent')
                  : camError
                    ? tr('auto.train.retryCamAndSearch', undefined, 'Попробовать снова — включить камеру и искать')
                    : tr('auto.train.camAndFindOpp', undefined, 'Включить камеру и искать соперника')}
            </button>
            {isDailyDuel && (
              <button
                type="button"
                className="btn btn-secondary btn-block mt8"
                disabled={camStatus === 'model' || camStatus === 'camera'}
                onClick={async () => {
                  if (!cameraOnRef.current) { const ok = await startCamera(); if (!ok) return; }
                  void startBotMatchRef.current();
                }}
              >
                {tr('train.botNowBtn')}
              </button>
            )}
          </div>
        )}

        {cameraOn && !(duelLike && roundBusy) && (
          <div className="row" style={{ gap: 8 }}>
            <button className="btn btn-dark btn-sm" style={{ flex: 1 }} onClick={handleStopCameraClick}>{tr('train.disconnectCam')}</button>
            {!duelLike && <button className="btn btn-outline btn-sm" onClick={() => resetLocalCounter()}>{tr('train.resetSet')}</button>}
          </div>
        )}

        {!duelLike && (cameraOn || hud.reps > 0) && (
          <>
            <button className="btn btn-primary btn-block" style={{ fontSize: 18, padding: '16px 18px' }} disabled={hud.reps < 1 || finishing} onClick={() => void finishSet()}>
              {finishing ? tr('train.savingResult') : hud.reps >= 1 ? tr('train.finishSet', { n: hud.reps }) : tr('train.keepMoving')}
            </button>
            {!cameraOn && hud.reps > 0 && (
              <button className="btn btn-dark btn-sm btn-block" disabled={finishing} onClick={() => resetLocalCounter()}>{tr('train.resetSet')}</button>
            )}
          </>
        )}

        {duelLike && (
          <>
            {mode === 'duel' && !roundBusy && !oppConnected && !isHostInRound && (
              <div className="small muted center">{tr('auto.train.duelTipPrepare', undefined, 'Совет: включи камеру заранее и ляг в позицию — когда соперник войдёт, вы сразу будете готовы.')}</div>
            )}
            {oppConnected && !roundBusy && !duelResult && (
              <>
                {isHostInRound ? (
                  <>
                    <button className="btn btn-primary btn-block" onClick={hostStartRound} disabled={!cameraOn}>
                      {cameraOn ? (oppReady ? tr('auto.train.startRoundOppReady', undefined, 'Старт раунда (соперник готов!)') : tr('train.startRoundBtn')) : tr('auto.train.enableCamForStart', undefined, 'Включи камеру для старта')}
                    </button>
                    {!cameraOn && <div className="small muted center">{tr('auto.train.camAboveAutoStart', undefined, 'Включи камеру выше — бой стартует автоматически или по кнопке.')}</div>}
                  </>
                ) : (
                  <button className="btn btn-primary btn-block" onClick={guestReady} disabled={!cameraOn}>
                    {myReady ? tr('auto.train.readyWaitHost', undefined, 'Готов ✓ Ждём старта от создателя') : cameraOn ? tr('auto.train.readyBtn', undefined, 'Готов') : tr('auto.train.enableCamFirst', undefined, 'Сначала включи камеру')}
                  </button>
                )}
              </>
            )}

            {roundBusy && !cameraOn && (
              <button
                className="btn btn-primary btn-block"
                style={duelFullscreenCam ? { maxWidth: 520, width: '100%', alignSelf: 'center' } : undefined}
                disabled={camStatus === 'model' || camStatus === 'camera'}
                onClick={() => { void startCamera(); }}
              >
                {camError ? tr('common.retry') : tr('train.camStart')}
              </button>
            )}

            {roundBusy && (
              <button className="btn btn-danger btn-block" style={duelFullscreenCam ? { maxWidth: 520, width: '100%', alignSelf: 'center' } : undefined} onClick={surrenderRound}>
                {surrenderConfirm ? tr('auto.train.surrenderConfirmBtn', undefined, 'Точно сдаться? Нажми ещё раз') : tr('auto.train.surrenderBtn', undefined, 'Сдаться')}
              </button>
            )}

            {oppConnected && !roundBusy && (
              <div className="row center" style={{ justifyContent: 'center', gap: 10 }}>
                {EMOS.map((e) => (
                  <button key={e} className="btn btn-dark btn-sm" style={{ fontSize: 22, padding: '8px 12px' }} onClick={() => sendEmoji(e)}>{e}</button>
                ))}
              </div>
            )}
          </>
        )}
      </div>

      {/* Matchmaking overlay — compact so camera preview remains visible */}
      {searching && (
        <div className="card mt12" style={{ borderColor: 'rgba(251,191,36,.45)', background: 'rgba(28,34,52,.94)' }}>
          <div className="row" style={{ gap: 14 }}>
            <div style={{ animation: 'pbPulseSoft 1s ease-in-out infinite', flexShrink: 0 }}><Mascot size={92} mood="hype" /></div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="bold" style={{ fontSize: 16 }}>{tr('auto.train.searchingLevel', undefined, 'Ищем соперника твоего уровня…')}</div>
              <div className="small muted mt8">{tr('auto.train.searchElapsedInfo', { s: searchElapsed, n: searchAttempt + 1 }, 'Прошло {s} с · попытка {n}')}</div>
              <div className="small mt8" style={{ color: '#fcd34d' }}>{tr('tickets.botCountdown', { s: Math.max(0, RANKED_BOT_FALLBACK_SEC - searchElapsed) })}</div>
              {searchAttempt >= 1 && <div className="small mt8" style={{ color: '#fcd34d' }}>{tr('auto.train.wideningSearch', undefined, 'Расширяю поиск рейтинга')}</div>}
            </div>
          </div>
          {isDailyDuel && (
            <button className="btn btn-primary btn-block mt12" onClick={() => { void startBotMatchRef.current(); }}>
              {tr('train.botNowBtn')}
            </button>
          )}
          <button className="btn btn-danger btn-block mt12" onClick={cancelSearch}>{tr('auto.train.cancelSearch', undefined, 'Отменить поиск')}</button>
        </div>
      )}

      {mode === 'ranked' && !searching && oppConnected && !roundBusy && !duelResult && (
        <div className="card mt12 center">
          {isBotMatch && safeOppAvatarSrc ? (
            <img
              src={safeOppAvatarSrc}
              alt={oppDisplayName}
              referrerPolicy="no-referrer"
              decoding="async"
              style={{ width: 84, height: 84, borderRadius: 20, objectFit: 'cover', border: '2px solid rgba(239,68,68,.5)' }}
            />
          ) : (
            <Mascot size={96} mood="hype" line={tr('auto.train.oppFoundShort', { name: oppDisplayName }, 'Соперник найден: {name}')} />
          )}
          <div className="bold mt8">
            {oppElo
              ? tr('auto.train.oppFoundElo', { name: oppDisplayName, elo: oppElo }, 'Соперник найден: {name} · ELO {elo}')
              : tr('auto.train.oppFoundShort', { name: oppDisplayName }, 'Соперник найден: {name}')}
          </div>
          <div className="small muted mt8">{isHostInRound ? tr('auto.train.hostAutoStartNote', undefined, 'Раунд стартует автоматически, когда камера включена.') : tr('auto.train.guestWaitHostNote', undefined, 'Ты в роли гостя — создатель комнаты запустит раунд.')}</div>
        </div>
      )}

      {/* Free / daily / challenge result modal */}
      {finishOpen && summary && (
        <WorkoutResultModal
          tr={tr}
          summary={summary}
          mode={mode}
          ex={ex}
          profile={profile}
          workoutResult={workoutResult}
          finishing={finishing}
          manualSyncOk={manualSyncOk}
          sendingPending={sendingPending}
          mainQuest={mainQuest}
          modalGoalProgress={modalGoalProgress}
          rewardClaimed={rewardClaimed}
          setRewardClaimed={setRewardClaimed}
          claimingReward={claimingReward}
          setClaimingReward={setClaimingReward}
          claimQuest={claimQuest}
          challenge={challenge}
          targetReps={targetReps}
          createdChallenge={createdChallenge}
          creatingChallenge={creatingChallenge}
          setCreatedChallenge={setCreatedChallenge}
          setCreatingChallenge={setCreatingChallenge}
          createChallenge={createChallenge}
          copied={copied}
          setCopied={setCopied}
          calDone={calDone}
          setCalDone={setCalDone}
          calSaving={calSaving}
          setCalSaving={setCalSaving}
          calibrate={calibrate}
          exNameOf={exNameOf}
          finalMascot={finalMascot}
          searchCal={search.cal}
          startAnotherSet={startAnotherSet}
          onSyncPendingNow={() => void syncPendingNow(true)}
          go={go}
        />
      )}

      {/* Duel / ranked result modal */}
      {duelResult && (
        <DuelResultModal
          tr={tr}
          duelResult={duelResult}
          profile={profile}
          mode={mode}
          duelTickets={duelTickets}
          streakGrew={streakGrew}
          streakNow={streakNow}
          xpDelta={xpDelta}
          coinsDelta={coinsDelta}
          myName={myName}
          oppDisplayName={oppDisplayName}
          oppAvatarSrc={safeOppAvatarSrc}
          clearRoundTimers={clearRoundTimers}
          prepareAnotherRound={prepareAnotherRound}
          onStartBotMatch={() => startBotMatchRef.current()}
          destroyConnAndPeer={destroyConnAndPeer}
          setOppConnected={setOppConnected}
          setConnState={setConnState}
          setOppName={setOppName}
          setOppAvatar={setOppAvatar}
          setOppElo={setOppElo}
          onStartSearch={startSearch}
          onBuyTickets={() => setShopOpen(true)}
          go={go}
        />
      )}

      <DuelShopModal
        open={shopOpen}
        onClose={() => setShopOpen(false)}
        onBalanceChange={(n) => setDuelResult((prev) => (prev ? { ...prev, ticketsLeft: n } : prev))}
      />
    </div>
  );
}

export default TrainPage;
