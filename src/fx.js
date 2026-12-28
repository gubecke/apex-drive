import * as THREE from 'three';
import { clamp, randRange } from './utils.js';

const PARTICLE_VERTEX = /* glsl */ `
  attribute float aSize;
  attribute float aAlpha;
  attribute vec3 aColor;
  uniform float uViewportH;
  varying float vAlpha;
  varying vec3 vColor;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mv;
    float dist = max(0.2, -mv.z);
    gl_PointSize = clamp(aSize * projectionMatrix[1][1] * uViewportH * 0.5 / dist, 0.0, 512.0);
    vAlpha = aAlpha;
    vColor = aColor;
  }
`;

const PARTICLE_FRAGMENT = /* glsl */ `
  precision highp float;
  varying float vAlpha;
  varying vec3 vColor;
  void main() {
    vec2 c = gl_PointCoord - 0.5;
    float d = length(c);
    if (d > 0.5) discard;
    float k = clamp((0.5 - d) * 2.2, 0.0, 1.0);
    float a = k * k * (3.0 - 2.0 * k) * vAlpha;
    gl_FragColor = vec4(vColor, a);
  }
`;

class ParticlePool {
  constructor(max, blending) {
    this.max = max;
    this.cursor = 0;
    this.particles = [];
    for (let i = 0; i < max; i++) {
      this.particles.push({
        life: 0,
        maxLife: 1,
        vx: 0,
        vy: 0,
        vz: 0,
        drag: 1,
        gravity: 0,
        s0: 1,
        s1: 2,
        a0: 0.5,
        r: 1,
        g: 1,
        b: 1,
        floorY: 0.05,
      });
    }
    this.positions = new Float32Array(max * 3);
    this.colors = new Float32Array(max * 3);
    this.sizes = new Float32Array(max);
    this.alphas = new Float32Array(max);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.positions, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aColor', new THREE.BufferAttribute(this.colors, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aSize', new THREE.BufferAttribute(this.sizes, 1).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aAlpha', new THREE.BufferAttribute(this.alphas, 1).setUsage(THREE.DynamicDrawUsage));
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
    this.material = new THREE.ShaderMaterial({
      uniforms: { uViewportH: { value: 800 } },
      vertexShader: PARTICLE_VERTEX,
      fragmentShader: PARTICLE_FRAGMENT,
      transparent: true,
      depthWrite: false,
      blending,
    });
    this.points = new THREE.Points(geo, this.material);
    this.points.frustumCulled = false;
    this.points.renderOrder = blending === THREE.AdditiveBlending ? 7 : 6;
    this.geo = geo;
    this.active = 0;
  }

  emit(opts) {
    const p = this.particles[this.cursor];
    const i = this.cursor;
    this.cursor = (this.cursor + 1) % this.max;
    p.life = opts.life;
    p.maxLife = opts.life;
    p.vx = opts.vx || 0;
    p.vy = opts.vy || 0;
    p.vz = opts.vz || 0;
    p.drag = opts.drag ?? 1.8;
    p.gravity = opts.gravity ?? 0;
    p.s0 = opts.s0 ?? 0.6;
    p.s1 = opts.s1 ?? 2.0;
    p.a0 = opts.alpha ?? 0.4;
    p.r = opts.r ?? 0.8;
    p.g = opts.g ?? 0.8;
    p.b = opts.b ?? 0.8;
    p.floorY = opts.floorY ?? 0.04;
    this.positions[i * 3] = opts.x;
    this.positions[i * 3 + 1] = opts.y;
    this.positions[i * 3 + 2] = opts.z;
    this.colors[i * 3] = p.r;
    this.colors[i * 3 + 1] = p.g;
    this.colors[i * 3 + 2] = p.b;
    this.sizes[i] = p.s0;
    this.alphas[i] = p.a0;
  }

