import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mergeDuelServerResult } from '../src/game/trainUtils.ts';

function makePrev(overrides = {}) {
  return {
    outcome: 'lose',
    title: 'Поражение',
    subtitle: '0 : 5 за 60 секунд · техника 100%',
    myScore: 0,
    oppScore: 5,
    confirmed: false,
    eloPending: true,
    eloFailed: false,
    ticketsLeft: 2,
    ...overrides,
  };
}

test('mergeDuelServerResult keeps outcome, title, scores and subtitle consistent when server changes scores', () => {
  const prev = makePrev({ outcome: 'lose', title: 'Старая поражение', myScore: 0, oppScore: 5 });
  const next = mergeDuelServerResult(prev, {
    myScore: 1,
    oppScore: 5,
    myResult: 'lose',
    delta: -12,
    newElo: 888,
    duelTickets: 4,
  }, { confirmed: true, qualityPct: 93 });

  assert.equal(next.myScore, 1);
  assert.equal(next.oppScore, 5);
  assert.equal(next.outcome, 'lose');
  assert.ok(!next.subtitle.includes('0 : 5'));
  assert.ok(next.subtitle.includes('1 : 5'), `subtitle must use server scores: ${next.subtitle}`);
  assert.ok(next.subtitle.includes('93'));
  assert.equal(next.confirmed, true);
  assert.equal(next.eloPending, false);
  assert.equal(next.eloFailed, false);
  assert.equal(next.delta, -12);
  assert.equal(next.newElo, 888);
  assert.equal(next.ticketsLeft, 4);
  assert.equal(next.forfeit, false);
});

test('mergeDuelServerResult recomputes title when provisional loss flips to win', () => {
  const prev = makePrev();
  const next = mergeDuelServerResult(prev, { myScore: 7, oppScore: 5, myResult: 'win', delta: 25, newElo: 1025 }, { confirmed: true });
  assert.equal(next.outcome, 'win');
  assert.equal(next.myScore, 7);
  assert.equal(next.oppScore, 5);
  assert.ok(next.title.includes('Победа'));
  assert.ok(next.subtitle.includes('7 : 5'));
});

test('mergeDuelServerResult keeps score subtitle unchanged on identical scores and records forfeit', () => {
  const prev = makePrev({ title: 'Поражение', subtitle: '0 : 5 за 60 секунд · техника 88%' });
  const next = mergeDuelServerResult(prev, {
    myScore: 0,
    oppScore: 5,
    myResult: 'lose',
    forfeit: true,
    delta: -24,
    newElo: 881,
    duelTickets: 3,
  }, { confirmed: true, timeoutReason: true });

  assert.equal(next.outcome, 'lose');
  assert.equal(next.title, prev.title);
  assert.equal(next.subtitle, prev.subtitle);
  assert.equal(next.myScore, 0);
  assert.equal(next.oppScore, 5);
  assert.equal(next.confirmed, true);
  assert.equal(next.eloPending, false);
  assert.equal(next.delta, -24);
  assert.equal(next.newElo, 881);
  assert.equal(next.ticketsLeft, 3);
  assert.equal(next.forfeit, true);
});

test('mergeDuelServerResult localSurrender keeps lose outcome and previous title/subtitle', () => {
  const prev = makePrev({ title: 'Ты сдался', subtitle: 'В следующий раз держи темп до конца', myScore: 2, oppScore: 1 });
  const next = mergeDuelServerResult(prev, { myScore: 2, oppScore: 9, myResult: 'win', forfeit: true }, {
    confirmed: true,
    localSurrender: true,
    timeoutReason: false,
  });

  assert.equal(next.outcome, 'lose');
  assert.equal(next.title, prev.title);
  assert.equal(next.subtitle, prev.subtitle);
  assert.equal(next.forfeit, true);
});

test('mergeDuelServerResult late response without forfeit keeps prev.forfeit and unconfirmed merge preserves pending flags', () => {
  const prev = makePrev({ forfeit: true, myScore: 3, oppScore: 4 });
  const unconfirmed = mergeDuelServerResult(prev, { myScore: 4, oppScore: 4, myResult: 'draw', delta: 0 }, { confirmed: false });
  assert.equal(unconfirmed.forfeit, true);
  assert.equal(unconfirmed.confirmed, false);
  assert.equal(unconfirmed.eloPending, true);
  assert.equal(unconfirmed.outcome, 'draw');
  assert.ok(unconfirmed.subtitle.includes('4 : 4'));

  const late = mergeDuelServerResult(unconfirmed, { myScore: 4, oppScore: 4, myResult: 'draw' }, { confirmed: true });
  assert.equal(late.forfeit, true);
  assert.equal(late.subtitle, unconfirmed.subtitle);
});

test('ranked queueHost wires incoming connection before wait loop and never wires it twice', () => {
  const src = fs.readFileSync('src/pages/TrainPage.tsx', 'utf8');
  const onIncomingIdx = src.indexOf('const onIncoming = (c: DataConnection)');
  assert.ok(onIncomingIdx >= 0);
  const earlyWireIdx = src.indexOf('setupConnRef.current', onIncomingIdx);
  const waitUntilIdx = src.indexOf('const waitUntil', onIncomingIdx);
  assert.ok(earlyWireIdx > onIncomingIdx && earlyWireIdx < waitUntilIdx, 'setupConn must attach data/open listeners inside onIncoming before polling wait');
  assert.match(src.slice(onIncomingIdx, waitUntilIdx), /incBox\.wired\s*=\s*true/);
  assert.ok(src.slice(waitUntilIdx).includes('if (!incBox.wired) setupConnRef.current(incBox.current, roomKeyRef.current)'));
});

test('setupConn resets opponent identity and handleData heals hi from hi/n/ready', () => {
  const src = fs.readFileSync('src/pages/TrainPage.tsx', 'utf8');
  const setupIdx = src.indexOf('const setupConn = useCallback(');
  const setupSlice = src.slice(setupIdx, src.indexOf('}, [roomCode, sendPeer, spawnFoundBanner])', setupIdx));
  assert.ok(setupSlice.includes('setOppAvatar(null)'));
  assert.ok(setupSlice.includes("setOppName('')"));
  assert.ok(setupSlice.includes('setOppElo(null)'));
  assert.ok(setupSlice.includes('oppProfileKnownRef.current = false'));
  assert.ok(setupSlice.includes('lastHiSentAtRef.current = 0'));
  assert.ok(setupSlice.includes('sendHiRef.current();'));

  const hiCase = src.slice(src.indexOf("case 'hi':"), src.indexOf("case 'n':"));
  assert.ok(hiCase.includes('oppProfileKnownRef.current = true'));
  assert.ok(hiCase.includes('sendHiRef.current()'));

  const nCase = src.slice(src.indexOf("case 'n':"), src.indexOf("case 'ready':"));
  assert.ok(nCase.includes('sendHiRef.current()'));
  assert.ok(nCase.indexOf('sendHiRef.current()') < nCase.indexOf('roundFinalizedRef.current'));

  const readyCase = src.slice(src.indexOf("case 'ready':"), src.indexOf("case 'start':"));
  assert.ok(readyCase.includes('sendHiRef.current()'));

  assert.ok(src.includes('av: resolveAvatarPhotoUrl(profileRef.current?.avatarUrl, profileRef.current?.customAvatarUrl)'));
  assert.ok(!src.includes("matchesDuelMid(e.mid, boundMid, modeRef.current === 'ranked'"));
});
