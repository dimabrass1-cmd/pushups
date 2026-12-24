export interface PosePoint {
  x: number;
  y: number;
  z?: number;
  visibility?: number;
}

export interface DetectResult {
  landmarks?: PosePoint[][];
  worldLandmarks?: PosePoint[][];
}

export const BONES: Array<[number, number]> = [
  [11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24], [23, 24],
  [23, 25], [25, 27], [24, 26], [26, 28], [15, 17], [17, 19], [15, 21], [16, 18],
  [18, 20], [16, 22], [27, 29], [29, 31], [28, 30], [30, 32], [27, 31], [28, 32],
];

export const JOINTS = [11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28];

export interface VideoFitRect {
  scale: number;
  ox: number;
  oy: number;
  width: number;
  height: number;
}

export function computeVideoFitRect(
  canvasWidth: number,
  canvasHeight: number,
  videoWidth: number,
  videoHeight: number,
  fit: 'contain' | 'cover' = 'contain',
): VideoFitRect {
  const sx = canvasWidth / videoWidth;
  const sy = canvasHeight / videoHeight;
  const scale = fit === 'cover' ? Math.max(sx, sy) : Math.min(sx, sy);
  const width = videoWidth * scale;
  const height = videoHeight * scale;
  return { scale, width, height, ox: (canvasWidth - width) / 2, oy: (canvasHeight - height) / 2 };
}

export function drawPose(
  ctx: CanvasRenderingContext2D,
  canvas: HTMLCanvasElement,
  lm: Array<{ x: number; y: number; visibility?: number }> | null,
  vw: number,
  vh: number,
  formOk: boolean,
  formIssue: string | null,
  fit: 'contain' | 'cover' = 'contain',
) {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (!lm || !vw || !vh) return;
  const { scale, ox, oy } = computeVideoFitRect(canvas.width, canvas.height, vw, vh, fit);
  const px = (i: number) => ox + lm[i].x * vw * scale;
  const py = (i: number) => oy + lm[i].y * vh * scale;
  const visOk = (i: number) => !!lm[i] && Number.isFinite(lm[i].x) && Number.isFinite(lm[i].y) && (lm[i].visibility ?? 1) >= 0.5;
  const color = formOk ? '#22e66b' : (formIssue === 'frame' ? '#fb923c' : '#ef4444');
  const dpr = typeof window !== 'undefined' ? (window.devicePixelRatio || 1) : 1;
  const width = Math.max(4, Math.min(8, 3.5 * dpr));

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
