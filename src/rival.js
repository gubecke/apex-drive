import * as THREE from 'three';
import { clamp, smoothstep, damp } from './utils.js';
import { CAR_SPECS } from './carSpecs.js';
import { createCarModel } from './carModel.js';

/* ==========================================================================
   Rival car — visual + motion for the Duel mode.

   The rival is a kinematic car that follows the track centreline (offset to
   one side of the road). It has no Rapier body: main.js detects contacts with
   the player, pushes the player away and calls motion.bump() on the rival.
   main.js also owns the race flow, HUD and results.

   Conventions (same as the player car / Track):
   - Track poses: Track.poseFromStart(offsetMeters, lateral). `offsetMeters`
     is measured from the start line along the direction of travel; positive
     `lateral` is the LEFT side of the road. yaw = atan2(tx, tz), so the model
     faces local +Z.
   - Car model group origin is the body centre. The wheels touch the ground
     when the group sits at Vehicle.restHeight above the ground.
   ========================================================================== */

export const RIVAL_DEFAULTS = {
  // Pace
  cruiseKmh: 126, // straight-line target speed (~45 s lap on Sunset Circuit)
  cornerSlow: 0.48, // slowest target as a fraction of cruise in the tightest corner
  latAccel: 5.5, // lateral grip budget used for corner speed (m/s^2)
  accel: 8.0, // acceleration off the line / out of corners (m/s^2)
  brake: 11.0, // braking deceleration (m/s^2)
  // Race length and grid slot
  laps: 1, // number of laps before the rival finishes
  startOffsetMeters: -9, // same row as the player, just behind the start line
  laneOffset: -2.2, // right-hand lane (negative = right of centre)
  // Rubble banding: rival slows when far ahead, pushes when far behind.
  rubberBand: 0.07,
  rubberStartM: 22, // gap where rubber banding starts (metres)
  rubberFullM: 70, // gap where it is at full strength
  // Corner anticipation
  lookaheadSec: 0.55,
  lookaheadMinM: 10,
  lookaheadMaxM: 26,
  // Line defence: when the player closes in behind on one side, shift toward
  // that side to cover the line, then return to the base lane.
  defendRangeM: 15,
  defendShiftM: 1.5,
  defendRate: 2.4,
};

export const ROAD_SURFACE_Y = 0.02;
// Extra lift so the tyres rest on the asphalt mesh instead of sinking into it.
const GROUND_MARGIN = 0.012;

/* --------------------------------------------------------------------------
   Pure helpers (no DOM, testable in Node)
   -------------------------------------------------------------------------- */

export function trackLength(track) {
  return track && Number.isFinite(track.length) ? track.length : 0;
}

/** Height of the car model origin above ground for a given spec (matches Vehicle.restHeight). */
export function groundOffsetFor(spec) {
  const wheelR = spec.wheelRadius ?? 0.36;
  const restLen = spec.restLength ?? 0.34;
  const hardpointY = spec.hardpointY ?? 0;
  return wheelR + (restLen - 0.085) - hardpointY + ROAD_SURFACE_Y + GROUND_MARGIN;
}

/** Interpolated track pose at a distance (metres from the start line) and lateral offset. */
export function poseAtMeters(track, meters, lateral = 0) {
  const p = track.poseFromStart(meters, lateral);
  return { x: p.x, y: ROAD_SURFACE_Y, z: p.z, yaw: p.yaw };
}

function wrapDelta(delta, length) {
  let d = delta;
  while (d > length / 2) d -= length;
  while (d < -length / 2) d += length;
  return d;
}

/**
 * Signed distance from the start line in [-length/2, length/2).
 * The starting grid (9 m behind the line) is therefore about -9.
 */
function signedFromStart(meters, length, startOffset = 0) {
  if (!length) return 0;
  let rel = (meters - startOffset) % length;
  if (rel < 0) rel += length;
  if (rel > length / 2) rel -= length;
  return rel;
}

