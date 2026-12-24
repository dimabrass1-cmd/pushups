import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

import { ru } from '../src/lib/locales/ru.ts';

const tr = (key, params, def) => {
  let s = ru[key] ?? def ?? key;
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      s = s.replace(new RegExp(`\\{${k}\\}`, 'g'), String(v));
    }
  }
  return s;
};

const REACT_SHIM = `
let currentInstance = null;
let hookIndex = 0;

function depsEqual(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false;
  return true;
}

export function useState(init) {
  const inst = currentInstance;
  const i = hookIndex++;
  if (!inst.hooks[i]) {
    const slot = { value: typeof init === 'function' ? init() : init };
    slot.set = (next) => {
      slot.value = typeof next === 'function' ? next(slot.value) : next;
    };
    inst.hooks[i] = slot;
  }
  return [inst.hooks[i].value, inst.hooks[i].set];
}

export function useRef(init) {
  const inst = currentInstance;
  const i = hookIndex++;
  if (!inst.hooks[i]) inst.hooks[i] = { current: init };
  return inst.hooks[i];
}

export function useCallback(fn, deps) {
  const inst = currentInstance;
  const i = hookIndex++;
  const prev = inst.hooks[i];
  if (!prev || !depsEqual(prev.deps, deps)) inst.hooks[i] = { deps, value: fn };
  return inst.hooks[i].value;
}

export function useEffect(fn, deps) {
  const inst = currentInstance;
  const i = hookIndex++;
  const prev = inst.hooks[i];
  if (!prev || !depsEqual(prev.deps, deps)) {
    const record = prev || { deps, cleanup: undefined };
    record.deps = deps;
    record.next = fn;
    inst.hooks[i] = record;
    inst.pendingEffects.push(record);
  }
}

export default { useState, useRef, useCallback, useEffect };

export const __harness = {
  create(Component, props) {
    const inst = {
      Component,
      props,
      hooks: [],
      pendingEffects: [],
      tree: null,
      render(nextProps) {
        if (nextProps !== undefined) inst.props = nextProps;
        let rounds = 0;
        while (true) {
          inst.pendingEffects = [];
          hookIndex = 0;
          currentInstance = inst;
          try {
            inst.tree = inst.Component(inst.props);
          } finally {
            currentInstance = null;
          }
          const batch = inst.pendingEffects;
          if (batch.length === 0) break;
          for (const r of batch) {
            if (typeof r.cleanup === 'function') {
              r.cleanup();
              r.cleanup = undefined;
            }
          }
          for (const r of batch) {
            const c = r.next();
            r.cleanup = typeof c === 'function' ? c : undefined;
          }
          rounds += 1;
          if (rounds > 30) throw new Error('hook effect loop did not settle');
        }
        return inst.tree;
      },
      async settle(ticks = 4) {
        for (let i = 0; i < ticks; i++) {
          await new Promise((r) => setImmediate(r));
          inst.render();
        }
        return inst.tree;
      },
      unmount() {
        for (const h of inst.hooks) {
          if (h && typeof h.cleanup === 'function') {
            h.cleanup();
            h.cleanup = undefined;
          }
        }
        inst.pendingEffects = [];
      },
    };
    return inst.render(), inst;
  },
};
`;

const JSX_SHIM = `
export const Fragment = Symbol.for('test.fragment');
export const jsx = (type, props, key) => ({ type, props: props || {}, key });
export const jsxs = jsx;
`;

const API_STUB = `export const apiCall = (...args) => globalThis.__pbTestMocks.apiCall(...args);`;
const I18N_STUB = `export const useI18n = () => ({ t: globalThis.__pbTestMocks.t });`;
const STORE_STUB = `export const useStore = () => globalThis.__pbTestMocks.store;`;
const TELEGRAM_STUB = `
export const haptic = (...args) => globalThis.__pbTestMocks.haptic?.(...args);
export const openInvoice = (...args) => globalThis.__pbTestMocks.openInvoice(...args);
export const openTelegramLink = (...args) => globalThis.__pbTestMocks.openTelegramLink?.(...args);
export const shareUrl = (...args) => globalThis.__pbTestMocks.shareUrl?.(...args);
export const copyText = (...args) => globalThis.__pbTestMocks.copyText?.(...args) ?? Promise.resolve(true);
`;
const MASCOT_STUB = `export const Mascot = () => null;`;

