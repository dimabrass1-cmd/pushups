import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FilesetResolver, PoseLandmarker } from '@mediapipe/tasks-vision';
import { Peer } from 'peerjs';
import type { DataConnection } from 'peerjs';
import { RepEngine } from '../pose/engine.mjs';
import { HINT_TEXTS, EXERCISE_NAMES, EXERCISE_IMG, eloTier } from '../game/config.mjs';
import { Mascot } from '../game/mascot';
import { useStore } from '../lib/store';
import { haptic, shareUrl, copyText, tgUserName } from '../lib/telegram';
import type { ChallengeInfo, Quest, WorkoutResult } from '../lib/types';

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

const WASM_URL = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm';
const MODEL_URL = 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task';
const EXERCISES: ExerciseKey[] = ['push', 'squat', 'situp'];
const MODES: Mode[] = ['free', 'daily', 'duel', 'ranked', 'challenge'];
const EMOS = ['🔥', '💪', '😂', '😈', '👏'];
const MILESTONES = [5, 10, 25, 50];

const INITIAL_HUD: HudState = {
  reps: 0, bestSet: 0, curSet: 0, qualityPct: 100, depthPct: 0,
  phase: 'up', ready: false, formOk: true, formIssue: null, hintKey: 'start_cam',
};

const SETUP_RULES: Record<ExerciseKey, [string, string, string]> = {
  push: [
    'Не помещаешься сбоку? Выбери «Спереди» — телефон на полу перед головой',
    'В «Спереди» в кадре нужны только плечи, локти и кисти (ноги не обязательны)',
    'В «Сбоку» достаточно плеч, локтей и бёдер — стопы необязательны',
  ],
  squat: [
    'Телефон поставь сбоку или спереди на уровне коленей–бёдер',
    'Целиком влезать не нужно: важно, чтобы были видны бёдра и колени',
    'Приседай и вставай — Огурчик сам отследит глубину',
  ],
  situp: [
    'Телефон поставь сбоку невысоко, уровень чуть выше пола',
    'В кадре должны быть плечи и бёдра (колени и стопы необязательны)',
    'Скручивайся: отрывай плечи и лопатки от пола и плавно опускай обратно',
  ],
};

