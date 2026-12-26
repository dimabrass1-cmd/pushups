export const MAX_AVATAR_SOURCE_BYTES = 20 * 1024 * 1024;

export function centerCropSquare(width: number, height: number): { sx: number; sy: number; side: number } {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new Error('bad image');
  }
  const side = Math.min(width, height);
  return { sx: (width - side) / 2, sy: (height - side) / 2, side };
}

interface DecodedImage {
  source: CanvasImageSource;
  width: number;
  height: number;
  cleanup: () => void;
}

function loadViaImg(file: Blob): Promise<DecodedImage> {
  return new Promise((resolve, reject) => {
    if (typeof Image === 'undefined') { reject(new Error('image decode failed')); return; }
    let objectUrl = '';
    try { objectUrl = URL.createObjectURL(file); } catch { reject(new Error('image decode failed')); return; }
    let img: HTMLImageElement;
    try { img = new Image(); } catch {
      try { URL.revokeObjectURL(objectUrl); } catch {}
      reject(new Error('image decode failed'));
      return;
    }
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error('image decode failed'));
    }, 15000);
    const cleanup = () => {
      clearTimeout(timer);
      try { URL.revokeObjectURL(objectUrl); } catch {}
      img.onload = null;
      img.onerror = null;
      img.src = '';
    };
    img.onload = () => {
      if (settled) return;
      settled = true;
      const width = img.naturalWidth || img.width;
      const height = img.naturalHeight || img.height;
      if (!width || !height) {
        cleanup();
        reject(new Error('image decode failed'));
        return;
      }
      const objectUrlToRevoke = objectUrl;
      resolve({
        source: img,
        width,
        height,
        cleanup: () => {
          clearTimeout(timer);
          try { URL.revokeObjectURL(objectUrlToRevoke); } catch {}
          img.src = '';
        },
      });
    };
    img.onerror = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error('image decode failed'));
    };
    img.src = objectUrl;
  });
}

async function decodeImage(file: Blob): Promise<DecodedImage> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bmp = await createImageBitmap(file);
      if (bmp.width && bmp.height) {
        return { source: bmp, width: bmp.width, height: bmp.height, cleanup: () => bmp.close?.() };
      }
      bmp.close?.();
    } catch {}
  }
  return loadViaImg(file);
}

export async function fileToSquareAvatarDataUrl(file: Blob, size = 256, quality = 0.85): Promise<string> {
  if (!file || typeof file.type !== 'string' || (file.type !== '' && !file.type.startsWith('image/')) || !(file.size > 0) || file.size > MAX_AVATAR_SOURCE_BYTES) {
    throw new Error('bad image file');
  }
  const decoded = await decodeImage(file);
  try {
    const { sx, sy, side } = centerCropSquare(decoded.width, decoded.height);
    const canvas = document.createElement('canvas');
    const draw = (w: number, q: number): string => {
      canvas.width = w;
      canvas.height = w;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('canvas unavailable');
      ctx.imageSmoothingEnabled = true;
      (ctx as any).imageSmoothingQuality = 'high';
      ctx.fillStyle = '#141826';
      ctx.fillRect(0, 0, w, w);
      ctx.drawImage(decoded.source, sx, sy, side, side, 0, 0, w, w);
      return canvas.toDataURL('image/jpeg', q);
    };
    const attempts: Array<[number, number]> = [[size, quality], [size, 0.7], [192, 0.75]];
    let out = '';
    for (const [w, q] of attempts) {
      out = draw(w, q);
      if (out.length <= 600_000) return out;
    }
    return out;
  } finally {
    decoded.cleanup();
  }
}