const ENTRY = `
export { __harness } from 'react';
export { useBodyScrollLock } from './src/hooks/useBodyScrollLock.ts';
export { useWorkoutQueueSync } from './src/hooks/useWorkoutQueueSync.ts';
export { WorkoutResultModal } from './src/components/train/WorkoutResultModal.tsx';
export { ModalShell, SAFE_MODAL_MAX_HEIGHT } from './src/components/train/ModalShell.tsx';
export { DuelShopModal, fetchInvoicePaid } from './src/components/DuelShopModal.tsx';
export { LeaguePage } from './src/pages/LeaguePage.tsx';
export * from './src/lib/pendingWorkouts.ts';
export { saveWorkoutWithFallback } from './src/lib/workoutSync.ts';
`;

const STUB_MAP = new Map([
  ['../lib/api', API_STUB],
  ['../lib/i18n', I18N_STUB],
  ['../lib/store', STORE_STUB],
  ['../lib/telegram', TELEGRAM_STUB],
  ['../../lib/telegram', TELEGRAM_STUB],
  ['../../game/mascot', MASCOT_STUB],
]);

let tmpDir;
let M;
const savedGlobals = {
  localStorage: Object.getOwnPropertyDescriptor(globalThis, 'localStorage'),
  navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator'),
  window: Object.getOwnPropertyDescriptor(globalThis, 'window'),
  document: Object.getOwnPropertyDescriptor(globalThis, 'document'),
};

class FakeStorage {
  constructor() { this.map = new Map(); }
  get length() { return this.map.size; }
  key(i) { return [...this.map.keys()][i] ?? null; }
  getItem(k) { const s = String(k); return this.map.has(s) ? this.map.get(s) : null; }
  setItem(k, v) { this.map.set(String(k), String(v)); }
  removeItem(k) { this.map.delete(String(k)); }
  clear() { this.map.clear(); }
}

test.before(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pb-modal-fixes-'));
  const outfile = path.join(tmpDir, 'bundle.mjs');
  await build({
    stdin: { contents: ENTRY, resolveDir: process.cwd(), loader: 'ts' },
    bundle: true,
    write: true,
    outfile,
    format: 'esm',
    platform: 'node',
    jsx: 'automatic',
    absWorkingDir: process.cwd(),
    plugins: [{
      name: 'test-shims',
      setup(b) {
        b.onResolve({ filter: /^react$/ }, () => ({ path: 'react-shim', namespace: 'test-shim' }));
        b.onResolve({ filter: /^react\/jsx-runtime$/ }, () => ({ path: 'jsx-shim', namespace: 'test-shim' }));
        b.onLoad({ filter: /.*/, namespace: 'test-shim' }, (args) => {
          if (args.path === 'react-shim') return { contents: REACT_SHIM, loader: 'js' };
          if (args.path === 'jsx-shim') return { contents: JSX_SHIM, loader: 'js' };
          return null;
        });
        b.onResolve({ filter: /.*/ }, (args) => {
          if (STUB_MAP.has(args.path)) {
            return { path: `stub-${args.path}`, namespace: 'test-ext' };
          }
          return null;
        });
        b.onLoad({ filter: /.*/, namespace: 'test-ext' }, (args) => {
          const spec = args.path.replace(/^stub-/, '');
          return { contents: STUB_MAP.get(spec), loader: 'ts' };
        });
      },
    }],
  });
  M = await import(pathToFileURL(outfile).href);
});

test.after(() => {
  for (const [k, desc] of Object.entries(savedGlobals)) {
    if (desc) Object.defineProperty(globalThis, k, desc);
    else delete globalThis[k];
  }
  delete globalThis.__pbTestMocks;
  if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
});

function setupDom({ online = true, overflow = 'scroll' } = {}) {
  const storage = new FakeStorage();
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true });
  Object.defineProperty(globalThis, 'navigator', { value: { onLine: online }, configurable: true });
  const listeners = new Map();
  Object.defineProperty(globalThis, 'window', {
    value: {
      addEventListener(type, cb) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(cb);
      },
      removeEventListener(type, cb) { listeners.get(type)?.delete(cb); },
      dispatch(type) { for (const cb of [...(listeners.get(type) || [])]) cb(); },
    },
    configurable: true,
  });
  Object.defineProperty(globalThis, 'document', {
    value: { body: { style: { overflow } } },
    configurable: true,
  });
  return { storage, listeners };
}

