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

function namedError(name: string): Error {
  const err = new Error(name);
  err.name = name;
  return err;
}

function abortError(): Error {
  if (typeof DOMException !== 'undefined') return new DOMException('Aborted', 'AbortError');
  return namedError('AbortError');
}

export function getUserMediaAttempt(
  constraints: MediaStreamConstraints,
  ms: number,
  signal?: AbortSignal,
): Promise<MediaStream> {
  return new Promise<MediaStream>((resolve, reject) => {
    const gum = typeof navigator !== 'undefined' ? navigator.mediaDevices?.getUserMedia : undefined;
    if (typeof gum !== 'function') {
      reject(namedError('insecure_or_unsupported'));
      return;
    }
    if (signal?.aborted) {
      reject(abortError());
      return;
    }

    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(abortError());
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(namedError('camera_timeout'));
    }, ms);

    signal?.addEventListener('abort', onAbort, { once: true });

    Promise.resolve()
      .then(() => gum.call(navigator.mediaDevices, constraints))
      .then(
        (stream) => {
          if (settled || signal?.aborted) {
            stopMediaStream(stream);
            return;
          }
          settled = true;
          cleanup();
          resolve(stream);
        },
        (err) => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(err);
        },
      );
  });
}

export async function openCameraStream(options?: { signal?: AbortSignal }): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getUserMedia) throw namedError('insecure_or_unsupported');
  if (options?.signal?.aborted) throw abortError();
  const signal = options?.signal;
  const base = { width: { ideal: 960 }, height: { ideal: 1280 }, frameRate: { ideal: 30 } };
  try {
    return await getUserMediaAttempt({
      video: { ...base, facingMode: { exact: 'user' } }, audio: false,
    }, 20000, signal);
  } catch (firstErr) {
    const name = (firstErr as { name?: string } | null)?.name || '';
    if (signal?.aborted || name === 'AbortError') throw firstErr;
    if (name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError' || name === 'NotFoundError') {
      try {
        return await getUserMediaAttempt({
          video: { ...base, facingMode: 'user' }, audio: false,
        }, 15000, signal);
      } catch (secondErr) {
        const secondName = (secondErr as { name?: string } | null)?.name || '';
        if (signal?.aborted || secondName === 'AbortError') throw secondErr;
        return await getUserMediaAttempt({
          video: { ...base, facingMode: 'user' }, audio: false,
        }, 15000, signal);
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

const CAMERA_ERROR_NAMES = new Set([
  'camera_timeout',
  'AbortError',
  'NotAllowedError',
  'SecurityError',
  'NotFoundError',
  'DevicesNotFoundError',
  'NotReadableError',
  'TrackStartError',
  'OverconstrainedError',
  'ConstraintNotSatisfiedError',
  'insecure_or_unsupported',
  'no_video_element',
]);

export function isModelLoadError(err: unknown, modelDone: boolean): boolean {
  const name = (err as { name?: string } | null | undefined)?.name;
  if (name && CAMERA_ERROR_NAMES.has(name)) return false;
  return !modelDone;
}
