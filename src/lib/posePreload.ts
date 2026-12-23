import { FilesetResolver, PoseLandmarker } from '@mediapipe/tasks-vision';

const WASM_URL = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm';
const MODEL_URL = 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task';

let promise: Promise<PoseLandmarker> | null = null;

export function getSharedLandmarker(): Promise<PoseLandmarker> {
  if (!promise) {
    const created = (async () => {
      const fileset = await FilesetResolver.forVisionTasks(WASM_URL);
      const baseOpts = (delegate: 'GPU' | 'CPU') => ({
        baseOptions: { modelAssetPath: MODEL_URL, delegate },
        runningMode: 'VIDEO' as const,
        numPoses: 1,
        minPoseDetectionConfidence: 0.45,
        minPosePresenceConfidence: 0.45,
        minTrackingConfidence: 0.45,
      });
      try {
        return await PoseLandmarker.createFromOptions(fileset, baseOpts('GPU'));
      } catch {
        return await PoseLandmarker.createFromOptions(fileset, baseOpts('CPU'));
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
