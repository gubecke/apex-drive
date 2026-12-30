import * as THREE from 'three';
import { lerp, smoothstep } from './utils.js';
import { fbm2, hash2 } from './noise.js';

// Procedural HDRI sky: a high dynamic range equirectangular map generated once
// at startup. It is used both as the visible background (scene.background) and,
// after a PMREM pass, as the image-based light for scene.environment.
//
// Equirect convention (matches three's equirectUv):
//   u = 0.5 -> +X, u = 0.75 -> +Z, v = 1 -> zenith (+Y), v = 0 -> nadir (-Y).
// DataTexture rows run bottom (v = 0) to top (v = 1).

const DEFAULT_SUN_DIR = new THREE.Vector3(-0.4, 0.135, 0.9).normalize();
export const HDRI_WIDTH = 2048;
export const HDRI_HEIGHT = 1024;

let cachedHDRI = null;

// sRGB hex -> linear working-space RGB triple.
const linColor = (hex) => {
  const c = new THREE.Color(hex);
  return { r: c.r, g: c.g, b: c.b };
};

export function generateHDRISkyTexture(width = HDRI_WIDTH, height = HDRI_HEIGHT, sunDir = DEFAULT_SUN_DIR) {
  const sun = sunDir.clone().normalize();
  const sunHoriz = Math.hypot(sun.x, sun.z) || 1;
  const sunAx = sun.x / sunHoriz;
  const sunAz = sun.z / sunHoriz;

  // Sunset palette, same colours as the old sky dome shader (linear space).
  const horizon = linColor(0xffae7a);
  const low = linColor(0xf28d7c);
  const mid = linColor(0x8d5c9f);
  const top = linColor(0x10183b);
  const sunCol = linColor(0xffb066);
  // Below the horizon: warm haze fading into a dark ground bounce for the PMREM.
  const groundR = 0.085;
  const groundG = 0.07;
  const groundB = 0.075;

  const data = new Uint16Array(width * height * 4);
  const toHalf = THREE.DataUtils.toHalfFloat;

  // Longitude only depends on the column, so precompute its sine and cosine.
  const cosLon = new Float32Array(width);
  const sinLon = new Float32Array(width);
  for (let px = 0; px < width; px++) {
    const lon = ((px + 0.5) / width - 0.5) * Math.PI * 2;
    cosLon[px] = Math.cos(lon);
    sinLon[px] = Math.sin(lon);
  }

  for (let py = 0; py < height; py++) {
    const v = (py + 0.5) / height;
    const lat = (v - 0.5) * Math.PI;
    const dy = Math.sin(lat);
    const cosLat = Math.cos(lat);

    for (let px = 0; px < width; px++) {
      const dx = cosLat * cosLon[px];
      const dz = cosLat * sinLon[px];

      // --- Sunset gradient -------------------------------------------------
      const tLow = smoothstep(0, 0.1, dy);
      const tMid = smoothstep(0.07, 0.32, dy);
      const tTop = smoothstep(0.28, 0.86, dy);
      let r = lerp(horizon.r, low.r, tLow);
      let g = lerp(horizon.g, low.g, tLow);
      let b = lerp(horizon.b, low.b, tLow);
      r = lerp(r, mid.r, tMid);
      g = lerp(g, mid.g, tMid);
      b = lerp(b, mid.b, tMid);
      r = lerp(r, top.r, tTop);
      g = lerp(g, top.g, tTop);
      b = lerp(b, top.b, tTop);

      // Below the horizon: horizon haze near 0, dark warm ground far down.
      if (dy < 0) {
        const below = smoothstep(0, 0.45, -dy);
        r = lerp(horizon.r * 0.92, groundR, below);
        g = lerp(horizon.g * 0.92, groundG, below);
        b = lerp(horizon.b * 0.92, groundB, below);
      }

      // --- Sun glow (multiplication chains avoid Math.pow in the hot loop) --
      const sd = Math.max(0, dx * sun.x + dy * sun.y + dz * sun.z);
      let glow = 0;
      if (sd > 0.4) {
        const sd2 = sd * sd;
        const sd4 = sd2 * sd2;
        glow = sd4 * sd * 0.18;
        if (sd > 0.55) glow += sd4 * sd4 * sd4 * sd4 * sd4 * sd2 * 0.34; // sd^22
        if (sd > 0.93) glow += Math.pow(sd, 95) * 0.55;
        r += sunCol.r * glow;
        g += sunCol.g * glow;
        b += sunCol.b * glow;
      }

      // Warm glow along the horizon around the sun azimuth.
      if (dy > -0.35 && dy < 0.32) {
        const horiz = Math.hypot(dx, dz);
        if (horiz > 0.0001) {
          const az = Math.max(0, (dx * sunAx + dz * sunAz) / horiz);
          const az2 = az * az;
          const azg = az2 * az2 * (1 - smoothstep(0, 0.3, dy)) * smoothstep(-0.35, 0, dy);
          r += sunCol.r * azg * 0.32;
          g += sunCol.g * azg * 0.32;
          b += sunCol.b * azg * 0.32;
        }
      }

      // --- Noise cloud wisps low above the horizon --------------------------
      if (dy > 0.012 && dy < 0.56) {
        const band = smoothstep(0.015, 0.09, dy) * (1 - smoothstep(0.2, 0.5, dy));
        if (band > 0.002) {
          const inv = 1 / (dy + 0.2);
          const ux = dx * inv;
          const uz = dz * inv;
          const n = fbm2(ux * 1.15 + 3.7, uz * 1.15 + 1.4, 4, 301);
          const n2 = fbm2(ux * 2.6 + 9.1, uz * 2.6 + 4.4, 3, 307);
          const wisps = smoothstep(0.5, 0.78, n * 0.78 + n2 * 0.28);
          if (wisps > 0) {
            const lit = 0.3 + 0.62 * Math.pow(sd, 2.2);
            const bright = smoothstep(0.65, 0.95, n2);
            const cr = lerp(0.28, sunCol.r * 0.95, lit) + 0.12 * bright;
            const cg = lerp(0.18, sunCol.g * 0.95, lit) + 0.06 * bright;
            const cb = lerp(0.42, sunCol.b * 0.95, lit) + 0.08 * bright;
            const a = Math.min(0.8, wisps * band * 1.15);
            r = lerp(r, cr, a);
            g = lerp(g, cg, a);
            b = lerp(b, cb, a);
          }
        }
      }

      // --- Stars: single-texel points high in the blue part of the sky ------
      if (dy > 0.42 && hash2(px, py, 991) > 0.999) {
        const starFade = smoothstep(0.42, 0.9, dy);
        const s = starFade * 1.5;
        r += 0.85 * s;
        g += 0.9 * s;
        b += 1.0 * s;
      }

      // --- HDR sun disc (drawn after the clouds so it sits in front) --------
      const disc = smoothstep(0.9993, 0.99972, sd);
      if (disc > 0) {
        // HDR sun: clips to white under ACES, feeds bloom and the PMREM.
        r = lerp(r, 12.0, disc);
        g = lerp(g, 9.2, disc);
        b = lerp(b, 5.4, disc);
      }

      // Small dither removes banding from the dark blue gradient.
      const dith = (hash2(px, py, 17) - 0.5) * 0.0016;
      const i = (py * width + px) * 4;
      data[i] = toHalf(Math.max(0, r + dith));
      data[i + 1] = toHalf(Math.max(0, g + dith));
      data[i + 2] = toHalf(Math.max(0, b + dith));
      data[i + 3] = toHalf(1);
    }
  }

  const tex = new THREE.DataTexture(data, width, height, THREE.RGBAFormat, THREE.HalfFloatType);
  tex.name = 'SunsetHDRI';
  tex.mapping = THREE.EquirectangularReflectionMapping;
  tex.colorSpace = THREE.LinearSRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

// Build (or reuse) the HDRI texture and its PMREM environment map. Cached per
// renderer so `createEnvironmentTexture(renderer)` and `buildWorld(...)` share
// one copy. With `lowRes` (phones and the LOW preset) the sky is generated at
// half size: 4x less CPU work at startup, 4x less GPU memory and bandwidth.
export function createHDRISky(renderer, sunDir = DEFAULT_SUN_DIR, { lowRes = false } = {}) {
  if (cachedHDRI && cachedHDRI.renderer === renderer && cachedHDRI.lowRes === !!lowRes) return cachedHDRI;
  disposeHDRISky();
  const bgW = lowRes ? HDRI_WIDTH / 2 : HDRI_WIDTH;
  const bgH = lowRes ? HDRI_HEIGHT / 2 : HDRI_HEIGHT;
  const envW = lowRes ? HDRI_WIDTH / 4 : HDRI_WIDTH / 2;
  const envH = lowRes ? HDRI_HEIGHT / 4 : HDRI_HEIGHT / 2;
  // Background map for the visible sky.
  const texture = generateHDRISkyTexture(bgW, bgH, sunDir);
  // A smaller copy feeds the PMREM, which gives a 256 px cube map: enough for
  // glossy car paint, and much cheaper on the GPU.
  const envSource = generateHDRISkyTexture(envW, envH, sunDir);
  const pmrem = new THREE.PMREMGenerator(renderer);
  let envMap;
  try {
    envMap = pmrem.fromEquirectangular(envSource).texture;
  } finally {
    pmrem.dispose();
    envSource.dispose();
  }
  cachedHDRI = { renderer, texture, envMap, sunDir: sunDir.clone(), lowRes: !!lowRes };
  return cachedHDRI;
}

export function getCachedHDRISky() {
  return cachedHDRI;
}

export function disposeHDRISky() {
  if (!cachedHDRI) return;
  cachedHDRI.texture.dispose();
  if (cachedHDRI.envMap) cachedHDRI.envMap.dispose();
  cachedHDRI = null;
}
