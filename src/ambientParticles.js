import * as THREE from 'three';
import { clamp, mulberry32 } from './utils.js';

// Atmospheric world-space particles for the sunset island:
//   - motes:  sunlit dust / pollen drifting in a box that follows the camera
//   - embers: glowing embers / fireflies hovering low over the ground near the car
//   - spray:  soft sea mist hanging low over the ocean around the island
//
// Three lightweight THREE.Points systems, drawn with additive blending and a
// procedural soft round sprite (no textures). Deterministic seeds.

const PARTICLE_VERTEX = /* glsl */ `
  attribute float aSize;
  attribute float aAlpha;
  attribute vec3 aColor;
  uniform float uViewportH;
  varying float vAlpha;
  varying vec3 vColor;
  void main() {
    vec4 mv = modelViewMatrix * vec4( position, 1.0 );
    gl_Position = projectionMatrix * mv;
    float dist = max( 0.2, - mv.z );
    gl_PointSize = clamp( aSize * projectionMatrix[ 1 ][ 1 ] * uViewportH * 0.5 / dist, 0.0, 256.0 );
    vAlpha = aAlpha;
    vColor = aColor;
  }
`;

// Soft round falloff. Uses a linear ramp + smooth polynomial, never
// smoothstep with reversed edges (which is undefined on some GPUs).
const PARTICLE_FRAGMENT = /* glsl */ `
  precision highp float;
  varying float vAlpha;
  varying vec3 vColor;
  void main() {
    vec2 c = gl_PointCoord - 0.5;
    float d = length( c );
    if ( d > 0.5 ) discard;
    float k = clamp( ( 0.5 - d ) * 2.2, 0.0, 1.0 );
    float a = k * k * ( 3.0 - 2.0 * k ) * vAlpha;
    if ( a < 0.002 ) discard;
    gl_FragColor = vec4( vColor, a );
  }
`;

const COUNTS = {
  high: { motes: 140, embers: 55, spray: 50 },
  low: { motes: 70, embers: 30, spray: 26 },
};

function makePoints(count, renderOrder, blending) {
  const positions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);
  const sizes = new Float32Array(count);
  const alphas = new Float32Array(count);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute('aColor', new THREE.BufferAttribute(colors, 3).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute('aAlpha', new THREE.BufferAttribute(alphas, 1).setUsage(THREE.DynamicDrawUsage));
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);

  const material = new THREE.ShaderMaterial({
    uniforms: { uViewportH: { value: 800 } },
    vertexShader: PARTICLE_VERTEX,
    fragmentShader: PARTICLE_FRAGMENT,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending,
  });

  const points = new THREE.Points(geo, material);
  points.frustumCulled = false;
  points.renderOrder = renderOrder;
  points.matrixAutoUpdate = false;
  points.name = 'ambient-particles';
  return { geo, material, points, positions, colors, sizes, alphas, count, drawCount: count };
}

export class AmbientParticles {
  /**
   * @param {THREE.Scene} scene
   * @param {object} [options]
   * @param {'high'|'low'} [options.quality='high']
   * @param {number} [options.oceanY=-0.95]
   * @param {{x:number,z:number}} [options.islandCenter] centre of the island (for the sea mist ring)
   * @param {number} [options.viewportH=800] drawing buffer height used for point sizes
   */
  constructor(scene, options = {}) {
    this.scene = scene;
    this.oceanY = options.oceanY ?? -0.95;
    this.islandCenter = options.islandCenter ?? { x: 0, z: 38 };
    this.quality = options.quality === 'low' ? 'low' : 'high';
    this.enabled = true;
    this._timeOverride = 0;
    this._embersStarted = false;

    const max = COUNTS.high;
    this.motes = makePoints(max.motes, 8, THREE.AdditiveBlending);
    this.embers = makePoints(max.embers, 9, THREE.AdditiveBlending);
    this.spray = makePoints(max.spray, 8, THREE.AdditiveBlending);
    this.motes.points.name = 'ambient-motes';
    this.embers.points.name = 'ambient-embers';
    this.spray.points.name = 'ambient-spray';

    this._initMotes();
    this._initEmbers();
    this._initSpray();

    const vh = options.viewportH ?? 800;
    for (const sys of [this.motes, this.embers, this.spray]) {
      sys.material.uniforms.uViewportH.value = vh;
      sys.geo.setDrawRange(0, sys.drawCount);
      scene.add(sys.points);
    }
    this.setQuality(this.quality);
    this._flushStatic();
  }

