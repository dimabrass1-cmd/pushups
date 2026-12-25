// Pure, deterministic pose-based rep counter state machine.
// Joint angles come from worldLandmarks (meters, gravity-aligned y-down).
// Horizontal ground distance always uses hypot(dx, dz) so front/axial views are not mistaken for standing.

export const DEFAULT_CFG = {
  push: {
    upAngle: 146,          // arm extension to arm at setup
    topRefMin: 150,        // clamp adaptive extended-elbow reference
    downDropFromTop: 40,   // bottom threshold = topRef - 40 ...
    downMinAngle: 100,
    downMaxAngle: 113,     // ... capped at 113 deg (catches real ROM without crediting 114+ partials)
    exitFromTop: 18,       // return near working lockout finishes a down phase
    minDownPhaseMs: 170,   // top-band-exit to lockout-return time must be real, not a 1-frame spike
    minBottomBelowMs: 40,  // accumulated time near bottom band required within that descent
    minRepIntervalMs: 320, // supports fast clean cadence up to ~3 reps/s without merging reps
    readyMinMs: 130,       // clean top hold time required to arm (FPS-independent)
    legFormTaintMs: 100,   // brief (<100ms) leg landmark flicker forgiven; sustained bend taints rep
    pauseResetMs: 10000,
    maxBodyTiltDeg: 46,    // shoulder-hip line elevation vs floor; standing ~75-90 deg rejected
    uprightDisarmMs: 380,
    dropoutResetMs: 900,
    minHipInteriorDeg: 142,
    minKneeInteriorDeg: 148,
    minOtherKneeInteriorDeg: 140,
    minOtherHipInteriorDeg: 136,
    minKnee2dDeg: 130,
    minHip2dDeg: 130,
    minThighTorsoRatio: 0.42,
    minHipAnkleTorsoRatio: 1.02,
    maxShSepTorso: 0.86,
    minKneeVis: 0.36,
    minAnkleVis: 0.30,
    legDisarmMs: 380,
  },
  squat: {
    upKnee: 148,
    enterDropDeg: 34,      // enter 'down' when knee drops this far below standing reference
    exitRiseDeg: 18,       // leave 'down' when knee returns within this margin of standing reference
    maxKneeBottomDeg: 105, // rep credited only when bottom knee interior angle reaches <= 105 deg (~90 deg parallel squat + allowance)
    maxHipBottomDeg: 110,  // hip-only fallback (knee angle unavailable): hip interior angle must reach <= 110 deg with real hip drop
    minDropRatio: 0.15,    // hip vertical drop relative to torso length in frame
    minDownPhaseMs: 240,
    minRepIntervalMs: 540,
    pauseResetMs: 10000,
    dropoutResetMs: 900,
  },
  situp: {
    readyMaxTorsoFloor: 22, // lying posture baseline must be below this to arm (sitting is 45-85)
    upEnterLift: 13,        // trunk elevation gain above local lying floor to enter 'lifted'
    exitRatio: 0.42,        // return below this fraction of peak lift to close the crunch
    minExitLift: 5,         // floor for exit hysteresis (deg above local lying baseline)
    minPeakLift: 14,        // minimum peak lift above local baseline to credit rep (weak ~10-deg twitches rejected)
    minLiftAboveMs: 160,    // accumulated time above exit band during the curl
    maxCrunchElev: 68,      // absolute torso elevation above this = sitting upright (not a crunch rep)
    minRepIntervalMs: 540,
    pauseResetMs: 10000,
    dropoutResetMs: 900,
  },
};

export function angle3(a, b, c) {
  if (!a || !b || !c) return NaN;
  const ux = a.x - b.x, uy = a.y - b.y, uz = (a.z || 0) - (b.z || 0);
  const vx = c.x - b.x, vy = c.y - b.y, vz = (c.z || 0) - (b.z || 0);
  const lu = Math.hypot(ux, uy, uz), lv = Math.hypot(vx, vy, vz);
  if (lu < 1e-6 || lv < 1e-6) return NaN;
  const d = Math.max(-1, Math.min(1, (ux * vx + uy * vy + uz * vz) / (lu * lv)));
  return (Math.acos(d) * 180) / Math.PI;
}

function vis(p, min = 0.5) {
  return !!p && Number.isFinite(p.x) && Number.isFinite(p.y) && (p.visibility ?? 1) >= min;
}

function finiteW(p) {
  return !!p && Number.isFinite(p.x) && Number.isFinite(p.y) && (p.z === undefined || Number.isFinite(p.z));
}

function dist3(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y, (a.z || 0) - (b.z || 0));
}

function meanFinite(arr) {
  const f = arr.filter(Number.isFinite);
  return f.length ? f.reduce((s, v) => s + v, 0) / f.length : NaN;
}

function median(arr) {
  if (!arr.length) return NaN;
  const s = [...arr].sort((a, b) => a - b);
  return s[s.length >> 1];
}

export class RepEngine {
  constructor(exercise = 'push', overrides = {}) {
    this.overrides = overrides || {};
    this.exercise = exercise;
    this.cfg = { ...DEFAULT_CFG[exercise], ...this.overrides };
    this.viewMode = exercise === 'push' ? 'side' : 'auto'; // pushups require side/semi-side view with legs visible
    this.resolvedView = 'side';
    this.reset(false);
  }

  setViewMode(mode) {
    const m = this.exercise === 'push' ? 'side' : (mode === 'side' || mode === 'front' ? mode : 'auto');
    this.viewMode = m;
    this._viewSwitchFrames = 0;
    if (m !== 'auto') {
      this.resolvedView = m;
      if (this.exercise === 'push') {
        this.ready = false;
        this.readyFrames = 0;
        this.readyMs = 0;
        this.phase = 'up';
        this.buf = [];
        this.smoothA = null;
      }
    }
  }

