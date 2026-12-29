import * as THREE from 'three';
import { createCarModel } from './carModel.js';

/* ==========================================================================
   Best-time ghost car + live split delta support (Time Attack).

   Recording format (compact, integer quantised, flat "stride 5" array):
     samples = [t0, x0, y0, z0, yaw0, dt1, x1, y1, z1, yaw1, dt2, ...]
       t0   : absolute sample time in centiseconds (1/100 s)
       dtN  : time since the previous sample in centiseconds (N >= 1)
       x, z : world position in decimetres (0.1 m)
       y    : body height in decimetres (0.1 m)
       yaw  : heading in whole degrees (-180..180)
     That keeps a 45 s run at 20 Hz at roughly 15 KB of JSON.

   Splits: splits[0..8] = time when passing checkpoint gates 1..9,
           splits[9]    = finish line time (gate 0).
   ========================================================================== */

export const GHOST_STORAGE_PREFIX = 'apexdrive.ghost.v2.';

const GHOST_VERSION = 1;
const STRIDE = 5;
const MAX_GHOST_TIME = 3600; // seconds; longer runs are rejected
const MAX_SERIALIZED_CHARS = 300000;

const RAD2DEG = 180 / Math.PI;
const DEG2RAD = Math.PI / 180;

/**
 * localStorage key for the best ghost of one car on one circuit.
 * The default 'sunset' circuit keeps the legacy key so old saves still load;
 * every other circuit gets its own key.
 */
export function ghostStorageKey(carId, circuitId = 'sunset') {
  const circuitKey = circuitId === undefined || circuitId === null || circuitId === '' ? 'sunset' : String(circuitId);
  if (circuitKey === 'sunset') return `${GHOST_STORAGE_PREFIX}${String(carId)}`;
  return `${GHOST_STORAGE_PREFIX}${circuitKey}.${String(carId)}`;
}

function round(value, digits = 0) {
  const m = 10 ** digits;
  return Math.round(value * m) / m;
}