  /* ------------------------------------------------------------------ */
  /* Initialisation                                                      */
  /* ------------------------------------------------------------------ */

  _initMotes() {
    const sys = this.motes;
    const rand = mulberry32(0x51a7c0de);
    sys.data = [];
    for (let i = 0; i < sys.count; i++) {
      // Colours are linear values written straight to the framebuffer.
      const warm = rand();
      const r = 1.0;
      const g = 0.72 + warm * 0.2;
      const b = 0.42 + warm * 0.22;
      const bright = 0.62 + rand() * 0.38;
      sys.colors[i * 3] = r * bright;
      sys.colors[i * 3 + 1] = g * bright;
      sys.colors[i * 3 + 2] = b * bright;
      sys.sizes[i] = 0.035 + rand() * 0.06;
      sys.data.push({
        x: (rand() - 0.5) * 34,
        y: (rand() - 0.5) * 10,
        z: (rand() - 0.5) * 34,
        phase: rand() * Math.PI * 2,
        freq: 0.35 + rand() * 0.6,
        twinkle: 0.7 + rand() * 1.6,
        rise: 0.04 + rand() * 0.11,
        drift: 0.25 + rand() * 0.35,
        base: 0.3 + rand() * 0.34,
        vx: 0,
        vy: 0,
        vz: 0,
      });
      sys.positions[i * 3] = 0;
      sys.positions[i * 3 + 1] = 0;
      sys.positions[i * 3 + 2] = 0;
    }
    sys.started = false;
  }

  _initEmbers() {
    const sys = this.embers;
    const rand = mulberry32(0x0e3b3e12);
    sys.rand = rand;
    sys.data = [];
    for (let i = 0; i < sys.count; i++) {
      const yellow = rand() > 0.62;
      const bright = 0.7 + rand() * 0.3;
      if (yellow) {
        sys.colors[i * 3] = 1.0 * bright;
        sys.colors[i * 3 + 1] = 0.74 * bright;
        sys.colors[i * 3 + 2] = 0.3 * bright;
      } else {
        sys.colors[i * 3] = 1.0 * bright;
        sys.colors[i * 3 + 1] = 0.38 * bright;
        sys.colors[i * 3 + 2] = 0.11 * bright;
      }
      sys.sizes[i] = 0.055 + rand() * 0.06;
      sys.data.push({
        x: 0,
        y: 0,
        z: 0,
        phase: rand() * Math.PI * 2,
        pulse: 0.9 + rand() * 1.8,
        drift: 0.25 + rand() * 0.45,
        freq: 0.3 + rand() * 0.5,
        base: 0.5 + rand() * 0.4,
        vx: 0,
        vy: 0,
        vz: 0,
      });
    }
  }

  _initSpray() {
    const sys = this.spray;
    const rand = mulberry32(0x5ea5a7a7);
    sys.data = [];
    const center = this.islandCenter;
    for (let i = 0; i < sys.count; i++) {
      const theta = rand() * Math.PI * 2;
      // Coast radius roughly 318 +/- 32; the mist ring hugs the shore and the
      // open water just outside it.
      const cr = 318 + 32 * Math.sin(3 * theta + 0.6) + 19 * Math.sin(5 * theta + 2.1);
      const rad = cr * (0.96 + rand() * 0.2);
      const x = center.x + Math.sin(theta) * rad;
      const z = center.z + Math.cos(theta) * rad;
      const y = this.oceanY + 0.45 + rand() * 2.6;
      sys.positions[i * 3] = x;
      sys.positions[i * 3 + 1] = y;
      sys.positions[i * 3 + 2] = z;
      const shade = 0.86 + rand() * 0.14;
      sys.colors[i * 3] = 1.0 * shade;
      sys.colors[i * 3 + 1] = 0.78 * shade;
      sys.colors[i * 3 + 2] = 0.7 * shade;
      sys.sizes[i] = 3.2 + rand() * 4.2;
      sys.data.push({
        x,
        y,
        z,
        theta,
        rad,
        baseY: y,
        phase: rand() * Math.PI * 2,
        freq: 0.12 + rand() * 0.16,
        sway: 2.5 + rand() * 5.0,
        base: 0.05 + rand() * 0.08,
      });
    }
  }

  _flushStatic() {
    for (const sys of [this.motes, this.embers, this.spray]) {
      sys.geo.attributes.aColor.needsUpdate = true;
      sys.geo.attributes.aSize.needsUpdate = true;
    }
  }

