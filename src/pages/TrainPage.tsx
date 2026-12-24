import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PoseLandmarker } from '@mediapipe/tasks-vision';
import { Peer } from 'peerjs';
import type { DataConnection } from 'peerjs';
import { RepEngine } from '../pose/engine.mjs';
import { HINT_TEXTS, eloTier } from '../game/config.mjs';
import { Mascot } from '../game/mascot';
import { useStore } from '../lib/store';
import { haptic, shareUrl, copyText, tgUserName } from '../lib/telegram';
import type { ChallengeInfo, Quest, WorkoutResult } from '../lib/types';
import { getSharedLandmarker, preloadPoseModel } from '../lib/posePreload';
import { enqueuePendingWorkout, flushPendingWorkouts, getPendingWorkouts, removePendingWorkout, subscribePendingWorkouts } from '../lib/pendingWorkouts';
import { CameraGuide } from './CameraGuide';
import { useI18n, SPEECH_LANG } from '../lib/i18n';
import type { LangCode } from '../lib/i18n';
import { DuelShopModal } from '../components/DuelShopModal';

type ExerciseKey = 'push' | 'squat' | 'situp';
type Mode = 'free' | 'daily' | 'duel' | 'ranked' | 'challenge';
type RoundPhase = 'idle' | 'countdown' | 'active' | 'finished';
type CamStatus = 'off' | 'model' | 'camera' | 'on';

interface HudState {
  reps: number;
  bestSet: number;
  curSet: number;
  qualityPct: number;
  depthPct: number;
  phase: string;
  ready: boolean;
  formOk: boolean;
  formIssue: string | null;
  hintKey: string;
}

interface SetSummary {
  reps: number;
  bestSet: number;
  qualityPct: number;
  durationSec: number;
  offline?: boolean;
}

interface DuelResultState {
  outcome: 'win' | 'lose' | 'draw';
  title: string;
  subtitle: string;
  myScore: number;
  oppScore: number;
  confirmed: boolean;
  eloPending: boolean;
  eloFailed: boolean;
  delta?: number;
  newElo?: number;
  isBot?: boolean;
  ticketsLeft?: number;
  ticketsDelta?: number;
  dailyFree?: boolean;
}

interface FlyingEmoji {
  id: number;
  e: string;
  left: number;
}

interface PosePoint {
  x: number;
  y: number;
  z?: number;
  visibility?: number;
}

interface DetectResult {
  landmarks?: PosePoint[][];
  worldLandmarks?: PosePoint[][];
}

const EXERCISES: ExerciseKey[] = ['push', 'squat', 'situp'];
const MODES: Mode[] = ['free', 'daily', 'duel', 'ranked', 'challenge'];
const EMOS = ['🔥', '💪', '😂', '😈', '👏'];
const MILESTONES = [5, 10, 25, 50];
const RANKED_BOT_FALLBACK_SEC = 25;

const INITIAL_HUD: HudState = {
  reps: 0, bestSet: 0, curSet: 0, qualityPct: 100, depthPct: 0,
  phase: 'up', ready: false, formOk: true, formIssue: null, hintKey: 'start_cam',
};

const BONES: Array<[number, number]> = [
  [11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24], [23, 24],
  [23, 25], [25, 27], [24, 26], [26, 28], [15, 17], [17, 19], [15, 21], [16, 18],
  [18, 20], [16, 22], [27, 29], [29, 31], [28, 30], [30, 32], [27, 31], [28, 32],
];

const JOINTS = [11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28];

function isExercise(v: string | undefined): v is ExerciseKey {
  return v === 'push' || v === 'squat' || v === 'situp';
}

function isMode(v: string | undefined): v is Mode {
  return MODES.includes(v as Mode);
}

function normalizeRoom(v: string | undefined): string {
  const s = String(v || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 20);
  return s.length >= 3 ? s : '';
}

function sanitizeRoomKey(v: string): string {
  const s = String(v || '').toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 40);
  return s || 'pb-room';
}

function randomRoomCode(): string {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  let out = '';
  for (let i = 0; i < 6; i++) out += alphabet[Math.floor(Math.random() * alphabet.length)];
  return out;
}

function getMyElo(profile: ReturnType<typeof useStore>['profile'], _ex: ExerciseKey): number {
  if (!profile) return 1000;
  return profile.elo ?? profile.eloPush ?? 1000;
}

function clampNum(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function genUuid(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  } catch {}
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : ((r & 0x3) | 0x8)).toString(16);
  });
}

function computeBotElo(myElo: number, level: number): number {
  const lv = clampNum(Number(level) || 1, 1, 40);
  const effective = myElo * 0.8 + (1000 + (lv - 1) * 14) * 0.2;
  return clampNum(Math.round(effective + (Math.random() * 110 - 40)), 500, 2400);
}

function buildBotSchedule(ex: string, botElo: number, level: number): number[] {
  const lv = clampNum(Number(level) || 1, 1, 40);
  const eloMix = botElo * 0.85 + (1000 + (lv - 1) * 14) * 0.15;
  let base: number;
  if (ex === 'squat') base = clampNum(Math.round(12 + (eloMix - 700) * 0.038), 14, 85);
  else if (ex === 'situp') base = clampNum(Math.round(8 + (eloMix - 700) * 0.026), 10, 55);
  else base = clampNum(Math.round(8 + (eloMix - 700) * 0.028), 10, 60);
  const target = Math.max(5, Math.round(base * (1 + (Math.random() * 0.2 - 0.1))));

  const startAt = 1800 + Math.random() * 1200;
  const endAt = 57000 + Math.random() * 500;
  const weights: number[] = [];
  for (let k = 0; k < target; k++) {
    const u = k / Math.max(1, target - 1);
    weights.push(1 + 0.32 * Math.pow(u, 1.12) + (Math.random() * 0.26 - 0.13));
  }
  const sumW = weights.reduce((a, b) => a + b, 0);
  const span = endAt - startAt;
  const raw: number[] = [];
  let acc = startAt;
  for (let k = 0; k < target; k++) {
    raw.push(acc);
    acc += (span / sumW) * weights[k];
  }
  for (let k = 1; k < raw.length; k++) raw[k] = Math.max(raw[k], raw[k - 1] + 900);
  if (raw[raw.length - 1] > 57500) {
    const even = (57500 - startAt) / Math.max(1, raw.length - 1);
    return raw.map((_, k) => Math.round(startAt + even * k));
  }
  return raw.map((v) => Math.round(v));
}

