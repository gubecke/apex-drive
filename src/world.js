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

export function createEnvironmentTexture(renderer) {
  // Preferred path: the procedural HDRI sky (equirect texture -> PMREM).
  try {
    const hdri = createHDRISky(renderer, SUN_DIR);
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
    const mat = new THREE.MeshBasicMaterial({ vertexColors: true, fog: true });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(x, -3 + height / 2, z);
    mesh.rotation.y = rand() * Math.PI * 2;
    group.add(mesh);
  }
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
    const seat = new THREE.Mesh(new THREE.BoxGeometry(width - 1.4, 0.15, 0.6), seatMat);
    seat.position.set(0, topY + 0.07, zc - rowDepth / 2 + 0.45);
    group.add(seat);

    for (let k = 0; k < 22; k++) {
      if (rand() < 0.13) continue;
      const px = -width / 2 + 1.8 + (k / 21) * (width - 3.6) + randRange(rand, -0.4, 0.4);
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

  // Back wall
  const backZ = frontZ - 0.7 - rows * rowDepth;
  const backWall = new THREE.Mesh(new THREE.BoxGeometry(width, 5.4, 0.5), concrete);
  backWall.position.set(0, 2.7, backZ - 0.25);
  backWall.castShadow = true;
  group.add(backWall);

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

  for (let i = 0; i < 6; i++) {
    const px = -width / 2 + 1 + (i / 5) * (width - 2);
    const col = new THREE.Mesh(new THREE.BoxGeometry(0.42, 12.4, 0.42), metalMat);
    col.position.set(px, 6.2, backZ - 0.1);
    col.castShadow = true;
    group.add(col);
    const brace = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.16, 7.5), metalMat);
    brace.position.set(px, 12.05, backZ + 3.6);
    group.add(brace);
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
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.16, h, 8), poleMat);
    pole.position.y = h / 2;
    pole.castShadow = true;
    g.add(pole);
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.34, 0.5, 10), poleMat);
    base.position.y = 0.25;
    g.add(base);

    // Arm reaches toward the road (local X points left; track centre is at -side direction).
    const dir = -side;
    const arm = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.11, 0.11), poleMat);
    arm.position.set(dir * 0.85, h - 0.15, 0);
    g.add(arm);
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.85, 0.13, 0.34), poleMat);
    head.position.set(dir * 1.7, h - 0.24, 0);
    g.add(head);
    const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.72, 0.06, 0.26), lampMat);
    lamp.position.set(dir * 1.7, h - 0.32, 0);
    g.add(lamp);
    const glow = new THREE.Sprite(glowMatProto.clone());
    glow.position.set(dir * 1.7, h - 0.36, 0);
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
  const trunks = new THREE.InstancedMesh(
    new THREE.CylinderGeometry(0.2, 0.36, 1, 7, 4, false).translate(0, 0.5, 0),
    new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.94, metalness: 0.0 }),
    count
  );
  trunks.castShadow = true;
  trunks.receiveShadow = true;

  const leafGeo = new THREE.PlaneGeometry(3.9, 0.95, 8, 2);
  {
    const p = leafGeo.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const ox = p.getX(i);
      const oy = p.getY(i);
      const u = clamp((ox + 1.95) / 3.9, 0, 1);
      const width = 0.18 + 0.86 * Math.sin(Math.PI * Math.pow(u, 0.72));
      p.setX(i, u * 3.9);
      p.setY(i, 0.62 * Math.sin(u * Math.PI * 0.62) - 1.58 * u * u);
      p.setZ(i, oy * 2 * width);
    }
    leafGeo.computeVertexNormals();
  }
  const frondsPerPalm = 9;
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
    const distFromCenter = Math.hypot(spot.x - center.x, spot.z - center.z);
    if (distFromCenter < 252) {
      addFixedCylinder(world, RAPIER, fixed, spot.x, 1.5, spot.z, 1.5, 0.4);
    }
  });
  trunks.instanceMatrix.needsUpdate = true;
  leaves.instanceMatrix.needsUpdate = true;
  if (trunks.instanceColor) trunks.instanceColor.needsUpdate = true;
  if (leaves.instanceColor) leaves.instanceColor.needsUpdate = true;
  scene.add(trunks, leaves);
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
  const cypGeo = new THREE.ConeGeometry(1, 1, 7, 3).translate(0, 0.5, 0);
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
    const r = randRange(rand, 1.1, 1.75);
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
  const bushGeo = new THREE.IcosahedronGeometry(1, 1);
  // Noise displacement makes every shrub lumpy instead of a clean ball.
  {
    const bp = bushGeo.attributes.position;
    for (let i = 0; i < bp.count; i++) {
      const px = bp.getX(i);
      const py = bp.getY(i);
      const pz = bp.getZ(i);
      const k = 1 + sfbm2(px * 1.9 + 3.1, pz * 1.9 + py * 1.3, 2, 17) * 0.22;
      bp.setXYZ(i, px * k, py * k, pz * k);
    }
    bushGeo.computeVertexNormals();
  }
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
  const rockGeo = new THREE.DodecahedronGeometry(1, 0);
  // Craggy, noise-sculpted boulders. Values depend only on the vertex
  // position, so shared corners stay welded after the displacement.
  {
    const rp = rockGeo.attributes.position;
    for (let i = 0; i < rp.count; i++) {
      const px = rp.getX(i);
      const py = rp.getY(i);
      const pz = rp.getZ(i);
      const k =
        1 +
        sfbm2(px * 1.6 + py * 0.9 + 5.3, pz * 1.6 - py * 0.7, 3, 29) * 0.3 +
        (ridged2(px * 1.1 + 2.0, pz * 1.1 + py, 2, 23) - 0.5) * 0.2;
      rp.setXYZ(i, px * k, py * k, pz * k);
    }
    rockGeo.computeVertexNormals();
  }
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

  // Rocky plinth
  const plinth = new THREE.Mesh(new THREE.CylinderGeometry(6.4, 8.6, 1.6, 18), stoneMat);
  plinth.position.y = 0.8;
  plinth.receiveShadow = true;
  plinth.castShadow = true;
  group.add(plinth);

  const sections = [
    [4.8, 2.55, 2.35, whiteMat],
    [3.8, 2.35, 2.02, redMat],
    [4.8, 2.02, 1.72, whiteMat],
    [3.6, 1.72, 1.48, redMat],
  ];
  let y = 1.6;
  for (const [h, rTop, rBot, mat] of sections) {
    const seg = new THREE.Mesh(new THREE.CylinderGeometry(rTop, rBot, h, 20), mat);
    seg.position.y = y + h / 2;
    seg.castShadow = true;
    seg.receiveShadow = true;
    group.add(seg);
    y += h;
  }
  const topY = y; // ~ 18.6

  const gallery = new THREE.Mesh(new THREE.CylinderGeometry(2.4, 2.2, 0.42, 20), darkMat);
  gallery.position.y = topY + 0.2;
  gallery.castShadow = true;
  group.add(gallery);

  // Railing posts + rings
  const railRing = new THREE.Mesh(new THREE.TorusGeometry(2.26, 0.06, 6, 28), darkMat);
  railRing.rotation.x = Math.PI / 2;
  railRing.position.y = topY + 1.25;
  group.add(railRing);
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.9, 5), darkMat);
    post.position.set(Math.cos(a) * 2.26, topY + 0.8, Math.sin(a) * 2.26);
    group.add(post);
  }

  // Lantern room
  const lanternY = topY + 1.55;
  const lanternGlass = new THREE.Mesh(
    new THREE.CylinderGeometry(1.36, 1.36, 2.35, 16, 1, true),
    new THREE.MeshBasicMaterial({ color: 0xfff0c2, toneMapped: false, side: THREE.DoubleSide })
  );
  lanternGlass.position.y = lanternY;
  group.add(lanternGlass);
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    const bar = new THREE.Mesh(new THREE.BoxGeometry(0.09, 2.42, 0.09), darkMat);
    bar.position.set(Math.cos(a) * 1.38, lanternY, Math.sin(a) * 1.38);
    group.add(bar);
  }
  const lanternBase = new THREE.Mesh(new THREE.CylinderGeometry(1.5, 1.5, 0.35, 16), darkMat);
  lanternBase.position.y = lanternY - 1.28;
  group.add(lanternBase);
  const dome = new THREE.Mesh(new THREE.ConeGeometry(1.65, 1.85, 16), redMat);
  dome.position.y = lanternY + 2.0;
  dome.castShadow = true;
  group.add(dome);
  const finial = new THREE.Mesh(new THREE.SphereGeometry(0.22, 10, 8), darkMat);
  finial.position.y = lanternY + 3.0;
  group.add(finial);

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

  // Window & door instances
  const windowGeo = new THREE.BoxGeometry(0.95, 1.15, 0.12);
  const windowMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const windows = new THREE.InstancedMesh(windowGeo, windowMat, houses.length * 12);
  const doorGeo = new THREE.BoxGeometry(0.95, 2.0, 0.14);
  const doors = new THREE.InstancedMesh(doorGeo, doorMat, houses.length);
  const dummy = new THREE.Object3D();
  const col = new THREE.Color();
  const rand = mulberry32(5150);
  let wIdx = 0;

  houses.forEach(([hx, hz, yaw, w, wallH, d], i) => {
    const g = new THREE.Group();
    g.position.set(hx, 0, hz);
    g.rotation.y = yaw;
    const wallMat = walls[i % walls.length];
    const roofMat = roofs[i % roofs.length];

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

    // Chimney
    if (i % 2 === 0) {
      const chimney = new THREE.Mesh(new THREE.BoxGeometry(0.62, 1.7, 0.62), chimneyMat);
      chimney.position.set(w * 0.28, wallH + roofH * 0.78, -d * 0.2);
      chimney.castShadow = true;
      g.add(chimney);
    }

    group.add(g);

    // Windows and door in world space
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    const placeOnHouse = (lx, ly, lz, ry) => {
      const v = new THREE.Vector3(lx, ly, lz).applyQuaternion(q);
      dummy.position.set(hx + v.x, ly, hz + v.z);
      dummy.rotation.set(0, yaw + ry, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      return dummy.matrix.clone();
    };
    const rowsY = wallH > 5.2 ? [wallH * 0.35, wallH * 0.72] : [wallH * 0.3, wallH * 0.7];
    const cols = w > 8.2 ? [-0.28, 0.28] : [-0.24, 0.24];
    for (const ny of rowsY) {
      for (const nx of cols) {
        const lit = rand() < 0.68;
        windows.setMatrixAt(wIdx, placeOnHouse(nx * w, ny, d / 2 + 0.06, 0));
        windows.setColorAt(wIdx, col.setHex(lit ? pick(rand, [0xffd28c, 0xffc373, 0xffe1a8]) : 0x1d2634));
        wIdx++;
        windows.setMatrixAt(wIdx, placeOnHouse(nx * w, ny, -(d / 2 + 0.06), 0));
        windows.setColorAt(wIdx, col.setHex(lit ? pick(rand, [0xffd28c, 0xffc373, 0xffe1a8]) : 0x1d2634));
        wIdx++;
      }
    }
    // Side windows
    for (const sideX of [-1, 1]) {
      for (const nz of [-0.22, 0.22]) {
        const lit = rand() < 0.6;
        windows.setMatrixAt(wIdx, placeOnHouse(sideX * (w / 2 + 0.06), rowsY[0], nz * d, Math.PI / 2));
        windows.setColorAt(wIdx, col.setHex(lit ? pick(rand, [0xffd28c, 0xffc373, 0xffe1a8]) : 0x1d2634));
        wIdx++;
      }
    }
    doors.setMatrixAt(i, placeOnHouse(w * 0.05, 1.0, d / 2 + 0.08, 0));

    addFixedBox(world, RAPIER, fixed, hx, wallH / 2 + 0.6, hz, w / 2, wallH / 2 + 0.8, d / 2, yaw);
    occupied.push({ x: hx, z: hz, r: Math.max(w, d) * 0.62 });
  });
  windows.count = Math.min(wIdx, windows.instanceMatrix.count);
  windows.instanceMatrix.needsUpdate = true;
  if (windows.instanceColor) windows.instanceColor.needsUpdate = true;
  doors.instanceMatrix.needsUpdate = true;
  group.add(windows, doors);
  scene.add(group);
  return { group, center: vc };
}

