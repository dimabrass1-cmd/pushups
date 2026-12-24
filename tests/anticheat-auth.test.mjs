import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  DEFAULT_INIT_DATA_MAX_AGE_SEC,
  isAuthDateFresh,
  resolveInitDataMaxAgeSec,
} from '../supabase/functions/_shared/authPolicy.mjs';

test('resolveInitDataMaxAgeSec defaults to 86400 and normalizes positive finite numbers', () => {
  assert.equal(DEFAULT_INIT_DATA_MAX_AGE_SEC, 86400);
  for (const raw of [undefined, null, '', '   ', 'abc', 0, -10, '0', '-5', NaN, Infinity, 'Infinity', true, false, 0.5, '0.5']) {
    assert.equal(resolveInitDataMaxAgeSec(raw), 86400, `raw=${String(raw)}`);
  }
  assert.equal(resolveInitDataMaxAgeSec(3600), 3600);
  assert.equal(resolveInitDataMaxAgeSec('7200'), 7200);
  assert.equal(resolveInitDataMaxAgeSec(' 1800 '), 1800);
  assert.equal(resolveInitDataMaxAgeSec(12.9), 12);
});

test('isAuthDateFresh enforces 24h age and 600s future skew boundaries', () => {
  const now = 1700000000;
  assert.equal(isAuthDateFresh(now - 86400, now), true);
  assert.equal(isAuthDateFresh(now - 86401, now), false);
  assert.equal(isAuthDateFresh(now - 7 * 86400, now), false);
  assert.equal(isAuthDateFresh(now + 600, now), true);
  assert.equal(isAuthDateFresh(now + 601, now), false);
  assert.equal(isAuthDateFresh(now, now), true);
});

test('isAuthDateFresh rejects non-integer or non-positive authDate and honors custom maxAgeSec', () => {
  const now = 1700000000;
  for (const bad of [0, -1, -100, 1.5, NaN, Infinity, -Infinity, null, undefined, '1700000000', true]) {
    assert.equal(isAuthDateFresh(bad, now), false, `authDate=${String(bad)}`);
  }
  assert.equal(isAuthDateFresh(now - 50, now, 50), true);
  assert.equal(isAuthDateFresh(now - 51, now, 50), false);
  assert.equal(isAuthDateFresh(now - 100, now, 3600), true);
});

test('common.ts verifyInitData uses authPolicy freshness with 24h default and keeps 60s secret cache TTL', () => {
  const src = fs.readFileSync(new URL('../supabase/functions/_shared/common.ts', import.meta.url), 'utf8');
  assert.match(src, /isAuthDateFresh\(authDate, nowSec, resolveInitDataMaxAgeSec\(Deno\.env\.get\('INIT_DATA_MAX_AGE_SEC'\)\)\)/);
  assert.equal(src.includes('7 * 86400'), false);
  assert.equal(src.includes('60 * 1000'), true);
});
