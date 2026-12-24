import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getUserMediaAttempt,
  openCameraStream,
  isModelLoadError,
} from '../src/pose/cameraController.ts';

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function fakeStream(trackCount = 2) {
  const state = { stops: 0 };
  const tracks = Array.from({ length: trackCount }, () => ({ stop: () => { state.stops += 1; } }));
  return { stream: { getTracks: () => tracks }, state };
}

function mockNavigator(t, getUserMedia) {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', {
    value: { mediaDevices: { getUserMedia } },
    configurable: true,
    writable: true,
  });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'navigator', original);
    else delete globalThis.navigator;
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('getUserMediaAttempt timeout rejects with camera_timeout and stops late stream', async (t) => {
  const d = deferred();
  let gumCalls = 0;
  mockNavigator(t, () => { gumCalls += 1; return d.promise; });

  let err = null;
  getUserMediaAttempt({}, 20).catch((e) => { err = e; });
  await sleep(50);
  assert.equal(err?.name, 'camera_timeout');
  assert.equal(gumCalls, 1);

  const { stream, state } = fakeStream(3);
  d.resolve(stream);
  await sleep(15);
  assert.equal(state.stops, 3);
  assert.equal(gumCalls, 1);
});

test('getUserMediaAttempt abort rejects with AbortError and stops late stream', async (t) => {
  const d = deferred();
  let gumCalls = 0;
  mockNavigator(t, () => { gumCalls += 1; return d.promise; });

  const ac = new AbortController();
  const started = Date.now();
  let err = null;
  getUserMediaAttempt({}, 5000, ac.signal).catch((e) => { err = e; });
  setTimeout(() => ac.abort(), 5);
  await sleep(40);
  assert.equal(err?.name, 'AbortError');
  assert.ok(Date.now() - started < 200);

  const { stream, state } = fakeStream(2);
  d.resolve(stream);
  await sleep(15);
  assert.equal(state.stops, 2);
  assert.equal(gumCalls, 1);
});

test('getUserMediaAttempt with already-aborted signal never calls getUserMedia', async (t) => {
  let gumCalls = 0;
  mockNavigator(t, () => { gumCalls += 1; return Promise.resolve(fakeStream().stream); });
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(() => getUserMediaAttempt({}, 5000, ac.signal), (err) => err.name === 'AbortError');
  assert.equal(gumCalls, 0);
});

test('getUserMediaAttempt swallows late gum rejection after timeout', async (t) => {
  const d = deferred();
  mockNavigator(t, () => d.promise);
  let err = null;
  getUserMediaAttempt({}, 10).catch((e) => { err = e; });
  await sleep(30);
  assert.equal(err?.name, 'camera_timeout');
  d.reject(new Error('late gum failure'));
  await sleep(10);
  assert.equal(err?.name, 'camera_timeout');
});

test('openCameraStream resolves live stream without stopping tracks', async (t) => {
  const { stream, state } = fakeStream(2);
  mockNavigator(t, () => Promise.resolve(stream));
  const ac = new AbortController();
  const result = await openCameraStream({ signal: ac.signal });
  assert.equal(result, stream);
  ac.abort();
  await sleep(5);
  assert.equal(state.stops, 0);
});

test('openCameraStream retries keep facingMode user and never bare video: true', async (t) => {
  const constraintsSeen = [];
  const { stream } = fakeStream(1);
  mockNavigator(t, (c) => {
    constraintsSeen.push(c);
    if (constraintsSeen.length === 1) {
      const e = new Error('overconstrained');
      e.name = 'OverconstrainedError';
      return Promise.reject(e);
    }
    if (constraintsSeen.length === 2) return Promise.reject(new Error('device busy'));
    return Promise.resolve(stream);
  });

  const result = await openCameraStream();
  assert.equal(result, stream);
  assert.equal(constraintsSeen.length, 3);
  assert.deepEqual(constraintsSeen[0].video.facingMode, { exact: 'user' });
  assert.equal(constraintsSeen[1].video.facingMode, 'user');
  assert.equal(constraintsSeen[2].video.facingMode, 'user');
  for (const c of constraintsSeen) {
    assert.equal(typeof c.video, 'object');
  }
});

test('openCameraStream does not retry after abort', async (t) => {
  let gumCalls = 0;
  const ac = new AbortController();
  mockNavigator(t, () => {
    gumCalls += 1;
    ac.abort();
    const e = new Error('aborted');
    e.name = 'AbortError';
    return Promise.reject(e);
  });
  await assert.rejects(() => openCameraStream({ signal: ac.signal }), (err) => err.name === 'AbortError');
  assert.equal(gumCalls, 1);

  gumCalls = 0;
  mockNavigator(t, () => { gumCalls += 1; return Promise.resolve(fakeStream().stream); });
  await assert.rejects(() => openCameraStream({ signal: ac.signal }), (err) => err.name === 'AbortError');
  assert.equal(gumCalls, 0);
});

test('openCameraStream throws insecure_or_unsupported when gum unavailable', async (t) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'navigator', original);
  });
  await assert.rejects(() => openCameraStream(), (err) => err.name === 'insecure_or_unsupported');
});

test('isModelLoadError distinguishes camera errors from model errors', () => {
  assert.equal(isModelLoadError({ name: 'camera_timeout' }, false), false);
  assert.equal(isModelLoadError({ name: 'NotAllowedError' }, false), false);
  assert.equal(isModelLoadError({ name: 'AbortError' }, false), false);
  assert.equal(isModelLoadError({ name: 'insecure_or_unsupported' }, false), false);
  assert.equal(isModelLoadError({ name: 'Error' }, true), false);
  assert.equal(isModelLoadError(new Error('Failed to fetch'), false), true);
  assert.equal(isModelLoadError(new Error('Failed to fetch'), true), false);
});