  setExercise(ex) {
    if (ex !== this.exercise) {
      this.exercise = ex;
      this.cfg = { ...DEFAULT_CFG[ex], ...(this.overrides || {}) };
      if (ex === 'push') {
        this.viewMode = 'side';
        this.resolvedView = 'side';
      }
      this.reset(false);
    }
  }

  reset(emit = true) {
    this.reps = 0;
    this.curSet = 0;
    this.bestSet = 0;
    this.lastRepTs = 0;
    this.lastFrameTs = 0;
    this.side = 1;
    this.readyFrames = 0;
    this.ready = false;
    this.phase = 'up';
    this.buf = [];
    this.smoothA = null;
    this.smoothMap = {};
    this.formOkAtBottom = true;
    this.lastCue = '';
    this.hintKey = 'start_cam';
    this.depthPct = 0;
    this.formIssue = null;
    this.rejectedCycles = 0;
    this.minSeenAngle = 180;
    this.maxDropSeen = 0;
    this.maxLiftSeen = 0;
    this.liftAboveMs = 0;
    this.cycleSawSitting = false;
    this.cycleBase = null;
    this.elevHist = [];
    this.minHipAngleSeen = 180;
    this.downStartTs = 0;
    this.liftStartTs = 0;
    this.standHipY = null;
    this.standTorsoLen = null;
    this.standKnee = null;
    this.standHipAngle = null;
    this.topRef = DEFAULT_CFG.push.topRefMin + 10;
    this.baseFloor = null;
    this.lieHipFlex = null;
    this.uprightMs = 0;
    this.dropSinceMs = 0;
    this.dropSinceTs = 0;
    this.legSide = 1;
    this.legIssueMs = 0;
    this.kneeAngle = null;
    this.readyMs = 0;
    this.needTop = false;
    this.cycleStartTs = 0;
    this.upExitTarget = 0;
    this.downEnterTarget = 0;
    this.bottomBelowMs = 0;
    this.bottomFaultHint = null;
    this.hintHoldUntilTs = 0;
    this._viewSwitchFrames = 0;
    this._repEvents = 0;
    return emit ? this.summary() : undefined;
  }

  _smooth(key, raw, alpha = 0.55) {
    if (!Number.isFinite(raw)) return NaN;
    const st = this.smoothMap[key] || { buf: [], val: null };
    st.buf.push(raw);
    if (st.buf.length > 3) st.buf.shift();
    const med = median(st.buf);
    const a = st.val === null ? 1 : (Math.abs(med - st.val) > 16 ? 0.8 : alpha);
    st.val = st.val === null ? med : st.val * (1 - a) + med * a;
    this.smoothMap[key] = st;
    this.smoothA = st.val;
    return st.val;
  }

  _noteMissing(nowMs, cfg) {
    if (!this.dropSinceTs) this.dropSinceTs = nowMs;
    if (this.ready && nowMs - this.dropSinceTs > (cfg.dropoutResetMs || 900)) {
      this.ready = false;
      this.readyFrames = 0;
      this.readyMs = 0;
      this.dropSinceTs = 0;
      return true;
    }
    return false;
  }

  _smoothPushElbow(raw, nowMs, dtMs) {
    if (!Number.isFinite(raw)) return NaN;
    const st = this.smoothMap.pushElbow || { times: [], vals: [], val: null };
    st.times.push(nowMs);
    st.vals.push(raw);
    while (st.times.length > 1 && (nowMs - st.times[0] > 45 || st.times.length > 3)) {
      st.times.shift();
      st.vals.shift();
    }
    const sorted = [...st.vals].sort((x, y) => x - y);
    const n = sorted.length;
    const med = n % 2 ? sorted[n >> 1] : (sorted[(n >> 1) - 1] + sorted[n >> 1]) / 2;
    const alpha = st.val === null ? 1 : (Math.abs(med - st.val) > 16 ? 0.85 : 1 - Math.exp(-Math.max(1, dtMs) / 32));
    st.val = st.val === null ? med : st.val * (1 - alpha) + med * alpha;
    this.smoothMap.pushElbow = st;
    this.smoothA = st.val;
    return st.val;
  }

  _touchPresent() {
    this.dropSinceTs = 0;
  }

  _emit(repExtra, nowMs, out, cfg) {
    if (this.lastRepTs && nowMs - this.lastRepTs < cfg.minRepIntervalMs) return false;
    if (this.lastRepTs && nowMs - this.lastRepTs > cfg.pauseResetMs) this.curSet = 0;
    this.curSet = this.curSet === 0 ? 1 : this.curSet + 1;
    this.reps += 1;
    this.bestSet = Math.max(this.bestSet, this.curSet);
    this.lastRepTs = nowMs;
    this._repEvents += 1;
    const ev = { type: 'rep', reps: this.reps, bestSet: this.bestSet, ts: nowMs, ...repExtra };
    out.repEvent = ev;
    return true;
  }

  _pushSignal(lm, w) {
    const arm = (s, e, wr) => (vis(lm[s], 0.45) && vis(lm[e], 0.45) && vis(lm[wr], 0.45))
      ? angle3(w[s], w[e], w[wr]) : NaN;
    const eL = arm(11, 13, 15);
    const eR = arm(12, 14, 16);
    const aL = Number.isFinite(eL) ? (lm[11].visibility + lm[13].visibility + lm[15].visibility) : 0;
    const aR = Number.isFinite(eR) ? (lm[12].visibility + lm[14].visibility + lm[16].visibility) : 0;
    if (aL || aR) this.side = aL >= aR ? 1 : 0;
    return meanFinite([eL, eR]);
  }

