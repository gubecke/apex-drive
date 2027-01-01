import * as THREE from 'three';
import { clamp } from './utils.js';
import { ROAD_HALF } from './track.js';

/**
 * Free Roam goals for APEX DRIVE.
 *
 * Adds three kinds of objectives on the active circuit:
 *   - drift zones on corners (accumulate drift score inside the zone)
 *   - speed traps on straights (top speed measured between the arches)
 *   - collectible Sun Coins placed off-road along the lap
 *
 * The goal layout is per circuit and comes from the `layout` option:
 *   { zones: [{ id, name, s0, s1, target }],
 *     traps: [{ id, name, s0, s1, thresholds: { gold, silver, bronze } }],
 *     coins: [{ offset, lateral }] }
 * Without a layout the class falls back to the original Sunset Circuit
 * defaults (DRIFT_ZONES, SPEED_TRAPS, COIN_SPOTS): 3 drift zones, 3 speed
 * traps and 12 Sun Coins. All counts come from the arrays themselves.
 *
 * All positions are defined as lap offsets (metres from the start line) and
 * lateral offsets, then resolved with track.poseFromStart() so they follow
 * whichever circuit is loaded automatically.
 *
 * The class is purely visual + logical: it never awards style points or plays
 * sounds. main.js reads the returned events and updates the HUD / audio / save.
 *
 * Events returned by update(dt, time, info):
 *   { type: 'driftZoneStart', id, name, target }
 *   { type: 'driftZoneProgress', id, name, score, target, reached: true }
 *   { type: 'driftZone', id, name, score, target, best, isNewBest, completed }
 *   { type: 'speedTrap', id, name, speedKmh, grade, best, bestGrade, isNewBest }
 *   { type: 'coin', id, coinId, collected, count, total, allCollected }
 *     (collected === count === number of coins collected so far)
 *
 * update() also accepts `info.rel` (relative lap offset in metres) or
 * `info.near` (a Track.nearest() result) to skip the internal nearest() call.
 */

const HAS_DOM = typeof document !== 'undefined' && typeof document.createElement === 'function';

export const GOAL_DEFAULTS = {
  // Shared marker layout
  archHalfWidth: ROAD_HALF + 1.35,
  // Drift zones
  driftGraceSec: 1.2,
  driftScoreRate: 1.6,
  driftSlipDivisor: 7.5,
  driftSlipMin: 0.2,
  driftSlipMax: 1.3,
  // Speed traps
  trapMinSpeedKmh: 20,
  // Sun Coins
  coinRadius: 3.4,
  coinBaseY: 1.0,
  coinBob: 0.16,
  coinCollectAnim: 0.32,
};

// Lap offsets (metres from the start line) and lateral offsets (positive =
// left of the direction of travel).
export const DRIFT_ZONES = [
  { id: 'sweeper', name: 'SUNSET SWEEPER', s0: 105, s1: 185, target: 200 },
  { id: 'hairpin', name: 'PALM HAIRPIN', s0: 462, s1: 508, target: 120 },
  { id: 'final', name: 'FINAL BEND', s0: 862, s1: 930, target: 180 },
];

export const SPEED_TRAPS = [
  { id: 'start', name: 'START STRAIGHT', s0: 4, s1: 78, thresholds: { gold: 110, silver: 100, bronze: 88 } },
  { id: 'coast', name: 'COAST ROAD', s0: 772, s1: 856, thresholds: { gold: 136, silver: 124, bronze: 110 } },
  { id: 'coral', name: 'CORAL RUN', s0: 248, s1: 304, thresholds: { gold: 134, silver: 122, bronze: 108 } },
];

// (lap offset, lateral). Shoulder coins sit at ~8.3 m from the centre line
// (just past the kerb); three "explorer" coins sit further out on the grass.
export const COIN_SPOTS = [
  { offset: 30, lateral: -8.2 },
  { offset: 70, lateral: 8.3 },
  { offset: 112, lateral: -8.3 },
  { offset: 140, lateral: 8.3 },
  { offset: 222, lateral: 14.5 },
  { offset: 262, lateral: -8.3 },
  { offset: 330, lateral: -8.3 },
  { offset: 440, lateral: -15.0 },
  { offset: 520, lateral: 8.3 },
  { offset: 580, lateral: -8.4 },
  { offset: 700, lateral: -15.0 },
  { offset: 815, lateral: 8.3 },
];

