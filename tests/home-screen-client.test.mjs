import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  getPlatform,
  canAddToHomeScreen,
  addToHomeScreen,
  checkHomeScreenStatus,
  onHomeScreenAdded,
} from '../src/lib/telegram.ts';

const winDesc = Object.getOwnPropertyDescriptor(globalThis, 'window');
const navDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

function restoreDescriptor(key, desc) {
  if (desc) Object.defineProperty(globalThis, key, desc);
  else delete globalThis[key];
}

after(() => {
  restoreDescriptor('window', winDesc);
  restoreDescriptor('navigator', navDesc);
});

beforeEach(() => {
  restoreDescriptor('window', winDesc);
  restoreDescriptor('navigator', navDesc);
  if (!globalThis.window) globalThis.window = {};
});

function setWindow(windowValue) {
  Object.defineProperty(globalThis, 'window', {
    value: windowValue,
    writable: true,
    configurable: true,
  });
}

function setNavigator(navValue) {
  Object.defineProperty(globalThis, 'navigator', {
    value: navValue,
    writable: true,
    configurable: true,
  });
}

test('getPlatform uses Telegram platform normalized and validated', () => {
  setWindow({ Telegram: { WebApp: { platform: 'iOS' } } });
  assert.equal(getPlatform(), 'ios');

  setWindow({ Telegram: { WebApp: { platform: 'android_x' } } });
  assert.equal(getPlatform(), 'android_x');

  setWindow({ Telegram: { WebApp: { platform: 'tdesktop' } } });
  assert.equal(getPlatform(), 'tdesktop');
});

test('getPlatform falls back to userAgent and maxTouchPoints without Telegram', () => {
  setWindow({});
  setNavigator({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)', maxTouchPoints: 5 });
  assert.equal(getPlatform(), 'ios');

  setNavigator({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', maxTouchPoints: 5 });
  assert.equal(getPlatform(), 'ios');

  setNavigator({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', maxTouchPoints: 0 });
  assert.equal(getPlatform(), 'desktop');

  setNavigator({ userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8)' });
  assert.equal(getPlatform(), 'android');

  setNavigator({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0.0.0' });
  assert.equal(getPlatform(), 'desktop');
});

test('getPlatform never throws when window and navigator are undefined', () => {
  setWindow(undefined);
  setNavigator(undefined);
  assert.doesNotThrow(() => getPlatform());
  assert.equal(getPlatform(), 'desktop');
});

test('canAddToHomeScreen reflects presence of addToHomeScreen function', () => {
  setWindow(undefined);
  assert.equal(canAddToHomeScreen(), false);

  setWindow({});
  assert.equal(canAddToHomeScreen(), false);

  setWindow({ Telegram: { WebApp: {} } });
  assert.equal(canAddToHomeScreen(), false);

  setWindow({ Telegram: { WebApp: { addToHomeScreen: () => {} } } });
  assert.equal(canAddToHomeScreen(), true);
});

test('addToHomeScreen returns false when unsupported or window missing', () => {
  setWindow(undefined);
  assert.equal(addToHomeScreen(), false);

  setWindow({ Telegram: { WebApp: {} } });
  assert.equal(addToHomeScreen(), false);
});

test('addToHomeScreen invokes method exactly once and returns true on success', () => {
  let calls = 0;
  setWindow({ Telegram: { WebApp: { addToHomeScreen: () => { calls += 1; } } } });
  assert.equal(addToHomeScreen(), true);
  assert.equal(calls, 1);
});

test('addToHomeScreen returns false without throwing on synchronous throw', () => {
  setWindow({ Telegram: { WebApp: { addToHomeScreen: () => { throw new Error('boom'); } } } });
  assert.equal(addToHomeScreen(), false);
});

test('checkHomeScreenStatus passes statuses through and normalizes non-strings', () => {
  for (const st of ['added', 'unsupported', 'missed', 'unknown']) {
    let received = null;
    setWindow({ Telegram: { WebApp: { checkHomeScreenStatus: (cb) => cb(st) } } });
    checkHomeScreenStatus((s) => { received = s; });
    assert.equal(received, st);
  }

  for (const st of [undefined, null, 123, '', {}]) {
    let received = null;
    setWindow({ Telegram: { WebApp: { checkHomeScreenStatus: (cb) => cb(st) } } });
    checkHomeScreenStatus((s) => { received = s; });
    assert.equal(received, 'unknown');
  }
});

test('checkHomeScreenStatus never throws when method throws or is absent', () => {
  let calls = 0;
  setWindow({
    Telegram: {
      WebApp: {
        checkHomeScreenStatus: (cb) => { cb('added'); throw new Error('sync fail'); },
      },
    },
  });
  assert.doesNotThrow(() => checkHomeScreenStatus(() => { calls += 1; }));
  assert.equal(calls, 1);

  setWindow({ Telegram: { WebApp: {} } });
  assert.doesNotThrow(() => checkHomeScreenStatus(() => { calls += 1; }));
  assert.equal(calls, 1);

  setWindow(undefined);
  assert.doesNotThrow(() => checkHomeScreenStatus(() => { calls += 1; }));
  assert.equal(calls, 1);
});

test('onHomeScreenAdded subscribes and unsubscribes via onEvent/offEvent', () => {
  const handlers = new Map();
  const events = [];
  const tg = {
    onEvent(event, handler) {
      events.push(['on', event]);
      handlers.set(event, handler);
    },
    offEvent(event, handler) {
      events.push(['off', event]);
      if (handlers.get(event) === handler) handlers.delete(event);
    },
  };
  setWindow({ Telegram: { WebApp: tg } });

  let count = 0;
  const cleanup = onHomeScreenAdded(() => { count += 1; });
  assert.equal(typeof cleanup, 'function');
  assert.deepEqual(events, [['on', 'homeScreenAdded']]);
  assert.equal(typeof handlers.get('homeScreenAdded'), 'function');

  handlers.get('homeScreenAdded')();
  assert.equal(count, 1);

  cleanup();
  assert.deepEqual(events, [['on', 'homeScreenAdded'], ['off', 'homeScreenAdded']]);
  assert.equal(handlers.has('homeScreenAdded'), false);

  assert.doesNotThrow(() => onHomeScreenAdded(() => {})());
});

test('canAddToHomeScreen respects isVersionAtLeast("8.0") when wrapper method exists', () => {
  setWindow({ Telegram: { WebApp: { platform: 'ios', addToHomeScreen() {}, isVersionAtLeast: () => false } } });
  assert.equal(canAddToHomeScreen(), false);
  setWindow({ Telegram: { WebApp: { platform: 'ios', addToHomeScreen() {}, isVersionAtLeast: () => true } } });
  assert.equal(canAddToHomeScreen(), true);
});
