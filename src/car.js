import * as THREE from 'three';
import { createCarModel } from './carModel.js';
import { Vehicle } from './vehicle.js';
import { makeCanvas } from './utils.js';

let glowTextureCache = null;
function headlightGlowTexture() {
  if (glowTextureCache) return glowTextureCache;
  const c = makeCanvas(64, 64);
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, 'rgba(255,245,220,1)');
  g.addColorStop(0.25, 'rgba(255,230,180,0.75)');
  g.addColorStop(0.6, 'rgba(255,190,120,0.18)');
  g.addColorStop(1, 'rgba(255,180,110,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  glowTextureCache = new THREE.CanvasTexture(c);
  glowTextureCache.colorSpace = THREE.SRGBColorSpace;
  return glowTextureCache;
}

/**
 * Visual + physics wrapper for one car.
 */
export class Car {
  constructor({ scene, world, RAPIER, spec, paintIndex = 0, quality = 'high' }) {
    this.scene = scene;
    this.world = world;
    this.RAPIER = RAPIER;
    this.spec = spec;
    this.quality = quality;
    this.paintIndex = paintIndex;

    const hex = spec.paints[paintIndex % spec.paints.length].hex;
    this.model = createCarModel(spec, hex);
    this.group = this.model.group;
    this.group.matrixAutoUpdate = true;
    scene.add(this.group);

    this.vehicle = new Vehicle({ world, RAPIER, spec });
    this._tmpVec = new THREE.Vector3();
    this._extraWheelSpin = [0, 0, 0, 0];
    this._brakeLightState = 0;

    // Headlights: one soft spot light + small glow sprites. Disabled on low quality.
    this.spot = new THREE.SpotLight(0xffe9cf, 30, 32, 0.44, 0.9, 1.4);
    this.spot.position.set(0, 0.16, 1.9);
    this.spot.target.position.set(0, -1.1, 13);
    this.spot.castShadow = false;
    this.spot.visible = quality === 'high';
    this.group.add(this.spot, this.spot.target);

    const glowTex = headlightGlowTexture();
    this.headGlows = [];
    const glowCfg =
      spec.kind === 'bandit'
        ? { z: 2.38, y: 0.04, xs: [-0.72, -0.48, 0.48, 0.72] }
        : spec.kind === 'vortex'
          ? { z: 2.07, y: 0.03, xs: [-0.58, 0.58] }
          : spec.kind === 'vipera'
            ? { z: 2.2, y: 0.04, xs: [-0.62, 0.62] }
            : spec.kind === 'calla'
              ? { z: 2.03, y: 0.06, xs: [-0.55, 0.55] }
              : { z: 2.26, y: 0.035, xs: [-0.58, 0.58] };
    const zFront = glowCfg.z;
    const xs = glowCfg.xs;
    for (const x of xs) {
      const mat = new THREE.SpriteMaterial({
        map: glowTex,
        color: 0xffeacc,
        transparent: true,
        opacity: 0.55,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false,
      });
      const sprite = new THREE.Sprite(mat);
      sprite.position.set(x, glowCfg.y, zFront);
      sprite.scale.set(0.85, 0.85, 1);
      this.group.add(sprite);
      this.headGlows.push(sprite);
    }

    this.tailMat = this.model.tailMat;
    this.reverseMat = this.model.reverseMat;
    this.headMat = this.model.headMat;
    this._spinning = false;
  }

  get body() {
    return this.vehicle.body;
  }

  get speedKmh() {
    return this.vehicle.speedKmh;
  }

  get forwardSpeed() {
    return this.vehicle.forwardSpeed;
  }

  get reverse() {
    return this.vehicle.reversing;
  }

  placeAt(x, z, yaw) {
    this.vehicle.placeAt(x, z, yaw);
    this._extraWheelSpin.fill(0);
    this.syncVisuals(0);
    this.group.updateMatrixWorld(true);
  }

  update(dt, controls, env) {
    this.vehicle.update(dt, controls, env);
  }

  syncVisuals(dt = 0) {
    const v = this.vehicle;
    const t = v.body.translation();
    const r = v.body.rotation();
    this.group.position.set(t.x, t.y, t.z);
    this.group.quaternion.set(r.x, r.y, r.z, r.w);

    const wheels = this.model.wheels;
    for (let i = 0; i < wheels.length; i++) {
      const w = wheels[i];
      const suspLen = v.getSuspensionLength(i);
      const pivot = w.pivot;
      pivot.position.set(w.side * this.model.halfTrack, v.spec.hardpointY - suspLen, w.z);
      if (w.isFront) {
        pivot.rotation.y = v.steerAngle;
      }
      let spin = v.getWheelSpin(i);
      if (!v.grounded && v.throttle > 0.02 && Math.abs(v.forwardSpeed) > 1) {
        // Free-spinning wheels while airborne.
        this._extraWheelSpin[i] += v.throttle * 26 * dt * (v.reversing ? -1 : 1);
      }
      w.spin.rotation.x = spin + this._extraWheelSpin[i];
    }

    // Brake and reverse lights
    const braking = v.brake > 0.06 || v.handbrake;
    const targetIntensity = braking ? 5.8 : 1.75;
    this._brakeLightState += (targetIntensity - this._brakeLightState) * Math.min(1, dt * 18 || 1);
    if (this.tailMat) this.tailMat.emissiveIntensity = this._brakeLightState || targetIntensity;
    if (this.reverseMat) this.reverseMat.emissiveIntensity = v.reversing ? 3.4 : 0.1;
    if (this.headMat) this.headMat.emissiveIntensity = 2.8;
  }

  setPaint(index) {
    this.paintIndex = index % this.spec.paints.length;
    this.setPaintHex(this.spec.paints[this.paintIndex].hex);
  }

  // Direct colour override used by unlockable premium paints.
  setPaintHex(hex) {
    this.paintHex = hex;
    this.model.paint.color.setHex(hex);
    this.model.paintDark.color.setHex(hex).multiplyScalar(0.72);
  }

  setQuality(quality) {
    this.quality = quality;
    if (this.spot) this.spot.visible = quality === 'high';
  }

  // World-space point near the bottom of a wheel (for smoke, skid marks, dust).
  wheelGroundPoint(i, out) {
    const w = this.model.wheels[i];
    out.copy(w.pivot.position);
    out.y -= w.radius * 0.96;
    return this.group.localToWorld(out);
  }

  setVisible(visible) {
    this.group.visible = visible;
  }

  dispose() {
    this.scene.remove(this.group);
    this.vehicle.dispose();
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
    mats.forEach((m) => m.dispose());
    if (this.spot) this.spot.dispose();
  }
}