  _pushBodyTilt(lm, w) {
    const lOk = vis(lm[11], 0.35) && vis(lm[23], 0.35) && finiteW(w[11]) && finiteW(w[23]);
    const rOk = vis(lm[12], 0.35) && vis(lm[24], 0.35) && finiteW(w[12]) && finiteW(w[24]);
    let s = null, h = null;
    if (lOk && rOk) {
      s = { x: (w[11].x + w[12].x) / 2, y: (w[11].y + w[12].y) / 2, z: ((w[11].z || 0) + (w[12].z || 0)) / 2 };
      h = { x: (w[23].x + w[24].x) / 2, y: (w[23].y + w[24].y) / 2, z: ((w[23].z || 0) + (w[24].z || 0)) / 2 };
    } else if (lOk) { s = w[11]; h = w[23]; }
    else if (rOk) { s = w[12]; h = w[24]; }
    if (!s || !h) return NaN;
    const horiz = Math.hypot(s.x - h.x, (s.z || 0) - (h.z || 0));
    return Math.atan2(Math.abs(s.y - h.y), horiz + 1e-5) * 180 / Math.PI;
  }

  _detectPushView(lm, w, dtMs) {
    if (this.viewMode !== 'auto') return this.viewMode;
    const midS = {
      x: (lm[11].x + lm[12].x) / 2, y: (lm[11].y + lm[12].y) / 2,
    };
    const midH = {
      x: (lm[23].x + lm[24].x) / 2, y: (lm[23].y + lm[24].y) / 2,
    };
    const shSep = Math.hypot(lm[11].x - lm[12].x, lm[11].y - lm[12].y);
    const torsoImg = Math.hypot(midS.x - midH.x, midS.y - midH.y) || 1e-4;
    const shSepTorso = shSep / torsoImg;
    const dx = Math.abs(w[24].x - w[12].x);
    const dz = Math.abs((w[24].z || 0) - (w[12].z || 0));
    const frontCandidate = shSepTorso > 0.88 || (dz > dx * 2.1 && shSepTorso > 0.45);
    const want = frontCandidate ? 'front' : 'side';
    if (want !== this.resolvedView && this.phase !== 'down') {
      this._viewSwitchFrames += dtMs;
      if (this._viewSwitchFrames > 320) {
        this.resolvedView = want;
        this._viewSwitchFrames = 0;
      }
    } else {
      this._viewSwitchFrames = 0;
    }
    return this.resolvedView;
  }

  pushFrame(lm, w, nowMs, aspect = 4 / 3) {
    const gapMs = this.lastFrameTs ? nowMs - this.lastFrameTs : 0;
    const dtMs = this.lastFrameTs ? Math.min(200, Math.max(1, gapMs)) : 33;
    if (this.exercise === 'push' && gapMs > 600) {
      this.phase = 'up';
      this.downStartTs = 0;
      this.cycleStartTs = 0;
      this.bottomBelowMs = 0;
      this.formOkAtBottom = false;
      this.needTop = true;
      this.smoothMap = {};
      this.smoothA = null;
    }
    this.lastFrameTs = nowMs;
    const out = {
      reps: this.reps, bestSet: this.bestSet, curSet: this.curSet, phase: this.phase, ready: this.ready,
      depthPct: this.depthPct, cue: this.lastCue, hintKey: this.hintKey, formIssue: null, formOk: true,
      angle: this.smoothA, side: this.side, repEvent: null, qualityPct: this.qualityPct(),
    };
    const syncOut = () => {
      out.reps = this.reps; out.bestSet = this.bestSet; out.curSet = this.curSet;
      out.phase = this.phase; out.ready = this.ready; out.depthPct = this.depthPct;
      out.hintKey = this.hintKey; out.qualityPct = this.qualityPct();
      return out;
    };
    if (!lm || !w || lm.length < 29 || w.length < 29) {
      const dropped = this._noteMissing(nowMs, this.cfg);
      if (dropped) {
        this.phase = 'up';
        this.depthPct = 0;
        this.formOkAtBottom = false;
        this.bottomBelowMs = 0;
        this.cycleStartTs = 0;
        this.needTop = true;
      }
      this.hintKey = 'body_not_found';
      out.formOk = false; out.formIssue = 'frame';
      return syncOut();
    }

    const ex = this.exercise;
    if (ex === 'push') return this._push(lm, w, nowMs, dtMs, aspect, out, syncOut);
    if (ex === 'squat') return this._squat(lm, w, nowMs, dtMs, aspect, out, syncOut);
    return this._situp(lm, w, nowMs, dtMs, out, syncOut);
  }

