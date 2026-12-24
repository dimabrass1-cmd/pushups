import { FilesetResolver, PoseLandmarker } from '@mediapipe/tasks-vision';

const WASM_SOURCES = [
  './wasm',
  'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm',
  'https://unpkg.com/@mediapipe/tasks-vision@0.10.14/wasm',
];
const LOCAL_MODEL_URL = './models/pose_landmarker_full.task';
const MODEL_FALLBACK_URL = 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task';

let promise: Promise<PoseLandmarker> | null = null;

async function loadFileset() {
  let lastErr: unknown = null;
  for (const url of WASM_SOURCES) {
    try {
      return await FilesetResolver.forVisionTasks(url);
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr ?? new Error('wasm_load_failed');
}

export function getSharedLandmarker(): Promise<PoseLandmarker> {
  if (!promise) {
    const created = (async () => {
      const fileset = await loadFileset();
      const baseOpts = (modelAssetPath: string, delegate: 'GPU' | 'CPU') => ({
        baseOptions: { modelAssetPath, delegate },
        runningMode: 'VIDEO' as const,
        numPoses: 1,
        minPoseDetectionConfidence: 0.45,
        minPosePresenceConfidence: 0.45,
        minTrackingConfidence: 0.45,
      });
      try {
        return await PoseLandmarker.createFromOptions(fileset, baseOpts(LOCAL_MODEL_URL, 'GPU'));
      } catch {
        try {
          return await PoseLandmarker.createFromOptions(fileset, baseOpts(LOCAL_MODEL_URL, 'CPU'));
        } catch {
          try {
            return await PoseLandmarker.createFromOptions(fileset, baseOpts(MODEL_FALLBACK_URL, 'GPU'));
          } catch {
            return await PoseLandmarker.createFromOptions(fileset, baseOpts(MODEL_FALLBACK_URL, 'CPU'));
          }
        }
      }
    })();
    promise = created.catch((err) => {
      promise = null;
      throw err;
    });
  }
  return promise;
}

export function preloadPoseModel(): Promise<void> {
  return getSharedLandmarker().then(() => undefined).catch(() => undefined);
}