const GRADES = ['none', 'bronze', 'silver', 'gold'];
const GRADE_RANK = { none: 0, bronze: 1, silver: 2, gold: 3 };

const DRIFT_ACCENT = '#57e3d2';
const TRAP_ACCENT = '#ffb347';

/* --------------------------------------------------------------------------
   Canvas textures (browser only; skipped in Node tests)
   -------------------------------------------------------------------------- */

function roundRectPath(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.closePath();
}

function createLabelTexture(title, subtitle, accent) {
  if (!HAS_DOM) return null;
  try {
    const W = 640;
    const H = 160;
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    // Dark glass panel with an accent border.
    roundRectPath(ctx, 10, 10, W - 20, H - 20, 28);
    ctx.fillStyle = 'rgba(6, 10, 19, 0.80)';
    ctx.fill();
    ctx.lineWidth = 5;
    ctx.strokeStyle = accent;
    ctx.stroke();

    // Accent bar on the left edge.
    ctx.fillStyle = accent;
    roundRectPath(ctx, 24, 34, 10, H - 68, 5);
    ctx.fill();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '900 52px "Arial Black", "Helvetica Neue", Arial, sans-serif';
    ctx.fillStyle = '#ffffff';
    ctx.fillText(title, W / 2 + 6, 62, W - 90);
    ctx.font = '700 25px "Helvetica Neue", Arial, sans-serif';
    ctx.fillStyle = accent;
    ctx.fillText(subtitle, W / 2 + 6, 112, W - 90);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  } catch (err) {
    return null;
  }
}

function createGlowTexture() {
  if (!HAS_DOM) return null;
  try {
    const S = 96;
    const canvas = document.createElement('canvas');
    canvas.width = S;
    canvas.height = S;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    const g = ctx.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.22, 'rgba(255,255,255,0.72)');
    g.addColorStop(0.55, 'rgba(255,255,255,0.2)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, S, S);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  } catch (err) {
    return null;
  }
}

function gradeForSpeed(speedKmh, thresholds) {
  if (speedKmh >= thresholds.gold) return 'gold';
  if (speedKmh >= thresholds.silver) return 'silver';
  if (speedKmh >= thresholds.bronze) return 'bronze';
  return 'none';
}

function relativeOffset(track, meters) {
  const L = track.length || 1;
  return (((meters - (track.startMeters || 0)) % L) + L) % L;
}

/* --------------------------------------------------------------------------
   IslandGoals
   -------------------------------------------------------------------------- */

export class IslandGoals {
  constructor(scene, track, { quality = 'high', layout = null } = {}) {
    this.scene = scene;
    this.track = track;
    this.quality = quality === 'low' ? 'low' : 'high';
    this.active = true;

    // Per-circuit goals: use the layout when given, else the Sunset defaults.
    const zoneDefs = layout && Array.isArray(layout.zones) && layout.zones.length ? layout.zones : DRIFT_ZONES;
    const trapDefs = layout && Array.isArray(layout.traps) && layout.traps.length ? layout.traps : SPEED_TRAPS;
    const coinDefs = layout && Array.isArray(layout.coins) && layout.coins.length ? layout.coins : COIN_SPOTS;

    this.group = new THREE.Group();
    this.group.name = 'island-goals';

    this._geos = new Set();
    this._mats = new Set();
    this._texs = new Set();
    this._lowSprites = [];
    this._time = 0;

    this._initAssets();

    this._zones = zoneDefs.map((def, i) => this._buildZone(def, i));
    this._traps = trapDefs.map((def, i) => this._buildTrap(def, i));
    this._coins = coinDefs.map((def, i) => this._buildCoin(def, i));

    if (scene && typeof scene.add === 'function') scene.add(this.group);
    if (this.quality === 'low') this.setQuality('low');
  }

  /* ----------------------------- assets -------------------------------- */

  _geo(g) {
    this._geos.add(g);
    return g;
  }

  _mat(m) {
    this._mats.add(m);
    return m;
  }

