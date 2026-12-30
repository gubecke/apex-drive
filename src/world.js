import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { clamp, lerp, smoothstep, mulberry32, randRange, pick, makeCanvas } from './utils.js';
import { fbm2, sfbm2, ridged2, GLSL_NOISE } from './noise.js';
import {
  createGroundNormalMap,
  createRockNormalMap,
  createWaterNormalMap,
  createGroundRoughnessMap,
  createGroundAOMap,
  createRockRoughnessMap,
  createRockAOMap,
} from './normalMaps.js';
import { createHDRISky, getCachedHDRISky } from './hdriSky.js';
import { PlanarReflection } from './waterReflection.js';
import { mergeStatic } from './mergeUtil.js';
import { COLLISION_GROUPS } from './groups.js';
import { AmbientParticles } from './ambientParticles.js';
import { applySubsurface } from './subsurface.js';
import { ROAD_HALF, ROAD_WIDTH } from './track.js';

// Direction from the world toward the setting sun (south-west, low on the horizon).
export const SUN_DIR = new THREE.Vector3(-0.4, 0.135, 0.9).normalize();
export const ISLAND_CENTER = { x: 0, z: 38 };
export const OCEAN_Y = -0.95;
export const PLAY_RADIUS = 244;

export function coastRadius(theta) {
  return 318 + 32 * Math.sin(3 * theta + 0.6) + 19 * Math.sin(5 * theta + 2.1) + 11 * Math.sin(7 * theta + 1.0);
}

function islandHeight(t) {
  if (t <= 0.8) return 0;
  const s = (t - 0.8) / 0.2;
  return -2.9 * Math.pow(s, 1.7);
}

/* ==========================================================================
   Sky & ocean shaders
   ========================================================================== */

const SKY_VERTEX = /* glsl */ `
  varying vec3 vDir;
  void main() {
    vDir = normalize(position);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const SKY_FRAGMENT = /* glsl */ `
  precision highp float;
  uniform vec3 uHorizon;
  uniform vec3 uLow;
  uniform vec3 uMid;
  uniform vec3 uTop;
  uniform vec3 uSunColor;
  uniform vec3 uSunDir;
  uniform float uTime;
  uniform float uClouds;
  varying vec3 vDir;

  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }
  float vnoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = hash21(i);
    float b = hash21(i + vec2(1.0, 0.0));
    float c = hash21(i + vec2(0.0, 1.0));
    float d = hash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  }
  float fbm(vec2 p) {
    float v = 0.0;
    float a = 0.5;
    for (int i = 0; i < 4; i++) {
      v += a * vnoise(p);
      p = p * 2.03 + vec2(17.1, 9.2);
      a *= 0.5;
    }
    return v;
  }

  void main() {
    vec3 d = normalize(vDir);
    float h = d.y;

    vec3 col = mix(uHorizon, uLow, smoothstep(0.0, 0.11, h));
    col = mix(col, uMid, smoothstep(0.08, 0.34, h));
    col = mix(col, uTop, smoothstep(0.3, 0.88, h));
    // Below the horizon keep a warm haze tone so the sea melts into the sky.
    col = mix(uHorizon * 0.92, col, smoothstep(-0.08, 0.02, h));

    float sd = max(dot(d, uSunDir), 0.0);
    col += uSunColor * (pow(sd, 5.0) * 0.18 + pow(sd, 22.0) * 0.34 + pow(sd, 95.0) * 0.55);

    if (uClouds > 0.5 && h > 0.005) {
      vec2 uv = d.xz / (h + 0.2);
      uv += vec2(uTime * 0.0045, uTime * 0.0012);
      float n = fbm(uv * 1.15 + vec2(3.7, 1.4));
      float n2 = fbm(uv * 2.6 + vec2(9.1, 4.4));
      float wisps = smoothstep(0.5, 0.78, n * 0.78 + n2 * 0.28);
      float band = smoothstep(0.015, 0.09, h) * (1.0 - smoothstep(0.2, 0.5, h));
      vec3 cloudCol = mix(vec3(0.28, 0.18, 0.42), uSunColor * 0.95, 0.3 + 0.62 * pow(sd, 2.2));
      cloudCol += vec3(0.12, 0.06, 0.08) * smoothstep(0.65, 0.95, n2);
      col = mix(col, cloudCol, clamp(wisps * band * 1.15, 0.0, 0.8));
    }

    // Big cinematic sun disc near the horizon.
    float disc = smoothstep(0.99930, 0.99972, sd);
    vec3 sunCore = vec3(1.0, 0.84, 0.6) * 2.6;
    col = mix(col, sunCore, disc);

    // A few stars very high in the blue part of the sky.
    if (h > 0.5) {
      vec2 sp = d.xz / (h + 0.3) * 90.0;
      float star = step(0.9975, hash21(floor(sp)));
      col += vec3(0.85, 0.9, 1.0) * star * smoothstep(0.5, 0.95, h) * 0.65;
    }

    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

const OCEAN_VERTEX = /* glsl */ `
  uniform float uTime;
  varying vec3 vWorldPos;
  varying vec3 vNormalW;
  void main() {
    vec3 p = position;
    float t = uTime;
    float a1 = p.x * 0.035 + t * 0.85;
    float a2 = p.z * 0.047 + t * 0.62 + 1.3;
    float a3 = (p.x + p.z) * 0.085 + t * 1.35;
    float w1 = sin(a1) * 0.13;
    float w2 = sin(a2) * 0.11;
    float w3 = sin(a3) * 0.055;
    p.y += w1 + w2 + w3;
    float dx = cos(a1) * 0.035 * 0.13 + cos(a3) * 0.085 * 0.055;
    float dz = cos(a2) * 0.047 * 0.11 + cos(a3) * 0.085 * 0.055;
    vNormalW = normalize(vec3(-dx, 1.0, -dz));
    vec4 wp = modelMatrix * vec4(p, 1.0);
    vWorldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const OCEAN_Y_GLSL = OCEAN_Y.toFixed(3);

const OCEAN_FRAGMENT = /* glsl */ `
  precision highp float;
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform vec3 uDeep;
  uniform vec3 uShallow;
  uniform vec3 uHorizon;
  uniform vec3 uSkyMid;
  uniform float uTime;
  uniform sampler2D uNormalMap;
  uniform sampler2D uReflectionMap;
  uniform mat4 uReflectionMatrix;
  uniform float uReflectionStrength;
  varying vec3 vWorldPos;
  varying vec3 vNormalW;
  ${GLSL_NOISE}

  void main() {
    vec3 N = normalize(vNormalW);
    vec3 V = normalize(cameraPosition - vWorldPos);
    vec2 ruv = vWorldPos.xz;
    // Noise fields drive the fine ripples, the shore wash and the whitecaps.
    float nA = fbm2(ruv * 0.085 + vec2(uTime * 0.11, uTime * 0.04));
    float nB = fbm2(ruv * 0.21 + vec2(-uTime * 0.16, uTime * 0.07) + 7.3);
    // Tiled procedural normal map, scrolled at two scales, adds crisp wavelets.
    vec2 nUv1 = ruv * 0.045 + vec2(uTime * 0.013, uTime * 0.006);
    vec2 nUv2 = ruv * 0.105 + vec2(-uTime * 0.021, uTime * 0.012) + vec2(0.37, 0.61);
    vec3 nm1 = texture2D(uNormalMap, nUv1).xyz * 2.0 - 1.0;
    vec3 nm2 = texture2D(uNormalMap, nUv2).xyz * 2.0 - 1.0;
    N.xz += (nm1.xy + nm2.xy * 0.65) * 0.34;
    // Fine ripples break up the reflections without extra geometry.
    N.xz += vec2(
      sin(ruv.x * 0.31 + ruv.y * 0.12 + uTime * 1.8),
      cos(ruv.y * 0.34 - ruv.x * 0.1 - uTime * 1.4)
    ) * 0.055;
    N.xz += (vec2(nA, nB) - 0.5) * 0.1;
    N.xz += vec2(
      sin(ruv.x * 0.85 - uTime * 2.3),
      cos(ruv.y * 0.92 + uTime * 2.0)
    ) * 0.022;
    N = normalize(N);

    float fres = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 4.0);
    vec2 rel = vWorldPos.xz - vec2(0.0, 38.0);
    float relLen = length(rel);
    float shore = smoothstep(440.0, 235.0, relLen);
    vec3 water = mix(uDeep, uShallow, shore * 0.62 + 0.12 * N.x);

    vec3 R = reflect(-V, N);
    vec3 skyRef = mix(uHorizon, uSkyMid, smoothstep(0.0, 0.3, R.y));
    // Planar reflection: project the surface point into the mirrored view and
    // sample the reflected scene, distorting it with the ripple normal.
    vec4 reflCoord = uReflectionMatrix * vec4(vWorldPos.x, ${OCEAN_Y_GLSL}, vWorldPos.z, 1.0);
    vec2 reflUv = reflCoord.xy / max(reflCoord.w, 0.0001) + N.xz * 0.055;
    reflUv = clamp(reflUv, vec2(0.002), vec2(0.998));
    vec3 planarRefl = min(texture2D(uReflectionMap, reflUv).rgb, vec3(12.0));
    vec3 reflectionCol = mix(skyRef, planarRefl, uReflectionStrength);
    vec3 col = mix(water, reflectionCol, clamp(fres * 0.82 + 0.09, 0.0, 1.0));

    vec3 Rsun = reflect(-uSunDir, N);
    float align = clamp(dot(Rsun, V), 0.0, 1.0);
    float glint = pow(align, 150.0);
    float glow = pow(align, 10.0);
    col += uSunColor * (glint * 2.4 + glow * 0.2);

    // Procedural shore wash: noise foam lines that roll toward the beach.
    float ang = atan(rel.y, rel.x);
    float wash = smoothstep(0.34, 0.48, shore) * (1.0 - smoothstep(0.58, 0.78, shore));
    float waves = fbm2(vec2(ang * 7.0 + 2.0, shore * 46.0 - uTime * 0.5));
    float lace = smoothstep(0.5, 0.72, waves + 0.08 * sin(uTime * 0.8 + ang * 11.0)) * wash;
    // Sparse whitecaps where both noise fields crest together.
    float caps = smoothstep(0.74, 0.9, nA) * smoothstep(0.66, 0.86, nB);
    col = mix(col, vec3(1.0, 0.88, 0.78), clamp(lace * 0.5 + caps * 0.22, 0.0, 1.0));

    float dist = length(vWorldPos.xz - cameraPosition.xz);
    col = mix(col, uHorizon, smoothstep(230.0, 1100.0, dist) * 0.95);

    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

function makeSkyMaterial(clouds = true) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uHorizon: { value: new THREE.Color(0xffae7a) },
      uLow: { value: new THREE.Color(0xf28d7c) },
      uMid: { value: new THREE.Color(0x8d5c9f) },
      uTop: { value: new THREE.Color(0x10183b) },
      uSunColor: { value: new THREE.Color(0xffb066) },
      uSunDir: { value: SUN_DIR.clone() },
      uTime: { value: 0 },
      uClouds: { value: clouds ? 1 : 0 },
    },
    vertexShader: SKY_VERTEX,
    fragmentShader: SKY_FRAGMENT,
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: false,
    fog: false,
  });
}

export function createEnvironmentTexture(renderer, options = {}) {
  // Preferred path: the procedural HDRI sky (equirect texture -> PMREM).
  try {
    const hdri = createHDRISky(renderer, SUN_DIR, options);
    return hdri.envMap;
  } catch (err) {
    console.warn('HDRI sky unavailable, using the procedural fallback environment.', err);
  }

  // Fallback: render the old sky dome shader into a PMREM environment.
  const envScene = new THREE.Scene();
  const skyMat = makeSkyMaterial(false);
  const sky = new THREE.Mesh(new THREE.SphereGeometry(100, 32, 16), skyMat);
  envScene.add(sky);

  const sun = new THREE.Mesh(
    new THREE.SphereGeometry(7, 16, 12),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(14, 9, 5), toneMapped: false })
  );
  sun.position.copy(SUN_DIR).multiplyScalar(74);
  envScene.add(sun);

  const ground = new THREE.Mesh(
    new THREE.CircleGeometry(130, 24),
    new THREE.MeshBasicMaterial({ color: 0x40392c })
  );
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -8;
  envScene.add(ground);

  const pmrem = new THREE.PMREMGenerator(renderer);
  const target = pmrem.fromScene(envScene, 0.045, 0.1, 300);
  pmrem.dispose();
  sky.geometry.dispose();
  skyMat.dispose();
  sun.geometry.dispose();
  sun.material.dispose();
  ground.geometry.dispose();
  ground.material.dispose();
  return target.texture;
}

/* ==========================================================================
   Small texture builders
   ========================================================================== */