  _push(lm, w, nowMs, dtMs, aspect, out, syncOut) {
    const cfg = this.cfg;
    const rawElbow = this._pushSignal(lm, w);
    if (!Number.isFinite(rawElbow)) {
      const dropped = this._noteMissing(nowMs, cfg);
      if (dropped) {
        this.phase = 'up';
        this.formOkAtBottom = false;
        this.bottomBelowMs = 0;
        this.cycleStartTs = 0;
        this.needTop = true;
      }
      out.formIssue = dropped ? 'frame' : null;
      out.formOk = false;
      this.hintKey = 'push_show_upper';
      return syncOut();
    }
    this._touchPresent();
    const view = this._detectPushView(lm, w, dtMs);
    const a = this._smoothPushElbow(rawElbow, nowMs, dtMs);
    out.angle = a; out.side = this.side;

    // Body elevation relative to floor (works for side and front/axial orientation alike)
    const bodyTilt = this._pushBodyTilt(lm, w);
    if (Number.isFinite(bodyTilt) && bodyTilt > cfg.maxBodyTiltDeg) {
      this.uprightMs += dtMs;
      if (this.uprightMs > cfg.uprightDisarmMs) {
        this.ready = false; this.readyFrames = 0; this.readyMs = 0;
      }
      this.phase = 'up';
      this.formOkAtBottom = false;
      this.bottomBelowMs = 0;
      this.cycleStartTs = 0;
      this.needTop = true;
      this.legIssueMs += dtMs;
      out.formIssue = 'body_vertical'; out.formOk = false;
      this.hintKey = 'lie_plank';
      this.depthPct = 0;
      out.depthPct = 0;
      return syncOut();
    }
    this.uprightMs = 0;

    // Full-body side view check: legs must be in frame, knees straight and hips extended (no kneeling cheats).
    const legScore = (h, k, a) =>
      (vis(lm[h], 0.3) ? 0.5 : 0) + (vis(lm[k], cfg.minKneeVis) ? 1 : 0) + (vis(lm[a], cfg.minAnkleVis) ? 1 : 0) + (Number(lm[k]?.visibility) || 0) * 0.2;
    const legScoreL = legScore(23, 25, 27);
    const legScoreR = legScore(24, 26, 28);
    if (this.legSide === 1 && legScoreR > legScoreL + 0.25) this.legSide = 0;
    else if (this.legSide === 0 && legScoreL > legScoreR + 0.25) this.legSide = 1;
    const legSide = this.legSide;
    const idxH = legSide === 1 ? 23 : 24;
    const idxK = legSide === 1 ? 25 : 26;
    const idxA = legSide === 1 ? 27 : 28;
    const idxSh = legSide === 1 ? 11 : 12;
    const shIdx = vis(lm[idxSh], 0.35) ? idxSh : (legSide === 1 ? 12 : 11);

    const legEval = (sIdx, hIdx, kIdx, aIdx, smoothKey, minKneeDeg, minHipDeg) => {
      const legOk = vis(lm[hIdx], 0.35) && vis(lm[kIdx], cfg.minKneeVis) && vis(lm[aIdx], cfg.minAnkleVis)
        && finiteW(w[hIdx]) && finiteW(w[kIdx]) && finiteW(w[aIdx]);
      if (!legOk) return { legOk: false, kneeOk: false, hipIssue: null, kneeVal: NaN };
      const rawK = angle3(w[hIdx], w[kIdx], w[aIdx]);
      const kneeVal = this._smooth(smoothKey, rawK, 0.5);
      let kneeOk = Number.isFinite(kneeVal) && kneeVal >= minKneeDeg;
      const knee2d = angle3(lm[hIdx], lm[kIdx], lm[aIdx]);
      if (!Number.isFinite(knee2d) || knee2d < cfg.minKnee2dDeg) kneeOk = false;
      if (vis(lm[sIdx], 0.35) && finiteW(w[sIdx])) {
        const torsoLen = dist3(w[sIdx], w[hIdx]);
        if (Number.isFinite(torsoLen) && torsoLen > 1e-4) {
          if (dist3(w[hIdx], w[kIdx]) < torsoLen * cfg.minThighTorsoRatio
            || dist3(w[hIdx], w[aIdx]) < torsoLen * cfg.minHipAnkleTorsoRatio) kneeOk = false;
        }
      }
      let legHipIssue = null;
      if (vis(lm[sIdx], 0.35)) {
        const interior = finiteW(w[sIdx]) ? angle3(w[sIdx], w[hIdx], w[aIdx]) : NaN;
        if (!Number.isFinite(interior) || interior < minHipDeg) {
          const sWy = finiteW(w[sIdx]) ? w[sIdx].y : w[hIdx].y;
          legHipIssue = w[hIdx].y > (sWy + w[aIdx].y) / 2 + 0.025 ? 'hip_sag' : 'hip_pike';
        } else {
          const hip2d = angle3(lm[sIdx], lm[hIdx], lm[aIdx]);
          if (!Number.isFinite(hip2d) || hip2d < cfg.minHip2dDeg) {
            legHipIssue = lm[hIdx].y > (lm[sIdx].y + lm[aIdx].y) / 2 ? 'hip_sag' : 'hip_pike';
          }
        }
      }
      return { legOk, kneeOk, hipIssue: legHipIssue, kneeVal };
    };

    const primary = legEval(shIdx, idxH, idxK, idxA, 'pushKnee', cfg.minKneeInteriorDeg, cfg.minHipInteriorDeg);
    const altSide = legSide === 1 ? 0 : 1;
    const altH = altSide === 1 ? 23 : 24;
    const altK = altSide === 1 ? 25 : 26;
    const altA = altSide === 1 ? 27 : 28;
    const altS = vis(lm[altSide === 1 ? 11 : 12], 0.35) ? (altSide === 1 ? 11 : 12) : (altSide === 1 ? 12 : 11);
    const alt = legEval(altS, altH, altK, altA, 'pushKneeAlt', cfg.minOtherKneeInteriorDeg, cfg.minOtherHipInteriorDeg);

    const legVisOk = primary.legOk;
    this.kneeAngle = Number.isFinite(primary.kneeVal) ? primary.kneeVal : null;
    const kneeStraight = legVisOk && primary.kneeOk;
    const altKneeBad = alt.legOk && !alt.kneeOk;
    const hipIssue = primary.hipIssue || (alt.legOk ? alt.hipIssue : null);
    const bodyTiltBad = !Number.isFinite(bodyTilt);

    const shSep = Math.hypot(lm[11].x - lm[12].x, lm[11].y - lm[12].y);
    const midSx = (lm[11].x + lm[12].x) / 2, midSy = (lm[11].y + lm[12].y) / 2;
    const midHx = (lm[23].x + lm[24].x) / 2, midHy = (lm[23].y + lm[24].y) / 2;
    const shSepTorso = shSep / (Math.hypot(midSx - midHx, midSy - midHy) || 1e-4);
    const sideViewOk = view === 'side' && Number.isFinite(shSepTorso) && shSepTorso <= cfg.maxShSepTorso;

    const blockIssue = !sideViewOk ? 'not_side'
      : !legVisOk ? 'legs_hidden'
        : (!kneeStraight || altKneeBad) ? 'knees_bent'
          : (hipIssue || (bodyTiltBad ? 'body_tilt' : null));
    const blockHint = blockIssue === 'not_side' ? 'turn_side_push'
      : blockIssue === 'legs_hidden' ? 'push_show_legs'
        : blockIssue === 'knees_bent' ? 'knees_bent'
          : blockIssue === 'body_tilt' ? 'lie_plank'
            : blockIssue;

    if (blockIssue) {
      this.legIssueMs += dtMs;
      if (this.legIssueMs >= cfg.legFormTaintMs) this.formOkAtBottom = false;
      if (this.legIssueMs >= cfg.legDisarmMs) {
        this.ready = false;
        this.readyFrames = 0;
        this.readyMs = 0;
      }
    } else {
      this.legIssueMs = 0;
    }

    const holdActive = nowMs < this.hintHoldUntilTs;
    const downEnter = Math.max(cfg.downMinAngle, Math.min(cfg.downMaxAngle, this.topRef - cfg.downDropFromTop));
    const upExit = Math.max(downEnter + 30, Math.min(downEnter + 34, this.topRef - cfg.exitFromTop));
    const span = Math.max(1, this.topRef - downEnter);

    if (!this.ready) {
      this.phase = 'up';
      this.cycleStartTs = 0;
      this.depthPct = 0; out.depthPct = 0;
      if (blockIssue) {
        this.readyFrames = 0;
        this.readyMs = 0;
        this.formOkAtBottom = false;
        this.hintKey = blockHint;
        out.formIssue = blockIssue; out.formOk = false;
        return syncOut();
      }
      if (a >= cfg.upAngle) {
        this.topRef = Math.max(cfg.topRefMin, this.topRef * 0.5 + a * 0.5, a * 0.98);
        this.readyFrames++;
        this.readyMs += dtMs;
        if (this.readyMs >= cfg.readyMinMs) {
          this.ready = true;
          this.phase = 'up';
          this.formOkAtBottom = true;
          this.needTop = false;
          this.minSeenAngle = a;
          this.hintKey = 'ready';
          this.hintHoldUntilTs = nowMs + 800;
          out.formIssue = null; out.formOk = true;
          return syncOut();
        }
      } else {
        this.readyFrames = 0;
        this.readyMs = 0;
      }
      this.formOkAtBottom = !blockIssue;
      if (!holdActive) this.hintKey = a < cfg.upAngle ? 'extend_top' : 'hold_still';
      out.formOk = true;
      return syncOut();
    }

    if (this.phase === 'up') {
      if (a > this.topRef) this.topRef = this.topRef + (a - this.topRef) * (1 - Math.exp(-dtMs / 140));
      else if (a >= cfg.upAngle - 4) this.topRef = Math.max(cfg.topRefMin, this.topRef + (a - this.topRef) * (1 - Math.exp(-dtMs / 1200)));
      const newDownEnter = Math.max(cfg.downMinAngle, Math.min(cfg.downMaxAngle, this.topRef - cfg.downDropFromTop));
      const curUpExit = Math.max(newDownEnter + 30, Math.min(newDownEnter + 34, this.topRef - cfg.exitFromTop));
      if (a >= curUpExit && !blockIssue) {
        this.needTop = false;
        this.cycleStartTs = 0;
        this.formOkAtBottom = true;
        this.bottomFaultHint = null;
      } else if (a < curUpExit && !this.cycleStartTs) {
        this.cycleStartTs = nowMs - dtMs;
      }
      this.depthPct = Math.round(Math.max(0, Math.min(100, ((this.topRef - a) / Math.max(1, this.topRef - newDownEnter)) * 100)));
      if (a <= newDownEnter && !this.needTop && bodyTiltOkForCount(bodyTilt, cfg)) {
        this.phase = 'down';
        this.downStartTs = nowMs;
        if (!this.cycleStartTs) this.cycleStartTs = nowMs - dtMs;
        this.downEnterTarget = newDownEnter;
        this.upExitTarget = curUpExit;
        this.minSeenAngle = a;
        this.bottomBelowMs = a <= newDownEnter + 4 ? dtMs : 0;
        if (this.legIssueMs >= cfg.legFormTaintMs || !bodyTiltOkForCount(bodyTilt, cfg)) {
          this.formOkAtBottom = false;
          if (!this.bottomFaultHint) this.bottomFaultHint = blockHint || 'lie_plank';
        }
        this.hintHoldUntilTs = 0;
        this.hintKey = 'push_up_now';
      } else if (!holdActive) {
        this.hintKey = blockIssue ? blockHint : (a < newDownEnter + 26 ? 'lower_more' : 'down');
        if (!blockIssue && a < newDownEnter + 14) this.hintKey = 'push_halfway';
      } else if (blockIssue) {
        this.hintKey = blockHint;
      }
      out.formIssue = blockIssue || null;
      out.formOk = !out.formIssue;
      out.phase = this.phase;
      out.depthPct = this.phase === 'down' ? 100 : this.depthPct;
      return syncOut();
    }

    // phase === 'down'
    const downEnterCur = this.downEnterTarget || downEnter;
    const upExitCur = this.upExitTarget || upExit;
    this.minSeenAngle = Math.min(this.minSeenAngle, a);
    this.bottomBelowMs = (this.bottomBelowMs || 0) + (a <= downEnterCur + 4 ? dtMs : 0);
    if (this.legIssueMs >= cfg.legFormTaintMs || !bodyTiltOkForCount(bodyTilt, cfg)) {
      this.formOkAtBottom = false;
      if (!this.bottomFaultHint) this.bottomFaultHint = blockHint || 'lie_plank';
    }
    this.depthPct = Math.round(Math.max(0, Math.min(100, ((this.topRef - a) / span) * 100)));
    out.depthPct = this.depthPct;
    if (a >= upExitCur) {
      const durOk = (nowMs - (this.cycleStartTs || this.downStartTs)) >= cfg.minDownPhaseMs
        && (this.bottomBelowMs || 0) >= cfg.minBottomBelowMs;
      const formOk = this.formOkAtBottom;
      const valid = durOk && this.minSeenAngle <= downEnterCur && formOk;
      if (valid) {
        this._emit({}, nowMs, out, cfg);
        this.hintKey = out.repEvent ? 'counted' : 'too_fast';
      } else {
        this.rejectedCycles += 1;
        this.hintKey = !formOk
          ? (this.bottomFaultHint || (blockIssue ? blockHint : hipIssue || 'lower_more'))
          : (this.minSeenAngle > downEnterCur ? 'lower_more' : (!durOk ? 'slow_bottom' : 'lower_more'));
      }
      this.hintHoldUntilTs = nowMs + 800;
      this.phase = 'up';
      this.bottomBelowMs = 0;
      this.cycleStartTs = 0;
      this.formOkAtBottom = !blockIssue;
      this.bottomFaultHint = null;
      this.minSeenAngle = a;
    } else {
      if (!holdActive || blockIssue) this.hintKey = blockIssue ? blockHint : (a <= downEnterCur ? 'push_up_now' : 'push_halfway');
    }
    out.formIssue = blockIssue || null;
    out.formOk = !out.formIssue;
    if (out.repEvent) { out.formIssue = null; out.formOk = true; }
    return syncOut();
  }