  /* ------------------------------------------------------------------ */
  /* Public API                                                          */
  /* ------------------------------------------------------------------ */

  setViewport(heightPx) {
    const vh = Math.max(1, Number(heightPx) || 800);
    this.motes.material.uniforms.uViewportH.value = vh;
    this.embers.material.uniforms.uViewportH.value = vh;
    this.spray.material.uniforms.uViewportH.value = vh;
  }

  setQuality(quality) {
    this.quality = quality === 'low' ? 'low' : 'high';
    const counts = COUNTS[this.quality];
    for (const [name, sys] of [['motes', this.motes], ['embers', this.embers], ['spray', this.spray]]) {
      sys.drawCount = Math.min(sys.count, counts[name]);
      sys.geo.setDrawRange(0, sys.drawCount);
      sys.points.visible = sys.drawCount > 0;
    }
  }

  setEnabled(on) {
    this.enabled = !!on;
    for (const sys of [this.motes, this.embers, this.spray]) sys.points.visible = this.enabled && sys.drawCount > 0;
  }

  /**
   * @param {number} dt seconds (clamped to 0.05)
   * @param {number} time elapsed time in seconds (for drift and twinkle)
   * @param {THREE.Camera} camera active camera
   * @param {{x:number,y:number,z:number}} [focus] car position; falls back to the camera
   */
  update(dt, time, camera, focus) {
    if (!this.enabled || !camera) return;
    const step = clamp(Number.isFinite(dt) ? dt : 0, 0, 0.05);
    const t = Number.isFinite(time) ? time : this._timeOverride;
    this._timeOverride = t;
    const cx = camera.position.x;
    const cy = camera.position.y;
    const cz = camera.position.z;
    const fx = focus && Number.isFinite(focus.x) ? focus.x : cx;
    const fz = focus && Number.isFinite(focus.z) ? focus.z : cz;

    this._updateMotes(step, t, cx, cy, cz);
    this._updateEmbers(step, t, fx, fz);
    this._updateSpray(t);
  }

  /* ------------------------------------------------------------------ */
  /* Systems                                                             */
  /* ------------------------------------------------------------------ */

  _updateMotes(dt, t, cx, cy, cz) {
    const sys = this.motes;
    const data = sys.data;
    const pos = sys.positions;
    const alpha = sys.alphas;
    const n = sys.drawCount;
    const halfW = 17;
    const halfH = 5;

    if (!sys.started) {
      sys.started = true;
      // Seed every particle (not only the active draw range) so switching
      // quality later shows valid motes immediately.
      for (let i = 0; i < sys.count; i++) {
        const d = data[i];
        pos[i * 3] = cx + d.x;
        pos[i * 3 + 1] = cy + d.y;
        pos[i * 3 + 2] = cz + d.z;
      }
    }

    for (let i = 0; i < n; i++) {
      const d = data[i];
      // Slow, varied wander: sin/cos fields keep the motion smooth and cheap.
      const wander = t * d.freq + d.phase;
      d.vx += (Math.sin(wander * 1.7 + d.y * 0.3) * d.drift - d.vx * 0.8) * dt;
      d.vy += (d.rise + Math.sin(wander * 2.3) * 0.06 - d.vy * 0.8) * dt;
      d.vz += (Math.cos(wander * 1.3 + d.x * 0.2) * d.drift - d.vz * 0.8) * dt;

      let x = pos[i * 3] + d.vx * dt + 0.16 * dt; // gentle breeze
      let y = pos[i * 3 + 1] + d.vy * dt;
      let z = pos[i * 3 + 2] + d.vz * dt;

      // Wrap around a box that follows the camera.
      const rx = x - cx;
      const ry = y - cy;
      const rz = z - cz;
      if (rx > halfW) x -= halfW * 2;
      else if (rx < -halfW) x += halfW * 2;
      if (ry > halfH) y -= halfH * 2;
      else if (ry < -halfH) y += halfH * 2;
      if (rz > halfW) z -= halfW * 2;
      else if (rz < -halfW) z += halfW * 2;

      pos[i * 3] = x;
      pos[i * 3 + 1] = y;
      pos[i * 3 + 2] = z;

      const tw = 0.5 + 0.5 * Math.sin(t * d.twinkle + d.phase * 3.1);
      // Fade gently when a mote is about to wrap so it never pops at the edge.
      const edge = Math.min(1, (halfW - Math.abs(x - cx)) / 3.5);
      const edgeY = Math.min(1, (halfH - Math.abs(y - cy)) / 1.6);
      alpha[i] = d.base * (0.35 + 0.65 * tw) * clamp(edge, 0, 1) * clamp(edgeY, 0, 1);
    }

    sys.geo.attributes.position.needsUpdate = true;
    sys.geo.attributes.aAlpha.needsUpdate = true;
  }

