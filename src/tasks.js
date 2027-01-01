// Free Roam side jobs for APEX DRIVE: three delivery runs and three photo spots.
//
// Layout is generated from the active circuit (lap offsets + lateral offsets),
// so every circuit gets its own jobs. main.js owns HUD, audio, style points and
// the saved progress; this module only builds the markers and returns events.
//
// Events from update():
//   { type: 'deliveryPickup', id, name, limit }
//   { type: 'deliveryDone', id, name, time, reward, allDone }
//   { type: 'deliveryFail', id, name }
//   { type: 'photoHold', id, name, progress }        (0..1 while stopping)
//   { type: 'photoDone', id, name, reward, allDone }

import * as THREE from 'three';
import { clamp } from './utils.js';
import { getCircuitRuntime } from './circuits.js';

export const TASKS_SAVE_VERSION = 1;

/** Delivery and photo layout for a circuit (positions are lap offsets in metres). */
export function taskLayoutFor(circuitId) {
  const rt = getCircuitRuntime(circuitId);
  const L = rt.length || 1;
  const wrapDist = (a, b) => (((b - a) % L) + L) % L;
  const jobDefs = [
    { name: 'ESPRESSO RUN', a: 0.06, b: 0.3, sideA: 4.3, sideB: -4.3 },
    { name: 'FISH RUN', a: 0.36, b: 0.64, sideA: -4.3, sideB: 4.3 },
    { name: 'FLOWER RUN', a: 0.7, b: 0.93, sideA: 4.3, sideB: -4.3 },
  ];
  const photoDefs = [
    { name: 'COAST VIEW', s: 0.22, lateral: 7.4 },
    { name: 'HILL VIEW', s: 0.52, lateral: -7.4 },
    { name: 'SUNSET VIEW', s: 0.82, lateral: 7.4 },
  ];
  return {
    deliveries: jobDefs.map((d, i) => {
      const s0 = d.a * L;
      const s1 = d.b * L;
      const run = wrapDist(s0, s1);
      return {
        id: `deliv-${i + 1}`,
        name: d.name,
        s0,
        s1,
        lateral0: d.sideA,
        lateral1: d.sideB,
        limit: Math.max(9, Math.round((run / 11 + 7) * 10) / 10),
        reward: 450,
      };
    }),
    photos: photoDefs.map((p, i) => ({
      id: `photo-${i + 1}`,
      name: p.name,
      s: p.s * L,
      lateral: p.lateral,
      radius: 7.5,
      reward: 250,
    })),
  };
}

const PICK_RADIUS = 6.4;
const DROP_RADIUS = 6.4;
const PHOTO_HOLD_SEC = 1.25;
const PHOTO_MAX_KMH = 8;

const COLORS = {
  pickup: 0xffb347,
  drop: 0x6dffb0,
  photo: 0x54e3d2,
};

function makeMarker(color) {
  const group = new THREE.Group();
  const ringMat = new THREE.MeshStandardMaterial({
    color,
    emissive: color,
    emissiveIntensity: 1.5,
    roughness: 0.35,
    metalness: 0.3,
  });
  const ring = new THREE.Mesh(new THREE.TorusGeometry(3.3, 0.2, 8, 36), ringMat);
  ring.rotation.x = Math.PI / 2;
  ring.position.y = 0.12;
  group.add(ring);

  const ring2 = new THREE.Mesh(new THREE.TorusGeometry(2.4, 0.09, 6, 30), ringMat);
  ring2.rotation.x = Math.PI / 2;
  ring2.position.y = 0.1;
  group.add(ring2);

  const beamMat = new THREE.MeshBasicMaterial({
    color,
    transparent: true,
    opacity: 0.15,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: false,
  });
  const beam = new THREE.Mesh(new THREE.CylinderGeometry(2.9, 3.1, 9, 20, 1, true), beamMat);
  beam.position.y = 4.5;
  group.add(beam);

  const iconMat = new THREE.MeshStandardMaterial({
    color,
    emissive: color,
    emissiveIntensity: 1.1,
    roughness: 0.4,
    metalness: 0.2,
  });
  const icon = new THREE.Mesh(new THREE.OctahedronGeometry(0.75, 0), iconMat);
  icon.position.y = 4.4;
  group.add(icon);

  group.visible = false;
  return { group, ring, ring2, beam, icon, ringMat, beamMat, iconMat };
}