  _squatSide(lm) {
    const score = (h, k, a) => {
      const s = vis(lm[h], 0.38) ? 1.2 : 0;
      const kv = vis(lm[k], 0.38) ? 1.2 : 0;
      const av = vis(lm[a], 0.3) ? 0.5 : 0;
      return s + kv + av;
    };
    const sL = score(23, 25, 27), sR = score(24, 26, 28);
    if (sL < 2.0 && sR < 2.0) return -1;
    if (!this.ready || (this.side === 1 ? sL < 1.9 : sR < 1.9)) {
      this.side = sR > sL ? 0 : 1;
    }
    return this.side;
  }

  _squat(lm, w, nowMs, dtMs, aspect, out, syncOut) {
    const cfg = this.cfg;
    const side = this._squatSide(lm);
    const bothKnees = vis(lm[23], 0.38) && vis(lm[25], 0.38) && vis(lm[27], 0.38) &&
      vis(lm[24], 0.38) && vis(lm[26], 0.38) && vis(lm[28], 0.38);
    const kneeSide = (h, k, a) => (vis(lm[h], 0.38) && vis(lm[k], 0.38) && vis(lm[a], 0.38)) ? angle3(w[h], w[k], w[a]) : NaN;
    const hipAngSide = (s, h, k) => (vis(lm[s], 0.38) && vis(lm[h], 0.38) && vis(lm[k], 0.38)) ? angle3(w[s], w[h], w[k]) : NaN;
    const rawKnee = bothKnees
      ? meanFinite([kneeSide(23, 25, 27), kneeSide(24, 26, 28)])
      : (side < 0 ? NaN : kneeSide(side === 1 ? 23 : 24, side === 1 ? 25 : 26, side === 1 ? 27 : 28));
    const rawHipA = meanFinite([hipAngSide(11, 23, 25), hipAngSide(12, 24, 26)]);
    const hipOk = (vis(lm[23], 0.38) || vis(lm[24], 0.38));
    const kneeOk = (vis(lm[25], 0.38) || vis(lm[26], 0.38));
    if (!hipOk || !kneeOk || (!Number.isFinite(rawKnee) && !Number.isFinite(rawHipA))) {
      const dropped = this._noteMissing(nowMs, cfg);
      this.hintKey = dropped ? 'squat_show_legs' : this.hintKey;
      out.formIssue = dropped ? 'frame' : null;
      out.formOk = !dropped;
      return syncOut();
    }
    this._touchPresent();

    const hipY = (vis(lm[23], 0.3) && vis(lm[24], 0.3)) ? (lm[23].y + lm[24].y) / 2 : lm[side === 1 ? 23 : 24].y;
    let torsoLen = 0;
    if (vis(lm[11], 0.3) && vis(lm[23], 0.3)) {
      const smX = vis(lm[12], 0.3) ? (lm[11].x + lm[12].x) / 2 : lm[11].x;
      const smY = vis(lm[12], 0.3) ? (lm[11].y + lm[12].y) / 2 : lm[11].y;
      const hmX = vis(lm[24], 0.3) ? (lm[23].x + lm[24].x) / 2 : lm[23].x;
      torsoLen = Math.hypot((smX - hmX) * aspect, smY - hipY);
    }
    const kneeSm = Number.isFinite(rawKnee) ? this._smooth('squatKnee', rawKnee, 0.6) : NaN;
    const hipSm = Number.isFinite(rawHipA) ? this._smooth('squatHipA', rawHipA, 0.6) : NaN;
    const kneeRef = this.standKnee || 164;
    const hipRef = this.standHipAngle || 164;
    out.angle = Number.isFinite(kneeSm) ? kneeSm : hipSm;

    const dropRatio = this.standHipY === null ? 0 : (hipY - this.standHipY) / (this.standTorsoLen || torsoLen || 0.25);

    if (!this.ready) {
      this.phase = 'up';
      this.depthPct = 0; out.depthPct = 0;
      const standing = (Number.isFinite(kneeSm) ? kneeSm >= cfg.upKnee : true) && (Number.isFinite(hipSm) ? hipSm >= 146 : true);
      if (standing) {
        this.readyFrames++;
        if (this.standHipY === null) this.standHipY = hipY;
        else this.standHipY = this.standHipY * 0.7 + hipY * 0.3;
        this.standTorsoLen = torsoLen > 0.05 ? torsoLen : (this.standTorsoLen || 0.25);
        if (Number.isFinite(kneeSm)) this.standKnee = this.standKnee ? this.standKnee * 0.7 + kneeSm * 0.3 : kneeSm;
        if (Number.isFinite(hipSm)) this.standHipAngle = this.standHipAngle ? this.standHipAngle * 0.7 + hipSm * 0.3 : hipSm;
        if (this.readyFrames >= 4) {
          this.ready = true;
          this.phase = 'up';
          this.maxDropSeen = 0;
          this.hintKey = 'ready';
          return syncOut();
        }
        this.hintKey = this.readyFrames >= 2 ? 'hold_still' : 'stand_straight';
      } else {
        this.readyFrames = 0;
        this.hintKey = 'stand_straight';
      }
      return syncOut();
    }

    // Baseline drift compensation at top
    const nearTop = (Number.isFinite(kneeSm) ? kneeSm >= kneeRef - 12 : dropRatio < 0.05) && dropRatio < 0.06;
    if (nearTop && this.phase === 'up') {
      this.standHipY = this.standHipY * 0.94 + hipY * 0.06;
      if (Number.isFinite(kneeSm)) this.standKnee = this.standKnee * 0.96 + kneeSm * 0.04;
      if (Number.isFinite(hipSm)) this.standHipAngle = this.standHipAngle * 0.96 + hipSm * 0.04;
    }

    const dropNow = (hipY - this.standHipY) / (this.standTorsoLen || torsoLen || 0.25);
    this.depthPct = Math.round(Math.max(0, Math.min(100, (dropNow / 0.42) * 100)));

    if (this.phase === 'up') {
      this.usingKnee = Number.isFinite(kneeSm);
      const enterNow = this.usingKnee
        ? kneeSm <= kneeRef - cfg.enterDropDeg
        : ((Number.isFinite(hipSm) && hipSm <= hipRef - cfg.enterDropDeg - 4) || (dropNow >= 0.34 && this.maxDropSeen !== undefined));
      if (enterNow) {
        this.phase = 'down';
        this.downStartTs = nowMs;
        this.minSeenAngle = Number.isFinite(kneeSm) ? kneeSm : 180;
        this.minHipAngleSeen = Number.isFinite(hipSm) ? hipSm : 180;
        this.maxDropSeen = dropNow;
        this.hintKey = 'stand_up_now';
      } else {
        this.hintKey = (Number.isFinite(kneeSm) && kneeSm < kneeRef - 18) ? 'squat_lower' : 'squat_down';
      }
    } else {
      const kneeNow = Number.isFinite(kneeSm) ? kneeSm : NaN;
      if (Number.isFinite(kneeNow)) this.minSeenAngle = Math.min(this.minSeenAngle, kneeNow);
      if (Number.isFinite(hipSm)) this.minHipAngleSeen = Math.min(this.minHipAngleSeen, hipSm);
      this.maxDropSeen = Math.max(this.maxDropSeen, dropNow);
      // Use one consistent primary signal for exit so mixed signals cannot prematurely close a rep
      const exited = this.usingKnee && Number.isFinite(kneeNow)
        ? kneeNow >= kneeRef - cfg.exitRiseDeg
        : ((Number.isFinite(hipSm) && hipSm >= hipRef - cfg.exitRiseDeg - 2 && dropNow <= 0.2) || dropNow <= 0.06);
      if (exited) {
        const kneeSeen = Number.isFinite(this.minSeenAngle) && this.minSeenAngle < 179;
        const kneeDepthOk = kneeSeen
          ? this.minSeenAngle <= cfg.maxKneeBottomDeg
          : (this.minHipAngleSeen <= cfg.maxHipBottomDeg && this.maxDropSeen >= cfg.minDropRatio * 1.5);
        const dropOk = kneeSeen
          ? (this.maxDropSeen >= cfg.minDropRatio * 0.75 || this.minSeenAngle <= kneeRef - 40)
          : true;
        const durOk = (nowMs - this.downStartTs) >= cfg.minDownPhaseMs;
        if (kneeDepthOk && dropOk && durOk) {
          this._emit({}, nowMs, out, cfg);
          this.hintKey = out.repEvent ? 'counted' : 'too_fast';
        } else {
          this.rejectedCycles += 1;
          this.hintKey = (!kneeDepthOk || !dropOk) ? 'squat_deeper' : (!durOk ? 'too_fast' : 'squat_drop_more');
        }
        this.phase = 'up';
        this.minSeenAngle = 180;
        this.minHipAngleSeen = 180;
        this.maxDropSeen = 0;
        this.depthPct = 0;
      } else {
        this.hintKey = 'stand_up_now';
      }
    }
    out.formOk = true;
    return syncOut();
  }

