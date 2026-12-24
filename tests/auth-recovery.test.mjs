import test from 'node:test';
import assert from 'node:assert/strict';
import { INIT_DATA_RELOAD_MIN_INTERVAL_MS, shouldAttemptInitDataReload } from '../src/lib/authRecovery.ts';

test('shouldAttemptInitDataReload triggers once per minute for bad_init_data with initData', () => {
  const now = 1_000_000;
  assert.equal(shouldAttemptInitDataReload('bad_init_data', true, null, now), true);
  assert.equal(shouldAttemptInitDataReload('bad_init_data', true, now - 10_000, now), false);
  assert.equal(shouldAttemptInitDataReload('bad_init_data', true, now - INIT_DATA_RELOAD_MIN_INTERVAL_MS, now), true);
  assert.equal(shouldAttemptInitDataReload('bad_init_data', false, null, now), false);
  assert.equal(shouldAttemptInitDataReload('network', true, null, now), false);
  assert.equal(shouldAttemptInitDataReload('bad_init_data', true, now - 5000, NaN), false);
});