export class FreeTasks {
  constructor(scene, track, { quality = 'high', layout = null } = {}) {
    this.scene = scene;
    this.track = track;
    this.quality = quality === 'low' ? 'low' : 'high';
    this.active = false;
    this.group = new THREE.Group();
    this.group.name = 'free-tasks';
    this._time = 0;
    this._holdEvents = [0, 0, 0];

    const lay = layout || taskLayoutFor('sunset');
    this._deliveries = lay.deliveries.map((def) => {
      const p0 = this.track.poseFromStart(def.s0, def.lateral0);
      const p1 = this.track.poseFromStart(def.s1, def.lateral1);
      const pickupMarker = makeMarker(COLORS.pickup);
      pickupMarker.group.position.set(p0.x, 0, p0.z);
      const dropMarker = makeMarker(COLORS.drop);
      dropMarker.group.position.set(p1.x, 0, p1.z);
      this.group.add(pickupMarker.group, dropMarker.group);
      return {
        def,
        pickup: { x: p0.x, z: p0.z },
        drop: { x: p1.x, z: p1.z },
        pickupMarker,
        dropMarker,
        best: 0,
        done: false,
      };
    });

    this._photos = lay.photos.map((def) => {
      const p = this.track.poseFromStart(def.s, def.lateral);
      const marker = makeMarker(COLORS.photo);
      marker.group.position.set(p.x, 0, p.z);
      this.group.add(marker.group);
      return { def, x: p.x, z: p.z, marker, done: false, hold: 0, holding: false };
    });

    this.carrying = false;
    this.timer = 0;
    this.timerMax = 0;
    this._carriedJob = -1;

    if (scene && typeof scene.add === 'function') scene.add(this.group);
    this.setActive(false);
    this.setQuality(this.quality);
  }

  setActive(on) {
    this.active = !!on;
    this.group.visible = this.active;
    if (!this.active) {
      this.carrying = false;
      this.timer = 0;
      this._carriedJob = -1;
      for (const p of this._photos) {
        p.hold = 0;
        p.holding = false;
      }
    }
    this._refreshMarkers();
  }

  setQuality(q) {
    this.quality = q === 'low' ? 'low' : 'high';
    const low = this.quality === 'low';
    const walk = (m) => {
      m.beam.visible = !low;
      m.icon.visible = !low;
    };
    for (const d of this._deliveries) {
      walk(d.pickupMarker);
      walk(d.dropMarker);
    }
    for (const p of this._photos) walk(p.marker);
  }

  resetSession() {
    this.carrying = false;
    this.timer = 0;
    this._carriedJob = -1;
    for (const p of this._photos) {
      p.hold = 0;
      p.holding = false;
    }
    this._refreshMarkers();
  }

  /** Index of the next delivery job to run, or -1 when all are done. */
  activeDeliveryIndex() {
    return this._deliveries.findIndex((d) => !d.done);
  }

  _refreshMarkers() {
    const idx = this.activeDeliveryIndex();
    this._deliveries.forEach((d, i) => {
      const active = this.active && i === idx;
      d.pickupMarker.group.visible = active && !this.carrying;
      d.dropMarker.group.visible = active && this.carrying;
    });
    this._photos.forEach((p, i) => {
      p.marker.group.visible = this.active && !p.done;
    });
  }

  /** Active job positions (pickup, drop, photos), for the minimap. */
  mapMarkers() {
    const out = [];
    const idx = this.activeDeliveryIndex();
    if (idx >= 0) {
      const job = this._deliveries[idx];
      const p = this.carrying ? job.drop : job.pickup;
      out.push({ kind: this.carrying ? 'drop' : 'pickup', x: p.x, z: p.z });
    }
    for (const p of this._photos) {
      if (!p.done) out.push({ kind: 'photo', x: p.x, z: p.z });
    }
    return out;
  }

  getSave() {
    const save = { v: TASKS_SAVE_VERSION, deliveries: {}, photos: [] };
    for (const d of this._deliveries) {
      if (d.done && d.best > 0) save.deliveries[d.def.id] = Math.round(d.best * 100) / 100;
    }
    for (const p of this._photos) if (p.done) save.photos.push(p.def.id);
    return save;
  }

  loadSave(save) {
    for (const d of this._deliveries) {
      d.best = 0;
      d.done = false;
    }
    for (const p of this._photos) {
      p.done = false;
      p.hold = 0;
      p.holding = false;
    }
    if (save && typeof save === 'object') {
      if (save.deliveries && typeof save.deliveries === 'object') {
        for (const d of this._deliveries) {
          const t = Number(save.deliveries[d.def.id]);
          if (Number.isFinite(t) && t > 0) {
            d.best = t;
            d.done = true;
          }
        }
      }
      if (Array.isArray(save.photos)) {
        for (const p of this._photos) {
          if (save.photos.includes(p.def.id)) p.done = true;
        }
      }
    }
    this.carrying = false;
    this.timer = 0;
    this._carriedJob = -1;
    this._refreshMarkers();
  }