function adTexture(variant) {
  const w = 720;
  const h = 120;
  const c = makeCanvas(w, h);
  const ctx = c.getContext('2d');
  const designs = [
    { bg: ['#101624', '#080b14'], fg: '#fff8ef', accent: '#ffb347', big: 'APEX DRIVE', small: 'OFFICIAL SUNSET CIRCUIT' },
    { bg: ['#f3ebdb', '#e7dcc6'], fg: '#1b1d25', accent: '#e2432f', big: 'VELOCE', small: 'TORINO · ITALIA' },
    { bg: ['#ff9b47', '#ff6a3a'], fg: '#20100a', accent: '#2a140b', big: 'SUNSET FM', small: '98.6 · COSTA SERA' },
    { bg: ['#0f5663', '#0a3744'], fg: '#f4fff9', accent: '#6de6d5', big: 'COSTA SERA', small: 'TURISMO' },
    { bg: ['#b91c2c', '#8e1422'], fg: '#fff3e6', accent: '#ffd27a', big: 'TURBO COLA', small: 'ICE COLD SPEED' },
  ];
  const d = designs[variant % designs.length];
  const g = ctx.createLinearGradient(0, 0, w, 0);
  g.addColorStop(0, d.bg[0]);
  g.addColorStop(1, d.bg[1]);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);

  ctx.fillStyle = d.accent;
  ctx.fillRect(0, 0, 14, h);
  ctx.fillRect(w - 14, 0, 14, h);
  for (let i = 0; i < 3; i++) {
    ctx.globalAlpha = 0.2;
    ctx.beginPath();
    ctx.moveTo(w - 180 + i * 34, h);
    ctx.lineTo(w - 158 + i * 34, h);
    ctx.lineTo(w - 118 + i * 34, 0);
    ctx.lineTo(w - 140 + i * 34, 0);
    ctx.fillStyle = d.accent;
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillStyle = d.fg;
  ctx.font = 'italic 900 76px "Barlow Condensed", "Arial Narrow", Impact, sans-serif';
  ctx.fillText(d.big, 44, 58);
  ctx.fillStyle = d.accent;
  ctx.font = '800 17px "Manrope Variable", Manrope, system-ui, sans-serif';
  ctx.fillText(d.small, 48, 101);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function tireTexture() {
  const c = makeCanvas(64, 64);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#ff6a1f';
  ctx.fillRect(0, 0, 64, 64);
  ctx.fillStyle = '#f6efe2';
  ctx.fillRect(0, 24, 64, 15);
  ctx.fillStyle = 'rgba(0,0,0,0.22)';
  ctx.fillRect(0, 0, 64, 4);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function balloonTexture(palette) {
  const w = 256;
  const h = 128;
  const c = makeCanvas(w, h);
  const ctx = c.getContext('2d');
  const stripes = 12;
  for (let i = 0; i < stripes; i++) {
    ctx.fillStyle = palette[i % palette.length];
    ctx.fillRect((i / stripes) * w, 0, w / stripes + 1, h);
  }
  const g = ctx.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, 'rgba(255,255,255,0.18)');
  g.addColorStop(0.55, 'rgba(0,0,0,0)');
  g.addColorStop(1, 'rgba(0,0,0,0.38)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function glowTexture() {
  const c = makeCanvas(128, 128);
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.2, 'rgba(255,255,255,0.7)');
  g.addColorStop(0.55, 'rgba(255,255,255,0.18)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}

/* ==========================================================================
   Build helpers
   ========================================================================== */

function addFixedBox(world, RAPIER, fixedBody, x, y, z, hx, hy, hz, yaw = 0, groups = COLLISION_GROUPS.obstacle, restitution = 0.05) {
  const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
  const desc = RAPIER.ColliderDesc.cuboid(hx, hy, hz)
    .setTranslation(x, y, z)
    .setRotation({ x: q.x, y: q.y, z: q.z, w: q.w })
    .setCollisionGroups(groups)
    .setRestitution(restitution)
    .setFriction(0.8);
  return world.createCollider(desc, fixedBody);
}

function addFixedCylinder(world, RAPIER, fixedBody, x, y, z, halfHeight, radius, groups = COLLISION_GROUPS.obstacle) {
  const desc = RAPIER.ColliderDesc.cylinder(halfHeight, radius)
    .setTranslation(x, y, z)
    .setCollisionGroups(groups)
    .setRestitution(0.05)
    .setFriction(0.8);
  return world.createCollider(desc, fixedBody);
}

/* --------------------------------------------------------------------------
   Small geometry helpers for richer static detail. Parts are merged into a
   single BufferGeometry so extra shape detail costs almost no extra draw calls.
   -------------------------------------------------------------------------- */

function boxPart(w, h, d, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) {
  return { geo: new THREE.BoxGeometry(w, h, d), x, y, z, rx, ry, rz };
}

function cylPart(rTop, rBot, h, seg, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) {
  return { geo: new THREE.CylinderGeometry(rTop, rBot, h, seg), x, y, z, rx, ry, rz };
}

function spherePart(r, ws, hs, x = 0, y = 0, z = 0, sx = 1, sy = 1, sz = 1) {
  const p = { geo: new THREE.SphereGeometry(r, ws, hs), x, y, z };
  if (sx !== 1 || sy !== 1 || sz !== 1) {
    p.sx = sx;
    p.sy = sy;
    p.sz = sz;
  }
  return p;
}

/** Merges positioned parts into one BufferGeometry. Parts are consumed. */
function mergeParts(parts) {
  const geos = [];
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  const pos = new THREE.Vector3();
  const scl = new THREE.Vector3();
  for (const p of parts) {
    const g = p.geo;
    e.set(p.rx || 0, p.ry || 0, p.rz || 0, 'YXZ');
    q.setFromEuler(e);
    pos.set(p.x || 0, p.y || 0, p.z || 0);
    scl.set(p.sx || 1, p.sy || 1, p.sz || 1);
    m.compose(pos, q, scl);
    g.applyMatrix4(m);
    geos.push(g);
  }
  const merged = mergeGeometries(geos, false);
  geos.forEach((g) => g.dispose());
  return merged;
}

function partMesh(parts, material, { cast = true, receive = false } = {}) {
  const mesh = new THREE.Mesh(mergeParts(parts), material);
  mesh.castShadow = cast;
  mesh.receiveShadow = receive;
  return mesh;
}

function buildSky(scene) {
  const mat = makeSkyMaterial(true);
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1800, 48, 24), mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = -100;
  scene.add(mesh);
  return { mesh, mat };
}

function buildOcean(scene) {
  const geo = new THREE.PlaneGeometry(3600, 3600, 120, 120);
  geo.rotateX(-Math.PI / 2);
  // Planar reflection target + mirrored camera for the water surface.
  const reflection = new PlanarReflection({ planeY: OCEAN_Y });
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uNormalMap: { value: createWaterNormalMap() },
      uReflectionMap: { value: reflection.target.texture },
      uReflectionMatrix: { value: reflection.textureMatrix },
      uReflectionStrength: { value: 0 },
      uSunDir: { value: SUN_DIR.clone() },
      uSunColor: { value: new THREE.Color(0xffb672) },
      uDeep: { value: new THREE.Color(0x0c3348) },
      uShallow: { value: new THREE.Color(0x1d6c7a) },
      uHorizon: { value: new THREE.Color(0xf4a37d) },
      uSkyMid: { value: new THREE.Color(0x8c619f) },
    },
    vertexShader: OCEAN_VERTEX,
    fragmentShader: OCEAN_FRAGMENT,
    fog: false,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(0, OCEAN_Y, 38);
  mesh.renderOrder = -50;
  scene.add(mesh);
  return { mesh, mat, reflection };
}

function buildIsland(scene) {
  const center = ISLAND_CENTER;
  const angular = 160;
  const rings = 24;
  const positions = [];
  const colors = [];
  const uvs = [];
  const indices = [];

  const grassA = new THREE.Color(0x7d9a55);
  const grassB = new THREE.Color(0x9cad5c);
  const grassC = new THREE.Color(0x5f8646);
  const sand = new THREE.Color(0xe8c48c);
  const wetSand = new THREE.Color(0x9c7b5c);
  const rock = new THREE.Color(0x58524c);

  for (let r = 0; r <= rings; r++) {
    const t = r / rings;
    for (let a = 0; a <= angular; a++) {
      const theta = (a / angular) * Math.PI * 2;
      const cr = coastRadius(theta);
      const rad = cr * t;
      const x = center.x + Math.sin(theta) * rad;
      const z = center.z + Math.cos(theta) * rad;
      let y = islandHeight(t);
      // Rolling sand dunes on the outer coast. The fade starts outside the
      // area where the car can drive, so the physics floor stays flat.
      const duneFade = smoothstep(238, 282, rad) * smoothstep(0.66, 0.84, t) * (1 - smoothstep(0.9, 0.965, t));
      if (duneFade > 0) y += duneFade * (0.12 + 0.8 * Math.pow(fbm2(x * 0.028, z * 0.028, 4, 73), 1.6));
      positions.push(x, y, z);
      // World-space UVs for the tiled ground normal map (one tile about 9 m).
      uvs.push(x * 0.11, z * 0.11);

      // Layered noise: broad grass tone, fine mottling and dry summer patches.
      const big = fbm2(x * 0.013, z * 0.013, 4, 11);
      const mid = fbm2(x * 0.047 + 9.2, z * 0.047 - 3.4, 3, 37);
      const fine = fbm2(x * 0.16, z * 0.16, 2, 53);
      const tone = clamp(big * 0.72 + mid * 0.28, 0, 1);
      const g = grassC.clone().lerp(grassA, smoothstep(0.34, 0.56, tone)).lerp(grassB, smoothstep(0.52, 0.78, tone));
      g.offsetHSL(0.008 * (fine - 0.5), 0.02 * (mid - 0.5), 0.085 * (fine - 0.5));
      const dryN = fbm2(x * 0.021 + 5.1, z * 0.031 + 1.2, 3, 91);
      const dry = smoothstep(0.56, 0.72, dryN);
      g.lerp(new THREE.Color(0xb3a65e), dry * 0.55);

      // Noise-perturbed shoreline: sand and wet sand creep in and out along
      // the coast, and a ripple pattern marks the beach.
      const shoreN = (fbm2(theta * 1.9 + 4.2, z * 0.008 + theta * 0.6, 3, 67) - 0.5) * 0.032;
      const tS = t + shoreN;
      let col = g;
      const toSand = smoothstep(0.8, 0.895, tS);
      if (toSand > 0) {
        col = g.clone().lerp(sand, toSand);
        const ripple = 0.5 + 0.5 * Math.sin(fbm2(x * 0.06, z * 0.06, 2, 41) * 28 + x * 0.12);
        col.lerp(new THREE.Color(0xd9b073), toSand * ripple * 0.22);
        const wet = smoothstep(0.9, 0.955, tS);
        col.lerp(wetSand, wet * 0.8);
        const rocky = smoothstep(0.965, 1.0, tS);
        col.lerp(rock, rocky * 0.75);
      }
      colors.push(col.r, col.g, col.b);
    }
  }
  const row = angular + 1;
  for (let r = 0; r < rings; r++) {
    for (let a = 0; a < angular; a++) {
      const i0 = r * row + a;
      const i1 = i0 + 1;
      const i2 = i0 + row;
      const i3 = i2 + 1;
      // CCW winding as seen from above so the island faces point upward.
      indices.push(i0, i2, i1, i1, i2, i3);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 1.0,
    metalness: 0.0,
    envMapIntensity: 0.15,
    normalMap: createGroundNormalMap(),
    normalScale: new THREE.Vector2(0.36, 0.36),
    roughnessMap: createGroundRoughnessMap(),
    aoMap: createGroundAOMap(),
    aoMapIntensity: 0.55,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  mesh.name = 'island';
  scene.add(mesh);

  // Foam ring that hugs the shoreline.
  const foamPos = [];
  const foamIdx = [];
  const segs = 150;
  for (let ring = 0; ring < 2; ring++) {
    const tt = ring === 0 ? 0.898 : 0.919;
    for (let a = 0; a <= segs; a++) {
      const theta = (a / segs) * Math.PI * 2;
      const cr = coastRadius(theta);
      const rad = cr * tt;
      foamPos.push(
        center.x + Math.sin(theta) * rad,
        OCEAN_Y + 0.13 + ring * 0.005,
        center.z + Math.cos(theta) * rad
      );
      if (a < segs) {
        const i = ring * (segs + 1) + a;
        foamIdx.push(i, i + 1, i + segs + 1, i + 1, i + segs + 2, i + segs + 1);
      }
    }
  }
  const foamGeo = new THREE.BufferGeometry();
  foamGeo.setAttribute('position', new THREE.Float32BufferAttribute(foamPos, 3));
  foamGeo.setIndex(foamIdx);
  foamGeo.computeVertexNormals();
  const foamMat = new THREE.MeshBasicMaterial({
    color: 0xffe8d2,
    transparent: true,
    opacity: 0.34,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: true,
  });
  const foam = new THREE.Mesh(foamGeo, foamMat);
  foam.renderOrder = -40;
  scene.add(foam);

  return { mesh, foam, foamMat };
}

function buildMountains(scene) {
  const rand = mulberry32(4411);
  const group = new THREE.Group();
  group.name = 'far-mountains';
  const baseLow = new THREE.Color(0x9b6078);
  const baseHigh = new THREE.Color(0x3d3160);
  // Every mountain shares one material, so the whole range merges into one mesh.
  const mountainMat = new THREE.MeshBasicMaterial({ vertexColors: true, fog: true });
  const peaks = [
    [18, 760, 180],
    [45, 700, 150],
    [78, 780, 225],
    [106, 720, 175],
    [136, 820, 235],
    [166, 740, 185],
    [196, 800, 210],
    [226, 720, 150],
    [256, 760, 185],
    [284, 700, 130],
    [308, 840, 165],
  ];
  for (let pi = 0; pi < peaks.length; pi++) {
    const [angleDeg, radius, size] = peaks[pi];
    const a = (angleDeg * Math.PI) / 180;
    const x = ISLAND_CENTER.x + Math.sin(a) * radius;
    const z = ISLAND_CENTER.z + Math.cos(a) * radius;
    const height = size * (0.9 + rand() * 0.25);
    const rad = size * (0.9 + rand() * 0.18);
    const geo = new THREE.ConeGeometry(rad, height, 16, 8, false);
    const pos = geo.attributes.position;
    const seed = rand() * 10;
    const colors = [];
    const ridgeLight = new THREE.Color(0xc9838f);
    const valley = new THREE.Color(0x2c2a57);
    for (let i = 0; i < pos.count; i++) {
      const px = pos.getX(i);
      const py = pos.getY(i);
      const pz = pos.getZ(i);
      const ang = Math.atan2(pz, px);
      const yNorm = clamp((py + height / 2) / height, 0, 1);
      // Noise-driven buttresses, ridges and creases replace the smooth cone.
      const nx = Math.cos(ang) * 1.35 + seed;
      const nz = Math.sin(ang) * 1.35 + seed * 0.7;
      const buttress = fbm2(nx, nz, 3, 101 + pi) - 0.5;
      const ridge = ridged2(nx * 1.7 + yNorm * 1.2, nz * 1.7 - yNorm * 0.8, 3, 211 + pi);
      const k = 1 + buttress * 0.46 + (ridge - 0.55) * 0.24 * (1 - yNorm * 0.5);
      const radial = k * (0.7 + yNorm * 0.3);
      pos.setX(i, px * radial);
      pos.setZ(i, pz * radial);
      const crease = fbm2(ang * 2.3 + seed * 2.0, yNorm * 3.1 + seed, 3, 307 + pi) - 0.5;
      pos.setY(i, py + crease * height * 0.085 * (1 - yNorm * 0.4) + (ridged2(nx, nz, 2, 401 + pi) - 0.5) * height * 0.06);
      // Rock strata: warm lit ridges, dark creases and noisy snow lines.
      const strata = fbm2(yNorm * 6.5 + seed, ang * 1.4 + seed * 0.3, 3, 503 + pi);
      const c = baseLow.clone().lerp(baseHigh, clamp(yNorm * 1.05 + (strata - 0.5) * 0.4, 0, 1));
      c.lerp(ridgeLight, smoothstep(0.55, 0.85, ridge) * (1 - yNorm) * 0.42);
      c.lerp(valley, smoothstep(0.62, 0.9, strata) * yNorm * 0.25);
      colors.push(c.r, c.g, c.b);
    }
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, mountainMat);
    mesh.position.set(x, -3 + height / 2, z);
    mesh.rotation.y = rand() * Math.PI * 2;
    group.add(mesh);
  }
  mergeStatic(group, { name: 'mountains' });
  scene.add(group);
  return group;
}

/* ==========================================================================
   Scenery builders
   ========================================================================== */

// The grandstand was designed for the original Sunset start line at world
// (2, 150.2) heading +x. It is built in those old coordinates and then
// wrapped in a group placed at the selected circuit's start pose, so the
// stand always sits 23.5 m to the left (inside) of the start straight.
const STAND_OLD_START = { x: 2, z: 150.2 };
const STAND_OLD_CENTER = { x: 8, z: 126 };

function buildGrandstand(scene, world, RAPIER, fixed, track) {
  const group = new THREE.Group();
  const cx = 8;
  const width = 46;
  group.position.set(cx, 0, 0);

  const concrete = new THREE.MeshStandardMaterial({ color: 0x8d8a8d, roughness: 0.9, metalness: 0.05 });
  const seatColors = [0xe5603c, 0x2e7f8c, 0xf0e1c4, 0x38507c, 0xe9a04a];
  const frontWallMat = new THREE.MeshStandardMaterial({ color: 0x1c2333, roughness: 0.7, metalness: 0.2 });
  const accentMat = new THREE.MeshStandardMaterial({ color: 0xff8a3d, roughness: 0.5, metalness: 0.2, emissive: 0x7a320c, emissiveIntensity: 0.4 });
  const roofMat = new THREE.MeshStandardMaterial({ color: 0xece5d8, roughness: 0.65, metalness: 0.15 });
  const metalMat = new THREE.MeshStandardMaterial({ color: 0x222836, roughness: 0.4, metalness: 0.75, envMapIntensity: 0.8 });

  const rows = 6;
  const rowDepth = 2.25;
  const firstTop = 1.0 + 0.9;
  const frontZ = 134.0;

  // Front wall
  const frontWall = new THREE.Mesh(new THREE.BoxGeometry(width, 1.45, 0.55), frontWallMat);
  frontWall.position.set(0, 0.725, frontZ + 0.15);
  frontWall.castShadow = true;
  frontWall.receiveShadow = true;
  group.add(frontWall);
  const frontStripe = new THREE.Mesh(new THREE.BoxGeometry(width, 0.16, 0.58), accentMat);
  frontStripe.position.set(0, 1.36, frontZ + 0.17);
  group.add(frontStripe);

  const crowdBodyGeo = new THREE.BoxGeometry(0.46, 0.62, 0.34);
  const crowdHeadGeo = new THREE.SphereGeometry(0.155, 8, 6);
  const crowdMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9 });
  const headMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85 });
  const maxPeople = rows * 22;
  const bodies = new THREE.InstancedMesh(crowdBodyGeo, crowdMat, maxPeople);
  const heads = new THREE.InstancedMesh(crowdHeadGeo, headMat, maxPeople);
  bodies.castShadow = false;
  const rand = mulberry32(7788);
  const shirtPalette = [0xf6efe2, 0xff8a3d, 0x57c7c0, 0xf2c14e, 0xd94b3f, 0x34548f, 0xf0a6b4, 0x7ac77d, 0x2a2f3c];
  const skinPalette = [0xf1c7a2, 0xdba37a, 0xa86f4f, 0x7b4b33, 0xf5d5b8, 0xc9936b];
  let personIndex = 0;
  const dummy = new THREE.Object3D();
  const color = new THREE.Color();

  for (let r = 0; r < rows; r++) {
    const topY = firstTop + r * 0.9;
    const zc = frontZ - 0.7 - rowDepth / 2 - r * rowDepth;
    const step = new THREE.Mesh(new THREE.BoxGeometry(width, topY, rowDepth + 0.02), concrete);
    step.position.set(0, topY / 2, zc);
    step.castShadow = true;
    step.receiveShadow = true;
    group.add(step);

    const seatMat = new THREE.MeshStandardMaterial({ color: seatColors[r % seatColors.length], roughness: 0.65 });
    const seat = new THREE.Mesh(new THREE.BoxGeometry(width - 6.6, 0.15, 0.6), seatMat);
    seat.position.set(0, topY + 0.07, zc - rowDepth / 2 + 0.45);
    group.add(seat);
    const seatLip = new THREE.Mesh(new THREE.BoxGeometry(width - 6.6, 0.085, 0.09), seatMat);
    seatLip.position.set(0, topY + 0.04, zc - rowDepth / 2 + 0.78);
    group.add(seatLip);

    for (let k = 0; k < 22; k++) {
      if (rand() < 0.13) continue;
      const px = -width / 2 + 3.4 + (k / 21) * (width - 6.8) + randRange(rand, -0.4, 0.4);
      const pz = zc + randRange(rand, -0.3, 0.35);
      dummy.position.set(px, topY + 0.42 + 0.07, pz);
      dummy.rotation.set(0, randRange(rand, -0.3, 0.3), 0);
      dummy.scale.setScalar(randRange(rand, 0.9, 1.08));
      dummy.updateMatrix();
      bodies.setMatrixAt(personIndex, dummy.matrix);
      bodies.setColorAt(personIndex, color.setHex(pick(rand, shirtPalette)));
      dummy.position.y = topY + 0.42 + 0.07 + 0.43;
      dummy.updateMatrix();
      heads.setMatrixAt(personIndex, dummy.matrix);
      heads.setColorAt(personIndex, color.setHex(pick(rand, skinPalette)));
      personIndex++;
    }
  }
  bodies.count = personIndex;
  heads.count = personIndex;
  bodies.instanceMatrix.needsUpdate = true;
  heads.instanceMatrix.needsUpdate = true;
  if (bodies.instanceColor) bodies.instanceColor.needsUpdate = true;
  if (heads.instanceColor) heads.instanceColor.needsUpdate = true;
  group.add(bodies, heads);

  // Seat backs, one instanced mesh over every row, tinted per row.
  const seatBacks = new THREE.InstancedMesh(
    new THREE.BoxGeometry(0.46, 0.42, 0.085),
    new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.65 }),
    rows * 22
  );
  for (let r = 0; r < rows; r++) {
    const topY = firstTop + r * 0.9;
    const zc = frontZ - 0.7 - rowDepth / 2 - r * rowDepth;
    const benchZ = zc - rowDepth / 2 + 0.45;
    for (let k = 0; k < 22; k++) {
      const px = -width / 2 + 3.4 + (k / 21) * (width - 6.8);
      dummy.position.set(px, topY + 0.07 + 0.25, benchZ - 0.35);
      dummy.rotation.set(-0.15, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      const idx = r * 22 + k;
      seatBacks.setMatrixAt(idx, dummy.matrix);
      seatBacks.setColorAt(idx, color.setHex(seatColors[r % seatColors.length]));
    }
  }
  seatBacks.instanceMatrix.needsUpdate = true;
  if (seatBacks.instanceColor) seatBacks.instanceColor.needsUpdate = true;
  seatBacks.castShadow = true;
  group.add(seatBacks);

  // Front railing on top of the wall, plus a wall coping.
  const railParts = [
    boxPart(width, 0.12, 0.68, 0, 1.51, frontZ + 0.15),
    boxPart(width - 0.4, 0.075, 0.1, 0, 2.42, frontZ + 0.34),
    boxPart(width - 0.4, 0.045, 0.055, 0, 1.96, frontZ + 0.34),
  ];
  for (let i = 0; i <= 20; i++) {
    const px = -width / 2 + 0.4 + (i / 20) * (width - 0.8);
    railParts.push(boxPart(0.06, 0.92, 0.06, px, 1.96, frontZ + 0.34));
  }
  group.add(partMesh(railParts, metalMat, { receive: true }));

  const backZ = frontZ - 0.7 - rows * rowDepth;

  // Access stairs tucked inside the stand footprint at both ends.
  const stairParts = [];
  const stairSteps = 16;
  const stairRise = 0.4;
  const stairRun = 0.86;
  const stairTop = stairSteps * stairRise;
  const stairStartZ = backZ - 1.0;
  for (const side of [-1, 1]) {
    const sx = side * 21.55;
    for (let s = 0; s < stairSteps; s++) {
      const h = (s + 1) * stairRise;
      stairParts.push(boxPart(1.9, h, stairRun + 0.02, sx, h / 2, stairStartZ + s * stairRun + stairRun / 2));
    }
    const innerX = sx - side * 0.98;
    const z0 = stairStartZ;
    const z1 = stairStartZ + stairSteps * stairRun;
    const runLen = z1 - z0;
    const slopeLen = Math.hypot(runLen, stairTop);
    const slope = Math.atan2(stairTop, runLen);
    stairParts.push(boxPart(0.06, 0.085, slopeLen, innerX, stairTop / 2 + 1.0, (z0 + z1) / 2, -slope));
    for (let s = 0; s <= 5; s++) {
      const t = s / 5;
      stairParts.push(boxPart(0.055, 1.05, 0.055, innerX, stairTop * t + 0.52, z0 + runLen * t));
    }
  }
  group.add(partMesh(stairParts, concrete, { receive: true }));

  // Back wall with pilasters, coping and an accent band.
  const backWall = new THREE.Mesh(new THREE.BoxGeometry(width, 5.4, 0.5), concrete);
  backWall.position.set(0, 2.7, backZ - 0.25);
  backWall.castShadow = true;
  group.add(backWall);
  const backDetail = [boxPart(width + 0.34, 0.2, 0.76, 0, 5.48, backZ - 0.25)];
  for (let i = 0; i <= 8; i++) {
    const px = -width / 2 + 0.3 + (i / 8) * (width - 0.6);
    backDetail.push(boxPart(0.42, 5.4, 0.22, px, 2.7, backZ - 0.56));
  }
  group.add(partMesh(backDetail, concrete, { receive: true }));
  const backBand = new THREE.Mesh(new THREE.BoxGeometry(width - 0.4, 0.14, 0.05), accentMat);
  backBand.position.set(0, 4.25, backZ - 0.67);
  group.add(backBand);

  // Roof canopy + columns
  const roofZ = (frontZ + backZ) / 2 + 0.4;
  const roofDepth = frontZ - backZ + 3.6;
  const roof = new THREE.Mesh(new THREE.BoxGeometry(width + 3.2, 0.4, roofDepth), roofMat);
  roof.position.set(0, 12.5, roofZ);
  roof.rotation.x = -0.055;
  roof.castShadow = true;
  group.add(roof);
  const fascia = new THREE.Mesh(new THREE.BoxGeometry(width + 3.4, 0.72, 0.25), metalMat);
  fascia.position.set(0, 12.12, roofZ + roofDepth / 2 + 0.04);
  group.add(fascia);
  const roofEdge = new THREE.Mesh(new THREE.BoxGeometry(width + 3.45, 0.12, 0.29), accentMat);
  roofEdge.position.set(0, 11.74, roofZ + roofDepth / 2 + 0.06);
  group.add(roofEdge);

  const trussParts = [];
  const ribParts = [];
  const roofSlope = 0.055;
  for (let i = 0; i < 6; i++) {
    const px = -width / 2 + 1 + (i / 5) * (width - 2);
    const col = new THREE.Mesh(new THREE.BoxGeometry(0.42, 12.4, 0.42), metalMat);
    col.position.set(px, 6.2, backZ - 0.1);
    col.castShadow = true;
    group.add(col);
    const brace = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.16, 7.5), metalMat);
    brace.position.set(px, 12.05, backZ + 3.6);
    group.add(brace);

    // Cantilever truss under the canopy: tie beam, sloped top chord and posts.
    trussParts.push(boxPart(0.24, 0.28, roofDepth * 0.9, px, 11.36, roofZ));
    trussParts.push(boxPart(0.16, 0.24, roofDepth - 0.3, px, 12.02, roofZ, -roofSlope));
    for (const dz of [-6.6, -2.0, 2.6, 7.2]) {
      const yTop = 12.02 + roofSlope * dz - 0.12;
      const len = Math.max(0.16, yTop - 11.5);
      trussParts.push(boxPart(0.12, len, 0.12, px, 11.5 + len / 2, roofZ + dz));
      if (dz < 0) {
        // Diagonal knee brace from the column to the tie beam.
        const kneeLen = Math.hypot(1.6, 1.3);
        trussParts.push(boxPart(0.12, 0.12, kneeLen, px, 11.05, backZ + 0.75, Math.PI * 0.25 - 0.12));
      }
    }
    // Raised rib on top of the canopy along each truss line.
    ribParts.push(boxPart(0.11, 0.07, roofDepth - 0.4, px, 12.72, roofZ, -roofSlope));
  }
  group.add(partMesh(trussParts, metalMat));
  group.add(partMesh(ribParts, metalMat, { cast: false }));
  // Longitudinal edge purlins on the canopy.
  const purlinParts = [];
  for (const dz of [-roofDepth * 0.36, roofDepth * 0.36]) {
    purlinParts.push(boxPart(width + 2.8, 0.09, 0.14, 0, 12.7 + roofSlope * dz, roofZ + dz, -roofSlope));
  }
  group.add(partMesh(purlinParts, metalMat, { cast: false }));

  // Canopy downlights under the front edge.
  const lampParts = [];
  const lampHousingParts = [];
  const frontLampZ = roofZ + roofDepth / 2 - 1.2;
  for (let i = 0; i < 8; i++) {
    const px = -width / 2 + 2.4 + (i / 7) * (width - 4.8);
    lampHousingParts.push(boxPart(0.62, 0.14, 0.62, px, 11.82 + roofSlope * (frontLampZ - roofZ), frontLampZ));
    lampParts.push(boxPart(0.46, 0.05, 0.46, px, 11.72 + roofSlope * (frontLampZ - roofZ), frontLampZ));
  }
  group.add(partMesh(lampHousingParts, metalMat, { cast: false }));
  const lampGlowMat = new THREE.MeshBasicMaterial({ color: 0xffe6bd, toneMapped: false });
  group.add(partMesh(lampParts, lampGlowMat, { cast: false }));

  // Two flag poles on the canopy roof.
  const flagMats = [
    new THREE.MeshStandardMaterial({ color: 0xff8a3d, roughness: 0.6, side: THREE.DoubleSide, emissive: 0x7a320c, emissiveIntensity: 0.3 }),
    new THREE.MeshStandardMaterial({ color: 0xf2e6cf, roughness: 0.7, side: THREE.DoubleSide }),
  ];
  for (const side of [-1, 1]) {
    const fx = side * (width / 2 + 0.6);
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.065, 2.6, 8), metalMat);
    pole.position.set(fx, 13.75, backZ + 2.2);
    group.add(pole);
    const ball = new THREE.Mesh(new THREE.SphereGeometry(0.09, 8, 6), accentMat);
    ball.position.set(fx, 15.08, backZ + 2.2);
    group.add(ball);
    const flag = new THREE.Mesh(new THREE.PlaneGeometry(1.25, 0.7, 4, 1), flagMats[side > 0 ? 0 : 1]);
    flag.position.set(fx + side * 0.66, 14.5, backZ + 2.2);
    flag.rotation.y = side * 0.35;
    group.add(flag);
  }

  // Start pose of the active circuit. Fall back to the old Sunset pose when
  // no track is given (matches the untransformed coordinates).
  const gate = track && typeof track.getGate === 'function' ? track.getGate(0) : { x: STAND_OLD_START.x, z: STAND_OLD_START.z, yaw: Math.PI / 2 };
  const theta = gate.yaw - Math.PI / 2;
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);
  // newPos = S + R_y(theta) * (oldPos - oldStart)
  const mapPoint = (x, z) => {
    const vx = x - STAND_OLD_START.x;
    const vz = z - STAND_OLD_START.z;
    return { x: gate.x + vx * cos + vz * sin, z: gate.z - vx * sin + vz * cos };
  };

  const wrapper = new THREE.Group();
  wrapper.name = 'grandstand';
  wrapper.position.set(gate.x, 0, gate.z);
  wrapper.rotation.y = theta;
  // Inner group stays in Sunset coordinates; the wrapper moves and turns them.
  group.position.set(cx - STAND_OLD_START.x, 0, -STAND_OLD_START.z);
  // Collapse the many concrete, seat, roof and rail parts into a few meshes.
  mergeStatic(group, { name: 'grandstand' });
  wrapper.add(group);
  scene.add(wrapper);

  const colliderOld = { x: cx, z: (frontZ + backZ) / 2 - 0.2 };
  const colliderCenter = mapPoint(colliderOld.x, colliderOld.z);
  // One solid collider covers the whole stand.
  addFixedBox(world, RAPIER, fixed, colliderCenter.x, 3.4, colliderCenter.z, width / 2 + 0.3, 3.4, (frontZ - backZ) / 2 + 0.8, theta);

  const standCenter = mapPoint(STAND_OLD_CENTER.x, STAND_OLD_CENTER.z);
  return { group: wrapper, center: standCenter, theta };
}