/**
 * Track the player's continuous progress along the loop.
 * The first update() after reset() establishes the origin, so the player can
 * start anywhere (the starting grid is behind the line). After that the
 * coordinate only changes by small steps, which makes it robust to reversing,
 * off-road driving and crossing the start/finish seam.
 */
export function createLapTracker(track) {
  const length = trackLength(track);
  // Track.nearest().meters counts from sample 0; the start line sits further
  // along the loop at track.startMeters, so subtract it to get lap-relative metres.
  const startOffset = Number.isFinite(track.startMeters) ? track.startMeters : 0;
  const internal = {
    length,
    lastRel: 0,
    coord: 0, // continuous coordinate from the start line (metres)
    origin: 0,
    primed: false,
    lap: 0,
  };

  function reset(x, z) {
    internal.primed = false;
    internal.lastRel = 0;
    internal.coord = 0;
    internal.origin = 0;
    internal.lap = 0;
    if (Number.isFinite(x) && Number.isFinite(z) && length > 0) {
      const near = track.nearest(x, z);
      const rel = signedFromStart(near.meters, length, startOffset);
      internal.lastRel = rel;
      internal.coord = rel;
      internal.origin = rel;
      internal.primed = true;
    }
  }

  // Restore a continuous lap coordinate saved in a race snapshot.
  function restore(coord) {
    if (!length || !Number.isFinite(coord)) return;
    const wrapped = ((coord % length) + length) % length;
    internal.coord = coord;
    internal.lastRel = wrapped > length / 2 ? wrapped - length : wrapped;
    internal.primed = true;
    internal.lap = Math.floor(Math.max(0, coord - internal.origin) / length);
  }

  function update(x, z) {
    if (!length || !Number.isFinite(x) || !Number.isFinite(z)) return internal.coord;
    const near = track.nearest(x, z);
    const rel = signedFromStart(near.meters, length, startOffset);
    if (!internal.primed) {
      internal.lastRel = rel;
      internal.coord = rel;
      internal.origin = rel;
      internal.primed = true;
    } else {
      const delta = wrapDelta(rel - internal.lastRel, length);
      internal.coord += delta;
      internal.lastRel = rel;
    }
    // Lap count: the player starts near the end of lap 0 at the grid, so the
    // lap number counts crossings of the start line forward from the origin.
    internal.lap = Math.floor(Math.max(0, internal.coord - internal.origin) / length);
    return internal.coord;
  }

  return {
    reset,
    restore,
    update,
    get meters() {
      return internal.coord;
    },
    get lapFraction() {
      if (!length) return 0;
      return clamp(internal.coord / length, 0, 1);
    },
    get lap() {
      return internal.lap;
    },
    get length() {
      return length;
    },
  };
}

/* --------------------------------------------------------------------------
   Rival motion (pure logic, no Three.js / DOM)
   -------------------------------------------------------------------------- */

/**
 * Kinematic pace model: follows the track at `s` metres, choosing its target
 * speed from the tightest curvature in the braking lookahead window.
 */
export class RivalMotion {
  constructor({ length, spacing, curvatures, options = {} } = {}) {
    this.options = { ...RIVAL_DEFAULTS, ...options };
    this.length = length || 0;
    this.spacing = spacing || 1;
    this.curvatures = curvatures || new Float32Array(0);
    this.n = this.curvatures.length;
    this.reset(this.options.startOffsetMeters);
  }

  reset(startMeters = this.options.startOffsetMeters) {
    this.s = startMeters; // coordinate from the start line (metres)
    this.startS = startMeters;
    this.speed = 0; // m/s
    this.distance = 0; // metres travelled since reset
    this.finished = false;
    this.finishTime = 0;
    this.time = 0;
    this.steer = 0;
    this.curvature = 0;
    this._targetSpeed = 0;
    this._bumpTimer = 0;
  }

  /** The player hit this rival: lose a little speed for a short moment. */
  bump(strength = 1) {
    const k = clamp(Number.isFinite(strength) ? strength : 1, 0, 1);
    this.speed = Math.max(0, this.speed * (1 - 0.12 * k));
    this._bumpTimer = Math.max(this._bumpTimer || 0, 0.2 + 0.5 * k);
  }