  update(dt, time, info) {
    const events = [];
    const step = clamp(Number.isFinite(dt) ? dt : 0, 0, 0.1);
    this._time = Number.isFinite(time) ? time : this._time + step;
    this._animate(step, this._time);
    if (!this.active || !info || !Number.isFinite(info.x) || !Number.isFinite(info.z)) return events;

    // --- Delivery runs (one at a time, in order) ---
    const idx = this.activeDeliveryIndex();
    if (idx >= 0) {
      const job = this._deliveries[idx];
      if (!this.carrying) {
        if (this._carriedJob !== idx) {
          this._carriedJob = idx;
          this._refreshMarkers();
        }
        const dx = info.x - job.pickup.x;
        const dz = info.z - job.pickup.z;
        if (dx * dx + dz * dz <= PICK_RADIUS * PICK_RADIUS) {
          this.carrying = true;
          this.timer = job.def.limit;
          this.timerMax = job.def.limit;
          this._refreshMarkers();
          events.push({ type: 'deliveryPickup', id: job.def.id, name: job.def.name, limit: job.def.limit });
        }
      } else {
        this.timer -= step;
        const dx = info.x - job.drop.x;
        const dz = info.z - job.drop.z;
        if (dx * dx + dz * dz <= DROP_RADIUS * DROP_RADIUS) {
          const used = Math.max(0.1, this.timerMax - Math.max(0, this.timer));
          const isBest = !job.done || used < job.best;
          job.done = true;
          job.best = job.best > 0 ? Math.min(job.best, used) : used;
          this.carrying = false;
          this.timer = 0;
          this._carriedJob = -1;
          this._refreshMarkers();
          events.push({
            type: 'deliveryDone',
            id: job.def.id,
            name: job.def.name,
            time: used,
            isBest,
            reward: job.def.reward,
            allDone: this.activeDeliveryIndex() < 0,
          });
        } else if (this.timer <= 0) {
          this.carrying = false;
          this.timer = 0;
          this._carriedJob = -1;
          this._refreshMarkers();
          events.push({ type: 'deliveryFail', id: job.def.id, name: job.def.name });
        }
      }
    }

    // --- Photo spots: stop inside the ring and hold still ---
    const speed = Number.isFinite(info.speedKmh) ? info.speedKmh : 0;
    for (let i = 0; i < this._photos.length; i++) {
      const p = this._photos[i];
      if (p.done) continue;
      const dx = info.x - p.x;
      const dz = info.z - p.z;
      const inside = dx * dx + dz * dz <= p.def.radius * p.def.radius;
      if (inside && speed <= PHOTO_MAX_KMH) {
        if (!p.holding) {
          p.holding = true;
          p.hold = 0;
        }
        p.hold += step;
        const prog = clamp(p.hold / PHOTO_HOLD_SEC, 0, 1);
        if (prog >= 1) {
          p.done = true;
          p.holding = false;
          p.hold = 0;
          this._refreshMarkers();
          events.push({
            type: 'photoDone',
            id: p.def.id,
            name: p.def.name,
            reward: p.def.reward,
            allDone: this._photos.every((q) => q.done),
          });
        } else if (this._holdEvents[i] !== Math.round(prog * 10)) {
          this._holdEvents[i] = Math.round(prog * 10);
          events.push({ type: 'photoHold', id: p.def.id, name: p.def.name, progress: prog });
        }
      } else if (p.holding) {
        p.holding = false;
        p.hold = 0;
        this._holdEvents[i] = 0;
      }
    }
    return events;
  }

  _animate(dt, time) {
    const pulse = 0.72 + 0.28 * Math.sin(time * 4.4);
    const animateMarker = (m, on, phase = 0) => {
      if (!m.group.visible || !on) return;
      m.ring.rotation.z = time * 0.6 + phase;
      m.ring.scale.setScalar(1 + 0.05 * Math.sin(time * 3.1 + phase));
      m.beamMat.opacity = 0.11 + 0.07 * pulse;
      m.icon.rotation.y = time * 1.8 + phase;
      m.icon.position.y = 4.3 + Math.sin(time * 2.2 + phase) * 0.22;
    };
    this._deliveries.forEach((d, i) => {
      animateMarker(d.pickupMarker, true, i);
      animateMarker(d.dropMarker, true, i + 1.3);
    });
    this._photos.forEach((p, i) => animateMarker(p.marker, true, i * 2.1));
  }

  get state() {
    const dIdx = this.activeDeliveryIndex();
    const job = dIdx >= 0 ? this._deliveries[dIdx] : null;
    const holdingPhoto = this._photos.find((p) => p.holding && !p.done) || null;
    return {
      deliveriesDone: this._deliveries.filter((d) => d.done).length,
      deliveryTotal: this._deliveries.length,
      photosDone: this._photos.filter((p) => p.done).length,
      photoTotal: this._photos.length,
      carrying: this.carrying,
      remaining: Math.max(0, this.timer),
      activeJob: job ? job.def.name : null,
      photoHold: holdingPhoto ? clamp(holdingPhoto.hold / PHOTO_HOLD_SEC, 0, 1) : 0,
      photoName: holdingPhoto ? holdingPhoto.def.name : null,
    };
  }

  dispose() {
    if (this.scene) this.scene.remove(this.group);
    this.group.traverse((obj) => {
      if (obj.geometry) obj.geometry.dispose();
      if (obj.material) {
        if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
        else obj.material.dispose();
      }
    });
    this._deliveries.length = 0;
    this._photos.length = 0;
  }
}