function isFiniteNumber(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

/** Wrap an angle to [-PI, PI). */
function wrapAngle(a) {
  const twoPi = Math.PI * 2;
  let r = (a + Math.PI) % twoPi;
  if (r < 0) r += twoPi;
  return r - Math.PI;
}

/** Shortest-path interpolation between two angles (radians). */
function lerpAngle(a, b, t) {
  return a + wrapAngle(b - a) * t;
}

/* --------------------------------------------------------------------------
   Recorder
   -------------------------------------------------------------------------- */

export class GhostRecorder {
  /**
   * @param {{ sampleRate?: number, maxDuration?: number }} [options]
   */
  constructor({ sampleRate = 20, maxDuration = MAX_GHOST_TIME } = {}) {
    this.sampleRate = isFiniteNumber(sampleRate) && sampleRate > 0 ? sampleRate : 20;
    this.maxDuration = isFiniteNumber(maxDuration) && maxDuration > 0 ? maxDuration : MAX_GHOST_TIME;
    this.reset();
  }

  /** Clear all recorded data. */
  reset() {
    /** @type {number[]} flat stride-5 integer samples */
    this.samples = [];
    this._lastStoredCs = -1;
    this._lastPose = null;
    /** @type {null | { v: number, time: number, splits: (number|null)[], samples: number[] }} */
    this.data = null;
  }

  _minStepCs() {
    return Math.max(1, Math.round(100 / this.sampleRate));
  }

  _pushPose(cs, pose) {
    const dt = this._lastStoredCs < 0 ? cs : cs - this._lastStoredCs;
    this.samples.push(
      dt,
      Math.round(pose.x * 10),
      Math.round(pose.y * 10),
      Math.round(pose.z * 10),
      Math.round(wrapAngle(pose.yaw) * RAD2DEG)
    );
    this._lastStoredCs = cs;
  }

  /**
   * Record one car pose. Call once per physics step with the current race time.
   * Samples are stored at about `sampleRate` per second; the first pose is kept
   * and the latest pose is always remembered so finish() can close the gap.
   *
   * @param {number} time seconds since the run started
   * @param {number} x
   * @param {number} y
   * @param {number} z
   * @param {number} yaw radians
   */
  addSample(time, x, y, z, yaw) {
    if (!isFiniteNumber(time) || !isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(z) || !isFiniteNumber(yaw)) {
      return;
    }
    if (time < 0 || time > this.maxDuration) return;
    const cs = Math.round(time * 100);
    if (this._lastStoredCs >= 0 && cs < this._lastStoredCs) return; // out-of-order / stale sample
    const pose = { x, y, z, yaw };
    this._lastPose = pose;
    if (this._lastStoredCs < 0) {
      this._pushPose(cs, pose);
      return;
    }
    if (cs - this._lastStoredCs >= this._minStepCs()) {
      this._pushPose(cs, pose);
    }
  }

  /**
   * Close the ghost and build `this.data`.
   * Appends the latest recorded pose if it is newer than the last stored sample.
   *
   * @param {number} duration run time in seconds (usually the finish time)
   * @param {Array<number|null>} [splits] [gate1..gate9, finish] times in seconds
   * @returns {{ v: number, time: number, splits: (number|null)[], samples: number[] }}
   */
  finish(duration, splits = []) {
    if (!isFiniteNumber(duration) || duration < 0) duration = 0;
    duration = Math.min(duration, this.maxDuration);
    const durCs = Math.round(duration * 100);

    if (this._lastPose) {
      if (this._lastStoredCs < 0) {
        this._pushPose(0, this._lastPose);
      } else if (durCs > this._lastStoredCs) {
        this._pushPose(durCs, this._lastPose);
      }
    }

    const cleanSplits = [];
    if (Array.isArray(splits)) {
      for (let i = 0; i < 10; i++) {
        const s = splits[i];
        cleanSplits.push(isFiniteNumber(s) && s >= 0 && s <= MAX_GHOST_TIME ? round(s, 2) : null);
      }
    }
    // Drop trailing nulls but keep positions so index === gateIndex - 1 stays valid.
    while (cleanSplits.length > 0 && cleanSplits[cleanSplits.length - 1] === null) cleanSplits.pop();

    this.data = {
      v: GHOST_VERSION,
      time: round(duration, 3),
      splits: cleanSplits,
      samples: this.samples.slice(),
    };
    return this.data;
  }
}

/* --------------------------------------------------------------------------
   Validation and serialisation
   -------------------------------------------------------------------------- */

function sanitizeSamples(samples) {
  if (!Array.isArray(samples)) return null;
  if (samples.length < STRIDE || samples.length % STRIDE !== 0) return null;
  if (samples.length > STRIDE * ((MAX_GHOST_TIME + 10) * 60)) return null;
  const out = new Array(samples.length);
  let cs = 0;
  for (let i = 0; i < samples.length; i += STRIDE) {
    const dt = samples[i];
    if (!isFiniteNumber(dt) || !Number.isInteger(dt)) return null;
    if (i === 0) {
      if (dt < 0 || dt > (MAX_GHOST_TIME + 10) * 100) return null;
      cs = dt;
    } else {
      if (dt < 0 || dt > 60000) return null;
      cs += dt;
      if (cs > (MAX_GHOST_TIME + 10) * 100) return null;
    }
    for (let k = 1; k < STRIDE; k++) {
      const v = samples[i + k];
      if (!isFiniteNumber(v) || !Number.isInteger(v)) return null;
      if (Math.abs(v) > 1e7) return null;
    }
    for (let k = 0; k < STRIDE; k++) out[i + k] = samples[i + k];
  }
  return out;
}

function sanitizeGhost(ghost) {
  if (!ghost || typeof ghost !== 'object') return null;
  if (ghost.v !== GHOST_VERSION) return null;
  if (!isFiniteNumber(ghost.time) || ghost.time < 0 || ghost.time > MAX_GHOST_TIME) return null;
  const samples = sanitizeSamples(ghost.samples);
  if (!samples) return null;
  const splits = [];
  if (ghost.splits !== undefined) {
    if (!Array.isArray(ghost.splits) || ghost.splits.length > 12) return null;
    for (const s of ghost.splits) {
      if (s === null || s === undefined) splits.push(null);
      else if (isFiniteNumber(s) && s >= 0 && s <= MAX_GHOST_TIME) splits.push(round(s, 2));
      else return null;
    }
    while (splits.length > 0 && splits[splits.length - 1] === null) splits.pop();
  }
  return { v: GHOST_VERSION, time: ghost.time, splits, samples };
}

/** True when the object looks like a valid ghost run. */
export function isValidGhost(ghost) {
  return sanitizeGhost(ghost) !== null;
}

/**
 * Serialise a ghost to a compact JSON string. Returns '' for invalid ghosts.
 * @param {object} ghost
 * @returns {string}
 */
export function serializeGhost(ghost) {
  const clean = sanitizeGhost(ghost);
  if (!clean) return '';
  try {
    return JSON.stringify(clean);
  } catch (err) {
    return '';
  }
}

/**
 * Parse a serialised ghost. Never throws; returns null for bad input.
 * @param {string} str
 * @returns {null | { v: number, time: number, splits: (number|null)[], samples: number[] }}
 */
export function deserializeGhost(str) {
  if (typeof str !== 'string' || str.length === 0 || str.length > MAX_SERIALIZED_CHARS) return null;
  try {
    return sanitizeGhost(JSON.parse(str));
  } catch (err) {
    return null;
  }
}

/* --------------------------------------------------------------------------
   Storage helpers (per car best ghost)
   -------------------------------------------------------------------------- */

function defaultStorage() {
  try {
    if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
    if (typeof globalThis !== 'undefined' && globalThis.localStorage) return globalThis.localStorage;
  } catch (err) {
    // Access to localStorage can throw in some privacy modes.
  }
  return null;
}

/**
 * Save a ghost as the best ghost for a car on a circuit.
 * Old 3-argument style saveGhost(carId, ghost, storage) still works: an
 * object in the circuitId slot is treated as the storage for 'sunset'.
 * @returns {boolean} true when stored.
 */
export function saveGhost(carId, ghost, circuitId = 'sunset', storage = defaultStorage()) {
  let circuit = circuitId;
  let store = storage;
  if (circuitId && typeof circuitId === 'object') {
    store = circuitId;
    circuit = 'sunset';
  }
  if (!store || typeof store.setItem !== 'function') return false;
  const str = serializeGhost(ghost);
  if (!str) return false;
  try {
    store.setItem(ghostStorageKey(carId, circuit), str);
    return true;
  } catch (err) {
    return false;
  }
}

/**
 * Load the best ghost for a car on a circuit, or null when none exists / it is corrupt.
 * Old 2-argument style loadGhost(carId, storage) still works: an object in the
 * circuitId slot is treated as the storage for 'sunset'.
 * @returns {null | { v: number, time: number, splits: (number|null)[], samples: number[] }}
 */
export function loadGhost(carId, circuitId = 'sunset', storage = defaultStorage()) {
  let circuit = circuitId;
  let store = storage;
  if (circuitId && typeof circuitId === 'object') {
    store = circuitId;
    circuit = 'sunset';
  }
  if (!store || typeof store.getItem !== 'function') return null;
  try {
    const raw = store.getItem(ghostStorageKey(carId, circuit));
    if (!raw) return null;
    return deserializeGhost(raw);
  } catch (err) {
    return null;
  }
}

/* --------------------------------------------------------------------------
   Playback queries
   -------------------------------------------------------------------------- */

// Absolute sample times (seconds) cached per ghost object.
const timeCache = new WeakMap();

function sampleTimes(ghost) {
  let times = timeCache.get(ghost);
  if (times) return times;
  const n = Math.floor(ghost.samples.length / STRIDE);
  times = new Float64Array(n);
  let cs = 0;
  for (let i = 0; i < n; i++) {
    cs += ghost.samples[i * STRIDE];
    times[i] = cs / 100;
  }
  timeCache.set(ghost, times);
  return times;
}

/**
 * Interpolated ghost pose at a given race time.
 * Yaw uses shortest-angle interpolation; positions use linear interpolation.
 * Returns null when there is no usable ghost or the run is long over.
 *
 * @param {object} ghost
 * @param {number} time seconds since the run started
 * @returns {null | { x: number, y: number, z: number, yaw: number }}
 */
export function ghostPoseAt(ghost, time) {
  if (!ghost || !Array.isArray(ghost.samples) || ghost.samples.length < STRIDE) return null;
  if (!isFiniteNumber(time)) return null;
  if (!isFiniteNumber(ghost.time)) return null;
  if (time > ghost.time + 0.5) return null;

  const samples = ghost.samples;
  const n = Math.floor(samples.length / STRIDE);
  const times = sampleTimes(ghost);

  const poseAt = (i) => {
    const o = i * STRIDE;
    return {
      x: samples[o + 1] / 10,
      y: samples[o + 2] / 10,
      z: samples[o + 3] / 10,
      yaw: samples[o + 4] * DEG2RAD,
    };
  };

  if (time <= times[0]) return poseAt(0);
  if (time >= times[n - 1]) return poseAt(n - 1);

  // Binary search for the segment that contains `time`.
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (times[mid] <= time) lo = mid;
    else hi = mid;
  }
  const t0 = times[lo];
  const t1 = times[hi];
  const k = t1 > t0 ? (time - t0) / (t1 - t0) : 0;
  const a = poseAt(lo);
  const b = poseAt(hi);
  return {
    x: a.x + (b.x - a.x) * k,
    y: a.y + (b.y - a.y) * k,
    z: a.z + (b.z - a.z) * k,
    yaw: lerpAngle(a.yaw, b.yaw, k),
  };
}