  update(dt) {
    const pos = this.positions;
    const sizes = this.sizes;
    const alphas = this.alphas;
    const cols = this.colors;
    let active = 0;
    for (let i = 0; i < this.max; i++) {
      const p = this.particles[i];
      if (p.life <= 0) {
        if (alphas[i] !== 0) alphas[i] = 0;
        continue;
      }
      active++;
      p.life -= dt;
      if (p.life <= 0) {
        alphas[i] = 0;
        continue;
      }
      const t = 1 - p.life / p.maxLife;
      const damp = Math.exp(-p.drag * dt);
      p.vx *= damp;
      p.vz *= damp;
      p.vy = p.vy * Math.exp(-p.drag * 0.55 * dt) + p.gravity * dt;
      let x = pos[i * 3] + p.vx * dt;
      let y = pos[i * 3 + 1] + p.vy * dt;
      let z = pos[i * 3 + 2] + p.vz * dt;
      if (y < p.floorY) {
        y = p.floorY;
        p.vy *= -0.2;
      }
      pos[i * 3] = x;
      pos[i * 3 + 1] = y;
      pos[i * 3 + 2] = z;
      const grow = 1 - (1 - t) * (1 - t);
      sizes[i] = p.s0 + (p.s1 - p.s0) * grow;
      const fadeIn = Math.min(1, t * 7);
      const fadeOut = 1 - t;
      alphas[i] = p.a0 * fadeIn * fadeOut * fadeOut;
      cols[i * 3] = p.r;
      cols[i * 3 + 1] = p.g;
      cols[i * 3 + 2] = p.b;
    }
    this.active = active;
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.aSize.needsUpdate = true;
    this.geo.attributes.aAlpha.needsUpdate = true;
    this.geo.attributes.aColor.needsUpdate = true;
  }

  clear() {
    for (let i = 0; i < this.max; i++) {
      this.particles[i].life = 0;
      this.alphas[i] = 0;
    }
    this.geo.attributes.aAlpha.needsUpdate = true;
  }

  dispose() {
    this.geo.dispose();
    this.material.dispose();
  }
}

const SKID_VERTEX = /* glsl */ `
  attribute float aAlpha;
  varying float vAlpha;
  void main() {
    vAlpha = aAlpha;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const SKID_FRAGMENT = /* glsl */ `
  precision highp float;
  varying float vAlpha;
  uniform vec3 uColor;
  void main() {
    gl_FragColor = vec4(uColor, vAlpha);
  }