function buildSponsorBoards(scene, world, RAPIER, fixed, track) {
  const placements = [
    [-58, -1], [-48, -1], [-38, -1], [-28, -1], [-18, -1], [-8, -1],
    [10, -1], [20, -1], [30, -1], [40, -1], [50, -1], [60, -1],
    [-52, 1], [-42, 1], [42, 1], [52, 1],
  ];
  const textures = [adTexture(0), adTexture(1), adTexture(2), adTexture(3), adTexture(4)];
  const mats = textures.map(
    (t) => new THREE.MeshStandardMaterial({ map: t, roughness: 0.7, metalness: 0.05, emissive: 0xffffff, emissiveMap: t, emissiveIntensity: 0.18 })
  );
  const wallMat = new THREE.MeshStandardMaterial({ color: 0x171b26, roughness: 0.6, metalness: 0.25 });
  const frameMat = new THREE.MeshStandardMaterial({ color: 0x323a4c, roughness: 0.42, metalness: 0.65, envMapIntensity: 0.8 });
  const boardW = 8.2;
  const boardH = 1.18;
  const planeGeo = new THREE.PlaneGeometry(boardW, boardH);
  placements.forEach(([offset, side], index) => {
    const lat = side * (ROAD_HALF + 2.65);
    const pose = track.poseFromStart(offset, lat);
    const nx = side < 0 ? 1 : -1; // normal points toward the track centre
    const g = new THREE.Group();
    g.position.set(pose.x, 0, pose.z);
    g.rotation.y = pose.yaw;

    const wall = new THREE.Mesh(new THREE.BoxGeometry(boardW + 0.18, 1.32, 0.22), wallMat);
    wall.position.y = 0.66;
    wall.rotation.y = (nx * Math.PI) / 2;
    wall.castShadow = true;
    wall.receiveShadow = true;
    g.add(wall);

    const plane = new THREE.Mesh(planeGeo, mats[index % mats.length]);
    plane.position.set(nx * 0.125, 0.68, 0);
    plane.rotation.y = (nx * Math.PI) / 2;
    g.add(plane);

    // Metal frame around the board, bolted feet and rear stay struts.
    const frameParts = [
      boxPart(0.3, 0.1, boardW + 0.38, 0, 1.35, 0),
      boxPart(0.3, 0.1, boardW + 0.38, 0, 0.035, 0),
      boxPart(0.3, 1.36, 0.17, 0, 0.67, boardW / 2 + 0.13),
      boxPart(0.3, 1.36, 0.17, 0, 0.67, -(boardW / 2 + 0.13)),
    ];
    for (const fz of [-3.3, 0, 3.3]) {
      frameParts.push(boxPart(1.05, 0.075, 0.46, 0, 0.038, fz));
      frameParts.push(boxPart(0.1, 0.1, 0.1, nx * 0.37, 0.08, fz));
    }
    for (const fz of [-boardW / 2 + 0.8, boardW / 2 - 0.8]) {
      frameParts.push(boxPart(0.075, 1.55, 0.075, -nx * 0.42, 0.66, fz, 0, 0, nx * 0.62));
      frameParts.push(boxPart(0.62, 0.07, 0.075, -nx * 0.2, 1.17, fz));
    }
    g.add(partMesh(frameParts, frameMat));

    scene.add(g);
    addFixedBox(world, RAPIER, fixed, pose.x, 0.66, pose.z, 0.14, 0.66, boardW / 2, pose.yaw);
  });
}