  _tex(t) {
    if (t) this._texs.add(t);
    return t;
  }

  _initAssets() {
    // Light pylon geometry (unit height, scaled per arch).
    this._postGeo = this._geo(new THREE.CylinderGeometry(0.07, 0.105, 1, 8, 1, false).translate(0, 0.5, 0));
    this._barGeo = this._geo(new THREE.BoxGeometry(1, 1, 1));

    // Sun Coin geometry: upright torus rim with a solid centre disc.
    this._coinRimGeo = this._geo(new THREE.TorusGeometry(0.52, 0.145, 10, 24));
    this._coinDiscGeo = this._geo(new THREE.CylinderGeometry(0.37, 0.37, 0.12, 20));
    this._coinDiscGeo.rotateX(Math.PI / 2);

    this._coinMat = this._mat(
      new THREE.MeshStandardMaterial({
        color: 0xffc94a,
        metalness: 0.85,
        roughness: 0.28,
        emissive: 0xff9b2f,
        emissiveIntensity: 0.55,
        envMapIntensity: 1.1,
      })
    );
    this._coinDiscMat = this._mat(
      new THREE.MeshStandardMaterial({
        color: 0xfff0b8,
        metalness: 0.7,
        roughness: 0.34,
        emissive: 0xffb23d,
        emissiveIntensity: 0.75,
        envMapIntensity: 1.0,
      })
    );

    this._glowTex = this._tex(createGlowTexture());
    if (this._glowTex) {
      this._coinHaloMat = this._mat(
        new THREE.SpriteMaterial({
          map: this._glowTex,
          color: 0xffc24a,
          transparent: true,
          opacity: 0.5,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          toneMapped: false,
        })
      );
    } else {
      this._coinHaloMat = null;
    }
  }

  /* ----------------------------- builders ------------------------------ */

