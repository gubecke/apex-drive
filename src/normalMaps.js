import * as THREE from 'three';
import { makeCanvas } from './utils.js';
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