  _curvatureAt(meters) {
    if (!this.n || !this.length) return 0;
    let idx = Math.floor((meters / this.length) * this.n) % this.n;
    if (idx < 0) idx += this.n;
    return this.curvatures[idx];
  }

  /** Largest absolute curvature over the lookahead window ahead of the car. */
  _curvatureAhead(speed) {
    if (!this.n || !this.length) return 0;
    const D = this.options;
    const dist = clamp(speed * D.lookaheadSec, D.lookaheadMinM, D.lookaheadMaxM);
    const steps = Math.max(1, Math.round(dist / this.spacing));
    const base = this.s;
    const stride = Math.max(1, Math.floor(steps / 10));
    let worst = 0;
    for (let k = 0; k <= steps; k += stride) {
      const c = Math.abs(this._curvatureAt(base + k * this.spacing));
      if (c > worst) worst = c;
    }
    const last = Math.abs(this._curvatureAt(base + steps * this.spacing));
    if (last > worst) worst = last;
    return worst;
  }

  /** Target speed (m/s) before rubber banding. */
  targetSpeedFor(curvature) {
    const D = this.options;
    const cruise = D.cruiseKmh / 3.6;
    const floor = cruise * D.cornerSlow;
    let corner = cruise;
    if (curvature > 1e-5) {
      corner = Math.sqrt(D.latAccel / curvature);
    }
    return clamp(corner, floor, cruise);
  }

  /**
   * Advance the rival.
   * @param {number} dt seconds (already clamped by the caller)
   * @param {number|object|null} player player progress: a number in metres
   *        (same coordinate as `s`, i.e. lapTracker.meters) or an object with
   *        `meters` / `progressMeters` / `gapMeters`. Pass null to disable
   *        rubber banding.
   */
  update(dt, player = null) {
    if (!Number.isFinite(dt) || dt <= 0) return;
    const D = this.options;
    if (this.finished) {
      // Coast gently after crossing the line.
      this.speed = Math.max(0, this.speed - 6 * dt);
      this.s += this.speed * dt * 0.35;
      this.time += dt;
      return;
    }
    this.time += dt;

    const cruise = D.cruiseKmh / 3.6;
    const ahead = this._curvatureAhead(this.speed);
    const here = Math.abs(this._curvatureAt(this.s + 3));
    const curvature = Math.max(ahead, here);
    this.curvature = curvature;

    let baseTarget = this.targetSpeedFor(curvature);

    // Rubber band relative to the player.
    const playerMeters = this._playerMeters(player);
    if (playerMeters !== null) {
      const gap = this.s - playerMeters; // positive: rival is ahead
      const D2 = D;
      if (gap > D2.rubberStartM) {
        const k = smoothstep(D2.rubberStartM, D2.rubberFullM, gap);
        baseTarget *= 1 - D2.rubberBand * k;
      } else if (gap < -D2.rubberStartM) {
        const k = smoothstep(D2.rubberStartM, D2.rubberFullM, -gap);
        baseTarget *= 1 + D2.rubberBand * k;
      }
    }
    // Never let the rubber band drag the target below a slow corner crawl.
    baseTarget = clamp(baseTarget, cruise * D.cornerSlow * 0.85, cruise * (1 + D.rubberBand));

    // Smooth target changes so the car does not brake in steps.
    this._targetSpeed = this._targetSpeed <= 0 ? baseTarget : damp(this._targetSpeed, baseTarget, 3.2, dt);

    // Longitudinal response. Just after a hit the rival holds its speed
    // instead of accelerating again, so a bump costs it a little time.
    const target = this._targetSpeed;
    if (this._bumpTimer > 0) {
      this._bumpTimer -= dt;
      this.speed = Math.min(this.speed, target);
    } else if (this.speed < target) {
      const launch = this.speed < 4 ? D.accel * 1.15 : D.accel;
      this.speed = Math.min(target, this.speed + launch * dt);
    } else {
      this.speed = Math.max(target, this.speed - D.brake * dt);
    }

    // Travel.
    const ds = this.speed * dt;
    this.s += ds;
    this.distance += ds;

    // Steering angle used only for the front wheel visuals.
    const cSigned = this._curvatureAt(this.s + 2);
    const wheelBase = 2.7;
    this.steer = damp(this.steer, clamp(cSigned * wheelBase, -0.42, 0.42), 8, dt);

    // Finish line: the rival must reach the start line after all its laps.
    const finishAt = this.length * Math.max(1, Math.floor(D.laps || 1));
    if (this.s >= finishAt) {
      this.finished = true;
      // Time is exact to the fraction of the last step.
      const overshoot = this.s - finishAt;
      const frac = ds > 1e-6 ? overshoot / ds : 0;
      this.finishTime = this.time - frac * dt;
      this.s = finishAt;
    }
  }