const SHORT_EX: Record<ExerciseKey, string> = {
  push: 'Отжимания', squat: 'Приседания', situp: 'Пресс',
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

function getMyElo(profile: ReturnType<typeof useStore>['profile'], ex: ExerciseKey): number {
  if (!profile) return 1000;
  if (ex === 'squat') return profile.eloSquat ?? profile.elo ?? 1000;
  if (ex === 'situp') return profile.eloSitup ?? profile.elo ?? 1000;
  return profile.eloPush ?? profile.elo ?? 1000;
}

function camErrorRu(err: unknown): string {
  if (typeof window !== 'undefined' && !window.isSecureContext && window.location.hostname !== 'localhost' && window.location.hostname !== '127.0.0.1') {
    return 'Камера работает только по HTTPS. Открой Pushup Battle по защищённой ссылке и попробуй снова.';
  }
  const name = (err as { name?: string } | null)?.name || '';
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'Доступ к камере запрещён. Разреши камеру в настройках Telegram / браузера и попробуй ещё раз';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') return 'Камера не найдена на устройстве';
  if (name === 'camera_timeout') return 'Камера долго не отвечает. Закрой другие приложения с камерой, разреши доступ и нажми «Попробовать снова»';
  if (name === 'NotReadableError' || name === 'TrackStartError') return 'Камера занята другим приложением — закрой их и повтори';
  if (name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError') return 'Не удалось подобрать параметры камеры. Попробуй ещё раз.';
  return 'Не получилось включить камеру. Проверь разрешение доступа и попробуй ещё раз';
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
  const {
    profile, quests, challenges, getChallenge, recordWorkout, reportDuel, createChallenge, claimQuest, calibrate, mascotSay, track, pushToast,
  } = useStore();
  const challengesLiveRef = useRef(challenges);
  challengesLiveRef.current = challenges;

  const roomFromUrl = useMemo(() => normalizeRoom(search.room), [search.room]);
  const [mode, setMode] = useState<Mode>(() => {
    if (isMode(search.mode)) return search.mode;
    if (search.room) return 'duel';
    if (search.mm === '1') return 'ranked';
    return 'free';
  });
  const [ex, setEx] = useState<ExerciseKey>(() => (isExercise(search.ex) ? search.ex : 'push'));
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

  const [connState, setConnState] = useState<'idle' | 'creating' | 'waiting' | 'connecting' | 'connected' | 'closed' | 'error'>('idle');
  const [statusText, setStatusText] = useState('Свободная тренировка');
  const [oppConnected, setOppConnected] = useState(false);
  const [oppName, setOppName] = useState('Соперник');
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

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const landmarkerRef = useRef<PoseLandmarker | null>(null);
  const landmarkerPromiseRef = useRef<Promise<PoseLandmarker> | null>(null);
  const rafRef = useRef<number | null>(null);
  const loopRunningRef = useRef(false);
  const lastVideoTimeRef = useRef(-1);
  const tsRef = useRef(0);
  const inFlightRef = useRef(false);
  const latestLmRef = useRef<Array<{ x: number; y: number; visibility?: number }> | null>(null);
  const [pushView, setPushView] = useState<'auto' | 'side' | 'front'>(() => {
    try {
      const v = localStorage.getItem('pb_push_view');
      return v === 'side' || v === 'front' ? v : 'auto';
    } catch { return 'auto'; }
  });
  const pushViewRef = useRef(pushView);
  pushViewRef.current = pushView;
  const [videoAspect, setVideoAspect] = useState(3 / 4);
  const engineRef = useRef<InstanceType<typeof RepEngine> | null>(null);
  if (!engineRef.current) {
    engineRef.current = new RepEngine(ex);
    try { (engineRef.current as any).setViewMode?.(pushViewRef.current); } catch {}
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
      u.lang = 'ru-RU';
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
    const eng = engineRef.current;
    if (eng && alsoEngine) eng.reset(false);
    prevEngineRepsRef.current = 0;
    prevCurSetRef.current = 0;
    milestonesRef.current = new Set();
    startedAtRef.current = null;
    recordedRef.current = false;
    goalNotifiedRef.current = false;
    myRepsRef.current = 0;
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
    if (landmarkerPromiseRef.current) return landmarkerPromiseRef.current;
    const p = (async () => {
      const fileset = await FilesetResolver.forVisionTasks(WASM_URL);
      const baseOpts = (delegate: 'GPU' | 'CPU') => ({
        baseOptions: { modelAssetPath: MODEL_URL, delegate },
        runningMode: 'VIDEO' as const,
        numPoses: 1,
        minPoseDetectionConfidence: 0.45,
        minPosePresenceConfidence: 0.45,
        minTrackingConfidence: 0.45,
      });
      let landmarker: PoseLandmarker;
      try {
        landmarker = await PoseLandmarker.createFromOptions(fileset, baseOpts('GPU'));
      } catch {
        landmarker = await PoseLandmarker.createFromOptions(fileset, baseOpts('CPU'));
      }
      if (unmountedRef.current) {
        try { landmarker.close(); } catch { /* ignore */ }
      }
      landmarkerRef.current = landmarker;
      return landmarker;
    })();
    landmarkerPromiseRef.current = p.catch((err) => {
      landmarkerPromiseRef.current = null;
      throw err;
    });
    return landmarkerPromiseRef.current;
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
                  mascotSay('rep_milestone', { n: m });
                  setStatusText(`Огурчик радуется: уже ${m} подряд!`);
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
  }, [mascotSay, playTone, pushHud, sendPeer]);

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
      setCamError(modelErr ? 'Не удалось загрузить модель зрения Огурчика. Проверь интернет и нажми «Попробовать снова»' : camErrorRu(err));
      return false;
    }
  }, [ensureLandmarker, ex, startLoop, track, unlockAudio]);

  useEffect(() => { if (!cameraOn) pushHud({ ...hudCacheRef.current, hintKey: hudCacheRef.current.reps ? hudCacheRef.current.hintKey : 'start_cam' }); }, [cameraOn, pushHud]);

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
      pushToast(`В этом вызове упражнение: ${(EXERCISE_NAMES as Record<string, string>)[challenge.exercise] || challenge.exercise}`, 'info');
      return;
    }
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
      setOppName('Соперник');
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
    setStatusText('Поиск соперника остановлен');
  }, [clearSearchClock, destroyConnAndPeer]);

  const spawnFoundBanner = useCallback(() => {
    setSearching(false);
    searchingRef.current = false;
    clearSearchClock();
    setConnState('connected');
    setStatusText('Соперник найден! Приготовься к раунду');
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
    setOppReady(false);
    setMyReady(false);
    setDuelResult(null);
    setConnState(conn.open ? 'connected' : 'connecting');
    setStatusText(conn.open ? 'Соперник на связи!' : 'Устанавливаем соединение с соперником…');

    let opened = false;
    let closeHandled = false;
    const onOpen = () => {
      if (opened || unmountedRef.current || connRef.current !== conn) return;
      opened = true;
      const rk = roomKeyRef.current || sanitizeRoomKey(conn.peer || roomCode);
      roomKeyRef.current = rk;
      setConnState('connected');
      setStatusText('Соперник на связи!');
      setOppConnected(true);
      if (modeRef.current === 'ranked') spawnFoundBanner();
      oppPidRef.current = null;
      sendPeer({
        t: 'hi',
        name: profileRef.current?.displayName || tgUserName() || 'Спортсмен',
        r: myEloRef.current,
        pid: profileRef.current?.id || null,
        room: rk,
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
              setStatusText('Включи камеру и нажми «Начать раунд», чтобы начать бой');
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
      setStatusText('Соперник отключился');
      if (roundPhaseRef.current === 'countdown' || roundPhaseRef.current === 'active') {
        finalizeRoundRef.current({ reason: 'disconnect' });
      }
      reconnectRoomRef.current?.();
    });
    conn.on('error', () => {
      if (connRef.current !== conn || unmountedRef.current) return;
      setStatusText('Ошибка связи с соперником — проверь интернет');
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
    setOppName('Соперник');
    setConnState('creating');
    setStatusText(isHost ? `Создаём комнату ${code}…` : `Подключаемся к комнате ${code}…`);

    const p = isHost ? new Peer(hostPeerId) : new Peer();
    peerRef.current = p;

    const connectGuest = () => {
      if (disposed || p.destroyed || connRef.current?.open) return;
      if (pending) return;
      setConnState('connecting');
      setStatusText(`Подключаемся к комнате ${code}…`);
      let conn: DataConnection;
      try {
        conn = p.connect(hostPeerId, { reliable: true });
      } catch {
        setConnState('waiting');
        setStatusText('Ждём соперника…');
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
      setStatusText('Ждём соперника…');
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
        setStatusText(`Комната ${code} готова. Ждём соперника…`);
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
        setStatusText('Код комнаты уже занят. Нажми «Переподключиться» или выбери новый код.');
        return;
      }
      if (type === 'network' || type === 'server-error' || type === 'socket-error') {
        setConnState('error');
        setStatusText('Сервер дуэлей недоступен — проверь интернет и переподключись');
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
        speak('Старт!');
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
      if (nowPerf >= roundEndPerfRef.current) {
        sendPeer({ t: 'final', n: myRepsRef.current });
        setRoundPhaseBoth('finished');
        setTimeLeft(0);
        playTone(520, 880, 0.3, 0.18);
        speak('Финиш!');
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
    const connOpen = Boolean(connRef.current?.open);
    if (duelLike && !connOpen) {
      setStatusText('Подключись к сопернику, чтобы начать дуэль');
      return;
    }
    if (!cameraOnRef.current && !fromRemote) {
      setStatusText('Сначала включи камеру — Огурчик должен видеть тело');
      pushToast('Включи камеру перед стартом раунда', 'warn');
      return;
    }
    if (!cameraOnRef.current && fromRemote) {
      pushToast('Раунд стартует! Быстрее включи камеру', 'warn');
    }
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
  }, [clearEloPoll, clearRoundTimers, pushHud, pushToast, sendPeer, setRoundPhaseBoth, speak, unlockAudio]);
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
    let outcome: 'win' | 'lose' | 'draw';
    if (opts?.forcedOutcome) outcome = opts.forcedOutcome;
    else outcome = myScore > oppScore ? 'win' : myScore < oppScore ? 'lose' : 'draw';

    let title = outcome === 'win' ? 'Победа! 💪' : outcome === 'lose' ? 'Поражение' : 'Ничья!';
    let subtitle = `${myScore} : ${oppScore} за 60 секунд`;
    if (opts?.reason === 'surrender_me') {
      outcome = 'lose'; title = 'Ты сдался'; subtitle = 'В следующий раз держи темп до конца — Огурчик верит в тебя!';
    } else if (opts?.reason === 'surrender_opp') {
      outcome = 'win'; title = 'Победа! Соперник сдался'; subtitle = `${myScore} : ${oppScore} — отличный бой!`;
    } else if (opts?.reason === 'disconnect') {
      subtitle = `Соперник отключился. Счёт на момент обрыва: ${myScore} : ${oppScore}`;
    }

    const exNow = exRef.current;
    const quality = engineRef.current?.qualityPct ? engineRef.current.qualityPct() : 100;
    const bestSet = engineRef.current?.bestSet || myScore;
    const endPerf = roundPhase === 'finished' ? Math.min(performance.now(), roundEndPerfRef.current) : performance.now();
    const activeSec = activeStartPerfRef.current ? Math.max(0, (endPerf - activeStartPerfRef.current) / 1000) : 0;
    const durationSec = Math.max(Math.round(activeSec), Math.ceil(myScore * 0.45), 3);

    setDuelResult({
      outcome, title, subtitle: opts?.reason === 'disconnect' ? subtitle : `${subtitle} · техника ${quality}%`,
      myScore, oppScore, confirmed: false, eloPending: true, eloFailed: false,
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
    const args = { room: roomKey, ex: exNow, myScore, oppScore, oppPid: oppPidRef.current || undefined };
    const applyServer = (r: any) => {
      if (unmountedRef.current) return;
      if (r?.applied === true) {
        clearEloPoll();
        setDuelResult((prev) => prev ? { ...prev, confirmed: true, eloPending: false, delta: Number(r.delta) || 0, newElo: Number(r.newElo) || undefined } : prev);
        return true;
      }
      if (r?.disputed) {
        clearEloPoll();
        setDuelResult((prev) => prev ? { ...prev, eloPending: false, eloFailed: true } : prev);
        return true;
      }
      return false;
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
              setDuelResult((prev) => prev ? { ...prev, eloPending: false, eloFailed: true } : prev);
              return;
            }
            scheduleNext(delays[tries] - delays[tries - 1]);
          }).catch(() => {
            tries++;
            if (tries >= delays.length) {
              clearEloPoll();
              setDuelResult((prev) => prev ? { ...prev, eloPending: false, eloFailed: true } : prev);
            } else scheduleNext(3000);
          });
        };
        scheduleNext(delays[0]);
      } else {
        setDuelResult((prev) => prev ? { ...prev, eloPending: false, eloFailed: true } : prev);
      }
    }).catch(() => {
      setDuelResult((prev) => prev ? { ...prev, eloPending: false, eloFailed: true } : prev);
    });
  };

  handleDataRef.current = (raw: unknown, conn: DataConnection) => {
    if (!raw || typeof raw !== 'object' || connRef.current !== conn) return;
    const e = raw as Record<string, any>;
    switch (e.t) {
      case 'hi': {
        setOppName(String(e.name || 'Соперник').slice(0, 24));
        if (Number.isFinite(e.r)) setOppElo(Math.max(0, Math.min(4000, e.r | 0)));
        oppPidRef.current = typeof e.pid === 'string' && e.pid ? e.pid : null;
        if (typeof e.room === 'string' && e.room.trim()) roomKeyRef.current = sanitizeRoomKey(e.room);
        if (roundPhaseRef.current === 'idle' && modeRef.current === 'duel' && isHostRoundRef.current) {
          setStatusText(oppReady ? 'Соперник готов — можно стартовать!' : 'Соперник на связи! Нажми «Старт раунда»');
        }
        break;
      }
      case 'n': {
        const n = Math.max(0, Number(e.n) | 0);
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
        const n = Math.max(0, Number(e.n) | 0);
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
          const n = Math.max(0, Number(e.n) | 0);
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
    finalizeRoundRef.current({ forcedOutcome: 'lose', reason: hadConn ? 'surrender_me' : 'surrender_me_offline' });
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

  // Ranked matchmaking: probe buckets -> queue host -> expand ELO spread
  const startSearch = useCallback(async () => {
    if (searchingRef.current || unmountedRef.current) return;
    if (!cameraOnRef.current) {
      setStatusText('Сначала включи камеру — в рейтинг играют только с подсчётом');
      return;
    }
    unlockAudio();
    clearRoundTimers();
    destroyConnAndPeer();
    resetLocalCounter();
    setRoundPhaseBoth('idle');
    setDuelResult(null);
    setOppConnected(false);
    setOppName('Соперник');
    setOppElo(null);
    setOppReps(0);
    oppRepsRef.current = 0;
    roomKeyRef.current = '';

    const searchEx = exRef.current;
    const myElo = myEloRef.current;
    const NS = 'goypadal-q-' + searchEx + '-';
    const B = Math.max(0, Math.floor(myElo / 150));
    let rd = 0;
    let found = false;

    searchCancelRef.current = false;
    searchingRef.current = true;
    setSearching(true);
    setSearchAttempt(0);
    setSearchElapsed(0);
    clearSearchClock();
    const startedMs = Date.now();
    searchClockRef.current = setInterval(() => setSearchElapsed(Math.floor((Date.now() - startedMs) / 1000)), 500);
    setStatusText('Ищем соперника твоего уровня…');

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
        setStatusText(`Ищем соперника твоего уровня… проверяю лигу около ${myElo} ELO`);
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
      setStatusText('Очередь активна — ждём соперника рядом с твоим ELO…');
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
  }, [clearRoundTimers, clearSearchClock, destroyConnAndPeer, pushHud, resetLocalCounter, setRoundPhaseBoth, unlockAudio]);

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
    resetLocalCounter();
    setRoundPhaseBoth('idle');
    sendPeer({ t: 'n', n: 0 });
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
    const durationSec = Math.max(Math.round((Date.now() - startMs) / 1000), Math.ceil(myReps * 0.45), 3);
    recordedRef.current = true;
    setSummary({ reps: myReps, bestSet, qualityPct: quality, durationSec });
    setWorkoutResult(null);
    setCreatedChallenge(null);
    setRewardClaimed(false);
    setCalDone(false);
    setCopied(false);
    finishOpenRef.current = true;
    setFinishOpen(true);
    if (myReps === 0) return;

    setFinishing(true);
    try {
      const res = await recordWorkout({
        exercise: ex,
        reps: myReps,
        bestSet,
        durationSec,
        context: mode === 'challenge' ? 'challenge' : mode === 'daily' ? 'daily' : 'free',
        challengeCode: mode === 'challenge' ? chCode : undefined,
      });
      if (res && (res as any).ok !== false) {
        setWorkoutResult(res as WorkoutResult);
      } else {
        setWorkoutResult(null);
        setSummary((s) => (s ? { ...s, offline: true } : s));
      }
    } catch {
      setSummary((s) => (s ? { ...s, offline: true } : s));
    } finally {
      setFinishing(false);
    }
  };

  const startAnotherSet = () => {
    setFinishOpen(false);
    finishOpenRef.current = false;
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
    go(mode === 'duel' ? '/duel' : '/');
  };

  // Full unmount cleanup — camera tracks, RAF, peers, timers, speech, model, audio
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
      if (landmarkerRef.current) {
        try { landmarkerRef.current.close(); } catch { /* ignore */ }
        landmarkerRef.current = null;
      }
      if (audioCtxRef.current) { try { void audioCtxRef.current.close(); } catch { /* ignore */ } }
      try { if ('speechSynthesis' in window) window.speechSynthesis.cancel(); } catch { /* ignore */ }
    };
  }, []);

  const myElo = getMyElo(profile, ex);
  const tier = typeof eloTier === 'function' ? eloTier(myElo) : null;
  const titleByMode: Record<Mode, string> = {
    free: 'Свободная тренировка', daily: 'Цель дня', duel: 'Дуэль на 60 секунд', ranked: 'Рейтинговый бой', challenge: 'Вызов друга',
  };
  const duelLike = mode === 'duel' || mode === 'ranked';
  const roundBusy = roundPhase === 'countdown' || roundPhase === 'active';
  const myName = profile?.displayName || tgUserName() || 'Я';
  const ropePct = hud.reps + oppReps > 0 ? Math.max(4, Math.min(96, (hud.reps / (hud.reps + oppReps)) * 100)) : 50;
  const mainQuest: Quest | undefined = (workoutResult?.quests || quests).find((q) => q.code === 'main');
  const goalLeft = goalTarget > 0 ? Math.max(0, goalTarget - hud.reps) : 0;

  const hintText = useMemo(() => {
    if (duelLike && roundPhase === 'idle') {
      return hud.formIssue ? ((HINT_TEXTS as Record<string, string>)[hud.hintKey] || 'Проверь положение тела') : 'Включи камеру, заняй позицию и жми «Старт раунда»';
    }
    const fromMap = (HINT_TEXTS as Record<string, string>)[hud.hintKey];
    if (fromMap) return fromMap;
    if (!hud.ready) return 'Займи позицию перед камерой — Огурчик сам подстроится';
    return hud.phase === 'down' ? 'Опускайся под контролем и выжимай вверх' : 'Держи ровную технику, Огурчик считает!';
  }, [hud.hintKey, hud.formIssue, hud.ready, hud.phase, duelLike, roundPhase]);

  const phaseLabel = ex === 'situp'
    ? (hud.phase === 'lifted' ? 'СЖАТИЕ' : 'ИСХОДНАЯ')
    : (hud.phase === 'down' ? 'ВНИЗ' : 'ВВЕРХ');
  const hintGood = hud.hintKey === 'counted' || hud.hintKey === 'ready';
  const hintBannerStyle: React.CSSProperties = hintGood
    ? { background: 'rgba(22, 163, 74, .88)', borderColor: 'rgba(74, 222, 128, .85)', color: '#f0fdf4' }
    : hud.formIssue || !hud.formOk
      ? { background: 'rgba(154, 52, 18, .88)', borderColor: 'rgba(251, 146, 60, .85)', color: '#fff7ed' }
      : { background: 'rgba(3, 105, 161, .86)', borderColor: 'rgba(56, 189, 248, .7)', color: '#f0f9ff' };

  const connDotColor = connState === 'connected' ? '#22c55e' : connState === 'waiting' || connState === 'connecting' || connState === 'creating' ? '#fbbf24' : connState === 'idle' ? '#64748b' : '#94a3b8';
  const targetReps = challenge?.creatorReps ?? 0;
  const inviteLink = `https://t.me/pushupbattleapp_bot/pushupbattle?startapp=room_${roomCode}`;

  const finalMascot = useMemo(() => {
    if (!summary) return { mood: 'hype' as const, line: 'Погнали считать!' };
    if (summary.reps === 0) return { mood: 'sad' as const, line: 'Ноль — тоже начало. Давай попробуем ещё раз, только включи камеру и встань в упор!' };
    if (mode === 'challenge') {
      if (summary.reps > targetReps) return { mood: 'hype' as const, line: `Ты сделал ${summary.reps} против ${targetReps}! Вызов принят и разбит — Огурчик делает сальто!` };
      if (summary.reps === targetReps) return { mood: 'happy' as const, line: `Ровно ${summary.reps}! Почти победа — ещё одно повторение, и ты чемпион вызова!` };
      return { mood: 'sad' as const, line: `Не хватило ${targetReps - summary.reps} повторений. Отдышись — я знаю, что ты можешь больше!` };
    }
    if (goalDone || (goalTarget > 0 && summary.reps >= goalTarget) || mainQuest?.completed) {
      return { mood: 'hype' as const, line: 'Цель дня закрыта! Ты официально сильнее вчерашнего себя — Огурчик гордится!' };
    }
    if (goalTarget > 0 && summary.reps >= goalTarget * 0.5) return { mood: 'happy' as const, line: 'Ты уже на финише дневной цели! Ещё один подходик — и венчик наш!' };
    return { mood: 'happy' as const, line: `Красавчик! ${summary.reps} честных повторений в банк. Огурчик записал в блокнот!` };
  }, [summary, mode, targetReps, goalDone, goalTarget, mainQuest?.completed]);

  return (
    <div className="page" style={{ paddingBottom: 28, position: 'relative' }}>
      <style>{`
        @keyframes pbFlyEmo { 0% { transform: translateY(0) scale(.7); opacity: 0; } 15% { opacity: 1; transform: translateY(-20px) scale(1.25); } 100% { transform: translateY(-230px) scale(1.05); opacity: 0; } }
        @keyframes pbPulseSoft { 0%,100% { transform: scale(1); } 50% { transform: scale(1.05); } }
      `}</style>

      <div className="row between mb12" style={{ alignItems: 'center' }}>
        <div className="row" style={{ gap: 8, minWidth: 0 }}>
          <button className="btn btn-dark btn-sm" onClick={handleBack}>← Назад</button>
          <div style={{ minWidth: 0 }}>
            <h1 className="h2" style={{ fontSize: 18, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{titleByMode[mode]}</h1>
            <div className="small muted" style={{ fontSize: 11 }}>{EXERCISE_NAMES[ex] || ex} · {myElo} ELO</div>
          </div>
        </div>
        <div className="row" style={{ gap: 6 }}>
          {tier ? <span className="chip chip-blue" style={{ color: tier.color }}>{tier.icon} {tier.name}</span> : null}
          <button className="btn btn-dark btn-sm" style={{ minWidth: 42 }} onClick={toggleSound} title="Звук и голос">{soundOn ? '🔊' : '🔇'}</button>
        </div>
      </div>

      {backConfirm && (
        <div className="card mb12" style={{ padding: 12, borderColor: 'rgba(251,191,36,.6)' }}>
          <div className="bold small">Идёт раунд! Выйти и остановить таймер?</div>
          <div className="row mt8">
            <button className="btn btn-danger btn-sm" style={{ flex: 1 }} onClick={handleBack}>Выйти</button>
            <button className="btn btn-secondary btn-sm" style={{ flex: 1 }} onClick={() => setBackConfirm(false)}>Остаться</button>
          </div>
        </div>
      )}

      {mode !== 'challenge' && !roundBusy && (
        <div className="seg mb12">
          <button className={mode === 'free' ? 'active' : ''} onClick={() => switchMode('free')}>Свободно</button>
          <button className={mode === 'daily' ? 'active' : ''} onClick={() => switchMode('daily')}>Цель дня</button>
          <button className={mode === 'duel' ? 'active' : ''} onClick={() => switchMode('duel')}>Дуэль</button>
          <button className={mode === 'ranked' ? 'active' : ''} onClick={() => switchMode('ranked')}>Рейтинг</button>
        </div>
      )}

      {mode === 'challenge' && (
        <div className="card mb12" style={{ padding: 14 }}>
          {challengeLoading && <div className="small muted">Загружаю условия вызова…</div>}
          {challengeFailed && !challengeLoading && (
            <div className="small" style={{ color: '#fca5a5' }}>Не удалось загрузить вызов. Можно потренироваться, но для серверного зачёта проверь код ссылки.</div>
          )}
          {challenge && (
            <>
              <div className="row between">
                <div className="bold" style={{ fontSize: 15 }}>Цель: побить {challenge.creatorName}</div>
                <span className="chip chip-gold">{challenge.creatorReps} повт.</span>
              </div>
              <div className="small muted mt8">Нужно сделать больше {challenge.creatorReps} повторений за один подход. Упражнение зафиксировано вызовом.</div>
              {profile?.id && challenge.creatorId === profile.id && (
                <div className="mt8" style={{ fontSize: 12, color: '#7dd3fc', background: 'rgba(56,189,248,.1)', padding: '8px 10px', borderRadius: 12 }}>
                  Это твой собственный вызов — друг увидит сюда свой результат
                </div>
              )}
            </>
          )}
        </div>
      )}

      <div className="seg mb12">
        {EXERCISES.map((key) => (
          <button
            key={key}
            type="button"
            disabled={roundBusy || searching || (mode === 'challenge' && Boolean(challenge))}
            className={ex === key ? 'active' : ''}
            onClick={() => selectExercise(key)}
          >
            {SHORT_EX[key]}
          </button>
        ))}
      </div>

      {ex === 'push' && (
        <div className="row between mb8" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <div className="small muted" style={{ fontSize: 12 }}>Как стоит телефон:</div>
          <div className="seg" style={{ flex: '0 1 auto', minWidth: 230, padding: 3 }}>
            {([['auto', 'Авто'], ['side', 'Сбоку'], ['front', 'Спереди']] as const).map(([v, label]) => (
              <button
                key={v}
                type="button"
                style={{ fontSize: 12, padding: '5px 10px' }}
                className={pushView === v ? 'active' : ''}
                onClick={() => {
                  setPushView(v);
                  pushViewRef.current = v;
                  try { localStorage.setItem('pb_push_view', v); } catch {}
                  try { (engineRef.current as any)?.setViewMode?.(v); } catch {}
                }}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="small muted" style={{ fontSize: 11.5, width: '100%' }}>
            {pushView === 'front'
              ? '«Спереди»: телефон лежит на полу перед головой экраном к тебе — в кадре только плечи, локти и кисти.'
              : pushView === 'side'
                ? '«Сбоку»: телефон сбоку от коврика — достаточно плеч, локтей и бёдер, стопы можно не вмещать.'
                : '«Авто»: Огурчик сам определит ракурс. Если не помещаешься сбоку — положи телефон перед головой и выбери «Спереди».'}
          </div>
        </div>
      )}

      {mode === 'free' || mode === 'daily' || mode === 'challenge' ? (
        <div className="row between mb8" style={{ gap: 8 }}>
          <div className="small muted">
            {goalTarget > 0 ? (goalLeft > 0 ? `До цели дня: осталось ${goalLeft}` : 'Мини-цель достигнута!') : 'Счёт идёт непрерывно до кнопки «Завершить подход»'}
          </div>
          {goalDone && <span className="chip chip-gold">🏆 Цель дня закрыта!</span>}
        </div>
      ) : null}

      {/* Room / matchmaking status & rope scoreboard */}
      {duelLike && (
        <div className="card mb12" style={{ padding: 12 }}>
          <div className="row between">
            <div className="row" style={{ gap: 8 }}>
              <span style={{ width: 10, height: 10, borderRadius: 99, background: connDotColor, display: 'inline-block', flexShrink: 0 }} />
              <span className="bold small">{statusText}</span>
            </div>
            {(mode === 'duel' && !oppConnected) && (
              <button className="btn btn-dark btn-sm" onClick={restartRoomConnection}>Переподключиться</button>
            )}
          </div>

          {mode === 'duel' && (
            <div className="row between mt8" style={{ flexWrap: 'wrap', gap: 6 }}>
              <div className="row" style={{ gap: 6 }}>
                <span className="chip chip-blue">Код: {roomCode}</span>
                <span className="chip">{isHost ? 'Ты создатель' : 'Вход по коду'}</span>
              </div>
              <div className="row" style={{ gap: 6 }}>
                <button
                  className="btn btn-outline btn-sm"
                  onClick={async () => { const ok = await copyText(inviteLink); if (ok) { setCopied(true); setTimeout(() => setCopied(false), 2000); } }}
                >{copied ? 'Скопировано ✓' : 'Копировать инвайт'}</button>
                <button
                  className="btn btn-dark btn-sm"
                  onClick={() => shareUrl(inviteLink, `Заходи в дуэль на 60 секунд в Pushup Battle! Код комнаты: ${roomCode}`)}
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
                placeholder="Код комнаты"
              />
              <button className="btn btn-dark btn-sm" onClick={() => { if (roomCode.length < 3) { pushToast('Код минимум 3 символа', 'warn'); return; } setIsHost(false); setPeerNonce((n) => n + 1); }}>Войти</button>
              <button className="btn btn-dark btn-sm" onClick={() => { const c = randomRoomCode(); setIsHost(true); setRoomCode(c); }}>Новая</button>
            </div>
          )}

          {(oppConnected || roundPhase !== 'idle') && (
            <div className="mt12">
              <div className="row between small bold">
                <span>{myName} ({myElo}) · <b style={{ fontSize: 20, color: '#4ade80' }}>{hud.reps}</b></span>
                <span className="chip chip-gold" style={{ fontSize: 14, padding: '4px 10px' }}>
                  {roundPhase === 'countdown' ? `Старт через ${countdownNum || 5}` : `${timeLeft} с`}
                </span>
                <span><b style={{ fontSize: 20, color: '#38bdf8' }}>{oppReps}</b> · {oppName}{oppElo ? ` (${oppElo})` : ''}</span>
              </div>
              <div className="row mt8" style={{ height: 12, background: '#0f172a', borderRadius: 99, overflow: 'hidden', gap: 0 }}>
                <div style={{ width: `${ropePct}%`, height: '100%', background: 'linear-gradient(90deg,#16a34a,#4ade80)', transition: 'width .25s ease' }} />
                <div style={{ flex: 1, height: '100%', background: 'linear-gradient(90deg,#38bdf8,#0284c7)' }} />
              </div>
            </div>
          )}

        </div>
      )}

      {/* Camera stage: video + canvas mirrored together; HUD outside mirror wrapper */}
      <div
        ref={stageRef}
        className="cam-stage"
        style={{
          position: 'relative', width: '100%', aspectRatio: String(videoAspect || 3 / 4), maxHeight: '62dvh',
          minHeight: 250, background: '#070b14', borderRadius: 24, overflow: 'hidden',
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

        {/* Score HUD top-left */}
        <div style={{ position: 'absolute', top: 10, left: 10, zIndex: 3, pointerEvents: 'none', background: 'rgba(8,13,24,.66)', borderRadius: 18, padding: '8px 14px 10px', backdropFilter: 'blur(6px)' }}>
          <div style={{ fontSize: 10, fontWeight: 900, letterSpacing: '.08em', color: '#93c5fd' }}>ПОВТОРЕНИЯ</div>
          <div style={{ fontFamily: "'Rubik', sans-serif", fontWeight: 900, fontSize: 56, lineHeight: 1.02, color: hud.formIssue && hud.reps > 0 ? '#fde68a' : '#ffffff' }}>{hud.reps}</div>
          <div style={{ fontSize: 11, color: '#cbd5e1', fontWeight: 700 }}>макс. серия {hud.bestSet}</div>
        </div>

        {/* Mascot top-right corner, small so torso/elbows stay visible */}
        <div style={{ position: 'absolute', top: 8, right: 10, zIndex: 3, pointerEvents: 'none', background: 'rgba(8,13,24,.55)', borderRadius: 99, padding: 2 }}>
          <Mascot size={60} mood={hud.reps > 0 && hud.hintKey === 'counted' ? 'hype' : 'happy'} popKey={hud.reps} />
        </div>

        {duelLike && roundPhase === 'active' && (
          <div style={{ position: 'absolute', top: 118, left: '50%', transform: 'translateX(-50%)', zIndex: 3, background: timeLeft <= 10 ? 'rgba(220,38,38,.88)' : 'rgba(15,23,42,.78)', padding: '4px 14px', borderRadius: 999, fontFamily: "'Rubik', sans-serif", fontWeight: 900, fontSize: 20 }}>
            ⏱ {timeLeft} с
          </div>
        )}

        {roundPhase === 'countdown' && (
          <div className="center" style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', zIndex: 4, background: 'rgba(4,8,18,.28)', pointerEvents: 'none' }}>
            <div style={{ fontFamily: "'Rubik', sans-serif", fontWeight: 900, fontSize: 112, lineHeight: 1, color: '#4ade80', textShadow: '0 8px 32px rgba(0,0,0,.7)' }}>{countdownNum || 5}</div>
            <div className="bold" style={{ fontSize: 18, marginTop: 8, textShadow: '0 2px 8px #000' }}>Приготовься… счёт пойдёт после сигнала</div>
          </div>
        )}

        {/* Depth bar + technique hint near bottom, above controls */}
        <div style={{ position: 'absolute', left: 10, right: 10, bottom: 10, zIndex: 3, pointerEvents: 'none' }}>
          <div style={{ background: 'rgba(8,13,24,.72)', borderRadius: 14, padding: '7px 10px', marginBottom: 8 }}>
            <div className="between" style={{ fontSize: 10, fontWeight: 800, color: '#cbd5e1', marginBottom: 4 }}>
              <span>{!hud.ready && cameraOn ? 'ГОТОВ — ЗАНИМАЙ ПОЗИЦИЮ' : `ФАЗА: ${phaseLabel}`}</span>
              <span>{ex === 'situp' ? 'амплитуда' : 'глубина'} {hud.depthPct}%</span>
            </div>
            <div className="bar bar-blue" style={{ height: 9 }}><i style={{ width: `${hud.depthPct}%` }} /></div>
          </div>
          <div style={{ ...hintBannerStyle, border: '1px solid', borderRadius: 16, padding: '10px 12px', fontWeight: 800, fontSize: 13.5, lineHeight: 1.3, textAlign: 'center', boxShadow: '0 6px 20px rgba(0,0,0,.35)' }}>
            {cameraOn ? hintText : (hud.reps > 0 ? `Счёт сохранён (${hud.reps}) — включи камеру, чтобы продолжить` : 'Включи камеру и следуй подсказкам Огурчика')}
          </div>
        </div>

        {/* Loading model / camera overlay */}
        {(camStatus === 'model' || camStatus === 'camera') && (
          <div className="center" style={{ position: 'absolute', inset: 0, zIndex: 5, background: 'rgba(7,11,20,.86)', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: 20 }}>
            <div style={{ animation: 'pbPulseSoft 1.1s ease-in-out infinite' }}><Mascot size={120} mood="hype" /></div>
            <div className="bold mt12" style={{ fontSize: 17 }}>{camStatus === 'model' ? 'Загружаю модель зрения Огурчика…' : 'Включаю камеру…'}</div>
            <div className="small muted mt8">Первый запуск занимает 3–8 секунд. Видео обрабатывается только на твоём телефоне.</div>
          </div>
        )}

        {/* Camera off placeholder with setup guide */}
        {!cameraOn && camStatus === 'off' && (
          <div className="center" style={{ position: 'absolute', inset: 0, zIndex: 2, padding: '74px 18px 92px', display: 'flex', flexDirection: 'column', justifyContent: 'center', alignItems: 'center' }}>
            <img src={EXERCISE_IMG[ex]} alt={EXERCISE_NAMES[ex]} style={{ width: 84, height: 84, objectFit: 'contain' }} />
            {hud.reps === 0 && (
              <div className="col mt12" style={{ gap: 6, textAlign: 'left', maxWidth: 340, alignSelf: 'center', width: '100%' }}>
                {SETUP_RULES[ex].map((rule, i) => (
                  <div key={i} className="row small" style={{ alignItems: 'flex-start', gap: 8 }}>
                    <span className="chip chip-green" style={{ padding: '1px 7px', fontSize: 11 }}>{i + 1}</span>
                    <span style={{ fontSize: 12.5 }}>{rule}</span>
                  </div>
                ))}
              </div>
            )}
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
            <div className="row between" style={{ gap: 10 }}>
              <div className="row" style={{ gap: 10 }}>
                <Mascot size={56} mood={camError ? 'sad' : 'happy'} />
                <div>
                  <div className="bold">{camError ? 'Камера не включилась' : 'Готов тренироваться?'}</div>
                  <div className="small muted">{camError || (hud.reps > 0 ? `Уже на счету ${hud.reps} повторений — они сохранены` : 'Огурчик включит камеру и будет считать за тебя')}</div>
                </div>
              </div>
            </div>
            <button className="btn btn-primary btn-block mt12" onClick={() => void startCamera()}>
              {camError ? 'Попробовать снова' : hud.reps > 0 ? 'Включить камеру и продолжить' : 'Включить камеру'}
            </button>
          </div>
        )}

        {mode === 'ranked' && !searching && !oppConnected && !roundBusy && !duelResult && (
          <div className="card center" style={{ padding: 16, borderColor: 'rgba(251,191,36,.4)' }}>
            <Mascot size={116} mood="hype" line="Готов к честному бою на рейтинг? Камера следит за техникой — побеждает сильнейший!" />
            <div className="h2 mt8">Рейтинговый матч · {SHORT_EX[ex]}</div>
            <div className="small muted mt8">Твой рейтинг: {myElo} ELO{tier ? ` · ${tier.name}` : ''}</div>
            {camError && !cameraOn && <div className="small mt8" style={{ color: '#fca5a5' }}>{camError}</div>}
            <button
              className="btn btn-gold btn-block mt12"
              disabled={camStatus === 'model' || camStatus === 'camera'}
              onClick={async () => {
                if (!cameraOn) { const ok = await startCamera(); if (!ok) return; }
                void startSearch();
              }}
            >
              {cameraOn ? 'Найти соперника' : camError ? 'Попробовать снова — включить камеру и искать' : 'Включить камеру и искать соперника'}
            </button>
          </div>
        )}

        {cameraOn && (
          <div className="row" style={{ gap: 8 }}>
            <button className="btn btn-dark btn-sm" style={{ flex: 1 }} onClick={stopCamera}>Выключить камеру</button>
            {!duelLike && <button className="btn btn-outline btn-sm" onClick={() => resetLocalCounter()}>Сбросить счёт</button>}
            {duelLike && !roundBusy && <button className="btn btn-outline btn-sm" onClick={() => { resetLocalCounter(); sendPeer({ t: 'n', n: 0 }); }}>Сбросить счёт</button>}
          </div>
        )}

        {!duelLike && (
          <>
            <button className="btn btn-primary btn-block" style={{ fontSize: 18, padding: '16px 18px' }} disabled={hud.reps < 1 || finishing} onClick={() => void finishSet()}>
              {finishing ? 'Записываю результат…' : hud.reps >= 1 ? `Завершить подход (${hud.reps})` : 'Сделай хотя бы 1 повторение'}
            </button>
            {hud.reps > 0 && (
              <button className="btn btn-outline btn-sm btn-block" disabled={finishing} onClick={() => { resetLocalCounter(); pushToast('Счёт сброшен — начинаем чистый подход', 'info'); }}>Сброс</button>
            )}
          </>
        )}

        {duelLike && (
          <>
            {mode === 'duel' && !roundBusy && !oppConnected && !isHostInRound && (
              <div className="small muted center">Совет: включи камеру заранее и ляг в позицию — когда соперник войдёт, вы сразу будете готовы.</div>
            )}
            {oppConnected && !roundBusy && !duelResult && (
              <>
                {isHostInRound ? (
                  <>
                    <button className="btn btn-primary btn-block" onClick={hostStartRound} disabled={!cameraOn}>
                      {cameraOn ? (oppReady ? 'Старт раунда (соперник готов!)' : 'Старт раунда (60 сек)') : 'Включи камеру для старта'}
                    </button>
                    {!cameraOn && <div className="small muted center">Включи камеру выше — бой стартует автоматически или по кнопке.</div>}
                  </>
                ) : (
                  <button className="btn btn-primary btn-block" onClick={guestReady} disabled={!cameraOn}>
                    {myReady ? 'Готов ✓ Ждём старта от создателя' : cameraOn ? 'Готов' : 'Сначала включи камеру'}
                  </button>
                )}
              </>
            )}

            {roundBusy && (
              <button className="btn btn-danger btn-block" onClick={surrenderRound}>
                {surrenderConfirm ? 'Точно сдаться? Нажми ещё раз' : 'Сдаться'}
              </button>
            )}

            {oppConnected && (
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
              <div className="bold" style={{ fontSize: 16 }}>Ищем соперника твоего уровня…</div>
              <div className="small muted mt8">Прошло {searchElapsed} с · попытка {searchAttempt + 1}</div>
              {searchAttempt >= 1 && <div className="small mt8" style={{ color: '#fcd34d' }}>Расширяю поиск рейтинга</div>}
            </div>
          </div>
          <button className="btn btn-danger btn-block mt12" onClick={cancelSearch}>Отменить поиск</button>
        </div>
      )}

      {mode === 'ranked' && !searching && oppConnected && !roundBusy && !duelResult && (
        <div className="card mt12 center">
          <Mascot size={96} mood="hype" line={`Соперник найден: ${oppName}`} />
          <div className="bold mt8">Соперник найден: {oppName}{oppElo ? ` · ELO ${oppElo}` : ''}</div>
          <div className="small muted mt8">{isHostInRound ? 'Раунд стартует автоматически, когда камера включена.' : 'Ты в роли гостя — создатель комнаты запустит раунд.'}</div>
        </div>
      )}

      {/* Free / daily / challenge result modal */}
      {finishOpen && summary && (
        <ModalShell>
          <Mascot size={150} mood={finalMascot.mood} line={finalMascot.line} />
          <h2 className="h1 mt12">
            {summary.reps === 0 ? 'Пока 0 повторений' : mode === 'challenge' ? (summary.reps > targetReps ? 'Победа в вызове!' : summary.reps === targetReps ? 'Ничья в вызове!' : 'Вызов не покорился') : 'Подход засчитан!'}
          </h2>

          {summary.reps === 0 ? (
            <>
              <p className="small muted mt12" style={{ fontSize: 14 }}>Ноль — тоже начало. Давай попробуем ещё раз, только включи камеру и встань в упор!</p>
              <button className="btn btn-primary btn-block mt16" onClick={startAnotherSet}>Попробовать снова</button>
              <button className="btn btn-dark btn-block mt8" onClick={() => go('/')}>На главную</button>
            </>
          ) : (
            <>
              <div className="grid2 mt16" style={{ gap: 8 }}>
                <StatTile label="Повторений" value={String(summary.reps)} accent="#4ade80" />
                <StatTile label="Лучшая серия" value={String(summary.bestSet)} accent="#7dd3fc" />
                <StatTile label="Время" value={`${summary.durationSec} с`} />
                <StatTile label="Качество техники" value={`${summary.qualityPct}%`} accent="#fcd34d" />
              </div>

              <div className="row center mt12" style={{ justifyContent: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span className="chip chip-green">+{workoutResult?.xpGained || 0} XP</span>
                {workoutResult?.coinsGained ? <span className="chip chip-gold">+{workoutResult.coinsGained} монет</span> : null}
                {finishing && <span className="chip chip-blue">Сохраняем на сервере…</span>}
                {summary.offline && <span className="chip" style={{ background: 'rgba(239,68,68,.15)', color: '#fca5a5' }}>Офлайн — результат на устройстве</span>}
              </div>

              {(workoutResult || mainQuest) && (
                <div className="card mt12" style={{ textAlign: 'left', padding: 14, background: 'rgba(255,255,255,.03)' }}>
                  <div className="row between small">
                    <span className="bold">🔥 Серия дней: {workoutResult?.profile?.streakCurrent ?? profile?.streakCurrent ?? 0}</span>
                    {workoutResult?.streakToday && <span className="chip chip-green">Серия сохранена!</span>}
                  </div>
                  {mainQuest && (
                    <div className="mt12">
                      <div className="row between small muted"><span>Дневная цель</span><span>{Math.min(mainQuest.progress, mainQuest.target)} / {mainQuest.target}</span></div>
                      <div className="bar bar-gold mt8"><i style={{ width: `${Math.min(100, (mainQuest.progress / Math.max(1, mainQuest.target)) * 100)}%` }} /></div>
                    </div>
                  )}
                  {mainQuest && mainQuest.completed && !mainQuest.claimed && !rewardClaimed && (
                    <button
                      className="btn btn-gold btn-block mt12"
                      disabled={claimingReward}
                      onClick={async () => { setClaimingReward(true); const ok = await claimQuest('main'); setClaimingReward(false); if (ok) setRewardClaimed(true); }}
                    >
                      {claimingReward ? 'Забираем…' : `Забрать награду +${mainQuest.xpReward} XP +${mainQuest.coinReward} монет`}
                    </button>
                  )}
                  {((mainQuest?.completed && mainQuest?.claimed) || rewardClaimed) && (
                    <div className="mt12"><span className="chip chip-green">Награда получена ✓</span></div>
                  )}
                </div>
              )}

              {mode === 'challenge' && (
                <div className="card mt12" style={{ padding: 14, background: summary.reps > targetReps ? 'rgba(34,197,94,.12)' : 'rgba(251,191,36,.08)' }}>
                  <div className="bold" style={{ fontSize: 16 }}>Ты: {summary.reps} · Результат {challenge?.creatorName || 'друга'}: {targetReps}</div>
                  {summary.reps > targetReps ? (
                    <div className="small mt8" style={{ color: '#86efac' }}>Победа в вызове! +60 монет и +50 XP (начисляются на сервере)</div>
                  ) : summary.reps === targetReps ? (
                    <div className="small mt8" style={{ color: '#fde68a' }}>Ничья! Чтобы победить, нужно хотя бы одно повторение больше.</div>
                  ) : (
                    <>
                      <div className="small mt8" style={{ color: '#fca5a5' }}>До рекорда не хватило {targetReps - summary.reps} повторений</div>
                      <button className="btn btn-primary btn-block mt12" onClick={startAnotherSet}>Ещё попытка</button>
                    </>
                  )}
                </div>
              )}

              {mode !== 'challenge' && workoutResult?.workoutId && (
                <div className="card mt12" style={{ textAlign: 'left', padding: 14 }}>
                  {!createdChallenge ? (
                    <button
                      className="btn btn-secondary btn-block"
                      disabled={creatingChallenge}
                      onClick={async () => {
                        if (!workoutResult.workoutId) return;
                        setCreatingChallenge(true);
                        const chal = await createChallenge(workoutResult.workoutId);
                        setCreatingChallenge(false);
                        if (chal) setCreatedChallenge(chal);
                      }}
                    >
                      {creatingChallenge ? 'Создаём вызов…' : 'Бросить вызов другу с этим результатом'}
                    </button>
                  ) : (
                    <>
                      <div className="bold small mb8">Ссылка на вызов готова:</div>
                      <div className="small" style={{ wordBreak: 'break-all', userSelect: 'all', color: '#7dd3fc', background: '#0f172a', padding: 10, borderRadius: 12 }}>
                        https://t.me/pushupbattleapp_bot/pushupbattle?startapp={createdChallenge.code}
                      </div>
                      <div className="row mt8" style={{ gap: 8 }}>
                        <button
                          className="btn btn-primary btn-sm"
                          style={{ flex: 1 }}
                          onClick={() => {
                            const link = `https://t.me/pushupbattleapp_bot/pushupbattle?startapp=${createdChallenge.code}`;
                            shareUrl(link, `Я сделал ${summary.reps} ${(EXERCISE_NAMES[ex] || ex).toLowerCase()} с камерой в Pushup Battle! Сможешь больше? Проверь на камере!`);
                          }}
                        >Отправить в Telegram</button>
                        <button
                          className="btn btn-outline btn-sm"
                          style={{ flex: 1 }}
                          onClick={async () => {
                            const link = `https://t.me/pushupbattleapp_bot/pushupbattle?startapp=${createdChallenge.code}`;
                            const ok = await copyText(link);
                            if (ok) { setCopied(true); setTimeout(() => setCopied(false), 2200); }
                          }}
                        >{copied ? 'Скопировано ✓' : 'Скопировать'}</button>
                      </div>
                    </>
                  )}
                </div>
              )}

              {search.cal === '1' && (
                <div className="card mt12" style={{ padding: 14, borderColor: 'rgba(56,189,248,.4)' }}>
                  {calDone ? (
                    <>
                      <div className="bold" style={{ color: '#4ade80' }}>Готово! Цели подстроены под тебя</div>
                      <button className="btn btn-primary btn-block mt12" onClick={() => go('/')}>На главную</button>
                    </>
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
                    >{calSaving ? 'Настраиваем…' : `Сделать мой базовый уровень (${summary.bestSet})`}</button>
                  )}
                </div>
              )}

              <div className="col mt16" style={{ gap: 8 }}>
                <button className="btn btn-primary btn-block" onClick={startAnotherSet}>Ещё подход</button>
                <div className="row" style={{ gap: 8 }}>
                  <button className="btn btn-dark btn-sm" style={{ flex: 1 }} onClick={() => go('/')}>На главную</button>
                  <button className="btn btn-dark btn-sm" style={{ flex: 1 }} onClick={() => go('/duel')}>В дуэль с другом</button>
                </div>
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

          <div className="card mt16" style={{ padding: 16, background: 'rgba(255,255,255,.04)' }}>
            <div className="row between">
              <div className="col center" style={{ flex: 1 }}>
                <div className="small muted">{myName}</div>
                <div style={{ fontFamily: "'Rubik', sans-serif", fontSize: 44, fontWeight: 900, color: '#4ade80' }}>{duelResult.myScore}</div>
              </div>
              <div className="h1 muted">:</div>
              <div className="col center" style={{ flex: 1 }}>
                <div className="small muted">{oppName}</div>
                <div style={{ fontFamily: "'Rubik', sans-serif", fontSize: 44, fontWeight: 900, color: '#38bdf8' }}>{duelResult.oppScore}</div>
              </div>
            </div>
          </div>

          <div className="mt12">
            {duelResult.confirmed && (
              <div>
                <span className="chip chip-green">Рейтинг подтверждён сервером</span>
                <div className="mt8 bold" style={{ fontSize: 20, color: (duelResult.delta || 0) >= 0 ? '#4ade80' : '#f87171' }}>
                  {(duelResult.delta || 0) >= 0 ? `+${duelResult.delta || 0}` : String(duelResult.delta)}
                  {duelResult.newElo !== undefined ? ` · ELO ${duelResult.newElo}` : ''}
                </div>
              </div>
            )}
            {duelResult.eloPending && !duelResult.confirmed && (
              <div className="small muted">⏳ Отправляем счёт и ждём подтверждения соперника (до 15 сек)…</div>
            )}
            {duelResult.eloFailed && !duelResult.confirmed && (
              <div className="small" style={{ color: '#fcd34d' }}>Сервер пока не подтвердил рейтинг — результат дуэли записан на экране, проверь историю позже.</div>
            )}
          </div>

          <div className="col mt16" style={{ gap: 8 }}>
            {mode === 'ranked' ? (
              <>
                <button className="btn btn-gold btn-block" onClick={() => { prepareAnotherRound(); void startSearch(); }}>Найти нового соперника</button>
                <button className="btn btn-primary btn-block" onClick={prepareAnotherRound}>Остаться и сыграть ещё</button>
              </>
            ) : (
              <button className="btn btn-primary btn-block" onClick={prepareAnotherRound}>Ещё раунд</button>
            )}
            <div className="row" style={{ gap: 8 }}>
              <button className="btn btn-dark btn-sm" style={{ flex: 1 }} onClick={() => go(mode === 'duel' ? '/duel' : '/')}>
                {mode === 'duel' ? 'В дуэль с другом' : 'На главную'}
              </button>
              <button className="btn btn-dark btn-sm" style={{ flex: 1 }} onClick={() => go('/')}>На главную</button>
            </div>
          </div>
        </ModalShell>
      )}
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