  _updateEmbers(dt, t, fx, fz) {
    const sys = this.embers;
    const data = sys.data;
    const pos = sys.positions;
    const alpha = sys.alphas;
    const n = sys.drawCount;
    const radius = 36;
    const rand = sys.rand;

    // First update: scatter the embers around the car's starting area.
    if (!this._embersStarted) {
      this._embersStarted = true;
      for (let i = 0; i < sys.count; i++) {
        const d = data[i];
        const a = rand() * Math.PI * 2;
        const r = 4 + Math.sqrt(rand()) * (radius - 4);
        d.x = fx + Math.cos(a) * r;
        d.z = fz + Math.sin(a) * r;
        d.y = 0.3 + rand() * 1.9;
        pos[i * 3] = d.x;
        pos[i * 3 + 1] = d.y;
        pos[i * 3 + 2] = d.z;
      }
    }

    for (let i = 0; i < n; i++) {
      const d = data[i];
      const wander = t * d.freq + d.phase;
      d.vx += (Math.sin(wander + d.z * 0.09) * d.drift - d.vx * 1.1) * dt;
      d.vz += (Math.cos(wander * 1.3 + d.x * 0.11) * d.drift - d.vz * 1.1) * dt;
      d.vy += (Math.sin(wander * 1.9) * 0.2 - d.vy * 1.1) * dt;

      d.x += d.vx * dt;
      d.z += d.vz * dt;
      d.y += d.vy * dt;

      // Keep them low over the ground and inside the ring around the car.
      if (d.y < 0.25) { d.y = 0.25; d.vy = Math.abs(d.vy) * 0.4; }
      else if (d.y > 2.2) { d.y = 2.2; d.vy = -Math.abs(d.vy) * 0.4; }

      let dx = d.x - fx;
      let dz = d.z - fz;
      const distSq = dx * dx + dz * dz;
      if (distSq > radius * radius) {
        // Respawn on the far side of the ring, behind the car's direction of travel.
        const a = Math.atan2(-dz, -dx) + (rand() - 0.5) * 1.5;
        const r = radius * (0.82 + rand() * 0.18);
        d.x = fx + Math.cos(a) * r;
        d.z = fz + Math.sin(a) * r;
        d.vx *= 0.3;
        d.vz *= 0.3;
      }

      pos[i * 3] = d.x;
      pos[i * 3 + 1] = d.y;
      pos[i * 3 + 2] = d.z;

      const pulse = 0.5 + 0.5 * Math.sin(t * d.pulse + d.phase * 2.3);
      alpha[i] = d.base * (0.22 + 0.78 * pulse * pulse);
    }

    sys.geo.attributes.position.needsUpdate = true;
    sys.geo.attributes.aAlpha.needsUpdate = true;
  }

  _updateSpray(t) {
    const sys = this.spray;
    const data = sys.data;
    const pos = sys.positions;
    const alpha = sys.alphas;
    const n = sys.drawCount;
    const center = this.islandCenter;

    for (let i = 0; i < n; i++) {
      const d = data[i];
      const w = t * d.freq + d.phase;
      // Slow lapping motion: the ring breathes in and out and each patch bobs.
      const rr = d.rad + Math.sin(w) * d.sway;
      pos[i * 3] = center.x + Math.sin(d.theta) * rr;
      pos[i * 3 + 1] = d.baseY + Math.sin(w * 1.3 + 1.0) * 0.35;
      pos[i * 3 + 2] = center.z + Math.cos(d.theta) * rr;
      alpha[i] = d.base * (0.6 + 0.4 * Math.sin(w * 0.8 + 0.7));
    }

    sys.geo.attributes.position.needsUpdate = true;
    sys.geo.attributes.aAlpha.needsUpdate = true;
  }

  dispose() {
    for (const sys of [this.motes, this.embers, this.spray]) {
      this.scene.remove(sys.points);
      sys.geo.dispose();
      sys.material.dispose();
    }
  }
}

export default AmbientParticles;