  _playerMeters(player) {
    if (player === null || player === undefined) return null;
    if (typeof player === 'number') return Number.isFinite(player) ? player : null;
    if (typeof player === 'object') {
      if (Number.isFinite(player.meters)) return player.meters;
      if (Number.isFinite(player.progressMeters)) return player.progressMeters;
    }
    return null;
  }
}

/** Standalone lap simulation used for tuning and tests. Returns the finish time (s). */
export function simulateRivalLap({ length, spacing, curvatures, options = {}, playerMeters = null, dt = 1 / 60, maxTime = 120 } = {}) {
  const motion = new RivalMotion({ length, spacing, curvatures, options });
  motion.reset(options.startOffsetMeters ?? RIVAL_DEFAULTS.startOffsetMeters);
  let t = 0;
  while (!motion.finished && t < maxTime) {
    motion.update(dt, typeof playerMeters === 'function' ? playerMeters(motion) : playerMeters);
    t += dt;
  }
  return { time: motion.finishTime, speedKmh: motion.speed * 3.6, steps: Math.round(t / dt), motion };
}

/* --------------------------------------------------------------------------
   Rival car visual
   -------------------------------------------------------------------------- */

// RivalMotion indexes curvatures by start-relative lap metres (s = 0 at the
// start line), but Track.curvatures starts at curve sample 0. Rotate the
// array so index 0 is the start-line sample.
function startRelativeCurvatures(track) {
  const src = track.curvatures;
  if (!src || !src.length) return src || new Float32Array(0);
  const n = src.length;
  let startIdx = Number.isFinite(track.startIndex)
    ? Math.round(track.startIndex)
    : Math.round(((track.startMeters || 0) / (track.length || 1)) * n);
  startIdx = ((startIdx % n) + n) % n;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = src[(startIdx + i) % n];
  return out;
}

export class RivalCar {
  constructor(scene, track, { spec, paintHex = 0x8a8f9c, quality = 'high', options = {} } = {}) {
    if (!scene) throw new Error('RivalCar requires a scene');
    if (!track) throw new Error('RivalCar requires a track');
    this.scene = scene;
    this.track = track;
    this.spec = spec || CAR_SPECS[0];
    this.paintHex = paintHex;
    this.quality = quality === 'low' ? 'low' : 'high';
    this.length = trackLength(track);

    this.motion = new RivalMotion({
      length: this.length,
      spacing: track.spacing,
      curvatures: startRelativeCurvatures(track),
      options: { ...RIVAL_DEFAULTS, ...(options || {}) },
    });

    this.model = createCarModel(this.spec, paintHex);
    this.group = this.model.group;
    this.group.name = `rival-${this.spec.id}`;
    this.group.rotation.order = 'YXZ';
    this.groundOffset = groundOffsetFor(this.spec);
    this.lateral = RIVAL_DEFAULTS.laneOffset;
    this.baseLateral = this.lateral;
    this._laneOffset = 0;

    // Keep the lights alive at sunset, and let the car cast a soft shadow.
    if (this.model.tailMat) this.model.tailMat.emissiveIntensity = 2.2;
    if (this.model.headMat) this.model.headMat.emissiveIntensity = 2.8;
    this._wheelSpin = 0;
    this._bob = 0;
    this._pitch = 0;
    this._roll = 0;
    this._gapMeters = null;
    this._lastPlayerMeters = null;
    this._prevSpeed = 0;

    this._applyShadows();
    scene.add(this.group);

    // Settle the wheel pivots to their rest position so the car sits properly.
    this._setWheelRest();
    this._applyPose(0);
  }

