// Slow Free Roam traffic for APEX DRIVE.
//
// Traffic cars are light kinematic cars that cruise along the right-hand lane
// of the active circuit. They have no Rapier body. When a traffic car touches
// the player, update() returns a 'hit' event and main.js pushes the player's
// car away and plays the crash effects.

import * as THREE from 'three';
import { CAR_SPECS } from './carSpecs.js';
import { createCarModel } from './carModel.js';
import { RivalMotion, groundOffsetFor } from './rival.js';
import { clamp, damp } from './utils.js';

const TRAFFIC_LANE = -2.4; // right-hand lane, same side as the rival
const HIT_RADIUS = 2.15;
const HIT_COOLDOWN = 1.1;

const ROSTER = [
  { specId: 'calla', paint: 0xe8d8b0, speed: 44 },
  { specId: 'vortex', paint: 0xd94a3a, speed: 50 },
  { specId: 'falcon', paint: 0x3b6fb5, speed: 48 },
  { specId: 'bandit', paint: 0xe9a23a, speed: 46 },
  { specId: 'calla', paint: 0x4fa88a, speed: 42 },
  { specId: 'falcon', paint: 0xe8e4da, speed: 52 },
  { specId: 'vortex', paint: 0x2c3e66, speed: 47 },
];

export class TrafficSystem {
  constructor(scene, track, { quality = 'high' } = {}) {
    this.scene = scene;
    this.track = track;
    this.length = track && Number.isFinite(track.length) ? track.length : 0;
    this.quality = quality === 'low' ? 'low' : 'high';
    this.group = new THREE.Group();
    this.group.name = 'traffic';
    this.group.visible = false;
    this.cars = [];

    const count = clamp(Math.round(this.length / 150), 3, 6);
    for (let i = 0; i < count; i++) {
      const def = ROSTER[i % ROSTER.length];
      const spec = CAR_SPECS.find((s) => s.id === def.specId) || CAR_SPECS[0];
      const model = createCarModel(spec, def.paint);
      model.group.rotation.order = 'YXZ';
      model.group.visible = false;
      this.group.add(model.group);
      const motion = new RivalMotion({
        length: this.length,
        spacing: track.spacing,
        curvatures: startCurvatures(track),
        options: {
          cruiseKmh: def.speed,
          cornerSlow: 0.56,
          latAccel: 4.4,
          accel: 3.2,
          brake: 5.5,
          rubberBand: 0,
          lookaheadSec: 0.8,
          lookaheadMinM: 10,
          lookaheadMaxM: 22,
        },
      });
      this.cars.push({
        spec,
        model,
        motion,
        speed: def.speed,
        wheelSpin: 0,
        steer: 0,
        bob: Math.random() * 10,
        stopTimer: 0,
        cooldown: 0,
        x: 0,
        z: 0,
        yaw: 0,
      });
    }
    if (scene) scene.add(this.group);
  }

  setVisible(v) {
    this.group.visible = !!v;
    for (const c of this.cars) c.model.group.visible = this.group.visible && !(c.stopTimer > 2.9 && false);
  }

  setQuality(q) {
    this.quality = q === 'low' ? 'low' : 'high';
    const on = this.quality === 'high';
    for (const c of this.cars) {
      c.model.group.traverse((obj) => {
        if (obj.isMesh) obj.castShadow = on;
      });
    }
  }

  /** Spread the traffic cars around the lap ahead of the player. */
  reset(playerMeters = 0) {
    const L = this.length || 1;
    const count = this.cars.length;
    for (let i = 0; i < count; i++) {
      const c = this.cars[i];
      // Start well ahead of the player, evenly spaced, never on top of the grid.
      let start = playerMeters + 70 + ((i + 0.35) / count) * L;
      start = ((start % L) + L) % L;
      const cruise = c.motion.options.cruiseKmh;
      const startSpeed = (cruise / 3.6) * 0.85;
      c.motion.reset(start);
      c.motion.speed = startSpeed;
      c.speed = startSpeed;
      c.stopTimer = 0;
      c.cooldown = 0;
      c.wheelSpin = 0;
      this._applyPose(c, 0, true);
    }
  }

  _applyPose(c, bob, initial = false) {
    const L = this.length || 1;
    const s = ((c.motion.s % L) + L) % L;
    const pose = this.track.poseFromStart(s, TRAFFIC_LANE);
    const y = groundOffsetFor(c.spec) + bob;
    c.model.group.position.set(pose.x, y, pose.z);
    c.model.group.rotation.y = pose.yaw;
    c.x = pose.x;
    c.z = pose.z;
    c.yaw = pose.yaw;
    if (!initial) {
      // Front wheels follow the road bend.
      for (const w of c.model.wheels) {
        if (w.isFront) w.pivot.rotation.y = c.steer;
        w.spin.rotation.x = c.wheelSpin;
      }
    } else {
      for (const w of c.model.wheels) w.spin.rotation.x = 0;
    }
  }

  /**
   * Advance traffic and test for player contact.
   * Returns an array of events: { type: 'hit', strength, nx, nz, x, z }.
   */
  update(dt, time, player) {
    const events = [];
    if (!this.group.visible) return events;
    const L = this.length || 1;
    const px = player && Number.isFinite(player.x) ? player.x : null;
    const pz = player && Number.isFinite(player.z) ? player.z : null;

    for (const c of this.cars) {
      const m = c.motion;
      if (c.cooldown > 0) c.cooldown = Math.max(0, c.cooldown - dt);
      if (c.stopTimer > 0) {
        // Brake to a stop after a bump, then drive on again.
        c.stopTimer -= dt;
        m.speed = Math.max(0, m.speed - 9 * dt);
        m.s += m.speed * dt;
        m.time += dt;
      } else {
        m.update(dt, null);
      }
      c.speed = damp(c.speed, m.speed, 6, dt);
      c.wheelSpin += (m.speed / (c.spec.wheelRadius || 0.36)) * dt;
      c.steer = damp(c.steer, clamp(m.curvature * 2.6, -0.4, 0.4), 8, dt);
      c.bob += dt * (3 + m.speed * 0.3);
      const bob = Math.sin(c.bob) * 0.004;
      this._applyPose(c, bob);

      if (px !== null && pz !== null && c.cooldown <= 0) {
        const dx = px - c.x;
        const dz = pz - c.z;
        const dist = Math.hypot(dx, dz);
        if (dist < HIT_RADIUS) {
          const inv = dist > 1e-4 ? 1 / dist : 0;
          const nx = dist > 1e-4 ? dx * inv : Math.sin(c.yaw);
          const nz = dist > 1e-4 ? dz * inv : Math.cos(c.yaw);
          c.cooldown = HIT_COOLDOWN;
          c.stopTimer = 2.6;
          const playerSpeed = player && Number.isFinite(player.speed) ? player.speed : 0;
          const rel = Math.abs(playerSpeed - m.speed);
          const strength = clamp(rel / 16 + 0.25, 0.25, 1);
          events.push({ type: 'hit', strength, nx, nz, x: c.x, z: c.z });
        }
      }
    }
    return events;
  }

  dispose() {
    if (this.scene) this.scene.remove(this.group);
    for (const c of this.cars) {
      c.model.group.traverse((obj) => {
        if (obj.geometry) obj.geometry.dispose();
        if (obj.material) {
          if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
          else obj.material.dispose();
        }
      });
    }
    this.cars.length = 0;
  }
}

function startCurvatures(track) {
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
