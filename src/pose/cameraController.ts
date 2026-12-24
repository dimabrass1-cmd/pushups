export type CameraTranslateFn = (key: string, params?: Record<string, string | number>, defaultValue?: string) => string;

export function camErrorText(err: unknown, trFn: CameraTranslateFn): string {
  if (typeof window !== 'undefined' && !window.isSecureContext && window.location.hostname !== 'localhost' && window.location.hostname !== '127.0.0.1') {
    return trFn('auto.train.errHttps', undefined, 'Камера работает только по HTTPS. Открой Pushup Battle по защищённой ссылке и попробуй снова.');
  }
  const name = (err as { name?: string } | null)?.name || '';
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return trFn('auto.train.errNotAllowed', undefined, 'Доступ к камере запрещён. Разреши камеру в настройках Telegram / браузера и попробуй снова');
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') return trFn('auto.train.errNotFound', undefined, 'Камера не найдена на устройстве');
  if (name === 'camera_timeout') return trFn('auto.train.errTimeout', undefined, 'Камера долго не отвечает. Закрой другие приложения с камерой, разреши доступ и нажми «Попробовать снова»');
  if (name === 'NotReadableError' || name === 'TrackStartError') return trFn('auto.train.errBusy', undefined, 'Камера занята другим приложением — закрой их и повтори');
  if (name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError') return trFn('auto.train.errConstraints', undefined, 'Не удалось подобрать параметры камеры. Попробуй ещё раз.');
  return trFn('auto.train.errGeneric', undefined, 'Не получилось включить камеру. Проверь разрешение доступа и попробуй ещё раз');
}

export function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => {
      const err = new Error('camera_timeout');
      (err as any).name = 'camera_timeout';
      reject(err);
    }, ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}

export async function openCameraStream(): Promise<MediaStream> {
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

export function stopMediaStream(stream: MediaStream | null | undefined): void {
  if (!stream) return;
  try {
    stream.getTracks().forEach((t) => { try { t.stop(); } catch { /* ignore */ } });
  } catch { /* ignore */ }
}

export function isModelLoadError(err: unknown, modelDone: boolean): boolean {
  return !modelDone && !(err && (err as { name?: string }).name?.includes('Error') && ['NotAllowedError', 'SecurityError', 'NotFoundError', 'NotReadableError', 'OverconstrainedError'].includes((err as { name: string }).name));
}