function buildLightPoles(scene, world, RAPIER, fixed, track) {
  const glowTex = glowTexture();
  const poleMat = new THREE.MeshStandardMaterial({ color: 0x1b202b, roughness: 0.45, metalness: 0.7, envMapIntensity: 0.7 });
  const lampMat = new THREE.MeshBasicMaterial({ color: 0xffe7bd, toneMapped: false });
  const glowMatProto = new THREE.SpriteMaterial({
    map: glowTex,
    color: 0xffc47a,
    transparent: true,
    opacity: 0.6,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    toneMapped: false,
  });
  const poles = [
    [-62, -1], [-62, 1], [-20, -1], [22, -1], [58, -1], [58, 1],
    [0.225, 1], [0.62, -1],
  ];
  const length = track.length;
  const group = new THREE.Group();
  poles.forEach(([pos, side], idx) => {
    const offset = Math.abs(pos) <= 1 ? pos * length : pos;
    const lat = side * (ROAD_HALF + 3.1);
    const pose = track.poseFromStart(offset, lat);
    const g = new THREE.Group();
    g.position.set(pose.x, 0, pose.z);
    g.rotation.y = pose.yaw;

    const h = 8.6;
    // Arm reaches toward the road (local X points left; track centre is at -side direction).
    const dir = -side;
    const poleParts = [
      // Stepped plinth, base flange and shaft collar.
      cylPart(0.42, 0.5, 0.22, 12, 0, 0.11, 0),
      cylPart(0.28, 0.38, 0.32, 12, 0, 0.38, 0),
      cylPart(0.2, 0.24, 0.12, 12, 0, 0.6, 0),
      // Tapered shaft.
      cylPart(0.08, 0.16, 7.9, 10, 0, 4.55, 0),
      // Outreach arm, elbow and lamp hood.
      boxPart(1.0, 0.11, 0.11, dir * 0.5, 8.54, 0),
      boxPart(0.62, 0.1, 0.1, dir * 1.22, 8.46, 0, 0, 0, -dir * 0.32),
      boxPart(0.9, 0.14, 0.36, dir * 1.74, 8.32, 0),
      boxPart(0.98, 0.09, 0.44, dir * 1.74, 8.415, 0),
      spherePart(0.105, 8, 6, 0, 8.56, 0),
    ];
    g.add(partMesh(poleParts, poleMat));
    const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.74, 0.055, 0.27), lampMat);
    lamp.position.set(dir * 1.74, 8.235, 0);
    g.add(lamp);
    const glow = new THREE.Sprite(glowMatProto.clone());
    glow.position.set(dir * 1.74, 8.18, 0);
    glow.scale.set(3.8, 3.8, 1);
    g.add(glow);

    scene.add(g);
    // Only the nearer poles need colliders; far ones are decorative.
    if (idx < 7) {
      const left = new THREE.Vector3(Math.cos(pose.yaw), 0, -Math.sin(pose.yaw));
      addFixedCylinder(world, RAPIER, fixed, pose.x, 1.7, pose.z, 1.7, 0.22);
    }
  });
  return group;
}

function buildPalms(scene, world, RAPIER, fixed, track, occupied) {
  const center = ISLAND_CENTER;
  const rand = mulberry32(20261);
  const spots = [];

  const spaced = (x, z, r) => {
    for (const o of spots) {
      if ((o.x - x) ** 2 + (o.z - z) ** 2 < r * r) return false;
    }
    return true;
  };
  const tryAdd = (x, z, minTrack = 14.5, spacing = 5.5) => {
    const near = track.nearest(x, z);
    if (near.dist < minTrack) return false;
    const dc = Math.hypot(x - ISLAND_CENTER.x, z - ISLAND_CENTER.z);
    if (dc > 288) return false;
    if (!spaced(x, z, spacing)) return false;
    for (const o of occupied) {
      if ((o.x - x) ** 2 + (o.z - z) ** 2 < (o.r + 1.5) ** 2) return false;
    }
    spots.push({ x, z });
    return true;
  };

  // Coastal palms
  let tries = 0;
  while (spots.length < 26 && tries < 500) {
    tries++;
    const theta = rand() * Math.PI * 2;
    const rad = coastRadius(theta) * randRange(rand, 0.76, 0.875);
    tryAdd(center.x + Math.sin(theta) * rad, center.z + Math.cos(theta) * rad, 15, 6.5);
  }
  // Palms lining the beach side of the start straight
  tries = 0;
  let startPalms = 0;
  while (startPalms < 11 && tries < 300) {
    tries++;
    const x = randRange(rand, -78, 96);
    const z = randRange(rand, 164, 190);
    if (tryAdd(x, z, 12.5, 6.2)) startPalms++;
  }
  // Around the village and lighthouse
  tries = 0;
  let extra = 0;
  while (extra < 10 && tries < 300) {
    tries++;
    const theta = rand() * Math.PI * 2;
    const rad = randRange(rand, 20, 58);
    const x = -28 + Math.cos(theta) * rad;
    const z = 56 + Math.sin(theta) * rad;
    if (tryAdd(x, z, 16, 6)) extra++;
  }
  // Near lighthouse peninsula
  for (let i = 0; i < 5; i++) {
    const a = rand() * Math.PI * 2;
    const r = randRange(rand, 9, 24);
    tryAdd(88 + Math.cos(a) * r, 224 + Math.sin(a) * r, 13, 5);
  }

  const count = spots.length;
  // Curved, ringed trunk: stacked rings with a gentle S-bend, a flared foot
  // and raised leaf scars so each palm reads as a real trunk, not a pole.
  const trunkGeo = new THREE.CylinderGeometry(0.19, 0.38, 1, 9, 14, false);
  trunkGeo.translate(0, 0.5, 0);
  {
    const tp = trunkGeo.attributes.position;
    for (let i = 0; i < tp.count; i++) {
      const y = tp.getY(i);
      const x = tp.getX(i);
      const z = tp.getZ(i);
      const r = Math.hypot(x, z);
      const ang = Math.atan2(z, x);
      const bend = Math.sin(y * Math.PI * 0.95) * 0.3 * (y - 0.12);
      const ring = 1 + Math.sin(y * Math.PI * 17) * 0.05;
      const flare = 1 + 0.22 * Math.exp(-y * 12);
      const rr = r * ring * flare;
      tp.setXYZ(i, Math.cos(ang) * rr + bend, y, Math.sin(ang) * rr + bend * 0.45);
    }
    trunkGeo.computeVertexNormals();
  }
  const trunks = new THREE.InstancedMesh(
    trunkGeo,
    new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.94, metalness: 0.0 }),
    count
  );
  trunks.castShadow = true;
  trunks.receiveShadow = true;

  // Feathered, arched frond: a pointed leaf with leaflet notches and a V fold.
  const leafGeo = new THREE.PlaneGeometry(4.3, 1.05, 12, 2);
  {
    const p = leafGeo.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const ox = p.getX(i);
      const oy = p.getY(i);
      const u = clamp((ox + 2.15) / 4.3, 0, 1);
      const feather = 0.8 + 0.2 * Math.cos(u * 30.0);
      const width = (0.1 + 0.96 * Math.sin(Math.PI * Math.pow(u, 0.7))) * feather;
      const arch = 0.86 * Math.sin(u * Math.PI * 0.56) - 2.2 * u * u * u;
      p.setXYZ(i, u * 4.3, arch + 0.34 * u * oy * 2, oy * 2 * width);
    }
    leafGeo.computeVertexNormals();
  }
  const frondsPerPalm = 11;
  // Fake subsurface scattering: low sunset light glows through thin fronds.
  const leafMat = applySubsurface(
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.78,
      metalness: 0.0,
      side: THREE.DoubleSide,
      envMapIntensity: 0.25,
    }),
    { color: 0xcfe06a, strength: 0.14, power: 3.0, wrap: 0.14, thickness: 0.35, spread: 0.22 }
  );
  const leaves = new THREE.InstancedMesh(leafGeo, leafMat, count * frondsPerPalm);
  leaves.castShadow = true;
  // Coconut clusters under the crown.
  const nutGeo = new THREE.SphereGeometry(0.17, 8, 6);
  const nuts = new THREE.InstancedMesh(
    nutGeo,
    new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85 }),
    count * 3
  );
  nuts.castShadow = false;

  const trunkPalette = [0x72563f, 0x806249, 0x634b3a, 0x8b6a4d];
  const leafPalette = [0x4e7a3b, 0x60873f, 0x6f8f45, 0x456f38, 0x7c964b];
  const dummy = new THREE.Object3D();
  const color = new THREE.Color();
  const quat = new THREE.Quaternion();
  const euler = new THREE.Euler();

  spots.forEach((spot, i) => {
    const height = randRange(rand, 6.4, 10.2);
    const leanX = randRange(rand, -0.12, 0.12) + 0.05;
    const leanZ = randRange(rand, -0.1, 0.1);
    euler.set(leanX, rand() * 6.28, leanZ, 'YXZ');
    quat.setFromEuler(euler);
    dummy.position.set(spot.x, 0, spot.z);
    dummy.quaternion.copy(quat);
    dummy.scale.set(randRange(rand, 0.85, 1.15), height, randRange(rand, 0.85, 1.15));
    dummy.updateMatrix();
    trunks.setMatrixAt(i, dummy.matrix);
    trunks.setColorAt(i, color.setHex(pick(rand, trunkPalette)));

    const top = new THREE.Vector3(0, height, 0).applyQuaternion(quat).add(dummy.position);
    top.y -= 0.08;
    const baseYaw = rand() * Math.PI * 2;
    for (let f = 0; f < frondsPerPalm; f++) {
      const yaw = baseYaw + (f / frondsPerPalm) * Math.PI * 2 + randRange(rand, -0.15, 0.15);
      const tilt = randRange(rand, -0.1, 0.32) + (f % 2) * 0.08;
      euler.set(0, yaw, tilt, 'YXZ');
      quat.setFromEuler(euler);
      const s = randRange(rand, 0.85, 1.18);
      dummy.position.copy(top);
      dummy.quaternion.copy(quat);
      dummy.scale.set(s, s * randRange(rand, 0.85, 1.1), s);
      dummy.updateMatrix();
      const idx = i * frondsPerPalm + f;
      leaves.setMatrixAt(idx, dummy.matrix);
      leaves.setColorAt(idx, color.setHex(pick(rand, leafPalette)));
    }
    const nutPalette = [0x5b3d25, 0x6b4a2c, 0x4e3320];
    for (let c = 0; c < 3; c++) {
      const a = baseYaw + c * 2.094 + 0.3;
      dummy.position.set(top.x + Math.cos(a) * 0.3, top.y - 0.28 - c * 0.06, top.z + Math.sin(a) * 0.3);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.setScalar(randRange(rand, 0.85, 1.1));
      dummy.updateMatrix();
      const ni = i * 3 + c;
      nuts.setMatrixAt(ni, dummy.matrix);
      nuts.setColorAt(ni, color.setHex(nutPalette[c % nutPalette.length]));
    }
    const distFromCenter = Math.hypot(spot.x - center.x, spot.z - center.z);
    if (distFromCenter < 252) {
      addFixedCylinder(world, RAPIER, fixed, spot.x, 1.5, spot.z, 1.5, 0.4);
    }
  });
  trunks.instanceMatrix.needsUpdate = true;
  leaves.instanceMatrix.needsUpdate = true;
  nuts.instanceMatrix.needsUpdate = true;
  if (trunks.instanceColor) trunks.instanceColor.needsUpdate = true;
  if (leaves.instanceColor) leaves.instanceColor.needsUpdate = true;
  if (nuts.instanceColor) nuts.instanceColor.needsUpdate = true;
  scene.add(trunks, leaves, nuts);
  return spots;
}