function camErrorText(err: unknown, trFn: (key: string, params?: Record<string, string | number>, defaultValue?: string) => string): string {
  if (typeof window !== 'undefined' && !window.isSecureContext && window.location.hostname !== 'localhost' && window.location.hostname !== '127.0.0.1') {
    return trFn('auto.train.errHttps', undefined, 'Камера работает только по HTTPS. Открой Pushup Battle по защищённой ссылке и попробуй снова.');
  }
  const name = (err as { name?: string } | null)?.name || '';
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return trFn('auto.train.errNotAllowed', undefined, 'Доступ к камере запрещён. Разреши камеру в настройках Telegram / браузера и попробуй ещё раз');
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') return trFn('auto.train.errNotFound', undefined, 'Камера не найдена на устройстве');
  if (name === 'camera_timeout') return trFn('auto.train.errTimeout', undefined, 'Камера долго не отвечает. Закрой другие приложения с камерой, разреши доступ и нажми «Попробовать снова»');
  if (name === 'NotReadableError' || name === 'TrackStartError') return trFn('auto.train.errBusy', undefined, 'Камера занята другим приложением — закрой их и повтори');
  if (name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError') return trFn('auto.train.errConstraints', undefined, 'Не удалось подобрать параметры камеры. Попробуй ещё раз.');
  return trFn('auto.train.errGeneric', undefined, 'Не получилось включить камеру. Проверь разрешение доступа и попробуй ещё раз');
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => {
      const err = new Error('camera_timeout');
      (err as any).name = 'camera_timeout';
      reject(err);
    }, ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}

async function openCameraStream(): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('insecure_or_unsupported');
  const base = { width: { ideal: 960 }, height: { ideal: 1280 }, frameRate: { ideal: 30 } };
  try {
    return await withTimeout(navigator.mediaDevices.getUserMedia({
      video: { ...base, facingMode: { exact: 'user' } }, audio: false,
    }), 20000);
  } catch (firstErr) {
    const name = (firstErr as { name?: string } | null)?.name || '';
    if (name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError' || name === 'NotFoundError') {
      try {
        return await withTimeout(navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' } }), 15000);
      } catch {
        return await withTimeout(navigator.mediaDevices.getUserMedia({ video: true, audio: false }), 15000);
      }
    }
    throw firstErr;
  }
}

function drawPose(
  ctx: CanvasRenderingContext2D,
  canvas: HTMLCanvasElement,
  lm: Array<{ x: number; y: number; visibility?: number }> | null,
  vw: number,
  vh: number,
  formOk: boolean,
  formIssue: string | null,
) {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (!lm || !vw || !vh) return;
  const scale = Math.min(canvas.width / vw, canvas.height / vh);
  const ox = (canvas.width - vw * scale) / 2;
  const oy = (canvas.height - vh * scale) / 2;
  const px = (i: number) => ox + lm[i].x * vw * scale;
  const py = (i: number) => oy + lm[i].y * vh * scale;
  const visOk = (i: number) => !!lm[i] && Number.isFinite(lm[i].x) && Number.isFinite(lm[i].y) && (lm[i].visibility ?? 1) >= 0.5;
  const color = formOk ? '#22e66b' : (formIssue === 'frame' ? '#fb923c' : '#ef4444');
  const width = Math.max(4, Math.min(8, 3.5 * (window.devicePixelRatio || 1)));

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const [a, b] of BONES) {
    if (!visOk(a) || !visOk(b)) continue;
    ctx.beginPath();
    ctx.moveTo(px(a), py(a));
    ctx.lineTo(px(b), py(b));
    ctx.strokeStyle = 'rgba(3, 10, 20, 0.75)';
    ctx.lineWidth = width + 4;
    ctx.stroke();
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.stroke();
  }
  const radius = Math.max(5, width * 1.25);
  for (const i of JOINTS) {
    if (!visOk(i)) continue;
    ctx.beginPath();
    ctx.arc(px(i), py(i), radius, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.lineWidth = Math.max(2, radius * 0.42);
    ctx.strokeStyle = '#f8fafc';
    ctx.stroke();
  }
  ctx.restore();
}

function ModalShell({ children }: { children: React.ReactNode }) {
  return (
    <div
      style={{
        position: 'fixed', inset: 0, background: 'rgba(8,11,20,.88)', zIndex: 60,
        display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16,
      }}
    >
      <div className="card" style={{ width: '100%', maxWidth: 460, maxHeight: '92dvh', overflowY: 'auto', textAlign: 'center' }}>
        {children}
      </div>
    </div>
  );
}

function StatTile({ label, value, accent }: { label: string; value: string; accent?: string }) {
  return (
    <div className="card" style={{ padding: '10px 8px', borderRadius: 16, background: 'rgba(255,255,255,.04)' }}>
      <div style={{ fontFamily: "'Rubik', sans-serif", fontSize: 24, fontWeight: 900, color: accent || '#f8fafc' }}>{value}</div>
      <div className="muted small">{label}</div>
    </div>
  );
}

export function TrainPage({ search, go }: { search: Record<string, string>; go: (to: string) => void }) {
  const { t: tr, lang } = useI18n();
  const langRef = useRef<LangCode>(lang);
  langRef.current = lang;
  const trRef = useRef(tr);
  trRef.current = tr;
  const {
    profile, quests, challenges, getChallenge, recordWorkout, reportDuel, createChallenge, claimQuest, calibrate, mascotSay, track, pushToast,
    duelTickets, startDuelSession, startDailyBotSession, reportBotDuel, refundDuelTicket,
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
  const [soundOn, setSoundOn] = useState(() => {
    try { return localStorage.getItem('pb_sound_v1') !== '0'; } catch { return true; }
  });
  const soundOnRef = useRef(soundOn);
  soundOnRef.current = soundOn;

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
  const [pendingCount, setPendingCount] = useState(() => getPendingWorkouts().length);
  const [sendingPending, setSendingPending] = useState(false);
  const sendingPendingRef = useRef(false);
  const [manualSyncOk, setManualSyncOk] = useState(false);
  const finishKeyRef = useRef('');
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
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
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

  const audioCtxRef = useRef<AudioContext | null>(null);
  const startedAtRef = useRef<number | null>(null);
  const prevEngineRepsRef = useRef(0);
  const prevCurSetRef = useRef(0);
  const milestonesRef = useRef<Set<number>>(new Set());
  const recordedRef = useRef(false);
  const goalNotifiedRef = useRef(false);
  const hudCacheRef = useRef<HudState>(INITIAL_HUD);
  const unmountedRef = useRef(false);

  const peerRef = useRef<Peer | null>(null);
  const connRef = useRef<DataConnection | null>(null);
  const oppPidRef = useRef<string | null>(null);
  const roomKeyRef = useRef('');
  const oppRepsRef = useRef(0);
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
  const searchingRef = useRef(false);
  const tempPeerRef = useRef<Peer | null>(null);
  const reconnectRoomRef = useRef<(() => void) | null>(null);
  const botMatchRef = useRef(false);
  const botScheduleRef = useRef<number[]>([]);
  const botRepIdxRef = useRef(0);
  const botStartInflightRef = useRef(false);
  const ticketSessionIdRef = useRef<string | null>(null);
  const ticketSessionPromiseRef = useRef<Promise<any> | null>(null);
  const startBotMatchRef = useRef<() => Promise<void>>(async () => {});
  const dailyFreeBotRef = useRef(false);
  const preRoundStatsRef = useRef<{ xp: number; coins: number; streak: number } | null>(null);

  const itRef = useRef<(fromRemote?: boolean) => void>(() => {});
  const setupConnRef = useRef<(conn: DataConnection, roomKeyHint?: string) => void>(() => {});
  const handleDataRef = useRef<(e: unknown, conn: DataConnection) => void>(() => {});
  const roundTickRef = useRef<(nowPerf: number) => void>(() => {});
  const finalizeRoundRef = useRef<(opts?: { forcedOutcome?: 'win' | 'lose' | 'draw'; reason?: string }) => void>(() => {});

  const unlockAudio = useCallback(() => {
    try {
      if (!audioCtxRef.current) {
        const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (Ctx) audioCtxRef.current = new Ctx();
      }
      if (audioCtxRef.current && audioCtxRef.current.state === 'suspended') void audioCtxRef.current.resume();
    } catch { /* audio is optional */ }
  }, []);

  const playTone = useCallback((freqFrom: number, freqTo: number, dur: number, volume = 0.16) => {
    if (!soundOnRef.current) return;
    try {
      unlockAudio();
      const ctx = audioCtxRef.current;
      if (!ctx) return;
      const t = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freqFrom, t);
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, freqTo), t + dur);
      gain.gain.setValueAtTime(0.001, t);
      gain.gain.exponentialRampToValueAtTime(volume, t + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.001, t + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t);
      osc.stop(t + dur + 0.02);
    } catch { /* ignore */ }
  }, [unlockAudio]);

  const speak = useCallback((text: string) => {
    if (!soundOnRef.current) return;
    try {
      if (!('speechSynthesis' in window)) return;
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = SPEECH_LANG[langRef.current] || 'ru-RU';
      u.rate = 1.3;
      u.volume = 0.9;
      window.speechSynthesis.speak(u);
    } catch { /* ignore */ }
  }, []);

  const sendPeer = useCallback((payload: Record<string, unknown>) => {
    const c = connRef.current;
    if (c && c.open) {
      try { c.send(payload); } catch { /* ignore */ }
    }
  }, []);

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

  const stopCamera = useCallback(() => {
    stopLoop();
    cameraOnRef.current = false;
    setCameraOn(false);
    setCamStatus('off');
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => { try { t.stop(); } catch { /* ignore */ } });
      streamRef.current = null;
    }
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
  }, [stopLoop]);

  const ensureLandmarker = useCallback((): Promise<PoseLandmarker> => {
    if (landmarkerRef.current) return Promise.resolve(landmarkerRef.current);
    return getSharedLandmarker().then((lm) => {
      landmarkerRef.current = lm;
      return lm;
    });
  }, []);

  const loopBody = useCallback((nowPerf: number) => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    const stage = stageRef.current;
    const lmEngine = landmarkerRef.current;

    if (video && canvas && stage) {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const bw = Math.max(1, Math.round(stage.clientWidth * dpr));
      const bh = Math.max(1, Math.round(stage.clientHeight * dpr));
      if (canvas.width !== bw || canvas.height !== bh) { canvas.width = bw; canvas.height = bh; }
    }

    roundTickRef.current(nowPerf);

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
        const canFeedEngine = !finishOpenRef.current && lm && (
          duelLike
            ? phaseNow === 'active' && nowPerf >= roundStartPerfRef.current && nowPerf < roundEndPerfRef.current
            : true
        );

        if (canFeedEngine && engineRef.current) {
          try {
            const aspect = video.videoWidth && video.videoHeight ? video.videoWidth / video.videoHeight : 3 / 4;
            const out = engineRef.current.pushFrame(lm, world || lm, tsRef.current, aspect) as any;
            const engReps = Number(out.reps) || 0;
            const curSet = Number(out.curSet) || 0;
            if (engReps > prevEngineRepsRef.current) {
              prevEngineRepsRef.current = engReps;
              myRepsRef.current = engReps;
              if (!startedAtRef.current) startedAtRef.current = Date.now();
              playTone(880, 1180, 0.08, 0.18);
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
        );
      }
    }

    if (loopRunningRef.current) rafRef.current = requestAnimationFrame((t) => loopBody(t));
  }, [playTone, pushHud, sendPeer]);

  const startLoop = useCallback(() => {
    if (loopRunningRef.current) return;
    loopRunningRef.current = true;
    rafRef.current = requestAnimationFrame((t) => loopBody(t));
  }, [loopBody]);

  const startCamera = useCallback(async (): Promise<boolean> => {
    if (cameraOnRef.current) return true;
    unlockAudio();
    setCamError(null);
    const modelAlreadyReady = Boolean(landmarkerRef.current);
    setCamStatus(modelAlreadyReady ? 'camera' : 'model');
    let acquired: MediaStream | null = null;
    let modelDone = modelAlreadyReady;
    try {
      const modelPromise = ensureLandmarker().then(() => {
        modelDone = true;
        setCamStatus((s) => (s === 'model' ? 'camera' : s));
      });
      const streamPromise = openCameraStream().then((s) => { acquired = s; return s; });
      const [, stream] = await Promise.all([modelPromise, streamPromise]);
      acquired = stream;
      if (unmountedRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return false;
      }
      streamRef.current = stream;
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
      if (acquired) acquired.getTracks().forEach((t) => { try { t.stop(); } catch { /* ignore */ } });
      streamRef.current = null;
      cameraOnRef.current = false;
      setCameraOn(false);
      setCamStatus('off');
      try { console.warn('Camera start failed:', (err as any)?.name, (err as any)?.message, { modelDone }); (window as any).__pbCamLastErr = { name: (err as any)?.name, message: (err as any)?.message, modelDone, ts: Date.now() }; } catch {}
      const modelErr = !modelDone && !(err && (err as { name?: string }).name?.includes('Error') && ['NotAllowedError', 'SecurityError', 'NotFoundError', 'NotReadableError', 'OverconstrainedError'].includes((err as { name: string }).name));
      setCamError(modelErr
        ? trRef.current('auto.train.modelLoadError', undefined, 'Не удалось загрузить модель зрения Огурчика. Проверь интернет и нажми «Попробовать снова»')
        : camErrorText(err, trRef.current));
      return false;
    }
  }, [ensureLandmarker, ex, startLoop, track, unlockAudio]);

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

  // Sync pending queue counter with local queue updates
  useEffect(() => {
    const update = () => setPendingCount(getPendingWorkouts().length);
    const unsub = subscribePendingWorkouts(update);
    window.addEventListener('online', update);
    return () => { unsub(); window.removeEventListener('online', update); };
  }, []);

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

  const toggleSound = () => {
    const next = !soundOn;
    setSoundOn(next);
    soundOnRef.current = next;
    try { localStorage.setItem('pb_sound_v1', next ? '1' : '0'); } catch { /* ignore */ }
    if (!next && 'speechSynthesis' in window) window.speechSynthesis.cancel();
    if (next) { unlockAudio(); playTone(880, 1180, 0.08); }
  };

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
      ticketSessionIdRef.current = null;
      ticketSessionPromiseRef.current = null;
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
    if (c) { try { c.close(); } catch { /* ignore */ } }
    if (p) { try { p.destroy(); } catch { /* ignore */ } }
  }, []);

  const clearSearchClock = useCallback(() => {
    if (searchClockRef.current) { clearInterval(searchClockRef.current); searchClockRef.current = null; }
  }, []);

  const cancelSearch = useCallback(() => {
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
      ticketSessionIdRef.current = null;
      ticketSessionPromiseRef.current = null;
    }
    setStatusText(trRef.current('auto.train.searchStopped', undefined, 'Поиск соперника остановлен'));
  }, [clearSearchClock, destroyConnAndPeer]);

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
        av: profileRef.current?.avatarUrl || null,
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
      setOppConnected(false);
      setConnState('closed');
      setStatusText(trRef.current('auto.train.oppDisconnected', undefined, 'Соперник отключился'));
      if (roundPhaseRef.current === 'countdown' || roundPhaseRef.current === 'active') {
        finalizeRoundRef.current({ reason: 'disconnect' });
      }
      reconnectRoomRef.current?.();
    });
    conn.on('error', () => {
      if (connRef.current !== conn || unmountedRef.current) return;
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

    const p = isHost ? new Peer(hostPeerId) : new Peer();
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
      }, 6500);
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
      }, 2500);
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
    };
  }, [mode, roomCode, isHost, peerNonce]);

  // Round timer & scoring tick driven by RAF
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
        activeStartPerfRef.current = nowPerf;
        lastTimeLeftRef.current = 60;
        setTimeLeft(60);
        setCountdownNum(null);
        setRoundPhaseBoth('active');
        playTone(660, 1320, 0.25, 0.2);
        speak(tr('auto.train.speechStart', undefined, 'Старт!'));
        return;
      }
      const sec = Math.max(1, Math.ceil(rem / 1000));
      if (sec !== lastCountdownSecRef.current) {
        lastCountdownSecRef.current = sec;
        setCountdownNum(sec);
        playTone(640, 640, 0.07, 0.14);
        speak(String(sec));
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
        speak(tr('auto.train.speechFinish', undefined, 'Финиш!'));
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

  // Start 60s round (5s countdown). Host sends {t:'start', ex} first.
  const it = useCallback((fromRemote = false) => {
    if (roundPhaseRef.current === 'countdown' || roundPhaseRef.current === 'active') return;
    const duelLike = modeRef.current === 'duel' || modeRef.current === 'ranked';
    const isBotRound = botMatchRef.current === true;
    const connOpen = Boolean(connRef.current?.open);
    if (duelLike && !connOpen && !isBotRound) {
      setStatusText(trRef.current('auto.train.connectToDuelFirst', undefined, 'Подключись к сопернику, чтобы начать дуэль'));
      return;
    }
    if (isBotRound) botRepIdxRef.current = 0;
    if (!cameraOnRef.current && !fromRemote) {
      setStatusText(trRef.current('auto.train.enableCamForBody', undefined, 'Сначала включи камеру — Огурчик должен видеть тело'));
      pushToast(trRef.current('auto.train.enableCamBeforeRound', undefined, 'Включи камеру перед стартом раунда'), 'warn');
      return;
    }
    if (!cameraOnRef.current && fromRemote) {
      pushToast(trRef.current('auto.train.roundStartsEnableCam', undefined, 'Раунд стартует! Быстрее включи камеру'), 'warn');
    }
    if (modeRef.current === 'ranked' && !isBotRound && !ticketSessionPromiseRef.current) {
      const sid = genUuid();
      ticketSessionIdRef.current = sid;
      ticketSessionPromiseRef.current = startDuelSession({ sessionId: sid, ex: exRef.current, isBot: false });
    }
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
    roundWorkoutSentRef.current = false;
    setOppReps(0);
    setOppReady(false);
    setMyReady(true);
    setSurrenderConfirm(false);
    setDuelResult(null);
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
    if (duelLike && isHostRoundRef.current) sendPeer({ t: 'start', ex: exRef.current });
    playTone(640, 640, 0.07, 0.14);
    speak('5');
  }, [clearEloPoll, clearRoundTimers, pushHud, pushToast, sendPeer, setRoundPhaseBoth, speak, startDuelSession, unlockAudio]);
  itRef.current = it;

  // Expose host start without sending duplicate start from guest auto actions
  const hostStartRound = () => {
    if (modeRef.current === 'duel' && !isHostRoundRef.current) return;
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
    if (opts?.reason === 'surrender_me') {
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
    const endPerf = roundPhase === 'finished' ? Math.min(performance.now(), roundEndPerfRef.current) : performance.now();
    const activeSec = activeStartPerfRef.current ? Math.max(0, (endPerf - activeStartPerfRef.current) / 1000) : 0;
    const durationSec = Math.max(Math.round(activeSec), Math.ceil(myScore * 0.45), 3);

    setDuelResult({
      outcome, title, subtitle: opts?.reason === 'disconnect' ? subtitle : tr('auto.train.techPctSuffix', { sub: subtitle, q: quality }, '{sub} · техника {q}%'),
      myScore, oppScore, confirmed: false, eloPending: true, eloFailed: false,
      isBot: wasBot,
      dailyFree: wasBot && dailyFreeBotRef.current,
    });
    if (outcome === 'win') { mascotSay('win'); haptic('success'); } else if (outcome === 'lose') { mascotSay('lose'); }

    if (!roundWorkoutSentRef.current && myScore >= 1 && activeSec >= 5) {
      roundWorkoutSentRef.current = true;
      recordWorkout({
        exercise: exNow, reps: myScore, bestSet,
        durationSec, context: modeRef.current === 'ranked' ? 'ranked' : 'duel',
      }).then(() => {}).catch(() => {});
    }

    const roomKey = roomKeyRef.current || sanitizeRoomKey('goypadal-' + roomCode);
    const isRankedNow = modeRef.current === 'ranked';
    const sid = isRankedNow ? ticketSessionIdRef.current : null;
    const args = {
      room: roomKey, ex: exNow, myScore, oppScore, oppPid: oppPidRef.current || undefined,
      sessionId: sid, settleTimeout: opts?.reason === 'disconnect' || opts?.reason === 'surrender_me',
    };
    const applyServer = (r: any) => {
      if (unmountedRef.current) return false;
      if (r?.applied === true) {
        clearEloPoll();
        setDuelResult((prev) => prev ? {
          ...prev,
          confirmed: true, eloPending: false, eloFailed: false,
          delta: Number(r.delta) || 0,
          newElo: Number(r.newElo) || undefined,
          ticketsLeft: typeof r.duelTickets === 'number' ? r.duelTickets : prev.ticketsLeft,
          ticketsDelta: typeof r.ticketsDelta === 'number' ? r.ticketsDelta : prev.ticketsDelta,
        } : prev);
        return true;
      }
      if (r?.disputed) {
        clearEloPoll();
        setDuelResult((prev) => prev ? { ...prev, eloPending: false, eloFailed: true } : prev);
        return true;
      }
      return false;
    };

    if (wasBot) {
      const isSurrender = Boolean(opts?.reason?.startsWith('surrender') && opts?.reason !== 'surrender_opp');
      const botArgs = {
        sessionId: ticketSessionIdRef.current || '',
        ex: exNow, myScore, botScore: oppScore, durationSec, surrender: isSurrender,
      };
      reportBotDuel(botArgs).then((r: any) => {
        if (applyServer(r)) return;
        setTimeout(() => {
          if (unmountedRef.current) return;
          reportBotDuel(botArgs).then((r2: any) => {
            if (!applyServer(r2) && !unmountedRef.current) {
              setDuelResult((prev) => prev ? { ...prev, eloPending: false, eloFailed: true } : prev);
            }
          }).catch(() => {
            if (!unmountedRef.current) setDuelResult((prev) => prev ? { ...prev, eloPending: false, eloFailed: true } : prev);
          });
        }, 1600);
      }).catch(() => {
        if (!unmountedRef.current) setDuelResult((prev) => prev ? { ...prev, eloPending: false, eloFailed: true } : prev);
      });
      return;
    }

    const failWithRefund = () => {
      if (unmountedRef.current) return;
      setDuelResult((prev) => prev ? { ...prev, eloPending: false, eloFailed: true } : prev);
      if (sid) {
        void refundDuelTicket(sid).then((rr: any) => {
          if (rr && typeof rr.duelTickets === 'number' && !unmountedRef.current) {
            setDuelResult((prev) => prev ? { ...prev, ticketsLeft: rr.duelTickets } : prev);
          }
        });
      }
    };

    reportDuel({ ...args, submit: true }).then((r) => {
      if (applyServer(r)) return;
      if (r && (r.waiting || (!r.error && r.applied === false))) {
        let tries = 0;
        clearEloPoll();
        const delays = [2200, 4200, 6500];
        const scheduleNext = (delay: number) => {
          eloPollRef.current = setTimeout(runCheck, delay);
        };
        const runCheck = () => {
          if (unmountedRef.current) return;
          if (typeof document !== 'undefined' && document.hidden) {
            scheduleNext(2000);
            return;
          }
          reportDuel({ ...args, submit: false }).then((pr) => {
            if (applyServer(pr)) return;
            tries++;
            if (tries >= delays.length) {
              clearEloPoll();
              failWithRefund();
              return;
            }
            scheduleNext(delays[tries] - delays[tries - 1]);
          }).catch(() => {
            tries++;
            if (tries >= delays.length) {
              clearEloPoll();
              failWithRefund();
            } else scheduleNext(3000);
          });
        };
        scheduleNext(delays[0]);
      } else {
        failWithRefund();
      }
    }).catch(() => {
      failWithRefund();
    });
  };

  handleDataRef.current = (raw: unknown, conn: DataConnection) => {
    if (!raw || typeof raw !== 'object' || connRef.current !== conn) return;
    const e = raw as Record<string, any>;
    switch (e.t) {
      case 'hi': {
        setOppName(String(e.name || '').slice(0, 24));
        setOppAvatar(typeof e.av === 'string' && e.av.startsWith('https://') ? e.av.slice(0, 300) : null);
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
        if (roundFinalizedRef.current || roundPhaseRef.current === 'finished') break;
        const n = Math.max(0, Number(e.n) | 0);
        if (n <= oppRepsRef.current) break;
        oppRepsRef.current = n;
        setOppReps(n);
        break;
      }
      case 'ready': {
        setOppReady(true);
        break;
      }
      case 'start': {
        if (roundPhaseRef.current === 'countdown' || roundPhaseRef.current === 'active') break;
        if (isExercise(e.ex)) {
          if (isExercise(e.ex) && e.ex !== exRef.current) {
            engineRef.current?.setExercise(e.ex);
            setEx(e.ex);
            exRef.current = e.ex;
          }
        }
        searchingRef.current = false;
        setSearching(false);
        clearSearchClock();
        setDuelResult(null);
        itRef.current(true);
        break;
      }
      case 'final': {
        const n = Math.max(oppRepsRef.current, Math.max(0, Number(e.n) | 0));
        oppRepsRef.current = n;
        oppFinishedRef.current = true;
        setOppReps(n);
        if ((roundPhaseRef.current === 'finished') && !roundFinalizedRef.current) {
          finalizeRoundRef.current({ reason: 'time' });
        }
        break;
      }
      case 'surrender': {
        if (Number.isFinite(e.n)) {
          const n = Math.max(oppRepsRef.current, Math.max(0, Number(e.n) | 0));
          oppRepsRef.current = n;
          setOppReps(n);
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
    const hadConn = Boolean(connRef.current?.open);
    if (hadConn) sendPeer({ t: 'surrender', n: myRepsRef.current });
    sendPeer({ t: 'final', n: myRepsRef.current });
    const isSurrenderReason = hadConn || botMatchRef.current;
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
    if ((profileRef.current?.duelTickets ?? 0) <= 0 && !dailyDuelRef.current) {
      cancelSearch();
      setShopOpen(true);
      pushToast(trRef.current('tickets.noTicketsToast'), 'info');
      return;
    }
    botStartInflightRef.current = true;
    try {
      searchCancelRef.current = true;
      clearSearchClock();
      const tp = tempPeerRef.current;
      tempPeerRef.current = null;
      if (tp && tp !== peerRef.current) { try { tp.destroy(); } catch { /* ignore */ } }
      destroyConnAndPeer();
      searchingRef.current = false;
      setSearching(false);
      setConnState('idle');

      const botElo = computeBotElo(myEloRef.current, profileRef.current?.level ?? 1);
      botScheduleRef.current = buildBotSchedule(exRef.current, botElo, profileRef.current?.level ?? 1);
      botRepIdxRef.current = 0;
      const sessionId = genUuid();

      const useDailyBot = dailyDuelRef.current;
      dailyFreeBotRef.current = false;
      const r: any = useDailyBot
        ? await startDailyBotSession({ sessionId, ex: exRef.current, botElo })
        : await startDuelSession({ sessionId, ex: exRef.current, isBot: true, botElo });
      if (unmountedRef.current) return;
      if (!r || !r.ok) {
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
      if (useDailyBot) dailyFreeBotRef.current = true;

      ticketSessionIdRef.current = r.sessionId || sessionId;
      ticketSessionPromiseRef.current = null;
      botMatchRef.current = true;
      setIsBotMatch(true);
      roomKeyRef.current = sanitizeRoomKey('bot-' + sessionId);
      oppPidRef.current = null;
      oppRepsRef.current = 0;
      oppFinishedRef.current = false;
      setOppReps(0);
      setOppReady(true);
      setOppElo(botElo);
      const botName = trRef.current('tickets.botName', undefined, 'Бот Огурчик');
      setOppName(botName);
      setOppAvatar(null);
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
  }, [cancelSearch, clearSearchClock, destroyConnAndPeer, pushToast, resetLocalCounter, setRoundPhaseBoth, startCamera, startDuelSession, startDailyBotSession]);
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

    searchCancelRef.current = false;
    searchingRef.current = true;
    setSearching(true);
    setSearchAttempt(0);
    setSearchElapsed(0);
    clearSearchClock();
    const startedMs = Date.now();
    searchClockRef.current = setInterval(() => {
      setSearchElapsed(Math.floor((Date.now() - startedMs) / 1000));
      if (!botTriggered && Date.now() - startedMs >= RANKED_BOT_FALLBACK_SEC * 1000) {
        if (searchCancelRef.current || botMatchRef.current || found || connRef.current?.open || modeRef.current !== 'ranked') return;
        botTriggered = true;
        void startBotMatchRef.current();
      }
    }, 500);
    setStatusText(trRef.current('auto.train.searchingLevel', undefined, 'Ищем соперника твоего уровня…'));

    const cancelled = () => searchCancelRef.current || unmountedRef.current || modeRef.current !== 'ranked';
    const sleep = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

    const makePeer = (id?: string, timeoutMs = 8000): Promise<Peer | null> => new Promise((resolve) => {
      let settled = false;
      let p: Peer;
      try { p = id ? new Peer(id) : new Peer(); } catch { resolve(null); return; }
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

      let incoming: DataConnection | null = null;
      const onIncoming = (c: DataConnection) => {
        if (incoming || cancelled()) {
          c.on('open', () => { try { c.close(); } catch { /* ignore */ } });
          return;
        }
        incoming = c;
      };
      hp.on('connection', onIncoming);
      setConnState('waiting');
      setStatusText(trRef.current('auto.train.queueActiveNearElo', undefined, 'Очередь активна — ждём соперника рядом с твоим ELO…'));
      const waitUntil = Date.now() + 5000 + Math.random() * 3000;
      while (!incoming && !cancelled() && Date.now() < waitUntil) await sleep(200);
      try { (hp as any).removeListener('connection', onIncoming); } catch { /* ignore */ }

      if (incoming && !cancelled()) {
        found = true;
        tempPeerRef.current = null;
        setupConnRef.current(incoming, roomKeyRef.current);
        break;
      }
      try { hp.destroy(); } catch { /* ignore */ }
      tempPeerRef.current = null;
      if (peerRef.current === hp) peerRef.current = null;
      rd++;
      setSearchAttempt(rd);
      await sleep(800);
    }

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
    ticketSessionIdRef.current = null;
    ticketSessionPromiseRef.current = null;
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

  const syncPendingNow = useCallback(async (manual = false) => {
    if (sendingPendingRef.current) return;
    sendingPendingRef.current = true;
    setSendingPending(true);
    try {
      await flushPendingWorkouts(recordWorkout as any, { silent: true });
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

  // Auto-resend pending workouts from open result modal only when network comes back
  useEffect(() => {
    if (!finishOpen || pendingCount <= 0) return;
    const onOnline = () => { void syncPendingNow(true); };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [finishOpen, pendingCount, syncPendingNow]);

  const finishSet = async () => {
    if (recordedRef.current || finishing) return;
    const eng = engineRef.current;
    const myReps = Number(eng?.reps ?? hud.reps) || 0;
    const bestSet = Number(eng?.bestSet ?? hud.bestSet) || 0;
    const quality = eng?.qualityPct ? eng.qualityPct() : hud.qualityPct;
    const startMs = startedAtRef.current || Date.now();
    const durationSec = Math.max(Math.round((Date.now() - startMs) / 1000), Math.ceil(myReps * 0.45), 3);
    const key = finishKeyRef.current || `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    finishKeyRef.current = key;
    const context = mode === 'challenge' ? 'challenge' : mode === 'daily' ? 'daily' : 'free';
    const challengeCode = mode === 'challenge' ? chCode : undefined;
    recordedRef.current = true;
    setSummary({ reps: myReps, bestSet, qualityPct: quality, durationSec });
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
      const payload = { exercise: ex, reps: myReps, bestSet, durationSec, context, challengeCode };
      const res = await (recordWorkout as any)(payload, { silent: true });
      if (res && res.ok) {
        setWorkoutResult(res as WorkoutResult);
        setSummary((s) => (s ? { ...s, offline: false } : s));
        removePendingWorkout(key);
      } else {
        enqueuePendingWorkout({ key, exercise: ex, reps: myReps, bestSet, durationSec, context, challengeCode });
        setWorkoutResult(null);
        setSummary((s) => (s ? { ...s, offline: true } : s));
      }
    } catch {
      enqueuePendingWorkout({
        key, exercise: ex, reps: myReps, bestSet, durationSec, context, challengeCode,
      });
      setSummary((s) => (s ? { ...s, offline: true } : s));
    } finally {
      setPendingCount(getPendingWorkouts().length);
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

  const handleBack = () => {
    if (roundPhase === 'countdown' || roundPhase === 'active') {
      if (!backConfirm) {
        setBackConfirm(true);
        if (backTimerRef.current) clearTimeout(backTimerRef.current);
        backTimerRef.current = setTimeout(() => setBackConfirm(false), 4500);
        return;
      }
      if (connRef.current?.open) sendPeer({ t: 'surrender', n: myRepsRef.current });
    }
    searchCancelRef.current = true;
    stopCamera();
    destroyConnAndPeer();
    go(mode === 'duel' || mode === 'ranked' ? '/duel' : '/');
  };

  // Full unmount cleanup — camera tracks, RAF, peers, timers, speech, audio (shared model stays alive)
  useEffect(() => {
    return () => {
      unmountedRef.current = true;
      searchCancelRef.current = true;
      loopRunningRef.current = false;
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => { try { t.stop(); } catch { /* ignore */ } });
        streamRef.current = null;
      }
      if (connRef.current) { try { connRef.current.close(); } catch { /* ignore */ } connRef.current = null; }
      if (peerRef.current) { try { peerRef.current.destroy(); } catch { /* ignore */ } peerRef.current = null; }
      if (tempPeerRef.current) { try { tempPeerRef.current.destroy(); } catch { /* ignore */ } tempPeerRef.current = null; }
      if (endWaitTimerRef.current) clearTimeout(endWaitTimerRef.current);
      if (surrenderTimerRef.current) clearTimeout(surrenderTimerRef.current);
      if (backTimerRef.current) clearTimeout(backTimerRef.current);
      if (eloPollRef.current) clearInterval(eloPollRef.current);
      if (autoStartTimerRef.current) clearTimeout(autoStartTimerRef.current);
      if (searchClockRef.current) clearInterval(searchClockRef.current);
      emojiTimersRef.current.forEach((id) => clearTimeout(id));
      emojiTimersRef.current.clear();
      landmarkerRef.current = null;
      if (audioCtxRef.current) { try { void audioCtxRef.current.close(); } catch { /* ignore */ } }
      try { if ('speechSynthesis' in window) window.speechSynthesis.cancel(); } catch { /* ignore */ }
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
  const duelLike = mode === 'duel' || mode === 'ranked';
  const roundBusy = roundPhase === 'countdown' || roundPhase === 'active';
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
  const renderHexAvatar = (src: string | null | undefined, ring: string, fallback: string) => (
    <div style={{ width: 68, height: 76, background: ring, clipPath: hexClip, padding: 3, boxSizing: 'border-box', flexShrink: 0 }}>
      <div style={{ width: '100%', height: '100%', background: '#1f2433', clipPath: hexClip, overflow: 'hidden', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        {src ? (
          <img src={src} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} />
        ) : (
          <span style={{ fontFamily: "'Rubik', sans-serif", fontWeight: 800, fontSize: 26, color: '#f8fafc' }}>{fallback}</span>
        )}
      </div>
    </div>
  );
  const clockText = roundPhase === 'countdown'
    ? '1:00'
    : `${Math.floor(timeLeft / 60)}:${String(timeLeft % 60).padStart(2, '0')}`;

  const connDotColor = connState === 'connected' ? '#22c55e' : connState === 'waiting' || connState === 'connecting' || connState === 'creating' ? '#fbbf24' : connState === 'idle' ? '#64748b' : '#94a3b8';
  const targetReps = challenge?.creatorReps ?? 0;
  const inviteLink = `https://t.me/pushupbattleapp_bot/pushupbattle?startapp=room_${roomCode}&mode=fullscreen`;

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

  return (
    <div className="page" style={{ paddingTop: 'max(12px, calc(var(--tg-top-inset, 0px) + 6px))', paddingBottom: 28, position: 'relative' }}>
      <style>{`
        @keyframes pbFlyEmo { 0% { transform: translateY(0) scale(.7); opacity: 0; } 15% { opacity: 1; transform: translateY(-20px) scale(1.25); } 100% { transform: translateY(-230px) scale(1.05); opacity: 0; } }
        @keyframes pbPulseSoft { 0%,100% { transform: scale(1); } 50% { transform: scale(1.05); } }
      `}</style>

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

      {backConfirm && (
        <div className="card mb12" style={{ padding: 12, borderColor: 'rgba(251,191,36,.6)' }}>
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
      {duelLike && !roundBusy && (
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
                <span className="chip chip-blue">{tr('train.roomCodeChip', { code: roomCode })}</span>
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
        <div className="card mb8 row between" style={{ padding: '8px 12px', borderColor: 'rgba(251,191,36,.45)', gap: 8 }}>
          <span className="small bold" style={{ color: '#fcd34d', flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{statusText}</span>
          {mode === 'duel' && (
            <button className="btn btn-dark btn-sm" onClick={restartRoomConnection}>{tr('train.reconnect')}</button>
          )}
        </div>
      )}

      {/* Camera stage: video + canvas mirrored together; HUD outside mirror wrapper */}
      <div
        ref={stageRef}
        className="cam-stage"
        style={{
          position: 'relative', width: '100%',
          aspectRatio: cameraIdleOff ? 'auto' : String(videoAspect || 3 / 4),
          height: cameraIdleOff ? 172 : undefined,
          maxHeight: cameraIdleOff ? 180 : duelLike ? '70dvh' : '62dvh',
          minHeight: cameraIdleOff ? 0 : 250,
          background: '#070b14', borderRadius: 24, overflow: 'hidden',
          border: '1px solid rgba(255,255,255,.09)',
        }}
      >
        <div style={{ position: 'absolute', inset: 0, transform: 'scaleX(-1)' }}>
          <video
            ref={videoRef}
            playsInline
            muted
            onLoadedMetadata={(e) => {
              const v = e.currentTarget;
              if (v.videoWidth && v.videoHeight) setVideoAspect(v.videoWidth / v.videoHeight);
            }}
            style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'contain' }}
          />
          <canvas ref={canvasRef} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }} />
        </div>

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
        {duelLike && (roundPhase === 'countdown' || roundPhase === 'active' || (oppConnected && !duelResult && roundPhase !== 'finished')) && (
          <div style={{ position: 'absolute', top: 10, left: 10, right: 10, zIndex: 4, pointerEvents: 'none', background: 'rgba(20,22,31,.95)', borderRadius: 24, border: '1px solid rgba(255,255,255,.09)', padding: '10px 14px 12px', boxShadow: '0 10px 28px rgba(0,0,0,.42)' }}>
            <div style={{ textAlign: 'center', textTransform: 'uppercase', letterSpacing: '.14em', fontSize: 11, fontWeight: 700, color: '#9ca3af' }}>
              {mode === 'ranked' ? titleByMode.ranked : titleByMode.duel}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 8 }}>
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', minWidth: 0, flex: 1 }}>
                {renderHexAvatar(profile?.avatarUrl, '#4ade80', myName.trim().slice(0, 1).toUpperCase())}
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
              <div style={{ fontFamily: "'Rubik', sans-serif", fontWeight: 900, fontSize: 26, color: '#4ade80', minWidth: 36, textAlign: 'left', lineHeight: 1 }}>{hud.reps}</div>
              <div style={{ position: 'relative', height: 11, borderRadius: 999, overflow: 'hidden', flex: 1, display: 'flex', background: '#262b38' }}>
                <div style={{ width: `${ropePct}%`, height: '100%', background: 'linear-gradient(90deg,#16a34a,#4ade80)', transition: 'width .25s ease' }} />
                <div style={{ flex: 1, height: '100%', background: 'linear-gradient(90deg,#dc2626,#ef4444)' }} />
                {hud.reps === oppReps && (
                  <div style={{ position: 'absolute', left: '50%', top: 0, bottom: 0, width: 2, background: '#ffffff', transform: 'translateX(-50%)' }} />
                )}
              </div>
              <div style={{ fontFamily: "'Rubik', sans-serif", fontWeight: 900, fontSize: 26, color: '#ef4444', minWidth: 36, textAlign: 'right', lineHeight: 1 }}>{oppReps}</div>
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
        {cameraOn && (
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
      <div className="mt12 col" style={{ gap: 10 }}>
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

            {roundBusy && (
              <button className="btn btn-danger btn-block" onClick={surrenderRound}>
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
          <Mascot size={96} mood="hype" line={tr('auto.train.oppFoundShort', { name: oppDisplayName }, 'Соперник найден: {name}')} />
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
        <ModalShell>
          <div style={{ paddingTop: 64, marginBottom: 2 }}>
            <Mascot size={110} mood={finalMascot.mood} line={finalMascot.line} />
          </div>
          <h2 className="h1 mt8">
            {summary.reps === 0 ? tr('train.resultZero') : mode === 'challenge' ? (summary.reps > targetReps ? tr('auto.train.challengeWinTitle', undefined, 'Победа в вызове!') : summary.reps === targetReps ? tr('auto.train.challengeDrawTitle', undefined, 'Ничья в вызове!') : tr('auto.train.challengeLostTitle', undefined, 'Вызов не покорился')) : tr('train.resultTitle')}
          </h2>

          {summary.reps === 0 ? (
            <>
              <p className="small muted mt12" style={{ fontSize: 14 }}>{tr('train.zeroTip')}</p>
              <button className="btn btn-primary btn-block mt16" onClick={startAnotherSet}>{tr('train.tryAgain')}</button>
              <button className="btn btn-dark btn-block mt8" onClick={() => go('/')}>{tr('train.toHome')}</button>
            </>
          ) : (
            <>
              <div className="grid2 mt12" style={{ gap: 8 }}>
                <StatTile label={tr('train.statReps')} value={String(summary.reps)} accent="#4ade80" />
                <StatTile label={tr('train.statBestSet')} value={String(summary.bestSet)} accent="#7dd3fc" />
                <StatTile label={tr('train.statTime')} value={`${summary.durationSec} ${tr('common.sec')}`} />
                <StatTile label={tr('train.statQuality')} value={`${summary.qualityPct}%`} accent="#fcd34d" />
              </div>

              <div className="row center mt12" style={{ justifyContent: 'center', gap: 8, flexWrap: 'wrap' }}>
                {(workoutResult?.xpGained ?? 0) > 0 && <span className="chip chip-green">+{workoutResult?.xpGained} XP</span>}
                {(workoutResult?.coinsGained ?? 0) > 0 && <span className="chip chip-gold">+{workoutResult?.coinsGained} {tr('auto.train.coinsWord', undefined, 'монет')}</span>}
                {finishing && <span className="chip chip-blue">{tr('train.savingOnServer')}</span>}
                {manualSyncOk && !summary.offline && !workoutResult && <span className="chip chip-green">{tr('train.sentOk')}</span>}
                {!summary.offline && !finishing && workoutResult && !workoutResult.xpGained && (
                  <span className="chip chip-green">{tr('auto.train.savedOnServer', undefined, 'Записано на сервере ✓')}</span>
                )}
              </div>

              {summary.offline && (
                <div className="card mt12" style={{ padding: 13, textAlign: 'left', background: 'rgba(34,197,94,.10)', borderColor: 'rgba(74,222,128,.38)' }}>
                  <div className="small" style={{ color: '#bbf7d0', lineHeight: 1.4, fontSize: 12.5 }}>
                    {tr('train.offlineQueueMsg')}
                  </div>
                  <button
                    className="btn btn-primary btn-block mt12"
                    disabled={sendingPending}
                    onClick={() => void syncPendingNow(true)}
                  >
                    {sendingPending ? tr('train.sendingNow') : tr('train.sendNow')}
                  </button>
                </div>
              )}

              {(workoutResult || mainQuest) && (
                <div className="card mt12" style={{ textAlign: 'left', padding: 14, background: 'rgba(255,255,255,.03)' }}>
                  <div className="row between small">
                    <span className="bold">{tr('train.streakDaysLabel', { n: workoutResult?.profile?.streakCurrent ?? profile?.streakCurrent ?? 0 })}</span>
                    {workoutResult?.streakToday && <span className="chip chip-green">{tr('train.streakSaved')}</span>}
                  </div>
                  {mainQuest && (
                    <div className="mt12">
                      <div className="row between small muted"><span>{tr('train.dailyGoalLabel')}</span><span>{modalGoalProgress} / {mainQuest.target}</span></div>
                      <div className="bar bar-gold mt8"><i style={{ width: `${Math.min(100, (modalGoalProgress / Math.max(1, mainQuest.target)) * 100)}%` }} /></div>
                    </div>
                  )}
                  {mainQuest && mainQuest.completed && !mainQuest.claimed && !rewardClaimed && (
                    <button
                      className="btn btn-gold btn-block mt12"
                      style={{ fontSize: 15, padding: '13px 16px', boxShadow: '0 0 24px rgba(251,191,36,.28)' }}
                      disabled={claimingReward}
                      onClick={async () => { setClaimingReward(true); const ok = await claimQuest('main'); setClaimingReward(false); if (ok) setRewardClaimed(true); }}
                    >
                      {claimingReward ? tr('home.claiming') : tr('auto.train.claimRewardCoins', { xp: mainQuest.xpReward, coins: mainQuest.coinReward }, 'Забрать награду +{xp} XP +{coins} монет')}
                    </button>
                  )}
                  {((mainQuest?.completed && mainQuest?.claimed) || rewardClaimed) && (
                    <div className="mt12"><span className="chip chip-green">{tr('train.rewardReceived')}</span></div>
                  )}
                </div>
              )}

              {mode === 'challenge' && (
                <div className="card mt12" style={{ padding: 14, background: summary.reps > targetReps ? 'rgba(34,197,94,.12)' : 'rgba(251,191,36,.08)' }}>
                  <div className="bold" style={{ fontSize: 16 }}>{tr('auto.train.challengeScoreLine', { my: summary.reps, name: challenge?.creatorName || tr('auto.train.friendFallback', undefined, 'друга'), target: targetReps }, 'Ты: {my} · Результат {name}: {target}')}</div>
                  {summary.reps > targetReps ? (
                    <div className="small mt8" style={{ color: '#86efac' }}>{tr('auto.train.challengeWinReward', undefined, 'Победа в вызове! +60 монет и +50 XP (начисляются на сервере)')}</div>
                  ) : summary.reps === targetReps ? (
                    <div className="small mt8" style={{ color: '#fde68a' }}>{tr('auto.train.challengeDrawHint', undefined, 'Ничья! Чтобы победить, нужно хотя бы одно повторение больше.')}</div>
                  ) : (
                    <div className="small mt8" style={{ color: '#fca5a5' }}>{tr('auto.train.challengeMissingReps', { n: targetReps - summary.reps }, 'До рекорда не хватило {n} повторений')}</div>
                  )}
                </div>
              )}

              {mode !== 'challenge' && workoutResult?.workoutId && (
                <div className="card mt12" style={{ textAlign: 'left', padding: 14, borderColor: 'rgba(74,222,128,.45)', background: 'rgba(34,197,94,.08)' }}>
                  {!createdChallenge ? (
                    <button
                      className="btn btn-primary btn-block"
                      disabled={creatingChallenge}
                      onClick={async () => {
                        if (!workoutResult.workoutId) return;
                        setCreatingChallenge(true);
                        const chal = await createChallenge(workoutResult.workoutId);
                        setCreatingChallenge(false);
                        if (chal) setCreatedChallenge(chal);
                      }}
                    >
                      {creatingChallenge ? tr('auto.train.creatingChallenge', undefined, 'Создаём вызов…') : `${tr('auto.train.challengeFriendWithResult', undefined, 'Бросить вызов другу с этим результатом')} (${summary.reps})`}
                    </button>
                  ) : (
                    <>
                      <div className="row mt8" style={{ gap: 8 }}>
                        <button
                          className="btn btn-primary"
                          style={{ flex: 2 }}
                          onClick={() => {
                            const link = `https://t.me/pushupbattleapp_bot/pushupbattle?startapp=${createdChallenge.code}&mode=fullscreen`;
                            shareUrl(link, tr('auto.train.shareChallengeText', { n: summary.reps, ex: exNameOf(ex, true).toLowerCase() }, 'Я сделал {n} {ex} с камерой в Pushup Battle! Сможешь больше? Проверь на камере!'));
                          }}
                        >{tr('auto.train.sendToTelegram', undefined, 'Отправить в Telegram')}</button>
                        <button
                          className="btn btn-outline"
                          style={{ flex: 1 }}
                          onClick={async () => {
                            const link = `https://t.me/pushupbattleapp_bot/pushupbattle?startapp=${createdChallenge.code}&mode=fullscreen`;
                            const ok = await copyText(link);
                            if (ok) { setCopied(true); setTimeout(() => setCopied(false), 2200); }
                          }}
                        >{copied ? tr('common.copied') : tr('common.copy')}</button>
                      </div>
                    </>
                  )}
                </div>
              )}

              <details className="mt12" style={{ textAlign: 'left' }} open={search.cal === '1' ? true : undefined}>
                <summary style={{ cursor: 'pointer', textAlign: 'center', fontSize: 12.5, color: '#94a3b8', fontWeight: 700, padding: '6px 0' }}>
                  {tr('train.detailsShareCal')}
                </summary>
                <div className="col mt8" style={{ gap: 10 }}>

                  <div className="card" style={{ padding: 14, borderColor: 'rgba(56,189,248,.4)' }}>
                    {calDone ? (
                      <div className="bold small center" style={{ color: '#4ade80', textAlign: 'center' }}>{tr('auto.train.goalsCalibratedOk', undefined, 'Готово! Цели подстроены под тебя ✓')}</div>
                    ) : (
                      <button
                        className="btn btn-secondary btn-block"
                        disabled={calSaving}
                        onClick={async () => {
                          const base = summary.bestSet || summary.reps;
                          setCalSaving(true);
                          const p = profile?.baselines;
                          const ok = await calibrate(
                            ex === 'push' ? base : (p?.push || 10),
                            ex === 'squat' ? base : (p?.squat || 10),
                            ex === 'situp' ? base : (p?.situp || 10),
                          );
                          setCalSaving(false);
                          if (ok) setCalDone(true);
                        }}
                      >{calSaving ? tr('auto.train.calibrating', undefined, 'Настраиваем…') : tr('train.calBaseBtn', { n: summary.bestSet })}</button>
                    )}
                  </div>
                </div>
              </details>

              <div className="col mt16" style={{ gap: 8 }}>
                <button className="btn btn-primary btn-block" onClick={startAnotherSet}>{tr('train.anotherSet')}</button>
                <button className="btn btn-dark btn-block" onClick={() => go('/')}>{tr('train.toHome')}</button>
              </div>
            </>
          )}
        </ModalShell>
      )}

      {/* Duel / ranked result modal */}
      {duelResult && (
        <ModalShell>
          <Mascot size={150} mood={duelResult.outcome === 'win' ? 'hype' : duelResult.outcome === 'lose' ? 'sad' : 'happy'} line={duelResult.title} />
          <h2 className="h1 mt12" style={{ color: duelResult.outcome === 'win' ? '#4ade80' : duelResult.outcome === 'lose' ? '#fca5a5' : '#fcd34d' }}>{duelResult.title}</h2>
          <div className="small muted mt8">{duelResult.subtitle}</div>

          {duelResult.confirmed && profile?.streakToday && (
            <div
              className="card mt12"
              style={{
                textAlign: 'center', padding: '12px 14px',
                background: 'linear-gradient(135deg, rgba(251,191,36,.16), rgba(34,197,94,.14)), rgba(28,38,56,.95)',
                border: '1px solid rgba(251,191,36,.45)',
              }}
            >
              <div className="bold" style={{ fontSize: 17, color: '#fbbf24' }}>
                {streakGrew ? tr('train.ceremonyStreakGrew', { n: streakNow }) : tr('train.ceremonyStreakKept', { n: streakNow })}
              </div>
              {(xpDelta > 0 || coinsDelta > 0) && (
                <div className="row center mt8" style={{ justifyContent: 'center', gap: 8, flexWrap: 'wrap' }}>
                  {xpDelta > 0 && <span className="chip chip-blue">+{xpDelta} XP</span>}
                  {coinsDelta > 0 && <span className="chip chip-gold">+{coinsDelta} 💰</span>}
                </div>
              )}
              <div className="small muted" style={{ marginTop: 8 }}>{tr('train.ceremonyTomorrow')}</div>
            </div>
          )}

          <div className="card mt16" style={{ padding: 16, background: 'rgba(255,255,255,.04)' }}>
            <div className="row between">
              <div className="col center" style={{ flex: 1 }}>
                <div className="small muted">{myName}</div>
                <div style={{ fontFamily: "'Rubik', sans-serif", fontSize: 44, fontWeight: 900, color: '#4ade80' }}>{duelResult.myScore}</div>
              </div>
              <div className="h1 muted">:</div>
              <div className="col center" style={{ flex: 1 }}>
                <div className="small muted">{oppDisplayName}</div>
                <div style={{ fontFamily: "'Rubik', sans-serif", fontSize: 44, fontWeight: 900, color: '#38bdf8' }}>{duelResult.oppScore}</div>
              </div>
            </div>
          </div>

          <div className="mt12">
            {duelResult.confirmed && (
              <div>
                <span className="chip chip-green">{tr('auto.train.eloConfirmedByServer', undefined, 'Рейтинг подтверждён сервером')}</span>
                <div className="mt8 bold" style={{ fontSize: 20, color: (duelResult.delta || 0) >= 0 ? '#4ade80' : '#f87171' }}>
                  {(duelResult.delta || 0) >= 0 ? `+${duelResult.delta || 0}` : String(duelResult.delta)}
                  {duelResult.newElo !== undefined ? ` · ELO ${duelResult.newElo}` : ''}
                </div>
              </div>
            )}
            {duelResult.eloPending && !duelResult.confirmed && (
              <div className="small muted">{tr('auto.train.eloWaitingConfirm', undefined, '⏳ Отправляем счёт и ждём подтверждения соперника (до 15 сек)…')}</div>
            )}
            {duelResult.eloFailed && !duelResult.confirmed && (
              <div className="small" style={{ color: '#fcd34d' }}>{tr('auto.train.eloNotConfirmedYet', undefined, 'Сервер пока не подтвердил рейтинг — результат дуэли записан на экране, проверь историю позже.')}</div>
            )}
          </div>

          {mode === 'ranked' && (
            duelResult.dailyFree ? (
              <div className="card mt12" style={{ padding: '10px 12px', background: 'rgba(255,255,255,.04)' }}>
                <div className="small bold" style={{ color: '#86efac' }}>{tr('train.freeDailyBotNote')}</div>
              </div>
            ) : (
              <div className="card mt12" style={{ padding: '10px 12px', background: 'rgba(251,191,36,.06)', border: '1px solid rgba(251,191,36,.28)' }}>
                {!duelResult.eloPending && (
                  <div className="small bold" style={{ color: duelResult.outcome === 'win' ? '#4ade80' : duelResult.outcome === 'lose' ? '#fca5a5' : '#fcd34d' }}>
                    {duelResult.outcome === 'win' ? tr('tickets.settleWin') : duelResult.outcome === 'draw' ? tr('tickets.settleDraw') : tr('tickets.settleLose')}
                  </div>
                )}
                <div className="small muted mt8" style={{ marginTop: duelResult.eloPending ? 0 : 6 }}>
                  {tr('tickets.balanceNow', { n: duelResult.ticketsLeft ?? duelTickets })}
                </div>
              </div>
            )
          )}

          <div className="col mt16" style={{ gap: 8 }}>
            {mode === 'ranked' ? (
              duelResult.dailyFree ? (
                <>
                  <button
                    className="btn btn-gold btn-block"
                    onClick={() => {
                      clearRoundTimers();
                      prepareAnotherRound();
                      void startBotMatchRef.current();
                    }}
                  >
                    {tr('train.botNowBtn')}
                  </button>
                  <button
                    className="btn btn-secondary btn-block"
                    onClick={() => {
                      clearRoundTimers();
                      destroyConnAndPeer();
                      setOppConnected(false);
                      setConnState('idle');
                      prepareAnotherRound();
                      void startSearch();
                    }}
                  >
                    {tr('train.findOpponent')}
                  </button>
                </>
              ) : (
              <>
                {((duelResult.ticketsLeft ?? duelTickets) > 0) ? (
                  <>
                    <button
                      className="btn btn-gold btn-block"
                      onClick={() => {
                        clearRoundTimers();
                        destroyConnAndPeer();
                        setOppConnected(false);
                        setConnState('idle');
                        setOppName('');
                        setOppAvatar(null);
                        setOppElo(null);
                        prepareAnotherRound();
                        void startSearch();
                      }}
                    >
                      {tr('tickets.playAgainTicket')}
                    </button>
                    {duelResult.isBot && (
                      <button
                        className="btn btn-secondary btn-block"
                        onClick={() => {
                          clearRoundTimers();
                          prepareAnotherRound();
                          void startBotMatchRef.current();
                        }}
                      >
                        {tr('tickets.rematchBot')}
                      </button>
                    )}
                  </>
                ) : (
                  <button className="btn btn-gold btn-block" onClick={() => { haptic('light'); setShopOpen(true); }}>
                    {tr('tickets.buyToPlay')}
                  </button>
                )}
              </>
              )
            ) : (
              <button className="btn btn-primary btn-block" onClick={prepareAnotherRound}>{tr('auto.train.anotherRound', undefined, 'Ещё раунд')}</button>
            )}
            <div className="row" style={{ gap: 8 }}>
              <button className="btn btn-dark btn-sm" style={{ flex: 1 }} onClick={() => { destroyConnAndPeer(); go('/duel'); }}>
                {tr('auto.train.toDuelWithFriend', undefined, 'В дуэль с другом')}
              </button>
              <button className="btn btn-dark btn-sm" style={{ flex: 1 }} onClick={() => go('/')}>{tr('train.toHome')}</button>
            </div>
          </div>
        </ModalShell>
      )}

      <DuelShopModal
        open={shopOpen}
        onClose={() => setShopOpen(false)}
        onBalanceChange={(n) => setDuelResult((prev) => (prev ? { ...prev, ticketsLeft: n } : prev))}
      />
    </div>
  );
}

function exerciseEngineMismatch(engine: InstanceType<typeof RepEngine> | null, ex: ExerciseKey): boolean {
  return Boolean(engine && (engine as unknown as { exercise: string }).exercise !== ex);
}

function duelLikeForCanvas(m: Mode): boolean {
  return m === 'duel' || m === 'ranked';
}

export default TrainPage;
