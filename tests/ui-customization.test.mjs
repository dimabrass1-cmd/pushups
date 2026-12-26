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
    slot.set = (next) => { slot.value = typeof next === 'function' ? next(slot.value) : next; };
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

export function useMemo(fn, deps) {
  const inst = currentInstance;
  const i = hookIndex++;
  const prev = inst.hooks[i];
  if (!prev || !depsEqual(prev.deps, deps)) inst.hooks[i] = { deps, value: fn() };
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

const ReactDefault = { useState, useRef, useCallback, useEffect, useMemo };
export default ReactDefault;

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
      async settle(ticks = 5) {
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

const ENTRY = `
export { __harness } from 'react';
export { HomePage } from './src/pages/HomePage.tsx';
export { LeaguePage } from './src/pages/LeaguePage.tsx';
export { ProfilePage } from './src/pages/ProfilePage.tsx';
export { InstallAppCard } from './src/components/InstallAppCard.tsx';
`;

const STORE_STUB = `export const useStore = () => globalThis.__pbUiMocks.store;`;
const I18N_STUB = `
const LANGS = [
  { code: 'ru', label: 'Russian', native: 'Русский' },
  { code: 'en', label: 'English', native: 'English' },
  { code: 'zh', label: 'Chinese', native: '中文' },
  { code: 'pt', label: 'Portuguese', native: 'Português' },
  { code: 'es', label: 'Spanish', native: 'Español' },
  { code: 'ja', label: 'Japanese', native: '日本語' },
  { code: 'ko', label: 'Korean', native: '한국어' },
  { code: 'ar', label: 'Arabic', native: 'العربية' },
];
export const LANGUAGES = LANGS;
const tFn = (k, p, d) => globalThis.__pbUiMocks.t(k, p, d);
const setLangFn = () => {};
export const useI18n = () => ({
  t: tFn,
  lang: 'ru',
  setLang: setLangFn,
  isRtl: false,
});
`;
const TELEGRAM_STUB = `
export const haptic = (...args) => globalThis.__pbUiMocks.haptic?.(...args);
export const openTelegramLink = () => {};
export const openInvoice = async () => {};
export const shareUrl = async () => {};
export const copyText = async () => true;
export const canAddToHomeScreen = () => globalThis.__pbUiMocks.canAddToHomeScreen?.() ?? false;
export const addToHomeScreen = () => globalThis.__pbUiMocks.addToHomeScreen?.() ?? false;
export const checkHomeScreenStatus = (cb) => { globalThis.__pbUiMocks.checkHomeScreenStatus ? globalThis.__pbUiMocks.checkHomeScreenStatus(cb) : cb('missed'); };
export const onHomeScreenAdded = (cb) => {
  globalThis.__pbUiMocks.homeAddedCbs = globalThis.__pbUiMocks.homeAddedCbs || [];
  globalThis.__pbUiMocks.homeAddedCbs.push(cb);
  return () => {
    globalThis.__pbUiMocks.unsubCount = (globalThis.__pbUiMocks.unsubCount || 0) + 1;
  };
};
`;
const MASCOT_STUB = `export const Mascot = () => null;`;
const IMAGE_UPLOAD_STUB = `
export const MAX_AVATAR_SOURCE_BYTES = 20 * 1024 * 1024;
export const fileToSquareAvatarDataUrl = (file, size, q) => globalThis.__pbUiMocks.resizeFile(file, size, q);
`;

const STUB_MAP = new Map([
  ['../lib/store', STORE_STUB],
  ['../lib/i18n', I18N_STUB],
  ['../lib/telegram', TELEGRAM_STUB],
  ['../game/mascot', MASCOT_STUB],
  ['../lib/imageUpload', IMAGE_UPLOAD_STUB],
]);

let M;
let tmpDir;

function setupDom() {
  const storeMap = new Map();
  const localStorageMock = {
    getItem: (k) => (storeMap.has(k) ? storeMap.get(k) : null),
    setItem: (k, v) => { storeMap.set(k, String(v)); },
    removeItem: (k) => { storeMap.delete(k); },
  };
  Object.defineProperty(globalThis, 'localStorage', { value: localStorageMock, configurable: true });
  Object.defineProperty(globalThis, 'navigator', { value: { onLine: true, language: 'ru-RU' }, configurable: true });
  Object.defineProperty(globalThis, 'window', {
    value: { addEventListener() {}, removeEventListener() {}, location: { search: '' } },
    configurable: true,
  });
  Object.defineProperty(globalThis, 'document', {
    value: {
      body: { style: {}, classList: { add() {}, remove() {} } },
      documentElement: { style: {} },
      addEventListener() {},
      removeEventListener() {},
    },
    configurable: true,
  });
}

test.before(async () => {
  setupDom();
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pb-ui-custom-'));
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
        b.onResolve({ filter: /\.css$/ }, () => ({ path: 'css-stub', namespace: 'test-shim' }));
        b.onLoad({ filter: /.*/, namespace: 'test-shim' }, (args) => {
          if (args.path === 'react-shim') return { contents: REACT_SHIM, loader: 'js' };
          if (args.path === 'jsx-shim') return { contents: JSX_SHIM, loader: 'js' };
          return { contents: 'export default {};', loader: 'js' };
        });
        b.onResolve({ filter: /.*/ }, (args) => {
          if (STUB_MAP.has(args.path)) return { path: `stub-${args.path}`, namespace: 'test-ext' };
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
  delete globalThis.__pbUiMocks;
  if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
});

function walk(node, visit) {
  if (node === null || node === undefined || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const c of node) walk(c, visit);
    return;
  }
  visit(node);
  if (node.props && 'children' in node.props) walk(node.props.children, visit);
}

function textOf(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (node.props && 'children' in node.props) return textOf(node.props.children);
  return '';
}

function allNodes(root, pred) {
  const out = [];
  walk(root, (n) => { if (pred(n)) out.push(n); });
  return out;
}

function buttonsWithText(root, text) {
  return allNodes(root, (n) => n.type === 'button' && textOf(n).includes(text));
}

function baseProfile(overrides = {}) {
  return {
    id: 'me-1',
    username: 'dmitry',
    displayName: 'Dmitry',
    avatarUrl: 'https://t.me/i/userpic/320/dmitry.jpg',
    avatarKey: null,
    customAvatarUrl: null,
    nickname: null,
    telegramId: 12345,
    xp: 200,
    level: 2,
    coins: 270,
    totalReps: 50,
    pushBest: 15,
    squatBest: 20,
    situpBest: 10,
    workoutsCount: 3,
    elo: 906,
    eloPush: 910,
    eloSquat: 840,
    eloSitup: 780,
    gamesPlayed: 5,
    wins: 3,
    losses: 2,
    baselines: { push: 8, squat: 10, situp: 10 },
    onboarded: true,
    streakCurrent: 2,
    streakToday: false,
    streakBest: 4,
    streakFreezes: 1,
    equipped: {},
    timezone: 'Europe/Moscow',
    pushEnabled: true,
    pushHour: 19,
    botStarted: true,
    leagueTier: 0,
    weekChestClaimed: null,
    duelTickets: 3,
    ...overrides,
  };
}

test('HomePage daily duel card has exercise selector, per-exercise ELO, no bot names and routes chosen mode', async (t) => {
  setupDom();
  const profile = baseProfile();
  const goCalls = [];
  const store = {
    ready: true,
    offline: false,
    error: null,
    profile,
    quests: [],
    mascotLine: null,
    mascotMood: 'idle',
    mascotSay: () => {},
    track: () => {},
    claimQuest: async () => false,
    buyFreeze: async () => false,
    useRecovery: async () => false,
    calibrate: async () => false,
    claimChest: async () => null,
    refresh: async () => {},
    pushToast: () => {},
    weekActiveDays: 1,
    weekChestReady: false,
    weekChestClaimed: false,
    incomingChallenge: null,
    clearIncomingChallenge: () => {},
    serverDate: '2026-12-26',
    yesterdayReps: 0,
  };
  globalThis.__pbUiMocks = { t: tr, store, haptic: () => {} };

  const inst = M.__harness.create(M.HomePage, { go: (to) => goCalls.push(to) });
  t.after(() => inst.unmount());
  await inst.settle(4);
  const tree = () => inst.tree;
  const txt = textOf(tree());
  assert.ok(txt.includes(ru['auto.duel.opponentCapital']), 'shows Соперник label');
  for (const forbidden of ['Хлоя', 'Дэвид', 'Мойша', 'Chloe', 'David', 'Moisha', 'Случайный соперник-бот']) {
    assert.ok(!txt.includes(forbidden), `opponent box must not mention bot name ${forbidden}`);
  }
  assert.ok(txt.includes('ELO 910'), 'initially shows push ELO');

  const seg = allNodes(tree(), (n) => n.type === 'div' && n.props?.className === 'seg' &&
    n.props.children?.some?.((c) => textOf(c) === ru['common.exPush']))[0];
  assert.ok(seg, 'exercise segmented selector rendered on daily duel card');
  const segBtns = seg.props.children;
  assert.deepEqual(segBtns.map((b) => textOf(b)), [ru['common.exPush'], ru['common.exSquat'], ru['common.exSitup']]);
  assert.deepEqual(segBtns.map((b) => b.props['aria-pressed']), [true, false, false]);

  segBtns[1].props.onClick();
  inst.render();
  assert.ok(textOf(tree()).includes('ELO 840'), 'selecting squats shows squat ELO');

  buttonsWithText(tree(), ru['daily.ctaFight'])[0].props.onClick();
  assert.equal(goCalls.at(-1), '/train?ex=squat&mode=ranked&daily=1');
  buttonsWithText(tree(), ru['daily.inviteFriend'])[0].props.onClick();
  assert.equal(goCalls.at(-1), '/train?ex=squat&mode=duel');

  const segAfter = allNodes(tree(), (n) => n.type === 'div' && n.props?.className === 'seg' &&
    n.props.children?.some?.((c) => textOf(c) === ru['common.exPush']))[0];
  segAfter.props.children[2].props.onClick();
  inst.render();
  assert.ok(textOf(tree()).includes('ELO 780'), 'selecting situps shows situp ELO');
  buttonsWithText(tree(), ru['daily.ctaFight'])[0].props.onClick();
  assert.equal(goCalls.at(-1), '/train?ex=situp&mode=ranked&daily=1');

  inst.unmount();
});

test('LeaguePage drops bring-points CTA, lets user browse other leagues and groups and return to My league', async (t) => {
  setupDom();
  const profile = baseProfile({ leagueTier: 0 });
  const ownData = {
    ok: true,
    cohortId: 'c-own',
    tier: 0,
    myCohortId: 'c-own',
    myTier: 0,
    isMyCohort: true,
    isOwnTier: true,
    size: 2,
    promotionSlots: 7,
    demotionSlots: 0,
    nextResetAt: new Date(Date.now() + 86400000).toISOString(),
    lastResult: { rank: 1, cohort_size: 2, tier_before: 0, tier_after: 1, coins_awarded: 150 },
    cohorts: [
      { cohortId: 'c-own', size: 2, isMine: true },
      { cohortId: 'c-bronze-2', size: 2, isMine: false },
    ],
    rows: [
      { userId: 'me-1', rank: 1, points: 40, name: 'Dmitry', level: 2, isMe: true, avatarKey: null, avatarUrl: null },
      { userId: 'u2', rank: 2, points: 20, name: 'BronzeRival', level: 1, isMe: false, avatarKey: 'spark', avatarUrl: null },
    ],
  };
  const goldDataA = {
    ...ownData,
    cohortId: 'c-gold-a',
    tier: 2,
    myCohortId: 'c-own',
    myTier: 0,
    isMyCohort: false,
    isOwnTier: false,
    lastResult: { rank: 1, cohort_size: 2, tier_before: 0, tier_after: 1, coins_awarded: 150 },
    cohorts: [
      { cohortId: 'c-gold-a', size: 1, isMine: false },
      { cohortId: 'c-gold-b', size: 1, isMine: false },
    ],
    rows: [{
      userId: 'u-gold-1', rank: 1, points: 300, name: 'GoldStar', level: 9, isMe: false,
      avatarKey: null, avatarUrl: 'https://jgvzqstclivxjbwjuftp.supabase.co/storage/v1/object/public/avatars/u-gold-1/p.jpg',
    }],
  };
  const goldDataB = {
    ...goldDataA,
    cohortId: 'c-gold-b',
    rows: [{ userId: 'u-gold-2', rank: 1, points: 210, name: 'GoldSecond', level: 7, isMe: false, avatarKey: null, avatarUrl: null }],
  };
  const getCalls = [];
  const store = {
    profile,
    pushToast: () => {},
    getLeague: async (opts) => {
      getCalls.push(opts);
      if (!opts?.tier) return ownData;
      if (opts.tier === 2 && opts.cohortId === 'c-gold-b') return goldDataB;
      if (opts.tier === 2) return goldDataA;
      return { ...ownData, tier: opts.tier, isMyCohort: false };
    },
  };
  globalThis.__pbUiMocks = { t: tr, store, haptic: () => {} };

  const inst = M.__harness.create(M.LeaguePage, { go: () => {} });
  t.after(() => inst.unmount());
  await inst.settle(8);
  const text0 = textOf(inst.tree);
  assert.ok(text0.includes('BronzeRival'));
  assert.ok(!text0.includes('Принести очки лиге'), 'bring-points button label removed');
  assert.ok(!text0.includes('goalCta'), 'no raw goalCta key rendered');
  assert.ok(text0.includes(ru['league.browseHint']), 'browse hint explains inside-group competition');

  const goldStripBtn = allNodes(inst.tree, (n) => n.type === 'button' && textOf(n).includes(ru['tier.gold']) && n.props['aria-pressed'] !== undefined)[0];
  assert.ok(goldStripBtn, 'gold league tier icon is a clickable button');
  goldStripBtn.props.onClick();
  await inst.settle(10);

  const goldTxt = textOf(inst.tree);
  assert.ok(goldTxt.includes('GoldStar'), 'gold league table rendered');
  assert.ok(goldTxt.includes(ru['league.viewingOther']), 'viewing-other-league banner shown');
  assert.ok(!goldTxt.includes(ru['auto.league.zonePromo']), 'promo zone header hidden when viewing another group');
  assert.ok(!goldTxt.includes('Итоги прошлой недели'), 'own last week result card hidden on other league view');
  assert.deepEqual(getCalls.at(-1).tier, 2);
  const goldImgs = allNodes(inst.tree, (n) => n.type === 'img' && n.props?.src?.includes('/avatars/u-gold-1/'));
  assert.equal(goldImgs.length, 1, 'league row shows player real avatar image');

  const groupPills = buttonsWithText(inst.tree, 'Группа ');
  assert.ok(groupPills.length >= 2, 'group switcher pills shown for multiple groups in league');
  const group2Btn = groupPills.find((b) => textOf(b).startsWith(tr('league.groupTab', { n: 2 })));
  assert.ok(group2Btn);
  group2Btn.props.onClick();
  await inst.settle(10);
  assert.ok(textOf(inst.tree).includes('GoldSecond'), 'switching group pill loads that group standings');
  assert.equal(getCalls.at(-1).cohortId, 'c-gold-b');

  const myLeagueBtns = allNodes(inst.tree, (n) => n.type === 'button' && textOf(n).trim() === ru['league.myLeagueBtn']);
  assert.ok(myLeagueBtns.length >= 1, 'My league button visible while viewing another group');
  myLeagueBtns[0].props.onClick();
  await inst.settle(10);
  assert.equal(getCalls.at(-1), undefined, 'My league returns to default own-league getLeague call');
  assert.ok(textOf(inst.tree).includes('BronzeRival'), 'own standings restored');

  // Failed tier switch keeps header, active strip and table consistent on previously loaded data.
  const warnToasts = [];
  store.pushToast = (msg, tone) => warnToasts.push({ msg, tone });
  const okGet = store.getLeague;
  store.getLeague = async (opts) => (opts?.tier === 3 ? null : okGet(opts));
  inst.render();
  const diamondBtn = allNodes(inst.tree, (n) => n.type === 'button' && textOf(n).includes(ru['tier.diamond']) && n.props['aria-pressed'] !== undefined)[0];
  diamondBtn.props.onClick();
  await inst.settle(10);
  assert.ok(textOf(inst.tree).includes('BronzeRival'), 'old table kept on failed tier switch');
  const diamondAfter = allNodes(inst.tree, (n) => n.type === 'button' && textOf(n).includes(ru['tier.diamond']) && n.props['aria-pressed'] !== undefined)[0];
  assert.equal(diamondAfter.props['aria-pressed'], false, 'failed tier button is not shown as active over old table');
  assert.ok(warnToasts.some((t) => t.msg === ru['common.networkError'] && t.tone === 'warn'));

  inst.unmount();
});

test('ProfilePage edits nickname with validation and manages custom photo, Telegram photo and preset avatars', async (t) => {
  setupDom();
  const customUrl = 'https://jgvzqstclivxjbwjuftp.supabase.co/storage/v1/object/public/avatars/me-1/123-abc.jpg';
  let profile = baseProfile();
  const toasts = [];
  const nickCalls = [];
  const avatarCalls = [];
  const uploadCalls = [];
  let uploadResult = { ok: true };

  const store = {
    ready: true,
    get profile() { return profile; },
    saveSettings: async () => true,
    setAvatar: async (k) => {
      avatarCalls.push(k);
      profile = { ...profile, avatarKey: k, customAvatarUrl: null };
      return true;
    },
    calibrate: async () => true,
    pushToast: (msg, tone) => toasts.push({ msg, tone }),
    refresh: async () => {},
    recentWorkouts: [],
    unlockedAchievements: [],
    weekActiveDays: 0,
    achievementStats: { leagueWins: 0, leagueTop3: 0, challengeWins: 0 },
    setNickname: async (nick) => {
      nickCalls.push(nick);
      profile = { ...profile, displayName: nick, nickname: nick };
      return { ok: true };
    },
    uploadAvatar: async (dataUrl) => {
      uploadCalls.push(dataUrl);
      if (uploadResult.ok) {
        profile = { ...profile, customAvatarUrl: customUrl, avatarKey: null };
      }
      return uploadResult;
    },
  };
  globalThis.__pbUiMocks = {
    t: tr,
    store,
    haptic: () => {},
    resizeFile: async () => 'data:image/jpeg;base64,QUJD',
  };

  const inst = M.__harness.create(M.ProfilePage, { go: () => {}, search: {} });
  t.after(() => inst.unmount());
  await inst.settle(6);

  const nickInput = () => allNodes(inst.tree, (n) => n.type === 'input' && n.props?.id === 'profile-nickname-input')[0];
  const saveBtn = () => allNodes(inst.tree, (n) => n.type === 'button' && n.props?.className === 'btn btn-primary' && n.props?.disabled !== undefined && textOf(n) === ru['common.save'])[0];
  assert.ok(nickInput(), 'nickname input always visible in profile card');
  assert.equal(nickInput().props.value, 'Dmitry');
  assert.equal(saveBtn().props.disabled, true, 'save disabled when nickname unchanged');

  nickInput().props.onChange({ target: { value: '  Новый   Ник  ' } });
  inst.render();
  assert.equal(saveBtn().props.disabled, false);
  saveBtn().props.onClick();
  await inst.settle(8);
  assert.deepEqual(nickCalls, ['Новый Ник']);
  assert.ok(toasts.some((t) => t.msg === ru['profile.nickSaved'] && t.tone === 'good'));
  assert.ok(textOf(inst.tree).includes('Новый Ник'));

  const countAfterValid = nickCalls.length;
  nickInput().props.onChange({ target: { value: '<script>' } });
  inst.render();
  assert.equal(saveBtn().props.disabled, true, 'save disabled for nickname with angle brackets');
  assert.ok(textOf(inst.tree).includes(ru['profile.nickBad']), 'inline nickname validation hint shown');
  assert.equal(nickCalls.length, countAfterValid);

  // Custom photo active: shows custom URL and picker marks custom selected, not Telegram.
  profile = { ...profile, customAvatarUrl: customUrl, avatarKey: null };
  inst.render();
  assert.ok(allNodes(inst.tree, (n) => n.type === 'img' && n.props?.src === customUrl).length >= 1, 'custom photo rendered as main avatar');

  allNodes(inst.tree, (n) => n.type === 'button' && textOf(n) === ru['profile.avatarEdit'])[0].props.onClick();
  inst.render();
  const fileInputs = allNodes(inst.tree, (n) => n.type === 'input' && n.props?.type === 'file');
  assert.equal(fileInputs.length, 1, 'file input for any custom photo present in picker');
  assert.equal(fileInputs[0].props.accept, 'image/*');
  assert.ok(textOf(inst.tree).includes(ru['profile.avatarUploadBtn']));
  assert.ok(allNodes(inst.tree, (n) => n.type === 'button' && n.props?.['aria-current'] === 'true' && textOf(n).includes(ru['profile.avatarCustom'])).length === 1);

  const tgBtns = allNodes(inst.tree, (n) => n.type === 'button' && n.props?.['aria-pressed'] !== undefined && textOf(n).includes(ru['profile.avatarTelegram']));
  assert.equal(tgBtns.length, 1);
  assert.equal(tgBtns[0].props['aria-pressed'], false, 'Telegram row not falsely highlighted when custom photo active');

  // Upload custom image via file input.
  const fi = fileInputs[0];
  fi.props.onChange({ target: { files: [{ type: 'image/jpeg', size: 2048, name: 'me.jpg' }], value: 'C:\\fakepath\\me.jpg' } });
  await inst.settle(10);
  assert.deepEqual(uploadCalls, ['data:image/jpeg;base64,QUJD']);
  assert.ok(toasts.some((t) => t.msg === ru['profile.avatarSaved']));

  // Failed upload shows friendly localized error toast and does not throw.
  uploadResult = { ok: false, error: 'avatar_upload_failed' };
  allNodes(inst.tree, (n) => n.type === 'button' && textOf(n) === ru['profile.avatarEdit'])[0].props.onClick();
  inst.render();
  allNodes(inst.tree, (n) => n.type === 'input' && n.props?.type === 'file')[0]
    .props.onChange({ target: { files: [{ type: 'image/png', size: 2048, name: 'p.png' }], value: '' } });
  await inst.settle(10);
  assert.ok(toasts.some((t) => t.msg === ru['profile.avatarUploadError'] && t.tone === 'warn'));

  // Preset selection calls setAvatar('flame').
  uploadResult = { ok: true };
  const flameBtn = allNodes(inst.tree, (n) => n.type === 'button' && n.props?.['aria-pressed'] !== undefined &&
    allNodes(n, (img) => img.type === 'img' && img.props?.src === './img/avatars/p_flame.svg').length > 0)[0];
  assert.ok(flameBtn, 'preset flame button rendered');
  flameBtn.props.onClick();
  await inst.settle(6);
  assert.deepEqual(avatarCalls, ['flame']);
});

test('InstallAppCard explains all OS paths and triggers native Telegram addToHomeScreen prompt', async (t) => {
  setupDom();
  const toasts = [];
  let addCalls = 0;
  globalThis.__pbUiMocks = {
    t: tr,
    store: { pushToast: (msg, tone) => toasts.push({ msg, tone }) },
    haptic: () => {},
    canAddToHomeScreen: () => true,
    addToHomeScreen: () => { addCalls += 1; return true; },
    checkHomeScreenStatus: (cb) => cb('missed'),
  };

  const inst = M.__harness.create(M.InstallAppCard, {});
  t.after(() => inst.unmount());
  await inst.settle(4);

  const txt = textOf(inst.tree);
  assert.ok(txt.includes(ru['home.installTitle']));
  assert.ok(txt.includes(ru['home.installSub']));
  assert.ok(txt.includes(ru['home.installTelegramStep']));
  assert.ok(txt.includes(ru['home.installIosStep']));
  assert.ok(txt.includes(ru['home.installAndroidStep']));
  assert.ok(txt.includes(ru['home.installDesktopNote']));

  const btn = allNodes(inst.tree, (n) => n.type === 'button' && textOf(n) === ru['home.installBtn'])[0];
  assert.ok(btn, 'native addToHomeScreen button shown when supported');
  btn.props.onClick();
  assert.equal(addCalls, 1);

  const addedHandlers = globalThis.__pbUiMocks.homeAddedCbs || [];
  assert.equal(addedHandlers.length, 1);
  addedHandlers[0]();
  inst.render();
  assert.ok(textOf(inst.tree).includes(ru['home.installAdded']), 'status switches to added after homeScreenAdded event');
  assert.equal(allNodes(inst.tree, (n) => n.type === 'button' && textOf(n) === ru['home.installBtn']).length, 0);
  assert.ok(toasts.some((x) => x.msg === ru['home.installAddedToast'] && x.tone === 'good'));

  inst.unmount();
  assert.equal(globalThis.__pbUiMocks.unsubCount, 1, 'unsubscribed homeScreenAdded listener on unmount');
});

test('InstallAppCard hides native button when Telegram reports home screen unsupported', async (t) => {
  setupDom();
  globalThis.__pbUiMocks = {
    t: tr,
    store: { pushToast: () => {} },
    haptic: () => {},
    canAddToHomeScreen: () => true,
    checkHomeScreenStatus: (cb) => cb('unsupported'),
  };
  const inst = M.__harness.create(M.InstallAppCard, {});
  t.after(() => inst.unmount());
  await inst.settle(4);
  assert.equal(allNodes(inst.tree, (n) => n.type === 'button').length, 0, 'no native button on unsupported status');
  assert.ok(textOf(inst.tree).includes(ru['home.installTelegramStep']), 'manual menu steps still visible');
});