function buildTreesAndRocks(scene, world, RAPIER, fixed, track, occupied, villageCenter) {
  const rand = mulberry32(88123);
  const center = ISLAND_CENTER;

  const isFree = (x, z, minTrack, minOcc) => {
    if (track.nearest(x, z).dist < minTrack) return false;
    for (const o of occupied) {
      if ((o.x - x) ** 2 + (o.z - z) ** 2 < (o.r + minOcc) ** 2) return false;
    }
    return true;
  };

  // --- Cypress trees (tall, dark, Mediterranean) ---
  const cypressSpots = [];
  let tries = 0;
  while (cypressSpots.length < 44 && tries < 800) {
    tries++;
    let x;
    let z;
    if (rand() < 0.62) {
      const a = rand() * Math.PI * 2;
      const r = randRange(rand, 24, 62);
      x = villageCenter.x + Math.cos(a) * r;
      z = villageCenter.z + Math.sin(a) * r;
    } else {
      const a = rand() * Math.PI * 2;
      const r = randRange(rand, 120, 245);
      x = center.x + Math.cos(a) * r;
      z = center.z + Math.sin(a) * r;
    }
    if (Math.hypot(x - villageCenter.x, z - villageCenter.z) > 75) continue;
    if (!isFree(x, z, 11.5, 2.4)) continue;
    if (cypressSpots.some((s) => (s.x - x) ** 2 + (s.z - z) ** 2 < 3.6 ** 2)) continue;
    cypressSpots.push({ x, z });
  }
  // Flame-shaped cypress: a lathe profile with clumpy noise so the silhouette
  // narrows at the foot, swells in the middle and tapers to a soft tip.
  const cypGeo = (() => {
    const profile = [
      [0.07, 0.0],
      [0.36, 0.06],
      [0.54, 0.18],
      [0.62, 0.3],
      [0.57, 0.43],
      [0.51, 0.55],
      [0.43, 0.67],
      [0.33, 0.79],
      [0.21, 0.9],
      [0.09, 0.97],
      [0.0, 1.0],
    ].map(([r, y]) => new THREE.Vector2(r, y));
    const geo = new THREE.LatheGeometry(profile, 11);
    const gp = geo.attributes.position;
    for (let i = 0; i < gp.count; i++) {
      const x = gp.getX(i);
      const y = gp.getY(i);
      const z = gp.getZ(i);
      const ang = Math.atan2(z, x);
      const lump = 1 + 0.14 * Math.sin(ang * 3 + y * 22) + 0.08 * Math.sin(ang * 5 - y * 34 + 1.7);
      gp.setX(i, x * lump);
      gp.setZ(i, z * lump);
    }
    geo.computeVertexNormals();
    return geo;
  })();
  const cypMesh = new THREE.InstancedMesh(
    cypGeo,
    applySubsurface(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, metalness: 0.0 }), {
      color: 0xb7c96a,
      strength: 0.07,
      power: 3.0,
      wrap: 0.1,
      spread: 0.16,
    }),
    cypressSpots.length
  );
  cypMesh.castShadow = true;
  cypMesh.receiveShadow = true;
  const dummy = new THREE.Object3D();
  const col = new THREE.Color();
  const cypPalette = [0x2e5236, 0x3a6340, 0x274a30, 0x446b43, 0x345a39];
  cypressSpots.forEach((s, i) => {
    const h = randRange(rand, 6.5, 11.5);
    const r = randRange(rand, 1.55, 2.35);
    dummy.position.set(s.x, 0, s.z);
    dummy.rotation.set(0, rand() * 6.28, 0);
    dummy.scale.set(r, h, r);
    dummy.updateMatrix();
    cypMesh.setMatrixAt(i, dummy.matrix);
    cypMesh.setColorAt(i, col.setHex(pick(rand, cypPalette)));
    addFixedCylinder(world, RAPIER, fixed, s.x, 1.3, s.z, 1.3, 0.62);
    occupied.push({ x: s.x, z: s.z, r: r * 0.9 });
  });
  cypMesh.instanceMatrix.needsUpdate = true;
  if (cypMesh.instanceColor) cypMesh.instanceColor.needsUpdate = true;
  scene.add(cypMesh);

  // --- Bushes / olive shrubs ---
  const bushCount = 90;
  // Three noise-displaced lobes merged into one lumpy shrub shape.
  const bushGeo = (() => {
    const lobes = [
      { r: 1.0, x: 0, y: 0, z: 0 },
      { r: 0.74, x: 0.74, y: -0.2, z: 0.26 },
      { r: 0.6, x: -0.64, y: -0.28, z: -0.36 },
    ];
    const parts = lobes.map((l) => {
      const g = new THREE.IcosahedronGeometry(l.r, 1);
      const bp = g.attributes.position;
      for (let i = 0; i < bp.count; i++) {
        const px = bp.getX(i);
        const py = bp.getY(i);
        const pz = bp.getZ(i);
        const k = 1 + sfbm2(px * 1.9 + 3.1 + l.x, pz * 1.9 + py * 1.3, 2, 17) * 0.24;
        bp.setXYZ(i, px * k, py * k, pz * k);
      }
      g.computeVertexNormals();
      return { geo: g, x: l.x, y: l.y, z: l.z };
    });
    return mergeParts(parts);
  })();
  const bushMesh = new THREE.InstancedMesh(
    bushGeo,
    applySubsurface(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.95, flatShading: true }), {
      color: 0xd9b85a,
      strength: 0.09,
      power: 2.8,
      wrap: 0.12,
      spread: 0.2,
    }),
    bushCount
  );
  bushMesh.castShadow = true;
  const bushPalette = [0x667b43, 0x7c8a4e, 0x566c3d, 0x8a8f56, 0x4f693b];
  let placed = 0;
  tries = 0;
  while (placed < bushCount && tries < 1200) {
    tries++;
    const a = rand() * Math.PI * 2;
    const r = Math.sqrt(rand()) * 268;
    const x = center.x + Math.cos(a) * r;
    const z = center.z + Math.sin(a) * r;
    const dc = Math.hypot(x - center.x, z - center.z);
    if (dc > 272) continue;
    const t = dc / coastRadius(Math.atan2(x - center.x, z - center.z));
    if (t > 0.86) continue;
    if (track.nearest(x, z).dist < ROAD_HALF + 3.2) continue;
    let blocked = false;
    for (const o of occupied) {
      if ((o.x - x) ** 2 + (o.z - z) ** 2 < (o.r + 1.2) ** 2) {
        blocked = true;
        break;
      }
    }
    if (blocked) continue;
    const s = randRange(rand, 0.8, 1.8);
    dummy.position.set(x, s * 0.62, z);
    dummy.rotation.set(0, rand() * 6.28, 0);
    dummy.scale.set(s * randRange(rand, 0.9, 1.4), s * randRange(rand, 0.6, 0.9), s * randRange(rand, 0.9, 1.4));
    dummy.updateMatrix();
    bushMesh.setMatrixAt(placed, dummy.matrix);
    bushMesh.setColorAt(placed, col.setHex(pick(rand, bushPalette)));
    placed++;
  }
  bushMesh.count = placed;
  bushMesh.instanceMatrix.needsUpdate = true;
  if (bushMesh.instanceColor) bushMesh.instanceColor.needsUpdate = true;
  scene.add(bushMesh);

  // --- Coastal rocks ---
  const rockCount = 64;
  // Multi-lobe boulders: a main craggy lump with smaller shoulders and chips.
  // Values depend only on the vertex position, so shared corners stay welded.
  const rockGeo = (() => {
    const lobes = [
      { r: 1.0, x: 0, y: 0, z: 0, sx: 1.1, sy: 0.86, sz: 0.96, seed: 5.3 },
      { r: 0.74, x: 0.58, y: -0.1, z: 0.2, sx: 1.0, sy: 0.82, sz: 0.9, seed: 11.7 },
      { r: 0.6, x: -0.5, y: -0.2, z: -0.34, sx: 1.04, sy: 0.8, sz: 1.0, seed: 19.1 },
      { r: 0.44, x: 0.08, y: 0.36, z: -0.4, sx: 0.95, sy: 0.8, sz: 0.95, seed: 27.3 },
      { r: 0.38, x: -0.22, y: 0.1, z: 0.62, sx: 0.95, sy: 0.78, sz: 0.9, seed: 33.9 },
    ];
    const parts = lobes.map((l) => {
      const g = new THREE.IcosahedronGeometry(l.r, 1);
      const rp = g.attributes.position;
      for (let i = 0; i < rp.count; i++) {
        const px = rp.getX(i);
        const py = rp.getY(i);
        const pz = rp.getZ(i);
        const k =
          1 +
          sfbm2(px * 1.6 + py * 0.9 + l.seed, pz * 1.6 - py * 0.7, 3, 29) * 0.3 +
          (ridged2(px * 1.1 + 2.0, pz * 1.1 + py, 2, 23) - 0.5) * 0.2;
        rp.setXYZ(i, px * k, py * k, pz * k);
      }
      g.computeVertexNormals();
      return { geo: g, x: l.x, y: l.y, z: l.z, sx: l.sx, sy: l.sy, sz: l.sz };
    });
    return mergeParts(parts);
  })();
  const rockMesh = new THREE.InstancedMesh(
    rockGeo,
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 1.0,
      flatShading: true,
      normalMap: createRockNormalMap(),
      normalScale: new THREE.Vector2(0.7, 0.7),
      roughnessMap: createRockRoughnessMap(),
      aoMap: createRockAOMap(),
      aoMapIntensity: 0.6,
    }),
    rockCount
  );
  rockMesh.castShadow = true;
  rockMesh.receiveShadow = true;
  const rockPalette = [0x8a7668, 0x776a66, 0x9d8370, 0x6e625d, 0xa38c76];
  let rPlaced = 0;
  tries = 0;
  while (rPlaced < rockCount && tries < 500) {
    tries++;
    const theta = rand() * Math.PI * 2;
    const cr = coastRadius(theta);
    const band = rand();
    const rad = cr * (band < 0.75 ? randRange(rand, 0.855, 0.985) : randRange(rand, 0.6, 0.8));
    const x = center.x + Math.sin(theta) * rad;
    const z = center.z + Math.cos(theta) * rad;
    if (track.nearest(x, z).dist < 13) continue;
    if (occupied.some((o) => (o.x - x) ** 2 + (o.z - z) ** 2 < (o.r + 1.5) ** 2)) continue;
    const s = randRange(rand, 0.5, 2.6);
    dummy.position.set(x, islandHeight(rad / cr) + s * 0.32, z);
    dummy.rotation.set(rand() * 3, rand() * 6.28, rand() * 3);
    dummy.scale.set(s * randRange(rand, 0.8, 1.35), s * randRange(rand, 0.55, 0.95), s * randRange(rand, 0.8, 1.3));
    dummy.updateMatrix();
    rockMesh.setMatrixAt(rPlaced, dummy.matrix);
    rockMesh.setColorAt(rPlaced, col.setHex(pick(rand, rockPalette)));
    const dc = Math.hypot(x - center.x, z - center.z);
    if (dc < 250 && s > 0.9) {
      addFixedBox(world, RAPIER, fixed, x, s * 0.35, z, s * 0.7, s * 0.48, s * 0.7, rand() * 3);
    }
    rPlaced++;
  }
  rockMesh.count = rPlaced;
  rockMesh.instanceMatrix.needsUpdate = true;
  if (rockMesh.instanceColor) rockMesh.instanceColor.needsUpdate = true;
  scene.add(rockMesh);
}

function buildLighthouse(scene, world, RAPIER, fixed) {
  const group = new THREE.Group();
  group.name = 'lighthouse';
  const lx = 88;
  const lz = 224;
  group.position.set(lx, 0, lz);

  const whiteMat = new THREE.MeshStandardMaterial({ color: 0xf3ede2, roughness: 0.72, metalness: 0.02, envMapIntensity: 0.4 });
  const redMat = new THREE.MeshStandardMaterial({ color: 0xd13e30, roughness: 0.68, metalness: 0.02, envMapIntensity: 0.4 });
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x1c2330, roughness: 0.5, metalness: 0.6, envMapIntensity: 0.7 });
  const stoneMat = new THREE.MeshStandardMaterial({ color: 0xb7a78e, roughness: 0.95, metalness: 0.0 });

  const doorMat = new THREE.MeshStandardMaterial({ color: 0x4a3020, roughness: 0.78, metalness: 0.05 });
  const glassMat = new THREE.MeshStandardMaterial({
    color: 0x1b2a3c,
    roughness: 0.25,
    metalness: 0.4,
    emissive: 0x2a3c58,
    emissiveIntensity: 0.45,
  });
  const trimMat = new THREE.MeshStandardMaterial({ color: 0xe8dfd0, roughness: 0.8, metalness: 0.02 });

  // Rocky plinth in two chamfered courses with a ring of stone buttresses.
  const plinthParts = [
    cylPart(6.4, 8.9, 0.9, 24, 0, 0.45, 0),
    cylPart(5.55, 6.4, 0.7, 24, 0, 1.25, 0),
    cylPart(5.8, 5.95, 0.16, 24, 0, 1.68, 0),
  ];
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2 + 0.15;
    plinthParts.push(cylPart(0.34, 0.5, 2.0, 8, Math.cos(a) * 2.9, 2.5, Math.sin(a) * 2.9, 0, -a, 0));
  }
  group.add(partMesh(plinthParts, stoneMat, { receive: true }));

  // Tapered tower built from lathe profiles so the colour bands flow smoothly.
  const bands = [
    { mat: whiteMat, pts: [[2.56, 1.6], [2.46, 4.0], [2.36, 6.4]] },
    { mat: redMat, pts: [[2.36, 6.4], [2.18, 8.3], [2.02, 10.2]] },
    { mat: whiteMat, pts: [[2.02, 10.2], [1.86, 12.6], [1.72, 15.0]] },
    { mat: redMat, pts: [[1.72, 15.0], [1.6, 16.8], [1.48, 18.6]] },
  ];
  for (const band of bands) {
    const profile = band.pts.map(([r, yy]) => new THREE.Vector2(r, yy));
    const seg = new THREE.Mesh(new THREE.LatheGeometry(profile, 28), band.mat);
    seg.castShadow = true;
    seg.receiveShadow = true;
    group.add(seg);
  }
  // String courses mark each colour change.
  const courseParts = [];
  for (const [yy, rr] of [[6.4, 2.38], [10.2, 2.04], [15.0, 1.74], [18.6, 1.5]]) {
    courseParts.push({ geo: new THREE.TorusGeometry(rr, 0.085, 6, 30), x: 0, y: yy, z: 0, rx: Math.PI / 2 });
  }
  group.add(partMesh(courseParts, trimMat));

  // Door facing the village (-Z) with a timber leaf, stone frame, arch and steps.
  group.add(partMesh([
    boxPart(1.0, 2.05, 0.16, 0, 2.95, -2.56),
    boxPart(1.12, 0.16, 0.18, 0, 3.6, -2.57, -0.1),
    spherePart(0.07, 8, 6, 0.34, 2.95, -2.66),
  ], doorMat));
  group.add(partMesh([
    boxPart(0.24, 2.35, 0.3, -0.62, 3.0, -2.52),
    boxPart(0.24, 2.35, 0.3, 0.62, 3.0, -2.52),
    boxPart(1.72, 0.3, 0.36, 0, 4.32, -2.5),
    boxPart(0.34, 0.42, 0.44, 0, 4.38, -2.56),
    boxPart(1.9, 0.2, 0.8, 0, 1.9, -3.1),
    boxPart(2.2, 0.18, 0.7, 0, 1.74, -3.72),
  ], trimMat));

  // Small windows and portholes up the tower, with stone frames and sills.
  const towerRadiusAt = (yy) => {
    if (yy <= 6.4) return 2.56 - ((yy - 1.6) / 4.8) * 0.2;
    if (yy <= 10.2) return 2.36 - ((yy - 6.4) / 3.8) * 0.34;
    if (yy <= 15.0) return 2.02 - ((yy - 10.2) / 4.8) * 0.3;
    return 1.72 - ((yy - 15.0) / 3.6) * 0.24;
  };
  const winPanes = [];
  const winFrames = [];
  const windowSpots = [
    [8.5, -Math.PI / 2],
    [8.3, -Math.PI / 2 - 1.0],
    [12.6, -Math.PI / 2],
    [12.4, -Math.PI / 2 + 1.0],
    [16.6, -Math.PI / 2],
  ];
  for (const [yy, angle] of windowSpots) {
    const rr = towerRadiusAt(yy);
    const ry = Math.PI / 2 - angle;
    const px = Math.cos(angle) * rr;
    const pz = Math.sin(angle) * rr;
    if (yy > 16) {
      winPanes.push({ geo: new THREE.CircleGeometry(0.27, 18), x: Math.cos(angle) * (rr + 0.05), y: yy, z: Math.sin(angle) * (rr + 0.05), ry });
      winFrames.push({ geo: new THREE.TorusGeometry(0.29, 0.075, 6, 20), x: Math.cos(angle) * (rr + 0.02), y: yy, z: Math.sin(angle) * (rr + 0.02), ry });
    } else {
      winPanes.push(boxPart(0.5, 1.05, 0.12, px, yy, pz, 0, ry, 0));
      winFrames.push(boxPart(0.72, 1.28, 0.16, Math.cos(angle) * (rr + 0.01), yy, Math.sin(angle) * (rr + 0.01), 0, ry, 0));
      winFrames.push(boxPart(0.88, 0.1, 0.28, Math.cos(angle) * (rr + 0.06), yy - 0.66, Math.sin(angle) * (rr + 0.06), 0, ry, 0));
    }
  }
  group.add(partMesh(winPanes, glassMat, { cast: false }));
  group.add(partMesh(winFrames, trimMat, { cast: false }));

  const topY = 18.6; // ~ 18.6

  // Corbelled gallery deck with a ring of brackets underneath.
  const galleryParts = [
    cylPart(2.22, 2.05, 0.22, 24, 0, topY + 0.1, 0),
    cylPart(2.46, 2.2, 0.26, 24, 0, topY + 0.32, 0),
    { geo: new THREE.TorusGeometry(2.44, 0.06, 6, 32), x: 0, y: topY + 0.45, z: 0, rx: Math.PI / 2 },
  ];
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2;
    galleryParts.push(boxPart(0.16, 0.7, 0.46, Math.cos(a) * 1.94, topY - 0.16, Math.sin(a) * 1.94, 0, Math.PI / 2 - a, 0));
  }
  group.add(partMesh(galleryParts, darkMat));

  // Railing: two rails with sixteen posts and ball caps.
  const railParts = [
    { geo: new THREE.TorusGeometry(2.3, 0.055, 6, 36), x: 0, y: topY + 1.3, z: 0, rx: Math.PI / 2 },
    { geo: new THREE.TorusGeometry(2.3, 0.035, 6, 36), x: 0, y: topY + 0.86, z: 0, rx: Math.PI / 2 },
  ];
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2;
    railParts.push(cylPart(0.032, 0.045, 0.9, 6, Math.cos(a) * 2.3, topY + 0.85, Math.sin(a) * 2.3));
    railParts.push(spherePart(0.065, 8, 6, Math.cos(a) * 2.3, topY + 1.36, Math.sin(a) * 2.3));
  }
  group.add(partMesh(railParts, darkMat));

  // Lantern room
  const lanternY = topY + 1.55;
  const lanternGlass = new THREE.Mesh(
    new THREE.CylinderGeometry(1.36, 1.36, 2.35, 20, 1, true),
    new THREE.MeshBasicMaterial({ color: 0xfff0c2, toneMapped: false, side: THREE.DoubleSide })
  );
  lanternGlass.position.y = lanternY;
  group.add(lanternGlass);
  const lanternFrameParts = [
    cylPart(1.56, 1.6, 0.26, 20, 0, lanternY - 1.3, 0),
    cylPart(1.52, 1.44, 0.2, 20, 0, lanternY + 1.25, 0),
    { geo: new THREE.TorusGeometry(1.4, 0.045, 6, 28), x: 0, y: lanternY + 0.72, z: 0, rx: Math.PI / 2 },
    { geo: new THREE.TorusGeometry(1.4, 0.045, 6, 28), x: 0, y: lanternY - 0.72, z: 0, rx: Math.PI / 2 },
  ];
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    lanternFrameParts.push(boxPart(0.085, 2.42, 0.085, Math.cos(a) * 1.38, lanternY, Math.sin(a) * 1.38, 0, -a, 0));
    const am = a + Math.PI / 8;
    lanternFrameParts.push(boxPart(0.05, 2.3, 0.05, Math.cos(am) * 1.375, lanternY, Math.sin(am) * 1.375, 0, -am, 0));
  }
  group.add(partMesh(lanternFrameParts, darkMat));

  // Ogive dome, ventilator ball and finial spike.
  const domeProfile = [
    [1.66, 0.0],
    [1.6, 0.42],
    [1.42, 0.86],
    [1.12, 1.3],
    [0.72, 1.66],
    [0.3, 1.88],
    [0.0, 1.96],
  ].map(([r, yy]) => new THREE.Vector2(r, yy));
  const dome = new THREE.Mesh(new THREE.LatheGeometry(domeProfile, 20), redMat);
  dome.position.y = lanternY + 1.32;
  dome.castShadow = true;
  group.add(dome);
  const finialParts = [
    spherePart(0.24, 10, 8, 0, lanternY + 3.42, 0),
    cylPart(0.02, 0.055, 0.86, 8, 0, lanternY + 3.95, 0),
    spherePart(0.075, 8, 6, 0, lanternY + 4.4, 0),
  ];
  group.add(partMesh(finialParts, darkMat));

  // Glow + rotating beam
  const glowTex = glowTexture();
  const glow = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: glowTex,
      color: 0xffd18a,
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    })
  );
  glow.position.y = lanternY;
  glow.scale.set(18, 18, 1);
  group.add(glow);

  const beamGroup = new THREE.Group();
  beamGroup.position.y = lanternY;
  const beamGeo = new THREE.ConeGeometry(6.5, 78, 14, 1, true);
  beamGeo.translate(0, -39, 0);
  beamGeo.rotateZ(Math.PI / 2);
  const beamMat = new THREE.MeshBasicMaterial({
    color: 0xffdd9c,
    transparent: true,
    opacity: 0.085,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: false,
  });
  const beamA = new THREE.Mesh(beamGeo, beamMat);
  const beamB = new THREE.Mesh(beamGeo, beamMat);
  beamB.rotation.y = Math.PI;
  beamGroup.add(beamA, beamB);
  group.add(beamGroup);

  scene.add(group);
  addFixedCylinder(world, RAPIER, fixed, lx, 5, lz, 5, 3.1);
  return { group, beamGroup, beamMat, glow };
}