/**
 * Live split delta against the ghost.
 *
 * @param {object} ghost
 * @param {number} gateIndex 1..9 for checkpoints, 10 or 0 for the finish line
 * @param {number} currentTime current race time in seconds
 * @returns {null | number} currentTime - ghost split, or null when unknown
 */
export function ghostSplitDelta(ghost, gateIndex, currentTime) {
  if (!ghost || !Array.isArray(ghost.splits)) return null;
  if (!isFiniteNumber(gateIndex) || !isFiniteNumber(currentTime)) return null;
  const gate = gateIndex === 0 ? 10 : gateIndex;
  if (gate < 1 || gate > 10) return null;
  const split = ghost.splits[gate - 1];
  if (!isFiniteNumber(split)) return null;
  return currentTime - split;
}

/**
 * Format a split delta for the HUD: "+0.42", "-1.05", "0.00".
 * @param {number} seconds
 * @returns {string}
 */
export function formatGhostDelta(seconds) {
  if (!isFiniteNumber(seconds)) return '';
  if (Math.abs(seconds) < 0.005) return '0.00';
  return `${seconds > 0 ? '+' : '-'}${Math.abs(seconds).toFixed(2)}`;
}

/* --------------------------------------------------------------------------
   Ghost car view (hologram)
   -------------------------------------------------------------------------- */