  _setWheelRest() {
    const spec = this.spec;
    const restSusp = (spec.restLength ?? 0.34) - 0.085;
    const hardpointY = spec.hardpointY ?? 0;
    for (const w of this.model.wheels || []) {
      w.pivot.position.set(w.side * this.model.halfTrack, hardpointY - restSusp, w.z);
      w.pivot.rotation.set(0, 0, 0);
    }
  }

  _applyShadows() {
    const on = this.quality === 'high';
    this.group.traverse((obj) => {
      if (obj.isMesh) {
        obj.castShadow = on;
        obj.receiveShadow = false;
      }
      if (obj.isSprite) obj.castShadow = false;
    });
  }

  setQuality(q) {
    this.quality = q === 'low' ? 'low' : 'high';
    this._applyShadows();
  }

  setVisible(v) {
    this.group.visible = !!v;
  }

  /** Place the rival at a distance along the track from the start line. */
  reset(startMeters = this.motion.options.startOffsetMeters) {
    this.motion.reset(startMeters);
    this.baseLateral = Number.isFinite(this.lateral) ? this.lateral : RIVAL_DEFAULTS.laneOffset;
    this._laneOffset = 0;
    this.lateral = this.baseLateral;
    this._wheelSpin = 0;
    this._pitch = 0;
    this._roll = 0;
    this._bob = 0;
    this._gapMeters = null;
    this._lastPlayerMeters = null;
    this._prevSpeed = 0;
    this._setWheelRest();
    this._applyPose(0);
    this.group.visible = true;
  }

  /**
   * Advance the rival and update its mesh.
   * @param {number} dt
   * @param {number} time global time for subtle body bob
   * @param {number|object|null} player player's progress (see RivalMotion.update)
   */
  update(dt, time = 0, player = null) {
    if (!this.group.visible) return;
    const clampedDt = clamp(dt, 0, 0.1);
    const playerMeters = this.motion._playerMeters(player);
    this._lastPlayerMeters = playerMeters;

    this.motion.update(clampedDt, player);

    // Line defence: the rival covers the side where a close player is behind.
    let defendTarget = 0;
    if (!this.motion.finished && playerMeters !== null && player && typeof player === 'object' && Number.isFinite(player.lateral)) {
      const gap = this.motion.s - playerMeters; // positive: rival ahead
      const D = this.motion.options;
      if (gap > 0.5 && gap < D.defendRangeM) {
        const close = 1 - clamp((gap - 0.5) / D.defendRangeM, 0, 1);
        const desired = clamp(clamp(player.lateral, -4.4, 4.4) - this.baseLateral, -D.defendShiftM, D.defendShiftM);
        defendTarget = desired * clamp(0.35 + close * 0.65, 0, 1);
      }
    }
    this._laneOffset = damp(this._laneOffset, defendTarget, this.motion.options.defendRate, clampedDt);
    this.lateral = clamp(this.baseLateral + this._laneOffset, -4.4, 4.4);
    if (playerMeters !== null) {
      this._gapMeters = this.motion.s - playerMeters;
    } else if (!this.motion.finished && this._gapMeters === null) {
      this._gapMeters = null;
    }

    const accel = (this.motion.speed - (this._prevSpeed ?? this.motion.speed)) / Math.max(clampedDt, 1e-4);
    this._prevSpeed = this.motion.speed;

    // Body attitude: squat under power, dive under braking, slight lean in corners.
    const targetPitch = clamp(-accel * 0.0035, -0.022, 0.028) * (this.motion.finished ? 0.4 : 1);
    const targetRoll = clamp(-this.motion.steer * 0.11, -0.05, 0.05);
    this._pitch = damp(this._pitch, targetPitch, 5, clampedDt);
    this._roll = damp(this._roll, targetRoll, 6, clampedDt);
    this._bob += clampedDt * (3.5 + this.motion.speed * 0.35);
    const bob = Math.sin(this._bob) * 0.004 * smoothstep(0, 12, this.motion.speed);

    // Wheel spin + front steering.
    const wheelR = this.spec.wheelRadius || 0.36;
    this._wheelSpin += (this.motion.speed / wheelR) * clampedDt;
    for (const w of this.model.wheels || []) {
      if (w.isFront) {
        w.pivot.rotation.y = this.motion.finished ? 0 : this.motion.steer;
      }
      w.spin.rotation.x = this._wheelSpin;
    }

    this._applyPose(time, bob);
  }