function buildVillage(scene, world, RAPIER, fixed, track, occupied) {
  const group = new THREE.Group();
  group.name = 'village';
  const vc = { x: -26, z: 54 };

  const wallColors = [0xf2e2c4, 0xedc49f, 0xe8b29a, 0xf3d79b, 0xf5ede0, 0xe6b7a5, 0xf0d3b0];
  const roofColors = [0xb9563d, 0xc76a45, 0xa64a39, 0xbd5f41, 0x9d4736];
  const walls = wallColors.map((c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.9, metalness: 0.0, side: THREE.DoubleSide }));
  const roofs = roofColors.map((c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.85, metalness: 0.02 }));
  const chimneyMat = new THREE.MeshStandardMaterial({ color: 0x9a6652, roughness: 0.9 });
  const doorMat = new THREE.MeshStandardMaterial({ color: 0x3e2a20, roughness: 0.8 });

  const houses = [
    [-50, 30, 0.2, 8.2, 5.2, 6.6],
    [-29, 26, -0.12, 7.4, 4.6, 6.0],
    [-8, 32, 0.36, 9.0, 5.8, 7.0],
    [-64, 46, 0.52, 7.6, 4.8, 6.2],
    [-40, 52, -0.25, 10.0, 6.2, 7.2],
    [-16, 58, 0.1, 7.8, 4.8, 6.0],
    [8, 50, -0.42, 8.6, 5.2, 6.4],
    [-52, 72, 0.16, 7.2, 4.6, 5.8],
    [-26, 78, 0.3, 9.2, 5.6, 6.8],
    [-72, 28, -0.32, 7.4, 5.0, 6.0],
    [12, 76, 0.24, 7.4, 4.6, 5.6],
    [-13, 42, 0.5, 5.6, 3.8, 5.0],
  ];

  // Window, shutter, frame, attic and door instances
  const windowGeo = new THREE.BoxGeometry(0.95, 1.15, 0.12);
  const windowMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const windows = new THREE.InstancedMesh(windowGeo, windowMat, houses.length * 12);
  const trimMat = new THREE.MeshStandardMaterial({ color: 0xefe4cf, roughness: 0.86 });
  const stoneMat = new THREE.MeshStandardMaterial({ color: 0xcbb99b, roughness: 0.95 });
  const frames = new THREE.InstancedMesh(new THREE.BoxGeometry(1.15, 1.35, 0.16), trimMat, houses.length * 12);
  const sills = new THREE.InstancedMesh(new THREE.BoxGeometry(1.32, 0.085, 0.28), trimMat, houses.length * 12);
  const shutterMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.8 });
  const shutters = new THREE.InstancedMesh(new THREE.BoxGeometry(0.44, 1.2, 0.08), shutterMat, houses.length * 24);
  const shutterPalette = [0x3f6b55, 0x5a4632, 0x31506b, 0x6b3a2e, 0x4d6a5a, 0x7a5a32];
  const attics = new THREE.InstancedMesh(
    new THREE.CircleGeometry(0.3, 16),
    new THREE.MeshStandardMaterial({ color: 0x1d2634, roughness: 0.4, metalness: 0.3 }),
    houses.length * 2
  );
  const atticRings = new THREE.InstancedMesh(new THREE.TorusGeometry(0.31, 0.055, 6, 18), trimMat, houses.length * 2);
  const doorGeo = new THREE.BoxGeometry(0.95, 2.0, 0.14);
  const doors = new THREE.InstancedMesh(doorGeo, doorMat, houses.length);
  const doorFrames = new THREE.InstancedMesh(new THREE.BoxGeometry(1.3, 2.3, 0.22), trimMat, houses.length);
  const doorSteps = new THREE.InstancedMesh(new THREE.BoxGeometry(1.75, 0.16, 0.75), stoneMat, houses.length);
  const dummy = new THREE.Object3D();
  const col = new THREE.Color();
  const rand = mulberry32(5150);
  let wIdx = 0;
  let shutterIdx = 0;
  let atticIdx = 0;

  houses.forEach(([hx, hz, yaw, w, wallH, d], i) => {
    const g = new THREE.Group();
    g.position.set(hx, 0, hz);
    g.rotation.y = yaw;
    const wallMat = walls[i % walls.length];
    const roofMat = roofs[i % roofs.length];

    // Stone plinth and cream cornice frame the walls.
    const plinth = new THREE.Mesh(new THREE.BoxGeometry(w + 0.26, 0.55, d + 0.26), stoneMat);
    plinth.position.y = 0.275;
    plinth.castShadow = true;
    plinth.receiveShadow = true;
    g.add(plinth);
    const cornice = new THREE.Mesh(new THREE.BoxGeometry(w + 0.3, 0.18, d + 0.3), trimMat);
    cornice.position.y = wallH - 0.09;
    g.add(cornice);

    const body = new THREE.Mesh(new THREE.BoxGeometry(w, wallH, d), wallMat);
    body.position.y = wallH / 2;
    body.castShadow = true;
    body.receiveShadow = true;
    g.add(body);

    // Gable roof
    const roofH = w > 8.5 ? 2.3 : 1.9;
    const halfD = d / 2 + 0.38;
    const slopeLen = Math.hypot(halfD, roofH);
    const angle = Math.atan2(roofH, d / 2);
    const slabGeo = new THREE.BoxGeometry(w + 0.7, 0.22, slopeLen + 0.25);
    const slabA = new THREE.Mesh(slabGeo, roofMat);
    slabA.position.set(0, wallH + roofH / 2 + 0.02, -d / 4);
    slabA.rotation.x = -angle;
    slabA.castShadow = true;
    g.add(slabA);
    const slabB = new THREE.Mesh(slabGeo, roofMat);
    slabB.position.set(0, wallH + roofH / 2 + 0.02, d / 4);
    slabB.rotation.x = angle;
    slabB.castShadow = true;
    g.add(slabB);

    // Gable triangles
    const tri = new THREE.Shape();
    tri.moveTo(-d / 2, 0);
    tri.lineTo(d / 2, 0);
    tri.lineTo(0, roofH);
    tri.closePath();
    const triGeo = new THREE.ShapeGeometry(tri);
    triGeo.rotateY(-Math.PI / 2);
    for (const side of [-1, 1]) {
      const gable = new THREE.Mesh(triGeo, wallMat);
      gable.material = wallMat;
      gable.position.set(side * (w / 2), wallH, 0);
      gable.scale.x = 1;
      g.add(gable);
    }

    // Eave fascias, bargeboards on both gables and a rounded ridge cap.
    const roofTrim = [
      boxPart(w + 0.9, 0.18, 0.14, 0, wallH - 0.04, d / 2 + 0.52),
      boxPart(w + 0.9, 0.18, 0.14, 0, wallH - 0.04, -(d / 2 + 0.52)),
      cylPart(0.17, 0.17, w + 0.9, 10, 0, wallH + roofH + 0.1, 0, 0, 0, Math.PI / 2),
    ];
    for (const side of [-1, 1]) {
      roofTrim.push(boxPart(0.1, 0.28, slopeLen + 0.34, side * (w / 2 + 0.36), wallH + roofH / 2 + 0.02, -d / 4, -angle));
      roofTrim.push(boxPart(0.1, 0.28, slopeLen + 0.34, side * (w / 2 + 0.36), wallH + roofH / 2 + 0.02, d / 4, angle));
    }
    g.add(partMesh(roofTrim, trimMat));

    // Chimney stack with a cap and two terracotta pots on every house.
    const chimX = (i % 2 === 0 ? 0.28 : -0.24) * w;
    const chimZ = -d * (0.1 + 0.1 * (i % 3));
    const chimY = wallH + roofH * 0.76;
    const chimneyParts = [
      boxPart(0.62, 1.95, 0.62, chimX, chimY, chimZ),
      boxPart(0.88, 0.15, 0.88, chimX, chimY + 1.03, chimZ),
      boxPart(0.72, 0.12, 0.72, chimX, chimY + 1.15, chimZ),
      cylPart(0.12, 0.15, 0.42, 8, chimX - 0.17, chimY + 1.42, chimZ),
      cylPart(0.12, 0.15, 0.42, 8, chimX + 0.17, chimY + 1.42, chimZ),
    ];
    g.add(partMesh(chimneyParts, chimneyMat));

    // Window rows are needed for the balcony and for the placement below.
    const rowsY = wallH > 5.2 ? [wallH * 0.35, wallH * 0.72] : [wallH * 0.3, wallH * 0.7];

    // Small balcony under the upper row on the taller houses.
    if (wallH >= 5.0) {
      const balY = rowsY[1] - 0.84;
      const balZ = d / 2 + 0.27;
      const railZ = balZ + 0.3;
      const railY = balY + 1.0;
      const balParts = [
        boxPart(2.6, 0.15, 0.64, 0, balY, balZ),
        boxPart(2.74, 0.08, 0.74, 0, balY + 0.08, balZ + 0.02),
        boxPart(2.62, 0.065, 0.065, 0, railY, railZ),
        boxPart(2.62, 0.045, 0.045, 0, balY + 0.55, railZ),
        boxPart(0.065, 0.065, 0.6, -1.29, railY, balZ + 0.01),
        boxPart(0.065, 0.065, 0.6, 1.29, railY, balZ + 0.01),
        boxPart(0.16, 0.42, 0.5, -1.02, balY - 0.26, d / 2 + 0.12),
        boxPart(0.16, 0.42, 0.5, 1.02, balY - 0.26, d / 2 + 0.12),
      ];
      for (let b = 0; b <= 10; b++) {
        const bx = -1.27 + (b / 10) * 2.54;
        balParts.push(boxPart(0.042, 0.94, 0.042, bx, balY + 0.54, railZ));
      }
      for (const side of [-1, 1]) {
        balParts.push(boxPart(0.042, 0.94, 0.042, side * 1.29, balY + 0.54, d / 2 + 0.48));
      }
      g.add(partMesh(balParts, trimMat));
    }

    group.add(g);

    // Windows, shutters, frames, attic oculi and doors in world space.
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    const placeOnHouse = (lx, ly, lz, ry) => {
      const v = new THREE.Vector3(lx, ly, lz).applyQuaternion(q);
      dummy.position.set(hx + v.x, ly, hz + v.z);
      dummy.rotation.set(0, yaw + ry, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      return dummy.matrix.clone();
    };
    const shutterHex = pick(rand, shutterPalette);
    const addWindow = (lx, ny, lz, ry) => {
      const lit = rand() < 0.65;
      const m = placeOnHouse(lx, ny, lz, ry);
      windows.setMatrixAt(wIdx, m);
      windows.setColorAt(wIdx, col.setHex(lit ? pick(rand, [0xffd28c, 0xffc373, 0xffe1a8]) : 0x1d2634));
      frames.setMatrixAt(wIdx, m);
      sills.setMatrixAt(wIdx, placeOnHouse(lx, ny - 0.65, lz, ry));
      wIdx++;
      shutters.setMatrixAt(shutterIdx, placeOnHouse(lx - 0.79, ny, lz, ry));
      shutters.setColorAt(shutterIdx, col.setHex(shutterHex));
      shutterIdx++;
      shutters.setMatrixAt(shutterIdx, placeOnHouse(lx + 0.79, ny, lz, ry));
      shutters.setColorAt(shutterIdx, col.setHex(shutterHex));
      shutterIdx++;
    };
    const cols = w > 8.2 ? [-0.28, 0.28] : [-0.24, 0.24];
    for (const ny of rowsY) {
      for (const nx of cols) {
        addWindow(nx * w, ny, d / 2 + 0.06, 0);
        addWindow(nx * w, ny, -(d / 2 + 0.06), 0);
      }
    }
    // Side windows
    for (const sideX of [-1, 1]) {
      for (const nz of [-0.22, 0.22]) {
        addWindow(sideX * (w / 2 + 0.06), rowsY[0], nz * d, Math.PI / 2);
      }
    }
    // Round attic windows in both gables.
    for (const side of [-1, 1]) {
      const ry = side > 0 ? Math.PI / 2 : -Math.PI / 2;
      attics.setMatrixAt(atticIdx, placeOnHouse(side * (w / 2 + 0.03), wallH + roofH * 0.42, 0, ry));
      atticRings.setMatrixAt(atticIdx, placeOnHouse(side * (w / 2 + 0.05), wallH + roofH * 0.42, 0, ry));
      atticIdx++;
    }
    // Door with a stone frame and a doorstep.
    doors.setMatrixAt(i, placeOnHouse(w * 0.05, 1.52, d / 2 + 0.08, 0));
    doorFrames.setMatrixAt(i, placeOnHouse(w * 0.05, 1.55, d / 2 + 0.08, 0));
    doorSteps.setMatrixAt(i, placeOnHouse(w * 0.05, 0.08, d / 2 + 0.42, 0));

    addFixedBox(world, RAPIER, fixed, hx, wallH / 2 + 0.6, hz, w / 2, wallH / 2 + 0.8, d / 2, yaw);
    occupied.push({ x: hx, z: hz, r: Math.max(w, d) * 0.62 });
  });
  windows.count = Math.min(wIdx, windows.instanceMatrix.count);
  frames.count = windows.count;
  sills.count = windows.count;
  shutters.count = Math.min(shutterIdx, shutters.instanceMatrix.count);
  attics.count = atticIdx;
  atticRings.count = atticIdx;
  for (const inst of [windows, frames, sills, shutters, attics, atticRings, doors, doorFrames, doorSteps]) {
    inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
  }
  frames.castShadow = false;
  sills.castShadow = false;
  shutters.castShadow = false;
  doorSteps.receiveShadow = true;
  group.add(windows, frames, sills, shutters, attics, atticRings, doors, doorFrames, doorSteps);
  // Merge the house walls, roofs and trims per material (instanced parts stay).
  mergeStatic(group, { name: 'village' });
  scene.add(group);
  return { group, center: vc };
}