/**
 * Translucent hologram copy of a car, driven by ghostPoseAt().
 * Visual only: no physics body, no shadows, no lights.
 */
export class GhostView {
  /**
   * @param {THREE.Scene} scene
   * @param {object} spec entry from CAR_SPECS
   * @param {number} paintHex paint colour of the recorded car
   * @param {{ quality?: 'high' | 'low' }} [options]
   */
  constructor(scene, spec, paintHex, { quality = 'high' } = {}) {
    this.scene = scene;
    this.spec = spec;
    this.quality = quality;
    this.disposed = false;
    this._materials = [];
    this._geometries = new Set();
    this._visible = false;

    const model = createCarModel(spec, paintHex);
    this.model = model;
    const group = model.group;
    this.group = group;
    group.name = 'ghost-car';

    // Soft cyan hologram material. Unlit, transparent and without depth writes
    // so it reads as a ghost over both the dark road and the bright sky.
    const ghostMat = new THREE.MeshBasicMaterial({
      color: 0xaeeaff,
      transparent: true,
      opacity: quality === 'low' ? 0.4 : 0.32,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
      fog: false,
      blending: THREE.NormalBlending,
    });
    this.material = ghostMat;
    this._materials.push(ghostMat);

    const oldMaterials = new Set();
    const texturesToDispose = new Set();
    group.traverse((obj) => {
      if (obj.isMesh) {
        const mat = obj.material;
        const isDecal = mat && (mat.polygonOffset || mat.map) && mat.depthWrite === false;
        if (isDecal) {
          // Flat alpha decals would show as solid rectangles on a hologram.
          obj.visible = false;
          return;
        }
        if (mat) {
          if (Array.isArray(mat)) mat.forEach((m) => oldMaterials.add(m));
          else oldMaterials.add(mat);
        }
        obj.material = ghostMat;
        obj.castShadow = false;
        obj.receiveShadow = false;
        obj.renderOrder = 5;
        obj.frustumCulled = true;
        if (obj.geometry) this._geometries.add(obj.geometry);
      } else if (obj.isLight || obj.isSprite) {
        obj.visible = false;
      }
    });

    // The player model relies on Car.syncVisuals() to place the wheels. Do it
    // once here at rest height so the ghost wheels sit in their arches.
    const hardpointY = spec.hardpointY ?? 0;
    const restSusp = (spec.restLength ?? 0.34) - 0.085;
    for (const w of model.wheels || []) {
      w.pivot.position.set(w.side * model.halfTrack, hardpointY - restSusp, w.z);
      w.pivot.rotation.set(0, 0, 0);
    }
    /** Car body height at rest (matches Vehicle.restHeight). */
    this.restHeight = (spec.wheelRadius ?? 0.36) + restSusp - hardpointY;

    // Free the unused paint/glass/trim materials created by createCarModel.
    oldMaterials.forEach((m) => {
      if (!m || m === ghostMat) return;
      if (m.map) texturesToDispose.add(m.map);
      try {
        m.dispose();
      } catch (err) {
        /* ignore */
      }
    });
    texturesToDispose.forEach((t) => {
      try {
        t.dispose();
      } catch (err) {
        /* ignore */
      }
    });

    group.visible = false;
    group.position.set(0, this.restHeight, 0);
    group.rotation.set(0, 0, 0);
    if (scene && typeof scene.add === 'function') scene.add(group);
  }