function walk(node, fn) {
  if (node === null || node === undefined || typeof node === 'boolean') return;
  if (Array.isArray(node)) {
    for (const child of node) walk(child, fn);
    return;
  }
  if (typeof node !== 'object') {
    fn(node);
    return;
  }
  fn(node);
  if (node.props && 'children' in node.props) walk(node.props.children, fn);
}

function textOf(node) {
  let out = '';
  walk(node, (v) => { if (typeof v === 'string' || typeof v === 'number') out += String(v) + ' '; });
  return out;
}

function buttonsOf(node) {
  const list = [];
  walk(node, (v) => { if (v && typeof v === 'object' && v.type === 'button') list.push(v); });
  return list;
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

test('enqueuePendingWorkout returns boolean confirmed persistence and false on storage failure', () => {
  const { storage } = setupDom();
  try {
    const sample = { key: 'k-ok', exercise: 'push', reps: 8, bestSet: 8, durationSec: 20, context: 'free' };
    assert.equal(M.enqueuePendingWorkout(sample), true);
    assert.equal(M.getPendingWorkouts().length, 1);

    storage.setItem = () => { throw new Error('QuotaExceededError'); };
    assert.equal(M.enqueuePendingWorkout({ ...sample, key: 'k-quota' }), false);

    const silentDrop = new FakeStorage();
    silentDrop.setItem = () => {};
    Object.defineProperty(globalThis, 'localStorage', { value: silentDrop, configurable: true });
    assert.equal(M.enqueuePendingWorkout(sample), false);

    Object.defineProperty(globalThis, 'localStorage', {
      get() { throw new Error('SecurityError'); },
      configurable: true,
    });
    assert.equal(M.enqueuePendingWorkout(sample), false);

    Object.defineProperty(globalThis, 'localStorage', { value: undefined, configurable: true });
    assert.equal(M.enqueuePendingWorkout(sample), false);
    assert.equal(M.enqueuePendingWorkout({ ...sample, key: '' }), false);
  } finally {
    setupDom();
  }
});

test('flushPendingWorkouts distinguishes delivered keys, quarantined keys, and offline skip', async () => {
  setupDom({ online: false });
  M.enqueuePendingWorkout({ key: 'a', exercise: 'push', reps: 10, bestSet: 10, durationSec: 20, context: 'free' });
  M.enqueuePendingWorkout({ key: 'b', exercise: 'push', reps: 12, bestSet: 12, durationSec: 20, context: 'free' });

  const offline = await M.flushPendingWorkouts(async () => ({ ok: true }));
  assert.equal(offline.skippedOffline, true);
  assert.deepEqual(offline.sentKeys, []);
  assert.deepEqual(offline.rejectedKeys, []);

  setupDom({ online: true });
  M.enqueuePendingWorkout({ key: 'a', exercise: 'push', reps: 10, bestSet: 10, durationSec: 20, context: 'free' });
  M.enqueuePendingWorkout({ key: 'b', exercise: 'push', reps: 12, bestSet: 12, durationSec: 20, context: 'free' });
  const mixed = await M.flushPendingWorkouts(async (args) => (
    args.clientId && args.reps === 10 ? { ok: false, error: 'bad reps' } : { ok: true }
  ));
  assert.equal(mixed.skippedOffline, false);
  assert.equal(mixed.sent, 1);
  assert.equal(mixed.quarantined, 1);
  assert.deepEqual(mixed.sentKeys, ['b']);
  assert.deepEqual(mixed.rejectedKeys, ['a']);
  assert.equal(mixed.remaining, 0);
  assert.equal(M.getRejectedWorkouts().length, 1);
});

test('useBodyScrollLock reference-counts overlapping locks, restores overflow, and handles StrictMode double mount', () => {
  setupDom({ overflow: 'scroll' });
  function TwoLocks({ a, b }) {
    M.useBodyScrollLock(a);
    M.useBodyScrollLock(b);
    return null;
  }

  const inst = M.__harness.create(TwoLocks, { a: true, b: false });
  assert.equal(globalThis.document.body.style.overflow, 'hidden');
  inst.render({ a: true, b: true });
  assert.equal(globalThis.document.body.style.overflow, 'hidden');
  inst.render({ a: false, b: true });
  assert.equal(globalThis.document.body.style.overflow, 'hidden', 'second lock still active after first unlocks');
  inst.render({ a: false, b: false });
  assert.equal(globalThis.document.body.style.overflow, 'scroll', 'restores pre-lock overflow only when count hits 0');

  inst.render({ a: true, b: false });
  inst.unmount();
  assert.equal(globalThis.document.body.style.overflow, 'scroll', 'StrictMode unmount cleanup restores overflow');
  const inst2 = M.__harness.create(TwoLocks, { a: true, b: false });
  assert.equal(globalThis.document.body.style.overflow, 'hidden');
  inst2.render({ a: false, b: false });
  assert.equal(globalThis.document.body.style.overflow, 'scroll');
  inst2.unmount();
});

test('useWorkoutQueueSync only marks online on verified delivery, flags rejected, ignores stale completion', async () => {
  setupDom({ online: false });
  M.enqueuePendingWorkout({ key: 'k1', exercise: 'push', reps: 10, bestSet: 10, durationSec: 20, context: 'free' });

  const finishKeyRef = { current: 'k1' };
  let summaryState = { reps: 10, bestSet: 10, qualityPct: 90, durationSec: 20, offline: true };
  let manualSyncOk = false;
  let hookApi = null;
  const recordWorkout = async () => ({ ok: true });

  function Probe(opts) {
    hookApi = M.useWorkoutQueueSync(opts);
    return null;
  }
  const opts = {
    finishOpen: true,
    finishKeyRef,
    setSummary: (next) => { summaryState = typeof next === 'function' ? next(summaryState) : next; },
    setManualSyncOk: (next) => { manualSyncOk = typeof next === 'function' ? next(manualSyncOk) : next; },
    recordWorkout,
  };
  const inst = M.__harness.create(Probe, opts);
  try {
    await hookApi.syncPendingNow(true);
    assert.equal(manualSyncOk, false, 'offline skipped flush must not report manualSyncOk');
    assert.equal(summaryState.offline, true, 'offline skipped flush leaves summary offline');

    globalThis.navigator.onLine = true;
    const rejectingSender = async () => ({ ok: false, error: 'bad reps' });
    inst.render({ ...opts, recordWorkout: rejectingSender });
    await hookApi.syncPendingNow(true);
    assert.equal(manualSyncOk, false, 'permanently rejected item removed from pending is NOT sent');
    assert.equal(summaryState.rejected, true, 'quarantined current set marks summary rejected');
    assert.equal(M.getPendingWorkouts().length, 0);
    assert.equal(M.getRejectedWorkouts().length, 1);

    M.clearRejectedWorkouts();
    M.enqueuePendingWorkout({ key: 'k2', exercise: 'push', reps: 10, bestSet: 10, durationSec: 20, context: 'free' });
    finishKeyRef.current = 'k2';
    summaryState = { reps: 10, bestSet: 10, qualityPct: 90, durationSec: 20, offline: true };
    inst.render(opts);
    await hookApi.syncPendingNow(true);
    assert.equal(manualSyncOk, true);
    assert.equal(summaryState.offline, false);
    assert.equal(summaryState.rejected, undefined);

    M.enqueuePendingWorkout({ key: 'k3', exercise: 'push', reps: 10, bestSet: 10, durationSec: 20, context: 'free' });
    finishKeyRef.current = 'k3';
    summaryState = { reps: 10, bestSet: 10, qualityPct: 90, durationSec: 20, offline: true };
    const gate = deferred();
    const slowSender = async () => { await gate.promise; return { ok: true }; };
    inst.render({ ...opts, recordWorkout: slowSender });
    const firstSync = hookApi.syncPendingNow(true);
    await new Promise((r) => setImmediate(r));
    assert.equal(hookApi.sendingPendingRef.current, true);
    let extraCalls = 0;
    const concurrentSender = async () => { extraCalls += 1; return { ok: true }; };
    inst.render({ ...opts, recordWorkout: concurrentSender });
    await hookApi.syncPendingNow(true);
    assert.equal(extraCalls, 0, 'concurrent sync is ignored while sendingPendingRef is set');

    finishKeyRef.current = '';
    const freshSummary = { reps: 5, bestSet: 5, qualityPct: 80, durationSec: 15 };
    summaryState = freshSummary;
    gate.resolve();
    await firstSync;
    assert.equal(manualSyncOk, false, 'stale sync after startAnotherSet must not set manualSyncOk');
    assert.equal(summaryState, freshSummary, 'stale sync after startAnotherSet must not replace new summary');
  } finally {
    inst.unmount();
  }
});

function baseModalProps(overrides = {}) {
  return {
    tr,
    summary: { reps: 12, bestSet: 12, qualityPct: 90, durationSec: 25 },
    mode: 'challenge',
    ex: 'push',
    profile: null,
    workoutResult: null,
    finishing: false,
    manualSyncOk: false,
    sendingPending: false,
    mainQuest: undefined,
    modalGoalProgress: 0,
    rewardClaimed: false,
    setRewardClaimed: () => {},
    claimingReward: false,
    setClaimingReward: () => {},
    claimQuest: async () => true,
    challenge: { creatorName: 'Друг', creatorReps: 10 },
    targetReps: 10,
    createdChallenge: null,
    creatingChallenge: false,
    setCreatedChallenge: () => {},
    setCreatingChallenge: () => {},
    createChallenge: async () => null,
    copied: false,
    setCopied: () => {},
    calDone: false,
    setCalDone: () => {},
    calSaving: false,
    setCalSaving: () => {},
    calibrate: async () => true,
    exNameOf: () => 'отжимания',
    finalMascot: { mood: 'idle', line: '' },
    searchCal: undefined,
    startAnotherSet: () => {},
    onSyncPendingNow: () => {},
    go: () => {},
    ...overrides,
  };
}

test('WorkoutResultModal renders rejected/saveFailed warnings and never promises unconfirmed challenge bonuses', () => {
  setupDom();
  const offlineMsg = ru['train.offlineQueueMsg'];
  const staticReward = ru['auto.train.challengeWinReward'];

  const rejected = M.__harness.create(M.WorkoutResultModal, baseModalProps({
    summary: { reps: 12, bestSet: 12, qualityPct: 90, durationSec: 25, offline: false, rejected: true },
  }));
  assert.ok(textOf(rejected.tree).includes(ru['train.rejectedBanner'].split('{n}')[0]));
  assert.ok(!textOf(rejected.tree).includes(offlineMsg));
  assert.ok(!textOf(rejected.tree).includes(staticReward));
  assert.ok(!textOf(rejected.tree).includes('+60'));
  rejected.unmount();

  const saveFailed = M.__harness.create(M.WorkoutResultModal, baseModalProps({
    summary: { reps: 12, bestSet: 12, qualityPct: 90, durationSec: 25, offline: true, saveFailed: true },
  }));
  assert.ok(!textOf(saveFailed.tree).includes(offlineMsg), 'saveFailed must not claim saved on device');
  assert.ok(textOf(saveFailed.tree).includes(ru['train.saveFailedMsg']));
  saveFailed.unmount();

  const offlineWin = M.__harness.create(M.WorkoutResultModal, baseModalProps({
    summary: { reps: 12, bestSet: 12, qualityPct: 90, durationSec: 25, offline: true },
  }));
  assert.ok(textOf(offlineWin.tree).includes(offlineMsg));
  assert.ok(!textOf(offlineWin.tree).includes(staticReward));
  assert.ok(!textOf(offlineWin.tree).includes('+60'));
  offlineWin.unmount();

  const finishingWin = M.__harness.create(M.WorkoutResultModal, baseModalProps({
    finishing: true,
    workoutResult: { ok: true, challengeEvent: { type: 'opponent_win', coins: 60, xp: 50 } },
  }));
  assert.ok(!textOf(finishingWin.tree).includes('+60'), 'no reward confirmation while finishing');
  finishingWin.unmount();

  const nullEventWin = M.__harness.create(M.WorkoutResultModal, baseModalProps({
    workoutResult: { ok: true, challengeEvent: null },
  }));
  assert.ok(!textOf(nullEventWin.tree).includes(staticReward));
  assert.ok(!textOf(nullEventWin.tree).includes('+60'), 'null challengeEvent promises no coins');
  nullEventWin.unmount();

  const winEvent = M.__harness.create(M.WorkoutResultModal, baseModalProps({
    workoutResult: { ok: true, challengeEvent: { type: 'opponent_win', coins: 60, xp: 50 } },
  }));
  assert.ok(textOf(winEvent.tree).includes('+60'));
  assert.ok(textOf(winEvent.tree).includes('+50 XP'));
  winEvent.unmount();

  const creditedAmounts = M.__harness.create(M.WorkoutResultModal, baseModalProps({
    workoutResult: { ok: true, challengeEvent: { type: 'opponent_win', coins: 15, xp: 5 } },
  }));
  assert.ok(textOf(creditedAmounts.tree).includes('+15'));
  assert.ok(textOf(creditedAmounts.tree).includes('+5 XP'));
  assert.ok(!textOf(creditedAmounts.tree).includes('+60'));
  creditedAmounts.unmount();

  const drawEvent = M.__harness.create(M.WorkoutResultModal, baseModalProps({
    summary: { reps: 10, bestSet: 10, qualityPct: 90, durationSec: 25 },
    workoutResult: { ok: true, challengeEvent: { type: 'draw', coins: 60, xp: 50 } },
  }));
  assert.ok(textOf(drawEvent.tree).includes('+60'));
  assert.ok(textOf(drawEvent.tree).includes('+50 XP'));
  assert.ok(textOf(drawEvent.tree).includes(ru['auto.train.challengeDrawTitle']));
  drawEvent.unmount();

  const busy = M.__harness.create(M.WorkoutResultModal, baseModalProps({
    mode: 'free',
    summary: { reps: 12, bestSet: 12, qualityPct: 90, durationSec: 25, offline: true },
    sendingPending: true,
  }));
  const another = buttonsOf(busy.tree).find((b) => b.props.children === ru['train.anotherSet']);
  assert.equal(another.props.disabled, true, 'Another set disabled while sendingPending');
  busy.render(baseModalProps({ mode: 'free' }));
  const enabled = buttonsOf(busy.tree).find((b) => b.props.children === ru['train.anotherSet']);
  assert.equal(enabled.props.disabled, false);
  assert.ok(textOf(busy.tree).length > 0);
  const shell = M.__harness.create(M.ModalShell, { children: 'x' });
  assert.equal(shell.tree.props.style.paddingTop.includes('--tg-top-inset'), true, 'ModalShell applies top safe inset');
  assert.equal(String(shell.tree.props.children.props.style.maxHeight).includes('--tg-bottom-inset'), true);
  shell.unmount();
  busy.unmount();
});

test('ModalShell reference-counts body scroll lock with other modals', () => {
  setupDom({ overflow: 'scroll' });
  const s1 = M.__harness.create(M.ModalShell, { children: 'one' });
  assert.equal(globalThis.document.body.style.overflow, 'hidden');
  const s2 = M.__harness.create(M.ModalShell, { children: 'two' });
  s1.unmount();
  assert.equal(globalThis.document.body.style.overflow, 'hidden', 'closing one modal keeps scroll locked for second');
  s2.unmount();
  assert.equal(globalThis.document.body.style.overflow, 'scroll');
});

test('DuelShopModal fetchInvoicePaid returns tri-state undefined on transport failure and false only on confirmed unpaid', async () => {
  setupDom();
  let apiImpl = async () => null;
  globalThis.__pbTestMocks = {
    apiCall: (...args) => apiImpl(...args),
    t: tr,
    store: { duelTickets: 3, getDuelTickets: async () => 3 },
    openInvoice: async () => 'paid',
  };

  assert.equal(await M.fetchInvoicePaid(null), undefined);
  apiImpl = async () => ({ ok: false, status: 500 });
  assert.equal(await M.fetchInvoicePaid('p'), undefined);
  apiImpl = async () => null;
  assert.equal(await M.fetchInvoicePaid('p'), undefined);
  apiImpl = async () => { throw new Error('timeout'); };
  assert.equal(await M.fetchInvoicePaid('p'), undefined);
  apiImpl = async () => ({ ok: true });
  assert.equal(await M.fetchInvoicePaid('p'), undefined);
  apiImpl = async () => ({ ok: true, paid: false });
  assert.equal(await M.fetchInvoicePaid('p'), false);
  apiImpl = async () => ({ ok: true, paid: true });
  assert.equal(await M.fetchInvoicePaid('p'), true);
});

test('DuelShopModal close paths all cancel tracking via handleClose, block late invoice popup, and refresh balance', async () => {
  setupDom({ overflow: 'scroll' });
  const invoiceDeferred = deferred();
  const openInvoiceCalls = [];
  const balanceChanges = [];
  let onCloseCalls = 0;
  let getDuelTicketsCalls = 0;
  globalThis.__pbTestMocks = {
    apiCall: async (action) => {
      if (action === 'create_duel_invoice') return invoiceDeferred.promise;
      return { ok: false };
    },
    openInvoice: async (...args) => { openInvoiceCalls.push(args); return 'paid'; },
    haptic: () => {},
    t: tr,
    store: {
      duelTickets: 3,
      getDuelTickets: async () => { getDuelTicketsCalls += 1; return 9; },
    },
  };

  const onClose = () => { onCloseCalls += 1; };
  const inst = M.__harness.create(M.DuelShopModal, { open: true, onClose, onBalanceChange: (n) => balanceChanges.push(n) });
  assert.equal(globalThis.document.body.style.overflow, 'hidden', 'DuelShopModal locks body scroll when open');
  assert.equal(SAFE_TOP_CHECK(inst.tree), true);

  const pay5 = buttonsOf(inst.tree).find((b) => b.props.className?.includes('btn-gold') && b.props.className.includes('btn'));
  assert.ok(pay5);
  pay5.props.onClick();
  inst.render({ open: true, onClose, onBalanceChange: (n) => balanceChanges.push(n) });

  for (const getCloseNode of [
    (tree) => buttonsOf(tree).find((b) => b.props.children === '×'),
    (tree) => buttonsOf(tree).find((b) => b.props.className?.includes('btn-dark') && !b.props['aria-label']),
  ]) {
    onCloseCalls = 0;
    const closeNode = getCloseNode(inst.tree);
    assert.ok(closeNode, 'close button rendered');
    closeNode.props.onClick({ stopPropagation() {} });
    await inst.settle(3);
    assert.equal(onCloseCalls, 1);
    assert.equal(getDuelTicketsCalls > 0, true);
    assert.ok(balanceChanges.includes(9), 'handleClose refreshes balance via onBalanceChange');
    assert.equal(globalThis.document.body.style.overflow, 'hidden', 'scroll lock still held while open prop true');

    inst.render({ open: false, onClose, onBalanceChange: (n) => balanceChanges.push(n) });
    await inst.settle(2);
    assert.equal(globalThis.document.body.style.overflow, 'scroll', 'scroll lock released after close');
    inst.render({ open: true, onClose, onBalanceChange: (n) => balanceChanges.push(n) });
  }

  const closeCallsBeforeBackdrop = onCloseCalls;
  const overlayClick = inst.tree.props.onClick;
  const bgTarget = {};
  overlayClick({ target: bgTarget, currentTarget: bgTarget });
  await inst.settle(2);
  assert.equal(onCloseCalls, closeCallsBeforeBackdrop + 1, 'backdrop routes through handleClose even while creating');

  invoiceDeferred.resolve({ ok: true, invoiceLink: 'https://t.me/invoice/test', payload: 'payload-1' });
  await inst.settle(5);
  assert.equal(openInvoiceCalls.length, 0, 'late create_duel_invoice resolution must not open Stars invoice after close');
  inst.unmount();
  assert.equal(globalThis.document.body.style.overflow, 'scroll');
});

function SAFE_TOP_CHECK(tree) {
  const overlay = tree.props.style;
  const card = tree.props.children.props.style;
  return overlay.paddingTop.includes('--tg-top-inset') &&
    overlay.paddingBottom.includes('--tg-bottom-inset') &&
    String(card.maxHeight).includes('100dvh') && String(card.maxHeight).includes('--tg-top-inset');
}

test('DuelShopModal never reports purchase success from a balance jump when invoice status check fails', async () => {
  setupDom({ overflow: 'scroll' });
  const origSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms, ...rest) => origSetTimeout(fn, Math.min(Number(ms) || 0, 5), ...rest);
  const balanceChanges = [];
  try {
    globalThis.__pbTestMocks = {
      apiCall: async (action) => {
        if (action === 'create_duel_invoice') return { ok: true, invoiceLink: 'https://t.me/invoice/x', payload: 'pl-1' };
        if (action === 'get_duel_invoice_status') return { ok: false, status: 500 };
        return null;
      },
      openInvoice: async () => 'paid',
      haptic: () => {},
      t: tr,
      store: { duelTickets: 3, getDuelTickets: async () => 10 },
    };
    const inst = M.__harness.create(M.DuelShopModal, {
      open: true,
      onClose: () => {},
      onBalanceChange: (n) => balanceChanges.push(n),
    });
    const pay5 = buttonsOf(inst.tree).find((b) => b.props.className?.includes('btn-gold') && !b.props['aria-label']);
    pay5.props.onClick();
    for (let i = 0; i < 80; i++) {
      await new Promise((r) => origSetTimeout(r, 10));
      await inst.settle(2);
      if (textOf(inst.tree).includes(ru['tickets.buyPending'])) break;
    }
    assert.ok(!balanceChanges.includes(10), 'unverified balance jump must not be confirmed as this invoice payment');
    assert.ok(!textOf(inst.tree).includes(ru['tickets.buySuccess']), 'HTTP 500 from invoice status must not show buySuccess');
    assert.ok(textOf(inst.tree).includes(ru['tickets.buyPending']), 'modal settles into honest pending state');
    inst.unmount();
  } finally {
    globalThis.setTimeout = origSetTimeout;
  }
});