function buildBoats(scene) {
  const boats = [];
  const group = new THREE.Group();
  group.name = 'boats';
  const hullMat = new THREE.MeshStandardMaterial({ color: 0xf5efe4, roughness: 0.5, metalness: 0.05, envMapIntensity: 0.5, side: THREE.DoubleSide });
  const stripeMats = [
    new THREE.MeshStandardMaterial({ color: 0x1f6474, roughness: 0.5, side: THREE.DoubleSide }),
    new THREE.MeshStandardMaterial({ color: 0xd9643e, roughness: 0.5, side: THREE.DoubleSide }),
    new THREE.MeshStandardMaterial({ color: 0x2c3f72, roughness: 0.5, side: THREE.DoubleSide }),
  ];
  const boatGlassMat = new THREE.MeshStandardMaterial({ color: 0x18283a, roughness: 0.2, metalness: 0.5, envMapIntensity: 1.0 });
  const sailMat = new THREE.MeshStandardMaterial({
    color: 0xfff1d8,
    roughness: 0.85,
    side: THREE.DoubleSide,
    emissive: 0xffc088,
    emissiveIntensity: 0.18,
  });
  const sailWarm = new THREE.MeshStandardMaterial({
    color: 0xffd9ad,
    roughness: 0.85,
    side: THREE.DoubleSide,
    emissive: 0xff9f5e,
    emissiveIntensity: 0.22,
  });
  const mastMat = new THREE.MeshStandardMaterial({ color: 0x3a2c24, roughness: 0.7 });

  const makeSail = (points) => {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(points.flat(), 3));
    geo.setIndex([0, 1, 2]);
    geo.computeVertexNormals();
    return geo;
  };
  const mainSailGeo = (() => {
    // Slightly bellied sail built from a 3x3 grid.
    const rows = 3;
    const cols = 3;
    const pts = [];
    const idx = [];
    for (let r = 0; r <= rows; r++) {
      const t = r / rows;
      for (let c = 0; c <= cols; c++) {
        const s = c / cols;
        const y = lerp(2.4, 13.4, t);
        const z = lerp(0.45, -4.7, s) * (1 - t * 0.92);
        const belly = Math.sin(s * Math.PI) * Math.sin(t * Math.PI) * -0.55;
        pts.push(0, y, z, belly, y + 0.1, z - 0.2);
        // we only need x=0-ish sails; simplify: x = belly
      }
    }
    // Rebuild clean grid using x for belly
    const arr = [];
    const index = [];
    const gridW = 4;
    const gridH = 4;
    for (let r = 0; r < gridH; r++) {
      const t = r / (gridH - 1);
      for (let c = 0; c < gridW; c++) {
        const s = c / (gridW - 1);
        const y = lerp(2.35, 13.1, t);
        const z = lerp(0.45, -4.6, s) * (1 - t * 0.9);
        const x = Math.sin(s * Math.PI) * Math.sin(t * Math.PI) * 0.65;
        arr.push(x, y, z);
      }
    }
    for (let r = 0; r < gridH - 1; r++) {
      for (let c = 0; c < gridW - 1; c++) {
        const a = r * gridW + c;
        index.push(a, a + 1, a + gridW, a + 1, a + gridW + 1, a + gridW);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3));
    geo.setIndex(index);
    geo.computeVertexNormals();
    return geo;
  })();
  // Jib: a bellied triangular grid instead of a flat sheet.
  const jibGeo = (() => {
    const T = [0, 1.25, 5.65];
    const H = [0, 11.6, 0.55];
    const C = [0.45, 1.6, 1.0];
    const gridW = 4;
    const gridH = 4;
    const arr = [];
    const index = [];
    for (let r = 0; r < gridH; r++) {
      const v = r / (gridH - 1);
      for (let c = 0; c < gridW; c++) {
        const u = c / (gridW - 1);
        const k = u * (1 - v);
        const belly = Math.sin(u * Math.PI) * Math.sin(v * Math.PI) * 0.62;
        arr.push(
          T[0] + v * (H[0] - T[0]) + k * (C[0] - T[0]) + belly,
          T[1] + v * (H[1] - T[1]) + k * (C[1] - T[1]),
          T[2] + v * (H[2] - T[2]) + k * (C[2] - T[2])
        );
      }
    }
    for (let r = 0; r < gridH - 1; r++) {
      for (let c = 0; c < gridW - 1; c++) {
        const a = r * gridW + c;
        index.push(a, a + 1, a + gridW, a + 1, a + gridW + 1, a + gridW);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3));
    geo.setIndex(index);
    geo.computeVertexNormals();
    return geo;
  })();

  // Lofted hull stations from stern to bow: [z, gunwaleHalf, gunwaleY, chineHalf, chineY, keelY].
  const hullStations = [
    [-3.8, 0.9, 0.62, 0.68, -0.05, 0.12],
    [-2.6, 1.15, 0.58, 0.92, -0.14, -0.08],
    [-0.8, 1.26, 0.54, 1.02, -0.2, -0.24],
    [1.2, 1.24, 0.56, 0.98, -0.19, -0.26],
    [2.9, 1.1, 0.64, 0.8, -0.14, -0.2],
    [4.4, 0.86, 0.74, 0.56, -0.02, -0.04],
    [5.6, 0.52, 0.86, 0.28, 0.16, 0.16],
    [6.6, 0.05, 0.98, 0.02, 0.5, 0.5],
  ];
  const hullGeo = (() => {
    const pos = [];
    const idx = [];
    const rows = hullStations.length;
    const cols = 5;
    for (let r = 0; r < rows; r++) {
      const [z, hw, ty, cw, cy, ky] = hullStations[r];
      pos.push(-hw, ty, z, -cw, cy, z, 0, ky, z, cw, cy, z, hw, ty, z);
    }
    for (let r = 0; r < rows - 1; r++) {
      for (let c = 0; c < cols - 1; c++) {
        const a = r * cols + c;
        const b = a + 1;
        const d = (r + 1) * cols + c;
        const e = d + 1;
        idx.push(a, d, b, b, d, e);
      }
    }
    // Deck between the gunwales, slightly sunken.
    const deckStart = pos.length / 3;
    for (let r = 0; r < rows; r++) {
      const [z, hw, ty] = hullStations[r];
      pos.push(-hw * 0.95, ty - 0.05, z, 0, ty - 0.09, z, hw * 0.95, ty - 0.05, z);
    }
    for (let r = 0; r < rows - 1; r++) {
      for (let c = 0; c < 2; c++) {
        const a = deckStart + r * 3 + c;
        const b = a + 1;
        const d = deckStart + (r + 1) * 3 + c;
        const e = d + 1;
        idx.push(a, b, d, b, e, d);
      }
    }
    // Transom cap at the stern.
    const capStart = pos.length / 3;
    const [sz, shw, sty, scw, scy, sky] = hullStations[0];
    pos.push(-shw, sty, sz, -scw, scy, sz, 0, sky, sz, scw, scy, sz, shw, sty, sz);
    idx.push(
      capStart, capStart + 1, capStart + 2,
      capStart, capStart + 2, capStart + 3,
      capStart + 3, capStart + 2, capStart + 4
    );
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    return geo;
  })();
  // Coloured sheer stripe ribbon below the gunwale on both sides.
  const stripeGeo = (() => {
    const pos = [];
    const idx = [];
    for (let r = 0; r < hullStations.length; r++) {
      const [z, hw, ty, cw, cy] = hullStations[r];
      const t = 0.2;
      for (const side of [-1, 1]) {
        pos.push(side * (hw + 0.014), ty - 0.015, z);
        pos.push(side * (hw + (cw - hw) * t + 0.014), ty + (cy - ty) * t, z);
      }
    }
    for (let r = 0; r < hullStations.length - 1; r++) {
      for (const k of [0, 2]) {
        const a = r * 4 + k;
        const b = a + 1;
        const d = (r + 1) * 4 + k;
        const e = d + 1;
        idx.push(a, d, b, b, d, e);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    return geo;
  })();

  const specs = [
    [-78, 382, 0.4, 1.05, 0],
    [-22, 405, 0.14, 0.95, 1],
    [42, 378, -0.3, 1.12, 2],
    [112, 408, -0.18, 0.9, 0],
    [176, 386, 0.25, 1.0, 1],
    [-136, 408, 0.6, 0.88, 2],
  ];

  specs.forEach(([x, z, yaw, scale, stripe], i) => {
    const boat = new THREE.Group();
    const hull = new THREE.Mesh(hullGeo, hullMat);
    hull.castShadow = true;
    boat.add(hull);
    const stripeMesh = new THREE.Mesh(stripeGeo, stripeMats[stripe]);
    boat.add(stripeMesh);

    // Deck furniture: cabin, coachroof, glass, grab rails and cockpit.
    const cabinParts = [
      boxPart(1.52, 0.3, 1.95, 0, 0.72, 0.45),
      boxPart(1.3, 0.24, 1.5, 0, 0.98, 0.42),
      boxPart(0.58, 0.07, 0.58, 0, 1.13, 0.08),
      cylPart(0.025, 0.025, 1.0, 6, -0.42, 1.16, 0.5, Math.PI / 2),
      cylPart(0.025, 0.025, 1.0, 6, 0.42, 1.16, 0.5, Math.PI / 2),
      boxPart(1.5, 0.09, 0.16, 0, 0.63, 1.47),
      boxPart(1.05, 0.16, 0.72, 0, 0.5, -1.95),
    ];
    boat.add(partMesh(cabinParts, hullMat));
    const cabinGlass = [
      boxPart(1.12, 0.2, 0.08, 0, 0.84, 1.4, -0.4),
      boxPart(0.04, 0.15, 0.6, -0.765, 0.98, 0.52),
      boxPart(0.04, 0.15, 0.6, 0.765, 0.98, 0.52),
      boxPart(1.0, 0.05, 0.42, 0, 0.56, -1.95),
    ];
    boat.add(partMesh(cabinGlass, boatGlassMat, { cast: false }));

    // Mast, boom, spreaders and standing rigging.
    const rigParts = [
      cylPart(0.065, 0.11, 12.6, 8, 0, 6.75, 0.45),
      spherePart(0.09, 8, 6, 0, 13.08, 0.45),
      cylPart(0.05, 0.05, 5.2, 6, 0, 2.42, -2.05, Math.PI / 2),
      boxPart(1.8, 0.055, 0.055, 0, 8.6, 0.45),
      cylPart(0.018, 0.018, 13.26, 4, 0, 6.925, 3.425, -0.466),
      cylPart(0.018, 0.018, 12.79, 4, 0, 6.785, -1.575, 0.322),
      cylPart(0.018, 0.018, 8.0, 4, -0.86, 4.6, 0.525, -0.019),
      cylPart(0.018, 0.018, 8.0, 4, 0.86, 4.6, 0.525, -0.019),
    ];
    boat.add(partMesh(rigParts, mastMat));

    const main = new THREE.Mesh(mainSailGeo, i % 2 === 0 ? sailMat : sailWarm);
    boat.add(main);
    const jib = new THREE.Mesh(jibGeo, i % 2 === 0 ? sailWarm : sailMat);
    boat.add(jib);

    const pennant = new THREE.Mesh(
      new THREE.PlaneGeometry(1.1, 0.4),
      new THREE.MeshBasicMaterial({ color: 0xff7a3d, side: THREE.DoubleSide })
    );
    pennant.position.set(0, 12.95, -0.05);
    pennant.rotation.y = Math.PI / 2;
    boat.add(pennant);

    boat.scale.setScalar(scale);
    boat.position.set(x, OCEAN_Y + 0.18, z);
    boat.rotation.y = yaw;
    group.add(boat);
    boats.push({ group: boat, baseX: x, baseZ: z, baseYaw: yaw, phase: i * 1.7 + 0.4, scale });
  });
  scene.add(group);
  return boats;
}

function buildBalloons(scene) {
  const balloons = [];
  const glowTex = glowTexture();
  const specs = [
    { x: -168, y: 66, z: 300, scale: 1.25, drift: 16, palette: ['#ff7a45', '#fff1d6', '#2e8b93', '#ffd27a', '#fff1d6', '#d94f3a'] },
    { x: 162, y: 92, z: 330, scale: 1.0, drift: 22, palette: ['#f6e6c8', '#5a78b8', '#ffb347', '#f6e6c8', '#d9573e', '#5a78b8'] },
  ];
  const basketMat = new THREE.MeshStandardMaterial({ color: 0x6b4a33, roughness: 0.9 });
  const ropeMat = new THREE.MeshStandardMaterial({ color: 0x3a2a20, roughness: 0.8 });
  // Teardrop envelope profile: wide shoulders, narrow mouth and rounded crown.
  const envelopeGeo = (() => {
    const profile = [
      [2.5, -8.6],
      [3.1, -7.9],
      [4.2, -6.6],
      [5.4, -5.0],
      [6.4, -3.0],
      [7.05, -0.8],
      [7.25, 1.2],
      [7.0, 3.2],
      [6.2, 5.0],
      [4.8, 6.6],
      [2.8, 7.8],
      [0.6, 8.35],
      [0.0, 8.45],
    ].map(([r, y]) => new THREE.Vector2(r, y));
    return new THREE.LatheGeometry(profile, 32);
  })();
  const collarGeo = (() => {
    const profile = [
      [2.52, -8.62],
      [3.2, -8.98],
      [4.05, -8.75],
      [4.25, -8.35],
      [3.6, -8.12],
      [2.6, -8.28],
    ].map(([r, y]) => new THREE.Vector2(r, y));
    return new THREE.LatheGeometry(profile, 24);
  })();
  const collarMat = new THREE.MeshStandardMaterial({ color: 0x3a2b36, roughness: 0.8, side: THREE.DoubleSide });
  const burnerRingMat = new THREE.MeshStandardMaterial({ color: 0x2b2f38, roughness: 0.45, metalness: 0.7 });
  specs.forEach((s, i) => {
    const g = new THREE.Group();
    const tex = balloonTexture(s.palette);
    const envelope = new THREE.Mesh(
      envelopeGeo,
      applySubsurface(
        new THREE.MeshStandardMaterial({
          map: tex,
          roughness: 0.78,
          metalness: 0.0,
          emissive: 0xffffff,
          emissiveMap: tex,
          emissiveIntensity: 0.14,
        }),
        { color: 0xffb060, strength: 0.2, power: 2.2, wrap: 0.1, thickness: 0.2, spread: 0.25 }
      )
    );
    envelope.castShadow = true;
    g.add(envelope);
    const collar = new THREE.Mesh(collarGeo, collarMat);
    g.add(collar);

    // Wicker basket with rim, skids and leather bands.
    const basketParts = [
      boxPart(1.8, 1.22, 1.8, 0, -12.3, 0),
      boxPart(1.98, 0.15, 1.98, 0, -11.68, 0),
      boxPart(1.9, 0.1, 1.9, 0, -12.95, 0),
    ];
    for (const bx of [-0.88, 0.88]) {
      for (const bz of [-0.88, 0.88]) {
        basketParts.push(boxPart(0.11, 1.32, 0.11, bx, -12.3, bz));
      }
    }
    g.add(partMesh(basketParts, basketMat));
    const strapParts = [
      boxPart(1.86, 0.1, 1.86, 0, -12.72, 0),
      boxPart(1.86, 0.08, 1.86, 0, -11.98, 0),
    ];
    g.add(partMesh(strapParts, ropeMat, { cast: false }));

    // Burner frame: four uprights, burner ring and flame glow sprites.
    const frameParts = [];
    for (const fx of [-0.55, 0.55]) {
      for (const fz of [-0.55, 0.55]) {
        frameParts.push(cylPart(0.03, 0.03, 0.95, 5, fx, -11.18, fz));
      }
    }
    g.add(partMesh(frameParts, burnerRingMat, { cast: false }));
    const burnerBody = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.4, 0.42, 12), burnerRingMat);
    burnerBody.position.y = -10.62;
    g.add(burnerBody);
    const burnerCap = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.3, 0.18, 12), burnerRingMat);
    burnerCap.position.y = -10.32;
    g.add(burnerCap);

    // Suspension ropes in an eight-sided fan.
    const ropeParts = [];
    for (let r = 0; r < 8; r++) {
      const a = (r / 8) * Math.PI * 2 + Math.PI / 8;
      ropeParts.push(cylPart(0.03, 0.03, 3.1, 4, Math.cos(a) * 1.9, -10.1, Math.sin(a) * 1.9));
    }
    g.add(partMesh(ropeParts, ropeMat, { cast: false }));

    const burner = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: glowTex,
        color: 0xffc070,
        transparent: true,
        opacity: 0.85,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false,
      })
    );
    burner.position.y = -9.45;
    burner.scale.set(4.2, 4.2, 1);
    g.add(burner);
    g.scale.setScalar(s.scale);
    g.position.set(s.x, s.y, s.z);
    scene.add(g);
    balloons.push({ group: g, ...s, phase: i * 2.1 + 0.5, burner });
  });
  return balloons;
}