  /**
   * Build a light arch across the road at a lap offset.
   * Local +X is track-left, local +Z is the direction of travel.
   */
  _buildArch(pose, opts) {
    const D = GOAL_DEFAULTS;
    const halfW = D.archHalfWidth;
    const g = new THREE.Group();
    g.position.set(pose.x, 0, pose.z);
    g.rotation.y = pose.yaw || 0;

    const postMat = this._mat(
      new THREE.MeshStandardMaterial({
        color: opts.postColor,
        emissive: opts.postEmissive,
        emissiveIntensity: 1.5,
        roughness: 0.42,
        metalness: 0.35,
      })
    );

    for (const side of [-1, 1]) {
      const post = new THREE.Mesh(this._postGeo, postMat);
      post.position.set(side * halfW, 0, 0);
      post.scale.set(1.25, opts.height, 1.25);
      g.add(post);

      // Small glowing collar near the top of each pylon.
      const collar = new THREE.Mesh(this._barGeo, postMat);
      collar.position.set(side * halfW, opts.height * 0.82, 0);
      collar.scale.set(0.34, 0.09, 0.34);
      g.add(collar);
    }

    const barMat = this._mat(
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(opts.color).multiplyScalar(1.5),
        transparent: true,
        opacity: opts.barOpacity,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false,
        fog: false,
      })
    );
    const bar = new THREE.Mesh(this._barGeo, barMat);
    bar.position.set(0, opts.height, 0);
    bar.scale.set(halfW * 2 + 0.24, 0.11, 0.11);
    g.add(bar);

    // Soft beacon glow at the top bar centre (entry arches only).
    if (opts.glow > 0 && this._glowTex) {
      const haloMat = this._mat(
        new THREE.SpriteMaterial({
          map: this._glowTex,
          color: opts.color,
          transparent: true,
          opacity: opts.glow,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          toneMapped: false,
        })
      );
      const halo = new THREE.Sprite(haloMat);
      halo.position.set(0, opts.height, 0);
      halo.scale.set(6.2, 6.2, 1);
      halo.renderOrder = 4;
      g.add(halo);
      this._lowSprites.push(halo);
    }

    this.group.add(g);
    return { group: g, postMat, barMat };
  }

  /** Floating billboard label centred above a road position. */
  _buildLabel(pose, y, title, subtitle, accent, widthMeters) {
    const tex = this._tex(createLabelTexture(title, subtitle, accent));
    if (!tex) return null;
    const mat = this._mat(
      new THREE.SpriteMaterial({
        map: tex,
        transparent: true,
        depthWrite: false,
        toneMapped: false,
      })
    );
    const sprite = new THREE.Sprite(mat);
    sprite.position.set(pose.x, y, pose.z);
    sprite.scale.set(widthMeters, widthMeters * 0.25, 1);
    sprite.renderOrder = 6;
    this.group.add(sprite);
    return sprite;
  }

  _buildZone(def, index) {
    const entryPose = this.track.poseFromStart(def.s0, 0);
    const exitPose = this.track.poseFromStart(def.s1, 0);

    const entryArch = this._buildArch(entryPose, {
      height: 4.7,
      color: 0x57e3d2,
      postColor: 0x0d2a2c,
      postEmissive: 0x3fd9c9,
      barOpacity: 0.62,
      glow: 0.3,
    });
    const exitArch = this._buildArch(exitPose, {
      height: 4.1,
      color: 0x57e3d2,
      postColor: 0x0d2a2c,
      postEmissive: 0x3fd9c9,
      barOpacity: 0.46,
      glow: 0,
    });
    const label = this._buildLabel(
      entryPose,
      4.7 + 1.2,
      'DRIFT ZONE',
      `${def.name} · ${def.target} PTS`,
      DRIFT_ACCENT,
      8.8
    );

    return {
      id: def.id,
      name: def.name,
      s0: def.s0,
      s1: def.s1,
      target: def.target,
      index,
      // Session state
      active: false,
      inside: false,
      score: 0,
      grace: 0,
      time: 0,
      reached: false,
      completed: false,
      // Persistent best (filled by loadSave)
      best: 0,
      // Visuals
      entryArch,
      exitArch,
      label,
    };
  }

  _buildTrap(def, index) {
    const entryPose = this.track.poseFromStart(def.s0, 0);
    const exitPose = this.track.poseFromStart(def.s1, 0);

    const entryArch = this._buildArch(entryPose, {
      height: 4.4,
      color: 0xffb347,
      postColor: 0x2c1c0c,
      postEmissive: 0xff9a3a,
      barOpacity: 0.6,
      glow: 0.28,
    });
    const exitArch = this._buildArch(exitPose, {
      height: 3.2,
      color: 0xffb347,
      postColor: 0x2c1c0c,
      postEmissive: 0xff9a3a,
      barOpacity: 0.42,
      glow: 0,
    });
    const label = this._buildLabel(
      entryPose,
      4.4 + 1.15,
      'SPEED TRAP',
      `${def.name} · GOLD ${def.thresholds.gold} KM/H`,
      TRAP_ACCENT,
      8.4
    );

    return {
      id: def.id,
      name: def.name,
      s0: def.s0,
      s1: def.s1,
      thresholds: { ...def.thresholds },
      index,
      // Session state
      inside: false,
      entered: false,
      topSpeed: 0,
      // Persistent bests (filled by loadSave)
      best: 0,
      grade: 'none',
      // Visuals
      entryArch,
      exitArch,
      label,
    };
  }

  _buildCoin(def, index) {
    const id = index + 1;
    const pose = this.track.poseFromStart(def.offset, def.lateral);
    const D = GOAL_DEFAULTS;
    const g = new THREE.Group();
    g.name = `goal-coin-${id}`;
    g.position.set(pose.x, D.coinBaseY, pose.z);

    const rim = new THREE.Mesh(this._coinRimGeo, this._coinMat);
    rim.castShadow = false;
    g.add(rim);
    const disc = new THREE.Mesh(this._coinDiscGeo, this._coinDiscMat);
    disc.castShadow = false;
    g.add(disc);

    let halo = null;
    if (this._coinHaloMat) {
      halo = new THREE.Sprite(this._coinHaloMat);
      halo.scale.set(2.9, 2.9, 1);
      halo.renderOrder = 5;
      g.add(halo);
      this._lowSprites.push(halo);
    }

    this.group.add(g);
    return {
      id,
      offset: def.offset,
      lateral: def.lateral,
      x: pose.x,
      z: pose.z,
      baseY: D.coinBaseY,
      phase: index * 1.37,
      collected: false,
      collectT: -1,
      group: g,
      halo,
    };
  }

  /* ------------------------------ public ------------------------------- */

  setActive(on) {
    const next = !!on;
    this.active = next;
    this.group.visible = next;
    if (!next) {
      // Cancel any live attempts without emitting events.
      for (const z of this._zones) {
        z.active = false;
        z.inside = false;
        z.score = 0;
        z.grace = 0;
        z.time = 0;
        z.reached = false;
      }
      for (const t of this._traps) {
        t.inside = false;
        t.entered = false;
        t.topSpeed = 0;
      }
    }
  }

  setQuality(q) {
    this.quality = q === 'low' ? 'low' : 'high';
    const hide = this.quality === 'low';
    for (const sprite of this._lowSprites) sprite.visible = !hide;
  }

  resetSession({ coins = false } = {}) {
    for (const z of this._zones) {
      z.active = false;
      z.inside = false;
      z.score = 0;
      z.grace = 0;
      z.time = 0;
      z.reached = false;
      z.completed = false;
    }
    for (const t of this._traps) {
      t.inside = false;
      t.entered = false;
      t.topSpeed = 0;
    }
    if (coins) {
      for (const c of this._coins) {
        c.collected = false;
        c.collectT = -1;
        c.group.visible = true;
        c.group.scale.setScalar(1);
        c.group.position.y = c.baseY;
      }
    }
  }

  _coinCount() {
    let n = 0;
    for (const c of this._coins) if (c.collected) n += 1;
    return n;
  }

  _animate(dt, time) {
    this._time = time;

    for (let i = 0; i < this._zones.length; i++) {
      const z = this._zones[i];
      const pulse = 0.78 + 0.22 * Math.sin(time * 4.2 + i * 1.7);
      const level = z.active ? 1.35 : z.completed ? 0.9 : 1;
      z.entryArch.barMat.opacity = clamp(0.62 * pulse * level, 0, 1);
      z.exitArch.barMat.opacity = clamp(0.44 * pulse * level, 0, 1);
      z.entryArch.postMat.emissiveIntensity = 1.5 + (z.active ? 0.9 * pulse : 0);
    }

    for (let i = 0; i < this._traps.length; i++) {
      const t = this._traps[i];
      const pulse = 0.78 + 0.22 * Math.sin(time * 5.1 + i * 2.1);
      const level = t.inside ? 1.4 : 1;
      t.entryArch.barMat.opacity = clamp(0.6 * pulse * level, 0, 1);
      t.exitArch.barMat.opacity = clamp(0.42 * pulse * level, 0, 1);
      t.entryArch.postMat.emissiveIntensity = 1.5 + (t.inside ? 0.8 * pulse : 0);
    }

    const D = GOAL_DEFAULTS;
    for (const c of this._coins) {
      if (c.collected) {
        if (c.collectT >= 0) {
          c.collectT += dt;
          const k = c.collectT / D.coinCollectAnim;
          if (k >= 1) {
            c.collectT = -1;
            c.group.visible = false;
          } else {
            c.group.scale.setScalar(1 + k);
            c.group.position.y = c.baseY + k * 1.1;
            c.group.rotation.y += dt * 14;
          }
        }
        continue;
      }
      c.group.rotation.y = time * 2.3 + c.phase;
      c.group.position.y = c.baseY + Math.sin(time * 1.7 + c.phase) * D.coinBob;
    }
  }

  /**
   * Advance goals and visuals by dt seconds.
   * @param {number} dt frame delta in seconds
   * @param {number} time elapsed time in seconds (for animations)
   * @param {{x:number,z:number,speedKmh?:number,lateralSpeed?:number,drifting?:boolean,rel?:number,near?:object}} info
   * @returns {Array<object>} events for this frame
   */
  update(dt, time, info) {
    const events = [];
    const step = clamp(Number.isFinite(dt) ? dt : 0, 0, 0.1);
    const t = Number.isFinite(time) ? time : this._time + step;

    this._animate(step, t);

    if (!this.active) return events;
    if (!info || !Number.isFinite(info.x) || !Number.isFinite(info.z)) return events;

    const D = GOAL_DEFAULTS;
    const speed = Math.max(0, Number.isFinite(info.speedKmh) ? info.speedKmh : 0);
    const lat = Number.isFinite(info.lateralSpeed) ? info.lateralSpeed : 0;

    // Relative lap offset from the start line.
    const track = this.track;
    let rel;
    if (Number.isFinite(info.rel)) {
      rel = relativeOffset(track, (track.startMeters || 0) + info.rel);
    } else if (info.near && Number.isFinite(info.near.meters)) {
      rel = relativeOffset(track, info.near.meters);
    } else {
      const near = track.nearest(info.x, info.z);
      rel = relativeOffset(track, near.meters);
    }

    // --- Sun Coins ---
    const coinR2 = D.coinRadius * D.coinRadius;
    for (const c of this._coins) {
      if (c.collected) continue;
      const dx = info.x - c.x;
      const dz = info.z - c.z;
      if (dx * dx + dz * dz <= coinR2) {
        c.collected = true;
        c.collectT = 0;
        const count = this._coinCount();
        const total = this._coins.length;
        events.push({
          type: 'coin',
          id: c.id,
          coinId: c.id,
          collected: count,
          count,
          total,
          allCollected: count === total,
          x: c.x,
          z: c.z,
        });
      }
    }

    // --- Drift zones ---
    const driftingNow =
      info.drifting !== undefined ? !!info.drifting : Math.abs(lat) > 2.2 && speed > 30;

    for (const z of this._zones) {
      const inside = rel >= z.s0 && rel <= z.s1;
      z.inside = inside;

      if (!z.active) {
        if (inside && driftingNow) {
          z.active = true;
          z.score = 0;
          z.grace = 0;
          z.time = 0;
          z.reached = false;
          events.push({ type: 'driftZoneStart', id: z.id, name: z.name, target: z.target });
        }
        continue;
      }

      if (inside && driftingNow) {
        z.grace = 0;
        z.time += step;
        const slip = clamp(Math.abs(lat) / D.driftSlipDivisor, D.driftSlipMin, D.driftSlipMax);
        z.score += Math.max(0, speed) * slip * D.driftScoreRate * step;
        if (!z.reached && z.score >= z.target) {
          z.reached = true;
          events.push({
            type: 'driftZoneProgress',
            id: z.id,
            name: z.name,
            score: Math.floor(z.score),
            target: z.target,
            reached: true,
          });
        }
      } else {
        z.grace += step;
      }

      const leftZone = !inside;
      const stopped = z.grace > D.driftGraceSec;
      if (leftZone || stopped) {
        const ev = this._finishDrift(z);
        if (ev) events.push(ev);
      }
    }

    // --- Speed traps ---
    for (const tr of this._traps) {
      const inside = rel >= tr.s0 && rel <= tr.s1;
      if (inside) {
        if (!tr.inside) {
          tr.inside = true;
          tr.entered = true;
          tr.topSpeed = 0;
        }
        if (speed > tr.topSpeed) tr.topSpeed = speed;
      } else if (tr.inside) {
        tr.inside = false;
        const topped = tr.topSpeed;
        const entered = tr.entered;
        tr.topSpeed = 0;
        tr.entered = false;
        if (entered && topped >= D.trapMinSpeedKmh) {
          const speedKmh = Math.round(topped);
          const grade = gradeForSpeed(speedKmh, tr.thresholds);
          const isNewBest = speedKmh > tr.best;
          if (isNewBest) tr.best = speedKmh;
          if (GRADE_RANK[grade] > GRADE_RANK[tr.grade]) tr.grade = grade;
          events.push({
            type: 'speedTrap',
            id: tr.id,
            name: tr.name,
            speedKmh,
            grade,
            best: tr.best,
            bestGrade: tr.grade,
            isNewBest,
          });
        }
      }
    }

    return events;
  }

  _finishDrift(z) {
    const score = Math.floor(z.score);
    z.active = false;
    z.grace = 0;
    z.time = 0;
    z.reached = false;
    z.score = 0;
    if (score <= 0) return null;
    const completed = score >= z.target;
    const isNewBest = score > z.best;
    if (isNewBest) z.best = score;
    if (completed) z.completed = true;
    return {
      type: 'driftZone',
      id: z.id,
      name: z.name,
      score,
      target: z.target,
      best: z.best,
      isNewBest,
      completed,
    };
  }

  /* ------------------------------ state -------------------------------- */

  get state() {
    const collected = this._coinCount();
    return {
      active: this.active,
      coins: this._coins.map((c) => ({ id: c.id, collected: c.collected })),
      coinsCollected: collected,
      coinTotal: this._coins.length,
      allCoins: collected === this._coins.length,
      zones: this._zones.map((z) => ({
        id: z.id,
        name: z.name,
        active: z.active,
        inside: z.inside,
        score: Math.floor(z.score),
        target: z.target,
        completed: z.completed,
        best: z.best,
      })),
      traps: this._traps.map((t) => ({
        id: t.id,
        name: t.name,
        best: t.best,
        grade: t.grade,
        inside: t.inside,
        topSpeed: Math.round(t.topSpeed),
      })),
    };
  }

  /** Remaining Free Roam objectives with world positions, for the minimap. */
  mapMarkers() {
    const out = [];
    for (const c of this._coins) {
      if (!c.collected) out.push({ kind: 'coin', x: c.x, z: c.z });
    }
    for (const z of this._zones) {
      if (z.completed) continue;
      const p = this.track.poseFromStart((z.s0 + z.s1) * 0.5, 0);
      out.push({ kind: 'zone', x: p.x, z: p.z });
    }
    for (const t of this._traps) {
      const p = this.track.poseFromStart((t.s0 + t.s1) * 0.5, 0);
      out.push({ kind: 'trap', x: p.x, z: p.z });
    }
    return out;
  }

  getSave() {
    const save = { v: 1, coins: [], drift: {}, traps: {} };
    for (const c of this._coins) if (c.collected) save.coins.push(c.id);
    for (const z of this._zones) if (z.best > 0) save.drift[z.id] = z.best;
    for (const t of this._traps) {
      if (t.best > 0 || t.grade !== 'none') save.traps[t.id] = { best: t.best, grade: t.grade };
    }
    return save;
  }

  loadSave(save) {
    // Reset to a clean slate first.
    for (const c of this._coins) {
      c.collected = false;
      c.collectT = -1;
      c.group.visible = true;
      c.group.scale.setScalar(1);
      c.group.position.y = c.baseY;
    }
    for (const z of this._zones) z.best = 0;
    for (const t of this._traps) {
      t.best = 0;
      t.grade = 'none';
    }
    if (!save || typeof save !== 'object') return;

    if (Array.isArray(save.coins)) {
      for (const raw of save.coins) {
        const id = Number(raw);
        const c = this._coins.find((coin) => coin.id === id);
        if (!c) continue;
        c.collected = true;
        c.collectT = -1;
        c.group.visible = false;
      }
    }
    if (save.drift && typeof save.drift === 'object') {
      for (const z of this._zones) {
        const v = Number(save.drift[z.id]);
        if (Number.isFinite(v) && v > 0) z.best = Math.min(10_000_000, Math.floor(v));
      }
    }
    if (save.traps && typeof save.traps === 'object') {
      for (const t of this._traps) {
        const rec = save.traps[t.id];
        if (!rec || typeof rec !== 'object') continue;
        const best = Number(rec.best);
        if (Number.isFinite(best) && best > 0) t.best = Math.min(999, Math.round(best));
        if (typeof rec.grade === 'string' && GRADES.includes(rec.grade)) t.grade = rec.grade;
      }
    }
    // Keep the low-quality setting applied to freshly shown halos.
    if (this.quality === 'low') this.setQuality('low');
  }

  dispose() {
    if (this.scene && typeof this.scene.remove === 'function') this.scene.remove(this.group);
    this._geos.forEach((g) => g.dispose());
    this._mats.forEach((m) => m.dispose());
    this._texs.forEach((t) => t.dispose());
    this._geos.clear();
    this._mats.clear();
    this._texs.clear();
    this._lowSprites.length = 0;
    this._zones.length = 0;
    this._traps.length = 0;
    this._coins.length = 0;
  }
}