  _situp(lm, w, nowMs, dtMs, out, syncOut) {
    const cfg = this.cfg;
    const elevSide = (s, h) => {
      if (!vis(lm[s], 0.38) || !vis(lm[h], 0.38)) return NaN;
      const dx = w[s].x - w[h].x, dz = (w[s].z || 0) - (w[h].z || 0);
      return Math.atan2(w[h].y - w[s].y, Math.hypot(dx, dz) + 1e-5) * 180 / Math.PI;
    };
    const rawElev = meanFinite([elevSide(11, 23), elevSide(12, 24)]);
    if (!Number.isFinite(rawElev)) {
      const dropped = this._noteMissing(nowMs, cfg);
      this.hintKey = 'situp_show_body';
      out.formIssue = dropped ? 'frame' : null;
      out.formOk = !dropped;
      return syncOut();
    }
    this._touchPresent();
    this.side = (lm[11].visibility || 0) >= (lm[12].visibility || 0) ? 1 : 0;
    const torsoElev = this._smooth('sitTorsoElev', rawElev, 0.55);
    out.angle = torsoElev;
    this.elevHist = (this.elevHist || []).filter((e) => nowMs - e.t <= 700);
    this.elevHist.push({ t: nowMs, v: torsoElev });

    const hFlex = meanFinite([
      vis(lm[11], 0.38) && vis(lm[23], 0.38) && vis(lm[25], 0.38) ? angle3(w[11], w[23], w[25]) : NaN,
      vis(lm[12], 0.38) && vis(lm[24], 0.38) && vis(lm[26], 0.38) ? angle3(w[12], w[24], w[26]) : NaN,
    ]);

    if (!this.ready) {
      this.phase = 'lying';
      this.depthPct = 0; out.depthPct = 0;
      if (torsoElev <= cfg.readyMaxTorsoFloor) {
        this.baseFloor = this.baseFloor === null ? torsoElev : this.baseFloor * 0.7 + torsoElev * 0.3;
        this.readyFrames++;
        if (this.readyFrames >= 4) {
          this.ready = true;
          this.phase = 'lying';
          this.liftAccumMs = 0;
          this.maxLiftSeen = 0;
          this.hintKey = 'ready';
          out.formOk = true;
          return syncOut();
        }
        this.hintKey = 'hold_still';
      } else {
        this.readyFrames = 0;
        this.baseFloor = null;
        this.hintKey = 'lie_back_down';
      }
      return syncOut();
    }

    if (this.lastRepTs && nowMs - this.lastRepTs > cfg.pauseResetMs && this.curSet > 0) this.curSet = 0;
    // Local floor reference: 25th percentile of recent torso elevations (robust to single-frame noise, tracks local rest level).
    const recentV = this.elevHist.map((e) => e.v).sort((a, b) => a - b);
    const localFloor = recentV.length ? recentV[Math.floor(recentV.length * 0.25)] : torsoElev;
    this.baseFloor = localFloor;

    const activeBase = this.phase === 'lifted' && this.cycleBase !== null ? this.cycleBase : localFloor;
    const lift = torsoElev - activeBase;
    const depthScale = Math.max(14, cfg.minPeakLift + 6);
    this.depthPct = Math.round(Math.max(0, Math.min(100, (lift / depthScale) * 100)));
    out.depthPct = this.depthPct;

    // Rising check over ~220 ms window so descending from sitting upright never arms a rep
    const pastSample = [...this.elevHist].reverse().find((e) => nowMs - e.t >= 180);
    const riseDelta = pastSample ? torsoElev - pastSample.v : 0;

    if (this.phase === 'lying') {
      this.liftAboveMs = 0;
      if (torsoElev > cfg.maxCrunchElev) {
        this.hintKey = 'lie_back_down';
      } else if (lift >= cfg.upEnterLift && riseDelta >= 1.5) {
        this.phase = 'lifted';
        this.cycleBase = localFloor;
        this.maxLiftSeen = lift;
        this.cycleSawSitting = false;
        this.liftAboveMs = dtMs;
        this.liftStartTs = nowMs;
        this.hintKey = 'lower_back_down';
      } else {
        this.hintKey = lift > cfg.minPeakLift * 0.5 ? 'situp_partial_hint' : 'situp_lift';
      }
    } else {
      const base = this.cycleBase !== null ? this.cycleBase : activeBase;
      const curLift = torsoElev - base;
      if (torsoElev > cfg.maxCrunchElev) {
        this.cycleSawSitting = true;
      } else if (curLift > this.maxLiftSeen) {
        this.maxLiftSeen = curLift;
      }
      const exitLift = Math.max(cfg.minExitLift, this.maxLiftSeen * cfg.exitRatio);
      if (curLift >= Math.max(3, exitLift * 0.7)) this.liftAboveMs += dtMs;
      if (curLift <= exitLift) {
        const peakOk = this.maxLiftSeen >= cfg.minPeakLift;
        const durOk = this.liftAboveMs >= cfg.minLiftAboveMs;
        const postureOk = !this.cycleSawSitting;
        if (peakOk && durOk && postureOk) {
          this._emit({}, nowMs, out, cfg);
          this.hintKey = out.repEvent ? 'counted' : 'too_fast';
        } else {
          this.rejectedCycles += 1;
          this.hintKey = !peakOk ? 'situp_higher' : (durOk ? 'lie_back_down' : 'situp_hold_top');
        }
        this.phase = 'lying';
        this.maxLiftSeen = 0;
        this.liftAboveMs = 0;
        this.cycleSawSitting = false;
        this.cycleBase = null;
        this.depthPct = 0;
      } else {
        this.hintKey = 'lower_back_down';
      }
    }
    out.formOk = true;
    out.phase = this.phase;
    return syncOut();
  }

  qualityPct() {
    const attempts = this.reps + this.rejectedCycles;
    return attempts > 0 ? Math.round((this.reps / attempts) * 100) : 100;
  }

  summary() {
    return { reps: this.reps, bestSet: this.bestSet, qualityPct: this.qualityPct() };
  }
}

function bodyTiltOkForCount(tilt, cfg) {
  return Number.isFinite(tilt) && tilt <= cfg.maxBodyTiltDeg;
}
