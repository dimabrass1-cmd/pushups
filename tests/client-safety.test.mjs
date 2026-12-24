import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildLeaverSurrenderPayload,
  shouldSendLeaverSurrender,
  shouldRefundOnPollError,
  shouldRetryReportOnError,
  isAllowedRelayControlMessage,
  createTrackEndedHandler,
} from '../src/lib/matchExit.ts';

test('buildLeaverSurrenderPayload builds report_duel body with clamped scores and duration and initData', () => {
  const body = buildLeaverSurrenderPayload({
    matchId: 'm-123',
    myScore: 12.4,
    oppScore: 300,
    durationSec: 42.5,
    initData: 'tg-init-data',
  });
  assert.deepEqual(body, {
    action: 'report_duel',
    matchId: 'm-123',
    myScore: 12,
    oppScore: 250,
    durationSec: 42.5,
    surrender: true,
    submit: true,
    settleTimeout: false,
    initData: 'tg-init-data',
  });
  assert.ok(Number.isInteger(body.myScore) && body.myScore >= 0 && body.myScore <= 250);
  assert.ok(Number.isInteger(body.oppScore) && body.oppScore >= 0 && body.oppScore <= 250);

  const clamped = buildLeaverSurrenderPayload({
    matchId: 'm-123', myScore: -8, oppScore: NaN, durationSec: 99999, initData: 'init',
  });
  assert.equal(clamped.myScore, 0);
  assert.equal(clamped.oppScore, 0);
  assert.equal(clamped.durationSec, 3600);

  const negDur = buildLeaverSurrenderPayload({
    matchId: 'm-123', myScore: 1, oppScore: 2, durationSec: -10, initData: 'init',
  });
  assert.equal(negDur.durationSec, 0);
});

test('buildLeaverSurrenderPayload returns null without matchId or initData', () => {
  const base = { matchId: 'm1', myScore: 1, oppScore: 2, durationSec: 10, initData: 'init' };
  assert.equal(buildLeaverSurrenderPayload({ ...base, matchId: null }), null);
  assert.equal(buildLeaverSurrenderPayload({ ...base, matchId: '' }), null);
  assert.equal(buildLeaverSurrenderPayload({ ...base, initData: '' }), null);
});

test('shouldSendLeaverSurrender only fires for unfinalized countdown/active ranked rounds with matchId', () => {
  const base = { mode: 'ranked', roundPhase: 'active', alreadyFinalized: false, duelMatchId: 'm1', matchBoundOrStarted: true };
  assert.equal(shouldSendLeaverSurrender(base), true);
  assert.equal(shouldSendLeaverSurrender({ ...base, roundPhase: 'countdown' }), true);
  for (const roundPhase of ['idle', 'finished']) {
    assert.equal(shouldSendLeaverSurrender({ ...base, roundPhase }), false);
  }
  assert.equal(shouldSendLeaverSurrender({ ...base, alreadyFinalized: true }), false);
  assert.equal(shouldSendLeaverSurrender({ ...base, duelMatchId: null }), false);
  for (const mode of ['free', 'daily', 'duel', 'challenge']) {
    assert.equal(shouldSendLeaverSurrender({ ...base, mode }), false);
  }
});

test('poll error helpers never refund started rounds and always retry report errors', () => {
  assert.equal(shouldRefundOnPollError(true), false);
  assert.equal(shouldRefundOnPollError(false), true);
  for (const err of ['server_error', 'bad_json', 'match_already_started', 'network', 'timeout', 'bad result', undefined]) {
    assert.equal(shouldRetryReportOnError(err), true);
  }
});

test('isAllowedRelayControlMessage enforces mid binding for relay control types only', () => {
  assert.equal(isAllowedRelayControlMessage('surrender', 'm1', 'm1'), true);
  assert.equal(isAllowedRelayControlMessage('final', 'm1', 'm1'), true);
  assert.equal(isAllowedRelayControlMessage('start', 'm1', 'm1'), true);

  assert.equal(isAllowedRelayControlMessage('surrender', 'm2', 'm1'), false);
  assert.equal(isAllowedRelayControlMessage('final', 'm2', 'm1'), false);
  assert.equal(isAllowedRelayControlMessage('start', 'm2', 'm1'), true, 'next-round start with a fresh mid must be admitted');

  assert.equal(isAllowedRelayControlMessage('surrender', undefined, 'm1'), false);
  assert.equal(isAllowedRelayControlMessage('final', null, 'm1'), false);
  assert.equal(isAllowedRelayControlMessage('start', undefined, 'm1'), false);

  assert.equal(isAllowedRelayControlMessage('surrender', 'm1', null), false);
  assert.equal(isAllowedRelayControlMessage('final', 'm1', null), false);

  assert.equal(isAllowedRelayControlMessage('start', 'm1', null), true);
  assert.equal(isAllowedRelayControlMessage('start', undefined, null), false);

  for (const t of ['hi', 'emo', 'ready', 'bound', 'join_failed']) {
    assert.equal(isAllowedRelayControlMessage(t, undefined, 'm1'), true);
    assert.equal(isAllowedRelayControlMessage(t, 'other', 'm1'), true);
  }
  assert.equal(isAllowedRelayControlMessage('n', 'm1', 'm1'), true);
  assert.equal(isAllowedRelayControlMessage('n', undefined, 'm1'), false);
  assert.equal(isAllowedRelayControlMessage('n', 'other', 'm1'), false);
  assert.equal(isAllowedRelayControlMessage('n', undefined, null), true);
});

test('createTrackEndedHandler fires onStop and onError once only while active', () => {
  let active = true;
  let stops = 0;
  let errors = 0;
  const handler = createTrackEndedHandler({
    isActive: () => active,
    onStop: () => { stops += 1; },
    onError: () => { errors += 1; },
  });
  handler();
  handler();
  assert.equal(stops, 1);
  assert.equal(errors, 1);

  for (const inactiveReason of ['user stopped', 'superseded stream', 'unmounted']) {
    let inactiveStops = 0;
    let inactiveErrors = 0;
    const inactiveHandler = createTrackEndedHandler({
      isActive: () => false,
      onStop: () => { inactiveStops += 1; },
      onError: () => { inactiveErrors += 1; },
    });
    inactiveHandler();
    assert.equal(inactiveStops, 0, inactiveReason);
    assert.equal(inactiveErrors, 0, inactiveReason);
  }

  active = false;
  const neverFired = createTrackEndedHandler({
    isActive: () => active,
    onStop: () => { stops += 100; },
    onError: () => { errors += 100; },
  });
  neverFired();
  assert.equal(stops, 1);
  assert.equal(errors, 1);
});