function buildTrackProps(scene, world, RAPIER, fixed, track) {
  const rand = mulberry32(31415);

  // --- Tyre stacks on the outside of corners ---
  const stacks = [];
  const n = track.sampleCount;
  let lastStack = -100;
  for (let i = 0; i < n; i += 3) {
    const curv = track.curvatures[i];
    if (Math.abs(curv) < 0.0088) continue;
    if (i - lastStack < 5) continue;
    const side = -Math.sign(curv);
    const p = track.points[i];
    const l = track.lefts[i];
    const lat = side * (ROAD_HALF + 4.0 + rand() * 0.35);
    const x = p.x + l.x * lat;
    const z = p.z + l.z * lat;
    stacks.push({ x, z, yaw: track.headings[i], colorSeed: stacks.length });
    lastStack = i;
  }
  // Rounded tyre lying flat: a lathe profile with bulging sidewalls and a
  // flat tread, so stacks show a real tyre cross-section instead of a donut.
  const tyreGeo = (() => {
    const profile = [
      [0.2, -0.145],
      [0.3, -0.145],
      [0.335, -0.09],
      [0.35, 0.0],
      [0.335, 0.09],
      [0.3, 0.145],
      [0.2, 0.145],
    ].map(([r, y]) => new THREE.Vector2(r, y));
    return new THREE.LatheGeometry(profile, 18);
  })();
  const tyreMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.92, metalness: 0.0, side: THREE.DoubleSide });
  const tyres = new THREE.InstancedMesh(tyreGeo, tyreMat, stacks.length * 3);
  tyres.castShadow = true;
  tyres.receiveShadow = true;
  const dummy = new THREE.Object3D();
  const col = new THREE.Color();
  const darkTyre = [0x1d1f24, 0x24262c, 0x181a1f];
  stacks.forEach((s, i) => {
    const variant = s.colorSeed % 9;
    let tierColor = pick(rand, darkTyre);
    for (let tier = 0; tier < 3; tier++) {
      dummy.position.set(s.x, 0.17 + tier * 0.31, s.z);
      dummy.rotation.set(0, s.yaw + rand() * 0.5, 0);
      dummy.scale.setScalar(randRange(rand, 0.93, 1.07));
      dummy.updateMatrix();
      const idx = i * 3 + tier;
      tyres.setMatrixAt(idx, dummy.matrix);
      let c = tierColor;
      if (variant === 0) c = 0xd9412f;
      else if (variant === 1) c = 0xefe5d3;
      else if (variant === 2 && tier === 2) c = 0xf0e1c4;
      tyres.setColorAt(idx, col.setHex(c));
    }
    addFixedBox(world, RAPIER, fixed, s.x, 0.52, s.z, 0.52, 0.5, 0.52, s.yaw, COLLISION_GROUPS.obstacle, 0.3);
  });
  tyres.instanceMatrix.needsUpdate = true;
  if (tyres.instanceColor) tyres.instanceColor.needsUpdate = true;
  scene.add(tyres);

  // --- Dynamic traffic cones ---
  const coneSpots = [];
  let lastCone = -100;
  for (let i = 0; i < n; i += 2) {
    const curv = track.curvatures[i];
    if (Math.abs(curv) < 0.0105) continue;
    if (i - lastCone < 13) continue;
    const side = Math.sign(curv);
    const p = track.points[i];
    const l = track.lefts[i];
    const lat = side * (ROAD_HALF + 0.9 + rand() * 0.25);
    coneSpots.push({ x: p.x + l.x * lat, z: p.z + l.z * lat, yaw: track.headings[i] });
    lastCone = i;
    if (coneSpots.length >= 24) break;
  }
  // A few extra cones near the first corner and the final corner exits.
  const extraOffsets = [0.33, 0.335, 0.34, 0.88, 0.885];
  extraOffsets.forEach((f, i) => {
    const side = 1;
    const pose = track.poseFromStart(f * track.length, side * (ROAD_HALF + 1.0));
    coneSpots.push({ x: pose.x, z: pose.z, yaw: pose.yaw });
  });

  const coneTex = tireTexture();
  // Traffic cone with a flared foot, smooth taper and rounded tip.
  const coneBodyGeo = (() => {
    const profile = [
      [0.255, -0.262],
      [0.225, -0.22],
      [0.19, -0.12],
      [0.15, 0.02],
      [0.11, 0.15],
      [0.07, 0.25],
      [0.03, 0.305],
      [0.0, 0.318],
    ].map(([r, y]) => new THREE.Vector2(r, y));
    return new THREE.LatheGeometry(profile, 16);
  })();
  const coneBaseGeo = new THREE.BoxGeometry(0.44, 0.055, 0.44);
  coneBaseGeo.translate(0, -0.2825, 0);
  const coneGeo = mergeGeometries([coneBodyGeo, coneBaseGeo], true);
  const coneMats = [
    new THREE.MeshStandardMaterial({ map: coneTex, roughness: 0.6, metalness: 0.02 }),
    new THREE.MeshStandardMaterial({ color: 0xe85a1a, roughness: 0.7 }),
  ];
  const coneMesh = new THREE.InstancedMesh(coneGeo, coneMats, coneSpots.length);
  coneMesh.castShadow = true;
  scene.add(coneMesh);

  const cones = [];
  coneSpots.forEach((spot) => {
    const body = world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(spot.x, 0.32, spot.z)
        .setRotation({ x: 0, y: Math.sin(spot.yaw / 2), z: 0, w: Math.cos(spot.yaw / 2) })
        .setLinearDamping(0.25)
        .setAngularDamping(0.5)
        .setCanSleep(true)
    );
    world.createCollider(
      RAPIER.ColliderDesc.cuboid(0.2, 0.29, 0.2)
        .setMass(1.2)
        .setFriction(0.7)
        .setRestitution(0.15)
        .setCollisionGroups(COLLISION_GROUPS.cone),
      body
    );
    cones.push({ body, init: { x: spot.x, y: 0.32, z: spot.z, yaw: spot.yaw } });
  });

  return { tyres, stacks, cones, coneMesh };
}

function syncCones(cones, coneMesh) {
  const dummy = new THREE.Object3D();
  const pos = { x: 0, y: 0, z: 0 };
  for (let i = 0; i < cones.length; i++) {
    const body = cones[i].body;
    const t = body.translation();
    const r = body.rotation();
    if (t.y < -3) {
      const init = cones[i].init;
      body.setTranslation({ x: init.x, y: init.y, z: init.z }, true);
      body.setRotation({ x: 0, y: Math.sin(init.yaw / 2), z: 0, w: Math.cos(init.yaw / 2) }, true);
      body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    }
    dummy.position.set(t.x, t.y, t.z);
    dummy.quaternion.set(r.x, r.y, r.z, r.w);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    coneMesh.setMatrixAt(i, dummy.matrix);
  }
  coneMesh.instanceMatrix.needsUpdate = true;
}

function resetCones(cones) {
  for (const { body, init } of cones) {
    body.setTranslation({ x: init.x, y: init.y, z: init.z }, true);
    body.setRotation({ x: 0, y: Math.sin(init.yaw / 2), z: 0, w: Math.cos(init.yaw / 2) }, true);
    body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    body.setAngvel({ x: 0, y: 0, z: 0 }, true);
  }
}

/* ==========================================================================
   Public world builder
   ========================================================================== */

export function buildWorld(scene, physics, RAPIER, track, quality = 'high') {
  const fixed = physics.createRigidBody(RAPIER.RigidBodyDesc.fixed());

  // Ground collider (flat plane at y = 0, hidden safety floor continues under the sea).
  physics.createCollider(
    RAPIER.ColliderDesc.cuboid(900, 1, 900)
      .setTranslation(0, -1, 0)
      .setCollisionGroups(COLLISION_GROUPS.ground)
      .setFriction(1.0)
      .setRestitution(0.0),
    fixed
  );

  // Lights
  const hemi = new THREE.HemisphereLight(0x9c8ee6, 0x4d3b2b, 0.95);
  scene.add(hemi);

  const sunLight = new THREE.DirectionalLight(0xffb377, 3.7);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(quality === 'high' ? 2048 : 1024, quality === 'high' ? 2048 : 1024);
  sunLight.shadow.camera.near = 20;
  sunLight.shadow.camera.far = 280;
  sunLight.shadow.camera.left = -62;
  sunLight.shadow.camera.right = 62;
  sunLight.shadow.camera.top = 62;
  sunLight.shadow.camera.bottom = -62;
  // Soft shadows: main.js enables VSMShadowMap, which uses radius and
  // blurSamples to blur the shadow map. The values stay harmless under PCF.
  sunLight.shadow.bias = -0.0002;
  sunLight.shadow.normalBias = 0.05;
  sunLight.shadow.radius = 3.5;
  sunLight.shadow.blurSamples = 16;
  scene.add(sunLight, sunLight.target);

  const fill = new THREE.DirectionalLight(0x7f9dff, 0.55);
  fill.position.set(70, 55, -90);
  scene.add(fill);

  scene.fog = new THREE.Fog(0xf2a17b, 180, 1250);

  // Sky + sea: use the procedural HDRI as background + environment when it
  // was built (createEnvironmentTexture runs before buildWorld in main.js).
  // Otherwise fall back to the old sky dome mesh.
  let hdri = getCachedHDRISky();
  if (!hdri && track && track.renderer) {
    // main.js normally builds the HDRI through createEnvironmentTexture first;
    // this keeps the sky working even if buildWorld is called on its own.
    try {
      hdri = createHDRISky(track.renderer, SUN_DIR, { lowRes: quality === 'low' });
    } catch (err) {
      console.warn('HDRI sky unavailable, using the sky dome fallback.', err);
      hdri = null;
    }
  }
  let sky;
  if (hdri) {
    scene.background = hdri.texture;
    scene.backgroundIntensity = 1.0;
    scene.environment = hdri.envMap;
    sky = { hdri: true, mesh: null, mat: { uniforms: { uTime: { value: 0 } } } };
  } else {
    sky = buildSky(scene);
  }
  const ocean = buildOcean(scene);
  const island = buildIsland(scene);
  buildMountains(scene);

  // Scenery
  const occupied = [];
  const grandstand = buildGrandstand(scene, physics, RAPIER, fixed, track);
  occupied.push({ x: grandstand.center.x, z: grandstand.center.z, r: 25 });
  buildSponsorBoards(scene, physics, RAPIER, fixed, track);
  buildLightPoles(scene, physics, RAPIER, fixed, track);
  buildPalms(scene, physics, RAPIER, fixed, track, occupied);
  const lighthouse = buildLighthouse(scene, physics, RAPIER, fixed);
  occupied.push({ x: 88, z: 224, r: 9 });
  const villageCenter = { x: -26, z: 54 };
  buildVillage(scene, physics, RAPIER, fixed, track, occupied);
  buildTreesAndRocks(scene, physics, RAPIER, fixed, track, occupied, villageCenter);
  const boats = buildBoats(scene);
  const balloons = buildBalloons(scene);
  const ambient = new AmbientParticles(scene, { quality });
  const props = buildTrackProps(scene, physics, RAPIER, fixed, track);
  syncCones(props.cones, props.coneMesh);

  const sunTarget = new THREE.Vector3();
  let foamPulse = 0;
  const reflectionHidden = [];
  // Planar reflection costs one extra scene render, so it is reserved for the
  // high quality preset; low quality keeps the analytic sky reflection only.
  let reflectionEnabled = quality !== 'low';
  let reflectionEvery = 1;
  let reflectionCount = 0;

  const env = {
    sky,
    ocean,
    sunLight,
    hemi,
    fill,
    lighthouse,
    ambient,
    props,
    resetCones: () => {
      resetCones(props.cones);
      syncCones(props.cones, props.coneMesh);
    },
    syncCones: () => syncCones(props.cones, props.coneMesh),
    setQuality(q, opts = {}) {
      reflectionEnabled = q !== 'low';
      const handheld = !!opts.handheld;
      // Handhelds render the mirror at a lower resolution and every other frame.
      const refl = ocean.reflection;
      refl.resolutionScale = handheld ? 0.34 : 0.5;
      refl.minWidth = handheld ? 128 : 192;
      refl.minHeight = handheld ? 96 : 128;
      refl.maxWidth = handheld ? 512 : 1024;
      refl.maxHeight = handheld ? 320 : 512;
      reflectionEvery = handheld ? 2 : 1;
      reflectionCount = 0;
      if (!reflectionEnabled) ocean.mat.uniforms.uReflectionStrength.value = 0;
    },
    update(dt, time, camera, focus) {
      // Sky dome fallback stays centred on the camera; the HDRI background is
      // attached to scene.background and needs no per-frame update.
      if (sky.mesh) {
        sky.mesh.position.copy(camera.position);
        sky.mat.uniforms.uTime.value = time;
      }
      ocean.mat.uniforms.uTime.value = time;

      // Keep the shadow frustum around the car.
      sunTarget.set(focus.x, 0, focus.z);
      sunLight.target.position.copy(sunTarget);
      sunLight.target.updateMatrixWorld();
      sunLight.position.copy(sunTarget).addScaledVector(SUN_DIR, 120);

      // Foam breathes gently against the shore.
      foamPulse += dt;
      island.foamMat.opacity = 0.28 + 0.1 * Math.sin(foamPulse * 0.9);

      // Lighthouse
      lighthouse.beamGroup.rotation.y = time * 0.45;
      lighthouse.beamMat.opacity = 0.07 + 0.025 * Math.sin(time * 1.7);
      lighthouse.glow.material.opacity = 0.8 + 0.1 * Math.sin(time * 2.1);

      // Boats bob and drift slowly.
      for (const b of boats) {
        const g = b.group;
        g.position.x = b.baseX + Math.sin(time * 0.018 + b.phase) * 16;
        g.position.z = b.baseZ + Math.cos(time * 0.014 + b.phase) * 5;
        g.position.y = OCEAN_Y + 0.2 + Math.sin(time * 0.9 + b.phase) * 0.14;
        g.rotation.y = b.baseYaw + Math.sin(time * 0.05 + b.phase) * 0.07;
        g.rotation.z = Math.sin(time * 0.7 + b.phase) * 0.045;
        g.rotation.x = Math.sin(time * 0.55 + b.phase * 1.3) * 0.025;
      }

      // Balloons
      for (const b of balloons) {
        b.group.position.x = b.x + Math.sin(time * 0.02 + b.phase) * b.drift;
        b.group.position.y = b.y + Math.sin(time * 0.35 + b.phase) * 2.2;
        b.group.position.z = b.z + Math.cos(time * 0.015 + b.phase) * 8;
        b.group.rotation.y = Math.sin(time * 0.09 + b.phase) * 0.3;
        b.burner.material.opacity = 0.65 + 0.3 * Math.abs(Math.sin(time * 2.0 + b.phase));
      }

      // Atmospheric particles: sunlit motes, glowing embers and sea mist.
      ambient.update(dt, time, camera, focus);
    },
    // Called by main.js right before the final render: refresh the planar
    // reflection target for the ocean with the current camera.
    updateReflection(renderer, camera) {
      const refl = ocean.reflection;
      if (!refl || !reflectionEnabled) {
        ocean.mat.uniforms.uReflectionStrength.value = 0;
        return false;
      }
      // Cadence: every frame normally, every other frame on handhelds.
      reflectionCount += 1;
      if (reflectionEvery > 1 && (reflectionCount - 1) % reflectionEvery !== 0) return false;
      reflectionHidden.length = 0;
      reflectionHidden.push(ocean.mesh, island.foam);
      // Transparent particle clouds (tyre smoke, sparks, ambient motes) are
      // skipped so they never smear the mirrored image.
      scene.traverse((child) => {
        if (child.isPoints && child.visible) reflectionHidden.push(child);
      });
      const ok = refl.update(renderer, scene, camera, reflectionHidden);
      ocean.mat.uniforms.uReflectionStrength.value = ok ? 1.0 : 0.0;
      return ok;
    },
  };
  return env;
}