  /** Show or hide the ghost car. */
  setVisible(visible) {
    if (this.disposed) return;
    this._visible = !!visible;
    this.group.visible = this._visible;
  }

  /**
   * Move the ghost car. `y` defaults to the car's rest body height when omitted
   * or not finite; yaw is in radians.
   */
  setPose(x, y, z, yaw) {
    if (this.disposed) return;
    if (!isFiniteNumber(x) || !isFiniteNumber(z)) return;
    const py = isFiniteNumber(y) ? y : this.restHeight;
    const pyaw = isFiniteNumber(yaw) ? yaw : 0;
    this.group.position.set(x, py, z);
    this.group.rotation.set(0, pyaw, 0);
  }

  /** Current world position of the ghost (for markers / debugging). */
  getPosition(out = new THREE.Vector3()) {
    return out.copy(this.group.position);
  }

  /** Remove the ghost from the scene and release GPU resources. */
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    if (this.scene && this.group && typeof this.scene.remove === 'function') {
      this.scene.remove(this.group);
    }
    // Also collect the hidden decal meshes and any material/texture left on
    // the group (the decal alpha maps are per-model textures).
    const mats = new Set(this._materials);
    const texs = new Set();
    this.group.traverse((obj) => {
      if (obj.geometry) this._geometries.add(obj.geometry);
      if (obj.material) {
        const list = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of list) {
          if (!m) continue;
          if (m.map) texs.add(m.map);
          mats.add(m);
        }
      }
    });
    this._geometries.forEach((g) => {
      try {
        g.dispose();
      } catch (err) {
        /* ignore */
      }
    });
    this._geometries.clear();
    mats.forEach((m) => {
      try {
        m.dispose();
      } catch (err) {
        /* ignore */
      }
    });
    texs.forEach((t) => {
      try {
        t.dispose();
      } catch (err) {
        /* ignore */
      }
    });
    this._materials.length = 0;
    this.group.visible = false;
  }
}
