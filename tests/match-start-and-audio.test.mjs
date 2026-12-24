import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { withHttpStatus } from '../src/lib/apiResponse.ts';
import { isJoinStatusAcceptable } from '../src/lib/duelProtocol.ts';
import { isTransientMatchJoinError } from '../src/lib/matchExit.ts';
import { REP_CHIME_NOTES } from '../src/hooks/useAudioFeedback.ts';

test('withHttpStatus preserves server status while carrying httpStatus (matchmaking regression)', () => {
  const serverJson = { ok: true, matchId: 'm', sessionId: 's', status: 'active' };
  const legacyOut = { ...serverJson, status: 200 };
  assert.equal(isJoinStatusAcceptable(legacyOut), false);

  const out = withHttpStatus(serverJson, 200);
  assert.equal(out.status, 'active');
  assert.equal(out.httpStatus, 200);
  assert.equal(out.matchId, 'm');
  assert.equal(out.sessionId, 's');
  assert.equal(isJoinStatusAcceptable(out), true);

  const waitingOut = withHttpStatus({ ok: true, status: 'waiting' }, 200);
  assert.equal(waitingOut.status, 'waiting');
  assert.equal(waitingOut.httpStatus, 200);
  assert.equal(isJoinStatusAcceptable(waitingOut), true);
});

test('withHttpStatus falls back to numeric status for payloads without status and passes through non-objects', () => {
  const badReq = withHttpStatus({ ok: false, error: 'bad reps' }, 400);
  assert.equal(badReq.status, 400);
  assert.equal(badReq.httpStatus, 400);

  const limited = withHttpStatus({ ok: false, error: 'rate_limited' }, 429);
  assert.equal(limited.status, 429);
  assert.equal(limited.httpStatus, 429);

  assert.equal(withHttpStatus(null, 200), null);
  assert.equal(withHttpStatus(undefined, 200), undefined);
  assert.equal(withHttpStatus('ok', 200), 'ok');
  const arr = [1, 2];
  assert.equal(withHttpStatus(arr, 200), arr);
});

test('isTransientMatchJoinError distinguishes retryable transport/server errors from permanent failures', () => {
  for (const r of [
    { ok: false, error: 'network' },
    { ok: false, error: 'timeout' },
    { ok: false, error: 'bad_json' },
    { ok: false, httpStatus: 503 },
    { ok: false, status: 502 },
  ]) {
    assert.equal(isTransientMatchJoinError(r), true, JSON.stringify(r));
  }

  for (const r of [
    { ok: true, status: 'active' },
    { ok: false, error: 'no_duel_tickets' },
    { ok: false, error: 'bad match' },
    { ok: false, error: 'session_already_used' },
    null,
    undefined,
    'network',
  ]) {
    assert.equal(isTransientMatchJoinError(r), false, String(JSON.stringify(r)));
  }
});

test('REP_CHIME_NOTES is a well-formed ascending chime and speech synthesis is removed', () => {
  assert.ok(Array.isArray(REP_CHIME_NOTES) && REP_CHIME_NOTES.length > 0);
  for (const note of REP_CHIME_NOTES) {
    assert.ok(note.freq > 0);
    assert.ok(note.offset >= 0);
    assert.ok(note.dur > 0);
    assert.ok(note.vol > 0);
  }
  for (let i = 1; i < REP_CHIME_NOTES.length; i++) {
    assert.ok(REP_CHIME_NOTES[i].freq >= REP_CHIME_NOTES[i - 1].freq);
    assert.ok(REP_CHIME_NOTES[i].offset >= REP_CHIME_NOTES[i - 1].offset);
  }

  const hookSrc = fs.readFileSync(fileURLToPath(new URL('../src/hooks/useAudioFeedback.ts', import.meta.url)), 'utf8');
  assert.ok(!hookSrc.includes('speechSynthesis'));
  assert.ok(!hookSrc.includes('SpeechSynthesis'));
  assert.ok(!/\bspeak\b/.test(hookSrc));

  const pageSrc = fs.readFileSync(fileURLToPath(new URL('../src/pages/TrainPage.tsx', import.meta.url)), 'utf8');
  assert.ok(!pageSrc.includes('speechSynthesis'));
  assert.ok(!pageSrc.includes('speechStart'));
  assert.ok(!pageSrc.includes('speechFinish'));
  assert.ok(!/\bspeak\s*\(/.test(pageSrc));
});
