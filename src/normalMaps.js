import * as THREE from 'three';
import { clamp, makeCanvas } from './utils.js';
import { fbmTileable, ridgedTileable } from './noise.js';

// Build a seamless tangent-space normal map from a height function h(u, v)
// with u, v in [0, 1). Heights are sampled on a torus (edges wrap), so the
// texture repeats on both axes without seams. Normal maps hold direction
// data, so the canvas stays in linear colour space (no sRGB conversion).
export function createNormalMap(size, heightFn, strength = 18, { repeat = 1, anisotropy = 4 } = {}) {
  const heights = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) heights[y * size + x] = heightFn(x / size, v);
  }

  const canvas = makeCanvas(size, size);
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(size, size);
  const d = img.data;
  const wrap = (i) => (i + size) % size;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const hl = heights[y * size + wrap(x - 1)];
      const hr = heights[y * size + wrap(x + 1)];
      const hu = heights[wrap(y - 1) * size + x];
      const hd = heights[wrap(y + 1) * size + x];
      // Canvas rows run down while texture V runs up, so ny = +(hd - hu).
      let nx = -(hr - hl) * 0.5 * strength;
      let ny = (hd - hu) * 0.5 * strength;
      const inv = 1 / Math.sqrt(nx * nx + ny * ny + 1);
      nx *= inv;
      ny *= inv;
      const i = (y * size + x) * 4;
      d[i] = Math.round((nx * 0.5 + 0.5) * 255);
      d[i + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      d[i + 2] = Math.round((inv * 0.5 + 0.5) * 255);
      d[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.NoColorSpace;
  tex.anisotropy = anisotropy;
  tex.repeat.set(repeat, repeat);
  tex.needsUpdate = true;
  return tex;
}

// Rough asphalt: aggregate stones over soft tonal undulation.
export function createAsphaltNormalMap(anisotropy = 4) {
  return createNormalMap(
    256,
    (u, v) =>
      fbmTileable(u, v, 14, 3, 201) * 0.55 +
      ridgedTileable(u, v, 36, 2, 217) * 0.3 +
      fbmTileable(u, v, 64, 2, 229) * 0.15,
    16,
    { anisotropy }
  );
}

// Ground detail: clumpy soil, dry earth and short grass tufts.
export function createGroundNormalMap(anisotropy = 4) {
  return createNormalMap(
    256,
    (u, v) =>
      fbmTileable(u, v, 8, 3, 31) * 0.55 +
      fbmTileable(u, v, 26, 3, 43) * 0.3 +
      ridgedTileable(u, v, 44, 2, 57) * 0.15,
    20,
    { anisotropy }
  );
}

// Rock: cracked facets with sharp ridges.
export function createRockNormalMap(anisotropy = 2) {
  return createNormalMap(
    256,
    (u, v) => ridgedTileable(u, v, 5, 3, 71) * 0.55 + fbmTileable(u, v, 9, 4, 83) * 0.45,
    26,
    { anisotropy: 2, repeat: 1 }
  );
}

// Water: rolling wavelets. The ocean shader samples it twice at two scales.
export function createWaterNormalMap(anisotropy = 2) {
  return createNormalMap(
    256,
    (u, v) => fbmTileable(u, v, 6, 4, 97) * 0.7 + ridgedTileable(u, v, 13, 2, 109) * 0.3,
    14,
    { anisotropy }
  );
}

// ---------------------------------------------------------------------------
// Roughness & ambient occlusion maps
// ---------------------------------------------------------------------------

// Build a seamless single-channel data map. Values are stored as greyscale RGB
// in linear space; roughnessMap reads the green channel and aoMap the red one,
// so the same helper builds both kinds of map.
export function createDataMap(size, valueFn, { repeat = 1, anisotropy = 1 } = {}) {
  const canvas = makeCanvas(size, size);
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(size, size);
  const d = img.data;
  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const g = Math.round(clamp(valueFn(x / size, v), 0, 1) * 255);
      const i = (y * size + x) * 4;
      d[i] = g;
      d[i + 1] = g;
      d[i + 2] = g;
      d[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.NoColorSpace;
  tex.anisotropy = anisotropy;
  tex.repeat.set(repeat, repeat);
  tex.needsUpdate = true;
  return tex;
}

const smoothBand = (a, b, v) => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

// Asphalt roughness: rough aggregate base with softer, polished bands (lower
// roughness gives a subtle sheen where the noise field peaks).
export function createAsphaltRoughnessMap(anisotropy = 4) {
  return createDataMap(
    256,
    (u, v) => {
      const base = 0.8 + 0.13 * (fbmTileable(u, v, 9, 3, 311) * 2 - 1);
      const grain = 0.06 * (fbmTileable(u, v, 42, 2, 313) * 2 - 1);
      const polish = Math.pow(smoothBand(0.56, 0.82, fbmTileable(u, v, 5, 3, 317)), 2);
      return base + grain - polish * 0.2;
    },
    { anisotropy }
  );
}

// Asphalt AO: only darkens aggregate crevices, so the road keeps its tone.
export function createAsphaltAOMap(anisotropy = 4) {
  return createDataMap(
    256,
    (u, v) => {
      const n = fbmTileable(u, v, 16, 3, 331);
      const crevice = smoothBand(0.52, 0.8, ridgedTileable(u, v, 34, 2, 337));
      return 0.88 + 0.12 * smoothBand(0.25, 0.72, n) - crevice * 0.09;
    },
    { anisotropy }
  );
}

// Ground roughness: grass and sand stay matte, with gentle dry/damp variation.
export function createGroundRoughnessMap(anisotropy = 4) {
  return createDataMap(
    256,
    (u, v) => {
      const broad = fbmTileable(u, v, 7, 3, 351) * 2 - 1;
      const fine = fbmTileable(u, v, 30, 2, 353) * 2 - 1;
      return 0.93 + broad * 0.11 + fine * 0.04;
    },
    { anisotropy }
  );
}

// Ground AO: soft darkening in tufts and hollows.
export function createGroundAOMap(anisotropy = 4) {
  return createDataMap(
    256,
    (u, v) => {
      const n = fbmTileable(u, v, 10, 3, 361);
      const tuft = smoothBand(0.55, 0.85, ridgedTileable(u, v, 22, 2, 367));
      return 0.82 + 0.18 * smoothBand(0.25, 0.75, n) - tuft * 0.11;
    },
    { anisotropy }
  );
}

// Rock roughness: cracked faces alternate between matte and slightly worn.
export function createRockRoughnessMap(anisotropy = 2) {
  return createDataMap(
    256,
    (u, v) => 0.86 + 0.12 * (ridgedTileable(u, v, 6, 3, 371) * 2 - 1),
    { anisotropy }
  );
}

// Rock AO: deep cracks between ridges go darker, ridge tops stay clean.
export function createRockAOMap(anisotropy = 2) {
  return createDataMap(
    256,
    (u, v) => {
      const ridges = ridgedTileable(u, v, 6, 3, 381);
      const grain = fbmTileable(u, v, 20, 2, 383) * 2 - 1;
      return 0.74 + 0.26 * smoothBand(0.2, 0.8, ridges) + grain * 0.06;
    },
    { anisotropy }
  );
}