  _applyPose(time = 0, bob = 0) {
    const L = this.length || 1;
    const lapS = ((this.motion.s % L) + L) % L;
    const pose = this.track.poseFromStart(lapS, this.lateral);
    // Gentle drift inside the lane so the car looks alive rather than on rails.
    const sway = Math.sin(time * 0.6 + this.motion.s * 0.021) * 0.18;
    let x = pose.x;
    let z = pose.z;
    if (Math.abs(sway) > 1e-4) {
      // Lateral direction is perpendicular to travel; approximate with the yaw.
      x += Math.cos(pose.yaw) * sway;
      z -= Math.sin(pose.yaw) * sway;
    }
    this._x = x;
    this._z = z;
    this._yaw = pose.yaw;
    this.group.position.set(x, this.groundOffset + bob, z);
    this.group.rotation.y = pose.yaw;
    this.group.rotation.x = this._pitch;
    this.group.rotation.z = this._roll;
  }

  /* ----- Getters ----- */
  get s() {
    return this.motion.s;
  }
  get finished() {
    return this.motion.finished;
  }
  get finishTime() {
    return this.motion.finishTime;
  }
  get speedKmh() {
    return this.motion.speed * 3.6;
  }
  get speed() {
    return this.motion.speed;
  }
  get yaw() {
    return this._yaw ?? 0;
  }
  get position() {
    return { x: this._x ?? 0, y: this.groundOffset, z: this._z ?? 0 };
  }
  get progress01() {
    const total = this.length * Math.max(1, Math.floor(this.motion.options.laps || 1));
    return total ? clamp(this.motion.s / total, 0, 1) : 0;
  }
  /** Current lap number (1-based) for HUD or tests. */
  get lap() {
    return this.length ? Math.min(this.totalLaps, Math.max(1, Math.floor(this.motion.s / this.length) + 1)) : 1;
  }
  get totalLaps() {
    return Math.max(1, Math.floor(this.motion.options.laps || 1));
  }
  /** Lap-relative distance (0..length) for the rival's current pose. */
  get lapMeters() {
    const L = this.length || 1;
    return ((this.motion.s % L) + L) % L;
  }
  /** Total race distance of this rival in metres. */
  get finishMeters() {
    return this.length * this.totalLaps;
  }
  /** Rival minus player distance in metres (positive = rival ahead). */
  get gapMeters() {
    return this._gapMeters;
  }

  dispose() {
    this.scene.remove(this.group);
    const geos = new Set();
    const mats = new Set();
    this.group.traverse((obj) => {
      if (obj.geometry) geos.add(obj.geometry);
      if (obj.material) {
        if (Array.isArray(obj.material)) obj.material.forEach((m) => mats.add(m));
        else mats.add(obj.material);
      }
    });
    geos.forEach((g) => g.dispose());
    mats.forEach((m) => {
      if (m.map && typeof m.map.dispose === 'function') m.map.dispose();
      m.dispose();
    });
  }
}
