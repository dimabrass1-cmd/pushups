// Pure, deterministic pose-based rep counter state machine.
// Uses worldLandmarks (meters, isotropic) for joint angles and body geometry, normalized landmarks for framing visibility.

export const DEFAULT_CFG = {
  push: {
    upAngle: 148,        // elbow extension to leave bottom / count rep
    downAngle: 94,       // elbow flexion required at bottom
    bottomBand: 8,       // angle window around downAngle for valid bottom time
    bottomHoldMs: 110,   // minimum accumulated time near bottom
    minRepIntervalMs: 470,
    pauseResetMs: 9000,  // idle gap that ends a continuous set for bestSet
    maxBodyTiltDeg: 38,  // shoulder-hip line angle vs horizontal floor (plank ~5-20 deg)
    minHipInteriorDeg: 142, // shoulder-hip-ankle interior angle (180 = straight plank)
  },
  squat: {
    upKnee: 156,         // standing extension
    downKnee: 115,       // knee angle needed at bottom
    minDropRatio: 0.15,  // hip vertical drop as fraction of standing leg length
    bottomHoldMs: 100,
    minRepIntervalMs: 620,
    pauseResetMs: 10000,
  },
  situp: {
    downTorsoFloor: 20,  // torso elevation from floor to count as lying back down
    upTorsoFloor: 36,    // trunk elevation above floor required at top of crunch/situp
    flexDropDeg: 22,     // hip flexion angle drop vs lying baseline required (prevents fake via camera tilt)
    minKneeAngle: 45,    // knees must stay bent
    maxKneeAngle: 135,
    bottomHoldMs: 90,    // minimum time held in lifted position
    minRepIntervalMs: 560,
    pauseResetMs: 10000,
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

function median(arr) {
  if (!arr.length) return NaN;
  const s = [...arr].sort((a, b) => a - b);
  return s[s.length >> 1];
}

export class RepEngine {
  constructor(exercise = 'push', overrides = {}) {
    this.exercise = exercise;
    this.cfg = { ...DEFAULT_CFG[exercise], ...overrides };
    this.reset(false);
  }

  setExercise(ex) {
    if (ex !== this.exercise) {
      this.exercise = ex;
      this.cfg = { ...DEFAULT_CFG[ex], ...(this.overrides || {}) };
      this.reset(false);
    }
  }

  reset(emit = true) {
    this.reps = 0;
    this.curSet = 0;
    this.bestSet = 0;
    this.lastRepTs = 0;
    this.lastFrameTs = 0;
    this.side = 1; // 1 = left, 0 = right — choose best at calibration, stick with hysteresis
    this.sideLockFrames = 0;
    this.altSideFrames = 0;
    this.readyFrames = 0;
    this.ready = false;
    this.phase = 'up'; // 'up' | 'down' (for push/squat) | 'lying' | 'lifted' (for situp)
    this.buf = [];
    this.smoothA = null;
    this.bottomAccumMs = 0;
    this.liftAccumMs = 0;
    this.minSeenAngle = 180;
    this.maxDropSeen = 0;
    this.standHipY = null;
    this.standLegLen = null;
    this.lieHipFlex = null;
    this.formOkAtBottom = true;
    this.lastCue = '';
    this.hintKey = 'start_cam';
    this.depthPct = 0;
    this.formIssue = null;
    this.formOkCount = 0;
    this.goodReps = 0;
    this.lastElbow = null;
    this._repEvents = 0;
    return emit ? this.summary() : undefined;
  }

  _visOk(lm, idxs, min = 0.5) {
    for (const i of idxs) if (!vis(lm[i], min)) return false;
    return true;
  }

  // Choose most visible coherent side; avoid mid-set flapping.
  _selectSide(lm, w, ex, frameMs) {
    const score = (side) => {
      const s = side === 0 ? [12, 14, 16, 24, 26, 28] : [11, 13, 15, 23, 25, 27];
      let sum = 0;
      for (const idx of s) sum += lm[idx]?.visibility ?? 0;
      if (ex === 'push') {
        // push needs shoulder, elbow, wrist, hip visible (ankle/knee helpful for plank line)
        if (!this._visOk(lm, s.slice(0, 4), 0.5)) return 0;
        return sum + ((vis(lm[side === 0 ? 28 : 27], 0.45) ? 0.4 : 0) + (vis(lm[side === 0 ? 26 : 25], 0.45) ? 0.3 : 0));
      }
      if (ex === 'squat') {
        if (!this._visOk(lm, s, 0.35)) return 0;
        return sum;
      }
      // situp: shoulder, hip, knee (+ankle useful)
      if (!this._visOk(lm, [s[0], s[3], s[4]], 0.5)) return 0;
      return sum;
    };
    const sL = score(1), sR = score(0);
    if (sL === 0 && sR === 0) return -1;
    if (!this.ready) {
      if (sR > sL) this.side = 0;
      else if (sL > 0) this.side = 1;
      return this.side;
    }
    // mid-set: only switch if current side lost visibility completely and other is strong for 15 frames
    const curScore = this.side === 1 ? sL : sR;
    const otherScore = this.side === 1 ? sR : sL;
    if (curScore === 0 && otherScore > 0) {
      this.altSideFrames += frameMs;
      if (this.altSideFrames > 700) {
        this.side = 1 - this.side;
        this.altSideFrames = 0;
        this.ready = false;
        this.readyFrames = 0;
      }
    } else {
      this.altSideFrames = 0;
    }
    return this.side;
  }

  _filterAngle(raw, nowMs, dtMs) {
    if (!Number.isFinite(raw)) return NaN;
    this.buf.push(raw);
    if (this.buf.length > 3) this.buf.shift();
    const med = median(this.buf);
    const alpha = this.smoothA === null ? 1 : (Math.abs(med - this.smoothA) > 15 ? 0.78 : 0.55);
    this.smoothA = this.smoothA === null ? med : this.smoothA * (1 - alpha) + med * alpha;
    this.lastFrameTs = nowMs;
    void dtMs;
    return this.smoothA;
  }

  pushFrame(lm, w, nowMs, aspect = 4 / 3) {
    const dtMs = this.lastFrameTs ? Math.min(200, Math.max(1, nowMs - this.lastFrameTs)) : 33;
    const out = {
      reps: this.reps, bestSet: this.bestSet, curSet: this.curSet, phase: this.phase, ready: this.ready,
      depthPct: this.depthPct, cue: this.lastCue, hintKey: this.hintKey, formIssue: null, formOk: true,
      angle: null, side: this.side, repEvent: null, qualityPct: this.qualityPct(),
    };
    if (!lm || !w || lm.length < 29 || w.length < 29) {
      this.hintKey = 'body_not_found';
      out.hintKey = this.hintKey; out.formOk = false; out.formIssue = 'frame';
      return out;
    }

    const ex = this.exercise;
    const side = this._selectSide(lm, w, ex, dtMs);
    if (side < 0) {
      this.ready = false; this.readyFrames = 0;
      this.hintKey = ex === 'push' ? 'push_show_upper' : ex === 'squat' ? 'squat_show_legs' : 'situp_show_body';
      out.hintKey = this.hintKey; out.formOk = false; out.formIssue = 'frame';
      out.reps = this.reps; out.bestSet = this.bestSet; out.phase = this.phase; out.ready = false;
      return out;
    }
    const idx = side === 0
      ? { s: 12, e: 14, w: 16, h: 24, k: 26, a: 28, os: 11 }
      : { s: 11, e: 13, w: 15, h: 23, k: 25, a: 27, os: 12 };

    const cfg = this.cfg;
    const failForm = (issue, key) => {
      out.formOk = false;
      out.formIssue = issue;
      out.hintKey = key;
      out.phase = this.phase;
      out.ready = this.ready;
      out.reps = this.reps;
      out.bestSet = this.bestSet;
      out.angle = this.smoothA;
      out.depthPct = this.depthPct;
    };

    if (ex === 'push') {
      const torsoWorld = Math.hypot(w[idx.s].x - w[idx.h].x, w[idx.s].y - w[idx.h].y);
      if (torsoWorld < 0.15) { failForm('frame', 'move_closer'); return out; }
      // Facing camera check: shoulder separation in image vs torso length
      const shSep = Math.hypot(lm[idx.s].x - lm[idx.os].x, lm[idx.s].y - lm[idx.os].y);
      const torsoImg = Math.hypot(lm[idx.s].x - lm[idx.h].x, (lm[idx.s].y - lm[idx.h].y)) || 1e-4;
      if (shSep / torsoImg > 0.62) { this.ready = false; this.readyFrames = 0; failForm('turn_side', 'turn_side_push'); return out; }

      // Body must be roughly horizontal (plank), not standing upright bending elbows in the air
      const bodyTilt = Math.atan2(Math.abs(w[idx.h].y - w[idx.s].y), Math.abs(w[idx.h].x - w[idx.s].x) + 1e-5) * 180 / Math.PI;
      if (bodyTilt > cfg.maxBodyTiltDeg) { this.ready = false; this.readyFrames = 0; failForm('body_vertical', 'lie_plank'); return out; }

      // Plank straightness: shoulder - hip - support point (ankle preferred, knee fallback for knee-pushups)
      const useKnee = !vis(w[idx.a], 0.4) && vis(w[idx.k], 0.45);
      const sup = useKnee ? w[idx.k] : w[idx.a];
      let plankInterior = 180;
      if (sup && Number.isFinite(sup.y)) {
        plankInterior = angle3(w[idx.s], w[idx.h], sup);
        const hipSagDown = w[idx.h].y > (w[idx.s].y + sup.y) / 2 + 0.025;
        if (Number.isFinite(plankInterior) && plankInterior < cfg.minHipInteriorDeg) {
          if (this.ready) {
            this.formOkAtBottom = false;
            const ik = hipSagDown ? 'hip_sag' : 'hip_pike';
            if (plankInterior < cfg.minHipInteriorDeg - 10) {
              this.ready = false; this.readyFrames = 0;
              failForm(ik, ik);
              return out;
            }
            out.formIssue = ik;
            out.formOk = false;
          } else {
            this.ready = false; this.readyFrames = 0;
            failForm(hipSagDown ? 'hip_sag' : 'hip_pike', hipSagDown ? 'hip_sag' : 'hip_pike');
            return out;
          }
        } else {
          out.formOk = true;
        }
      }

      const rawElbow = angle3(w[idx.s], w[idx.e], w[idx.w]);
      const a = this._filterAngle(rawElbow, nowMs, dtMs);
      if (!Number.isFinite(a)) { failForm('frame', 'push_show_upper'); return out; }
      this.lastElbow = a;
      out.angle = a;
      const span = Math.max(1, cfg.upAngle - cfg.downAngle);
      this.depthPct = Math.round(Math.max(0, Math.min(100, ((cfg.upAngle - a) / span) * 100)));
      out.depthPct = this.depthPct;

      // Position calibration at start: full extension top position
      if (!this.ready) {
        this.depthPct = 0; out.depthPct = 0;
        if (a >= cfg.upAngle - 4 && plankInterior >= cfg.minHipInteriorDeg) {
          this.readyFrames++;
          if (this.readyFrames >= 4) {
            this.ready = true;
            this.phase = 'up';
            this.minSeenAngle = a;
            this.buf = [a]; this.smoothA = a;
            this.hintKey = 'ready';
            out.hintKey = 'ready'; out.ready = true; out.formOk = true;
            return out;
          }
        } else {
          this.readyFrames = 0;
        }
        this.hintKey = a < cfg.upAngle - 4 ? 'extend_top' : 'hold_still';
        out.hintKey = this.hintKey; out.ready = false;
        return out;
      }

      // Active counting state machine
      if (this.lastRepTs && nowMs - this.lastRepTs > cfg.pauseResetMs && this.curSet > 0) {
        this.curSet = 0; // continuous set paused; bestSet already recorded
      }
      out.formOk = out.formIssue === null && this.formOkAtBottom;

      if (this.phase === 'up') {
        this.formOkAtBottom = out.formOk && (this.formIssue === null);
        if (a <= cfg.downAngle) {
          this.phase = 'down';
          this.bottomAccumMs = dtMs;
          this.minSeenAngle = a;
          out.phase = 'down';
          this.hintKey = 'push_up_now';
          out.hintKey = this.hintKey;
        } else {
          this.hintKey = a < cfg.downAngle + 28 ? 'lower_more' : 'down';
          out.hintKey = this.hintKey;
        }
      } else { // down
        this.minSeenAngle = Math.min(this.minSeenAngle, a);
        if (a <= cfg.downAngle + cfg.bottomBand) this.bottomAccumMs += dtMs;
        if (out.formIssue) this.formOkAtBottom = false;
          const bottomValid = this.formOkAtBottom && this.minSeenAngle <= cfg.downAngle && this.bottomAccumMs >= cfg.bottomHoldMs;
        out.formOk = out.formOk && this.formOkAtBottom;
        if (a >= cfg.upAngle) {
          // Returned to full top
          if (bottomValid && nowMs - this.lastRepTs >= cfg.minRepIntervalMs) {
            if (this.curSet === 0 && this.lastRepTs === 0) this.curSet = 1;
            else if (this.lastRepTs && nowMs - this.lastRepTs > cfg.pauseResetMs) this.curSet = 1;
            else this.curSet += 1;
            this.reps += 1;
            this.bestSet = Math.max(this.bestSet, this.curSet);
            if (out.formOk) this.goodReps += 1;
            this.lastRepTs = nowMs;
            out.repEvent = { type: 'rep', reps: this.reps, bestSet: this.bestSet, ts: nowMs };
            this.hintKey = 'counted';
          } else if (!bottomValid) {
            this.hintKey = this.minSeenAngle > cfg.downAngle ? 'lower_more' : 'slow_bottom';
          } else {
            this.hintKey = 'too_fast';
          }
          this.phase = 'up';
          this.bottomAccumMs = 0;
          this.minSeenAngle = a;
          out.phase = 'up';
          out.hintKey = this.hintKey;
        } else {
          this.hintKey = 'push_up_now';
          out.hintKey = this.hintKey;
        }
      }
      if (out.formIssue && this.hintKey !== 'counted') out.hintKey = out.formIssue === 'hip_sag' ? 'hip_sag' : 'hip_pike';
      this.hintKey = out.hintKey;
      out.reps = this.reps; out.bestSet = this.bestSet; out.qualityPct = this.qualityPct();
      return out;
    }

    if (ex === 'squat') {
      const aL = angle3(w[idx.h], w[idx.k], w[idx.a]);
      const knee = this._filterAngle(aL, nowMs, dtMs);
      if (!Number.isFinite(knee)) { failForm('frame', 'squat_show_legs'); return out; }
      // Depth check via hip vertical position in image vs leg length (robust to camera angle)
      const legLenImg = Math.hypot(lm[idx.h].x - lm[idx.k].x, lm[idx.h].y - lm[idx.k].y) + Math.hypot(lm[idx.k].x - lm[idx.a].x, lm[idx.k].y - lm[idx.a].y);
      const hipY = (lm[23].y + lm[24].y) / 2;
      if (legLenImg < 0.12) { this.ready = false; this.readyFrames = 0; failForm('too_close', 'step_back_full'); return out; }
      out.angle = knee;

      if (!this.ready) {
        this.hintKey = knee >= cfg.upKnee - 6 ? 'hold_still' : 'stand_straight';
        if (knee >= cfg.upKnee - 6) {
          this.readyFrames++;
          if (this.readyFrames >= 4) {
            this.ready = true;
            this.standHipY = hipY;
            this.standLegLen = legLenImg;
            this.phase = 'up';
            this.maxDropSeen = 0;
            this.hintKey = 'ready';
            out.ready = true; out.hintKey = 'ready';
            return out;
          }
        } else this.readyFrames = 0;
        out.ready = false; out.hintKey = this.hintKey;
        return out;
      }

      if (this.lastRepTs && nowMs - this.lastRepTs > cfg.pauseResetMs && this.curSet > 0) this.curSet = 0;
      // Track standing hip baseline slowly to compensate sway (only near top & high drop stability)
      let dropRatio = (hipY - this.standHipY) / (this.standLegLen || legLenImg);
      this.depthPct = Math.round(Math.max(0, Math.min(100, (dropRatio / 0.32) * 100)));
      out.depthPct = this.depthPct;

      if (this.phase === 'up') {
        if (dropRatio < 0.03 && knee > 155) {
          this.standHipY = this.standHipY * 0.96 + hipY * 0.04;
        }
        dropRatio = (hipY - this.standHipY) / (this.standLegLen || legLenImg);
        if (knee <= cfg.downKnee && dropRatio >= cfg.minDropRatio * 0.75) {
          this.phase = 'down';
          this.bottomAccumMs = dtMs;
          this.maxDropSeen = dropRatio;
          this.minSeenAngle = knee;
          this.hintKey = 'stand_up_now';
        } else {
          this.hintKey = knee < 145 && dropRatio < cfg.minDropRatio ? 'squat_lower' : 'squat_down';
        }
      } else {
        this.maxDropSeen = Math.max(this.maxDropSeen, dropRatio);
        this.minSeenAngle = Math.min(this.minSeenAngle, knee);
        if (knee <= cfg.downKnee + 10 && dropRatio >= cfg.minDropRatio * 0.6) this.bottomAccumMs += dtMs;
        if (knee >= cfg.upKnee && dropRatio <= 0.075) {
          const depthOk = this.minSeenAngle <= cfg.downKnee + 4 && this.maxDropSeen >= cfg.minDropRatio * 0.85 && this.bottomAccumMs >= cfg.bottomHoldMs;
          if (depthOk && nowMs - this.lastRepTs >= cfg.minRepIntervalMs) {
            if (this.curSet === 0 || (this.lastRepTs && nowMs - this.lastRepTs > cfg.pauseResetMs)) this.curSet = 1;
            else this.curSet += 1;
            this.reps += 1;
            this.bestSet = Math.max(this.bestSet, this.curSet);
            this.goodReps += 1;
            this.lastRepTs = nowMs;
            out.repEvent = { type: 'rep', reps: this.reps, bestSet: this.bestSet, ts: nowMs };
            this.hintKey = 'counted';
          } else {
            this.hintKey = depthOk ? 'too_fast' : (this.minSeenAngle > cfg.downKnee ? 'squat_deeper' : 'squat_drop_more');
          }
          this.phase = 'up';
          this.bottomAccumMs = 0;
          this.minSeenAngle = knee;
          this.maxDropSeen = 0;
        } else {
          this.hintKey = 'stand_up_now';
        }
      }
      out.hintKey = this.hintKey; out.phase = this.phase; out.reps = this.reps; out.bestSet = this.bestSet; out.qualityPct = this.qualityPct();
      return out;
    }

    // SITUP / crunch
    const hipFlex = angle3(w[idx.s], w[idx.h], w[idx.k]);
    const kneeAng = angle3(w[idx.h], w[idx.k], w[idx.a]);
    // Torso elevation angle from horizontal floor using world coords (shoulder->hip line)
    const torsoFloor = Math.atan2(Math.abs(w[idx.s].y - w[idx.h].y), Math.abs(w[idx.s].x - w[idx.h].x) + 1e-4) * 180 / Math.PI;
    const a = this._filterAngle(Number.isFinite(hipFlex) ? hipFlex : NaN, nowMs, dtMs);
    if (!Number.isFinite(a)) { failForm('frame', 'situp_show_body'); return out; }
    out.angle = a;

    if (!vis(lm[idx.k], 0.4) || !vis(lm[idx.a], 0.4) || !Number.isFinite(kneeAng)) {
      this.ready = false; this.readyFrames = 0;
      failForm('frame', 'situp_show_legs');
      return out;
    }
    if (kneeAng < cfg.minKneeAngle || kneeAng > cfg.maxKneeAngle) {
      this.ready = false; this.readyFrames = 0;
      failForm('knees', 'bend_knees_situp');
      return out;
    }

    if (!this.ready) {
      const lyingNow = torsoFloor <= cfg.downTorsoFloor;
      this.hintKey = lyingNow ? 'hold_still' : 'lie_back_down';
      this.depthPct = 0; out.depthPct = 0;
      if (lyingNow) {
        this.readyFrames++;
        if (this.readyFrames >= 4) {
          this.ready = true;
          this.phase = 'lying';
          this.lieHipFlex = a;
          this.liftAccumMs = 0;
          this.hintKey = 'ready';
          out.ready = true; out.hintKey = 'ready';
          return out;
        }
      } else this.readyFrames = 0;
      out.ready = false; out.hintKey = this.hintKey;
      return out;
    }

    if (this.lastRepTs && nowMs - this.lastRepTs > cfg.pauseResetMs && this.curSet > 0) this.curSet = 0;
    const lieRef = this.lieHipFlex || a;
    const progress = Math.max(0, Math.min(1, (torsoFloor - cfg.downTorsoFloor) / Math.max(10, cfg.upTorsoFloor - cfg.downTorsoFloor)));
    this.depthPct = Math.round(progress * 100);
    out.depthPct = this.depthPct;

    const flexDrop = lieRef - a;
    const liftedTarget = torsoFloor >= cfg.upTorsoFloor - 2 && flexDrop >= cfg.flexDropDeg - 4;

    if (this.phase === 'lying') {
      if (torsoFloor <= cfg.downTorsoFloor - 3) {
        this.lieHipFlex = lieRef * 0.96 + a * 0.04;
      }
      if (liftedTarget) {
        this.phase = 'lifted';
        this.liftAccumMs = dtMs;
        this.hintKey = 'lower_back_down';
      } else {
        this.hintKey = (torsoFloor > 18 || flexDrop > 10) && !liftedTarget ? 'situp_higher' : 'situp_lift';
      }
    } else {
      const stillLifted = torsoFloor >= cfg.upTorsoFloor - 6 && flexDrop >= cfg.flexDropDeg - 8;
      if (stillLifted) this.liftAccumMs += dtMs;
      if (torsoFloor <= cfg.downTorsoFloor && flexDrop <= 14) {
        const ok = this.liftAccumMs >= cfg.bottomHoldMs;
        if (ok && nowMs - this.lastRepTs >= cfg.minRepIntervalMs) {
          if (this.curSet === 0 || (this.lastRepTs && nowMs - this.lastRepTs > cfg.pauseResetMs)) this.curSet = 1;
          else this.curSet += 1;
          this.reps += 1;
          this.bestSet = Math.max(this.bestSet, this.curSet);
          this.goodReps += 1;
          this.lastRepTs = nowMs;
          out.repEvent = { type: 'rep', reps: this.reps, bestSet: this.bestSet, ts: nowMs };
          this.hintKey = 'counted';
        } else {
          this.hintKey = ok ? 'too_fast' : 'situp_hold_top';
        }
        this.phase = 'lying';
        this.liftAccumMs = 0;
      } else {
        this.hintKey = 'lower_back_down';
      }
    }
    out.hintKey = this.hintKey; out.phase = this.phase; out.reps = this.reps; out.bestSet = this.bestSet; out.qualityPct = this.qualityPct();
    return out;
  }

  qualityPct() {
    return this.reps ? Math.round((this.goodReps / this.reps) * 100) : 100;
  }

  summary() {
    return { reps: this.reps, bestSet: this.bestSet, qualityPct: this.qualityPct() };
  }
}