function buildBoats(scene) {
  const boats = [];
  const group = new THREE.Group();
  group.name = 'boats';
  const hullMat = new THREE.MeshStandardMaterial({ color: 0xf5efe4, roughness: 0.5, metalness: 0.05, envMapIntensity: 0.5 });
  const stripeMats = [
    new THREE.MeshStandardMaterial({ color: 0x1f6474, roughness: 0.5 }),
    new THREE.MeshStandardMaterial({ color: 0xd9643e, roughness: 0.5 }),
    new THREE.MeshStandardMaterial({ color: 0x2c3f72, roughness: 0.5 }),
  ];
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
  const jibGeo = makeSail([
    [0, 11.6, 0.55],
    [0, 1.25, 5.65],
    [0.45, 1.6, 1.0],
  ]);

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
    const hull = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.95, 7.0), hullMat);
    hull.position.y = 0.2;
    boat.add(hull);
    const bowGeo = new THREE.ConeGeometry(1.22, 3.4, 4, 1, false);
    bowGeo.rotateY(Math.PI / 4);
    bowGeo.rotateX(Math.PI / 2);
    bowGeo.scale(1, 0.62, 1);
    const bow = new THREE.Mesh(bowGeo, hullMat);
    bow.position.set(0, 0.2, 5.15);
    boat.add(bow);
    const stern = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.3, 1.2), hullMat);
    stern.position.set(0, 0.55, -3.1);
    boat.add(stern);
    const stripeMesh = new THREE.Mesh(new THREE.BoxGeometry(2.46, 0.16, 6.4), stripeMats[stripe]);
    stripeMesh.position.y = -0.02;
    boat.add(stripeMesh);

    const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.45, 0.55, 1.7), hullMat);
    cabin.position.set(0, 0.92, 0.5);
    boat.add(cabin);

    const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.11, 12.6, 6), mastMat);
    mast.position.set(0, 6.75, 0.45);
    boat.add(mast);
    const boom = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 5.2, 6), mastMat);
    boom.rotation.x = Math.PI / 2;
    boom.position.set(0, 2.42, -2.05);
    boat.add(boom);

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
  specs.forEach((s, i) => {
    const g = new THREE.Group();
    const tex = balloonTexture(s.palette);
    const envelope = new THREE.Mesh(
      new THREE.SphereGeometry(7.2, 28, 18),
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
    envelope.scale.set(1, 1.16, 1);
    g.add(envelope);
    const skirt = new THREE.Mesh(new THREE.CylinderGeometry(4.7, 2.4, 2.0, 16, 1, true), new THREE.MeshStandardMaterial({ color: 0x3a2b36, roughness: 0.8, side: THREE.DoubleSide }));
    skirt.position.y = -8.1;
    g.add(skirt);
    const basket = new THREE.Mesh(new THREE.BoxGeometry(1.8, 1.3, 1.8), basketMat);
    basket.position.y = -12.3;
    g.add(basket);
    for (const [rx, rz] of [[-0.7, -0.7], [0.7, -0.7], [-0.7, 0.7], [0.7, 0.7]]) {
      const rope = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 3.4, 4), ropeMat);
      rope.position.set(rx * 0.68, -10.1, rz * 0.68);
      rope.rotation.z = rx * 0.3;
      rope.rotation.x = -rz * 0.3;
      g.add(rope);
    }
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
    burner.position.y = -9.2;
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
  const tyreGeo = new THREE.TorusGeometry(0.34, 0.17, 8, 18);
  tyreGeo.rotateX(Math.PI / 2);
  const tyreMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.92, metalness: 0.0 });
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
  const coneBodyGeo = new THREE.ConeGeometry(0.2, 0.58, 14, 1, false);
  coneBodyGeo.translate(0, 0.02, 0);
  const coneBaseGeo = new THREE.BoxGeometry(0.42, 0.05, 0.42);
  coneBaseGeo.translate(0, -0.285, 0);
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
      hdri = createHDRISky(track.renderer, SUN_DIR);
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
    setQuality(q) {
      reflectionEnabled = q !== 'low';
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