`;

class SkidMarks {
  constructor(scene) {
    this.maxQuads = 1200;
    this.quad = 0;
    this.positions = new Float32Array(this.maxQuads * 4 * 3);
    this.alphas = new Float32Array(this.maxQuads * 4);
    const indices = new Uint32Array(this.maxQuads * 6);
    for (let q = 0; q < this.maxQuads; q++) {
      const v = q * 4;
      const i = q * 6;
      indices[i] = v;
      indices[i + 1] = v + 1;
      indices[i + 2] = v + 2;
      indices[i + 3] = v + 2;
      indices[i + 4] = v + 1;
      indices[i + 5] = v + 3;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.positions, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aAlpha', new THREE.BufferAttribute(this.alphas, 1).setUsage(THREE.DynamicDrawUsage));
    geo.setIndex(new THREE.BufferAttribute(indices, 1));
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
    this.geo = geo;
    this.material = new THREE.ShaderMaterial({
      uniforms: { uColor: { value: new THREE.Color(0x08080b) } },
      vertexShader: SKID_VERTEX,
      fragmentShader: SKID_FRAGMENT,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
    });
    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 5;
    scene.add(this.mesh);
    this.wheels = [
      { valid: false, lx: 0, lz: 0, rx: 0, rz: 0, cx: 0, cz: 0 },
      { valid: false, lx: 0, lz: 0, rx: 0, rz: 0, cx: 0, cz: 0 },
      { valid: false, lx: 0, lz: 0, rx: 0, rz: 0, cx: 0, cz: 0 },
      { valid: false, lx: 0, lz: 0, rx: 0, rz: 0, cx: 0, cz: 0 },
    ];
    this.y = 0.056;
    this.tmp = new THREE.Vector3();
    this.left = new THREE.Vector3();
    this.marked = false;
    this.dirty = false;
  }

  addQuad(prev, cur) {
    const q = this.quad;
    const v = q * 4;
    const p = this.positions;
    p[v * 3] = prev.lx;
    p[v * 3 + 1] = this.y;
    p[v * 3 + 2] = prev.lz;
    p[v * 3 + 3] = prev.rx;
    p[v * 3 + 4] = this.y;
    p[v * 3 + 5] = prev.rz;
    p[v * 3 + 6] = cur.lx;
    p[v * 3 + 7] = this.y;
    p[v * 3 + 8] = cur.lz;
    p[v * 3 + 9] = cur.rx;
    p[v * 3 + 10] = this.y;
    p[v * 3 + 11] = cur.rz;
    const a = this.alphas;
    a[v] = 0.52;
    a[v + 1] = 0.52;
    a[v + 2] = 0.52;
    a[v + 3] = 0.52;
    this.quad = (q + 1) % this.maxQuads;
    this.dirty = true;
  }

  stampWheel(wheel, i, car) {
    car.wheelGroundPoint(i, this.tmp);
    this.left.set(1, 0, 0).applyQuaternion(car.group.quaternion);
    this.left.y = 0;
    if (this.left.lengthSq() < 1e-5) return;
    this.left.normalize();
    const halfW = 0.115;
    const cur = {
      cx: this.tmp.x,
      cz: this.tmp.z,
      lx: this.tmp.x + this.left.x * halfW,
      lz: this.tmp.z + this.left.z * halfW,
      rx: this.tmp.x - this.left.x * halfW,
      rz: this.tmp.z - this.left.z * halfW,
    };
    if (!wheel.valid) {
      wheel.valid = true;
      Object.assign(wheel, cur);
      return;
    }
    const dx = cur.cx - wheel.cx;
    const dz = cur.cz - wheel.cz;
    const d2 = dx * dx + dz * dz;
    if (d2 > 9) {
      Object.assign(wheel, cur);
      return;
    }
    if (d2 < 0.03) return;
    this.addQuad(wheel, cur);
    Object.assign(wheel, cur);
  }

  update(car, activeFlags) {
    this.dirty = false;
    for (let i = 0; i < 4; i++) {
      if (activeFlags[i]) this.stampWheel(this.wheels[i], i, car);
      else this.wheels[i].valid = false;
    }
    if (this.dirty) {
      this.geo.attributes.position.needsUpdate = true;
      this.geo.attributes.aAlpha.needsUpdate = true;
    }
  }

  clear() {
    this.alphas.fill(0);
    this.positions.fill(0);
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.aAlpha.needsUpdate = true;
    for (const w of this.wheels) w.valid = false;
    this.quad = 0;
  }

  dispose() {
    this.geo.dispose();
    this.material.dispose();
  }
}

export class FX {
  constructor(scene) {
    this.scene = scene;
    this.smoke = new ParticlePool(320, THREE.NormalBlending);
    this.sparks = new ParticlePool(110, THREE.AdditiveBlending);
    this.skids = new SkidMarks(scene);
    scene.add(this.smoke.points, this.sparks.points);
    this.smokeAcc = [0, 0, 0, 0];
    this.dustAcc = [0, 0, 0, 0];
    this.wheelTmp = new THREE.Vector3();
    this.velTmp = new THREE.Vector3();
  }

  setViewport(heightPx) {
    this.smoke.material.uniforms.uViewportH.value = heightPx;
    this.sparks.material.uniforms.uViewportH.value = heightPx;
  }

  emitSmoke(x, y, z, opts = {}) {
    const shade = randRange(Math.random, 0.72, 0.86);
    this.smoke.emit({
      x: x + randRange(Math.random, -0.15, 0.15),
      y: y + randRange(Math.random, 0.05, 0.25),
      z: z + randRange(Math.random, -0.15, 0.15),
      vx: (opts.vx || 0) + randRange(Math.random, -0.7, 0.7),
      vy: randRange(Math.random, 0.9, 2.1),
      vz: (opts.vz || 0) + randRange(Math.random, -0.7, 0.7),
      gravity: 0.3,
      drag: 1.25,
      s0: opts.s0 ?? 0.6,
      s1: opts.s1 ?? 3.4,
      alpha: opts.alpha ?? 0.3,
      life: opts.life ?? randRange(Math.random, 1.0, 1.7),
      r: shade * (opts.warm ? 1.0 : 0.98),
      g: shade * (opts.warm ? 0.86 : 0.97),
      b: shade * (opts.warm ? 0.66 : 0.96),
      floorY: 0.08,
    });
  }

  emitDust(x, y, z, vx, vz) {
    this.smoke.emit({
      x: x + randRange(Math.random, -0.2, 0.2),
      y: Math.max(0.1, y) + randRange(Math.random, 0.05, 0.2),
      z: z + randRange(Math.random, -0.2, 0.2),
      vx: vx * 0.25 + randRange(Math.random, -0.7, 0.7),
      vy: randRange(Math.random, 0.4, 1.0),
      vz: vz * 0.25 + randRange(Math.random, -0.7, 0.7),
      gravity: 0.1,
      drag: 1.9,
      s0: 0.45,
      s1: 2.4,
      alpha: 0.24,
      life: randRange(Math.random, 0.7, 1.2),
      r: 0.76,
      g: 0.63,
      b: 0.45,
      floorY: 0.06,
    });
  }

  sparkBurst(x, y, z, count = 8, strength = 1) {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const s = randRange(Math.random, 2.5, 8) * strength;
      const hot = Math.random() > 0.35;
      this.sparks.emit({
        x,
        y: Math.max(0.15, y),
        z,
        vx: Math.cos(a) * s,
        vy: randRange(Math.random, 1.5, 5.5) * strength,
        vz: Math.sin(a) * s,
        gravity: -13,
        drag: 1.2,
        s0: randRange(Math.random, 0.07, 0.14) * strength,
        s1: 0.02,
        alpha: 1.0,
        life: randRange(Math.random, 0.25, 0.55),
        r: 1.0,
        g: hot ? 0.72 : 0.5,
        b: hot ? 0.3 : 0.16,
        floorY: 0.04,
      });
    }
    // A little puff of tyre / debris smoke with the sparks.
    if (strength > 0.6) {
      this.smoke.emit({
        x,
        y,
        z,
        vx: 0,
        vy: 0.8,
        vz: 0,
        gravity: 0.2,
        drag: 2,
        s0: 0.5,
        s1: 2.0,
        alpha: 0.2,
        life: 0.6,
        r: 0.7,
        g: 0.68,
        b: 0.66,
        floorY: 0.06,
      });
    }
  }

  update(dt, car, env = {}) {
    if (!car) return;
    const v = car.vehicle;
    const speed = v.planarSpeed;
    const grounded = v.grounded;
    const onRoad = env.onRoad !== false;
    const lat = Math.abs(v.lateralSpeed);
    const handbrakeSlide = v.handbrake && speed > 3;
    const burnout = v.throttle > 0.65 && speed < 4.6 && v.forwardSpeed < 3.2 && v.spec.drive === 'rwd';
    const slidingRear = grounded && (lat > 2.0 || handbrakeSlide || burnout);
    const slidingFront = grounded && (lat > 4.6 || (handbrakeSlide && speed > 8));
    const rearFlags = [slidingFront && onRoad, slidingFront && onRoad, slidingRear && onRoad, slidingRear && onRoad];
    this.skids.update(car, rearFlags);

    if (grounded) {
      const vel = v._vel;
      const rate = Math.min(1, speed / 18 + 0.25);
      for (let i = 0; i < 4; i++) {
        const isRear = i >= 2;
        let smokeRate = 0;
        if (onRoad) {
          if ((isRear && slidingRear) || (!isRear && slidingFront)) {
            smokeRate = (isRear ? 34 : 18) * clamp(0.35 + lat / 8 + (v.handbrake ? 0.35 : 0) + (burnout ? 0.4 : 0), 0, 1.6);
          }
        } else if (speed > 3.5) {
          // Dust from every wheel on grass and sand.
          const dustRate = (isRear ? 18 : 11) * clamp(speed / 20, 0.2, 1.4);
          this.dustAcc[i] += dt * dustRate;
          while (this.dustAcc[i] >= 1) {
            this.dustAcc[i] -= 1;
            car.wheelGroundPoint(i, this.wheelTmp);
            this.emitDust(this.wheelTmp.x, 0.08, this.wheelTmp.z, vel.x, vel.z);
          }
        }
        if (smokeRate > 0) {
          this.smokeAcc[i] += dt * smokeRate;
          while (this.smokeAcc[i] >= 1) {
            this.smokeAcc[i] -= 1;
            car.wheelGroundPoint(i, this.wheelTmp);
            this.emitSmoke(this.wheelTmp.x, 0.18, this.wheelTmp.z, {
              vx: vel.x * 0.42 + (grounded ? car.vehicle._left.x * Math.sign(v.lateralSpeed || 1) * Math.min(2.2, lat * 0.32) : 0),
              vz: vel.z * 0.42 + (grounded ? car.vehicle._left.z * Math.sign(v.lateralSpeed || 1) * Math.min(2.2, lat * 0.32) : 0),
              s0: 0.55,
              s1: 2.5 + Math.min(2.2, lat * 0.16) + (burnout ? 0.8 : 0),
              alpha: 0.27 + Math.min(0.14, lat * 0.012),
              life: randRange(Math.random, 0.8, 1.4),
            });
          }
        } else {
          this.smokeAcc[i] = Math.min(this.smokeAcc[i], 0.9);
        }
        if (speed > 3) this.dustAcc[i] = Math.min(this.dustAcc[i], 0.9);
      }
    } else {
      for (let i = 0; i < 4; i++) {
        this.smokeAcc[i] = 0;
        this.dustAcc[i] = 0;
      }
    }

    this.smoke.update(dt);
    this.sparks.update(dt);
  }

  clear() {
    this.smoke.clear();
    this.sparks.clear();
    this.skids.clear();
    this.smokeAcc.fill(0);
    this.dustAcc.fill(0);
  }

  dispose() {
    this.smoke.dispose();
    this.sparks.dispose();
    this.skids.dispose();
  }
}