test('LeaguePage keeps loaded standings on failed refresh and only shows full-screen error without data', async () => {
  setupDom();
  const leagueData = {
    tier: 0,
    promotionSlots: 7,
    demotionSlots: 0,
    size: 1,
    nextResetAt: new Date(Date.now() + 86400000).toISOString(),
    rows: [{ userId: 'u1', rank: 1, points: 42, name: 'PushKingUser', level: 3, isMe: true }],
    lastResult: null,
  };
  let nextResult = leagueData;
  let shouldThrow = false;
  const toasts = [];
  globalThis.__pbTestMocks = {
    t: tr,
    store: {
      profile: null,
      getLeague: async () => {
        if (shouldThrow) throw new Error('network down');
        return nextResult;
      },
      pushToast: (msg, tone) => toasts.push({ msg, tone }),
    },
    haptic: () => {},
  };

  const okInst = M.__harness.create(M.LeaguePage, { go: () => {} });
  await okInst.settle(4);
  assert.ok(textOf(okInst.tree).includes('PushKingUser'));

  nextResult = null;
  const refreshBtn = buttonsOf(okInst.tree).find((b) => b.props.children === ru['common.refresh']);
  assert.ok(refreshBtn);
  refreshBtn.props.onClick();
  await okInst.settle(4);
  assert.ok(textOf(okInst.tree).includes('PushKingUser'), 'failed refresh preserves existing table data');
  assert.ok(!textOf(okInst.tree).includes(ru['auto.league.errorTitle']), 'no full-screen error over existing data');
  assert.equal(toasts.length, 1);
  assert.equal(toasts[0].msg, ru['common.networkError']);

  shouldThrow = true;
  buttonsOf(okInst.tree).find((b) => b.props.children === ru['common.refresh']).props.onClick();
  await okInst.settle(4);
  assert.ok(textOf(okInst.tree).includes('PushKingUser'), 'thrown getLeague error also preserves table data');
  assert.equal(toasts.length, 2);
  okInst.unmount();

  nextResult = null;
  const failInst = M.__harness.create(M.LeaguePage, { go: () => {} });
  await failInst.settle(4);
  assert.ok(textOf(failInst.tree).includes(ru['auto.league.errorTitle']), 'initial load failure without data shows full-screen error');
  failInst.unmount();
});
