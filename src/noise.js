// Deterministic procedural noise (hash-based value noise, fBm and ridged
// noise). Used by the terrain, the mountains, rocks and the ocean shader.
// The same inputs always give the same output, so the island looks the same
// on every visit.

const hashInt = (x, y, seed) => {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(seed | 0, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
};

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

// Hashed random value in [0, 1) for a grid cell.
export const hash2 = (x, y, seed = 0) => hashInt(x, y, seed);

// Smooth 2D value noise in [0, 1].
export function valueNoise2(x, y, seed = 0) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  // Quintic fade curve: smooth first and second derivatives.
  const ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const uy = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
  const a = hashInt(ix, iy, seed);
  const b = hashInt(ix + 1, iy, seed);
  const c = hashInt(ix, iy + 1, seed);
  const d = hashInt(ix + 1, iy + 1, seed);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

// Fractal Brownian motion: several octaves of value noise, result around 0..1.
export function fbm2(x, y, octaves = 4, seed = 0, lacunarity = 2.03, gain = 0.5) {
  let amp = 0.5;
  let freq = 1;
  let sum = 0;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += amp * valueNoise2(x * freq, y * freq, seed + i * 131);
    norm += amp;
    amp *= gain;
    freq *= lacunarity;
  }
  return sum / norm;
}

// Ridged noise in [0, 1]: sharp crests, good for rock and mountain shapes.
export function ridged2(x, y, octaves = 3, seed = 0, lacunarity = 2.1, gain = 0.5) {
  let amp = 0.5;
  let freq = 1;
  let sum = 0;
  let norm = 0;
  let prev = 1;
  for (let i = 0; i < octaves; i++) {
    const n = 1 - Math.abs(valueNoise2(x * freq, y * freq, seed + i * 197) * 2 - 1);
    sum += amp * n * prev;
    norm += amp;
    prev = clamp01(n * 1.15);
    amp *= gain;
    freq *= lacunarity;
  }
  return sum / norm;
}

// Signed fBm in [-1, 1], convenient for displacement.
export const sfbm2 = (x, y, octaves = 4, seed = 0) => fbm2(x, y, octaves, seed) * 2 - 1;

// ---------------------------------------------------------------------------
// Tileable noise: the lattice wraps at the period, so textures built from it
// repeat without a visible seam.
// ---------------------------------------------------------------------------

const wrapIndex = (i, period) => ((i % period) + period) % period;

export function valueNoiseTileable(x, y, periodX, periodY, seed = 0) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const uy = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
  const x0 = wrapIndex(ix, periodX);
  const x1 = wrapIndex(ix + 1, periodX);
  const y0 = wrapIndex(iy, periodY);
  const y1 = wrapIndex(iy + 1, periodY);
  const a = hashInt(x0, y0, seed);
  const b = hashInt(x1, y0, seed);
  const c = hashInt(x0, y1, seed);
  const d = hashInt(x1, y1, seed);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

// Tileable fBm on a unit square (u, v in [0, 1)); octave frequencies double.
export function fbmTileable(u, v, baseFreq = 8, octaves = 4, seed = 0, gain = 0.5) {
  let amp = 0.5;
  let freq = baseFreq;
  let sum = 0;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += amp * valueNoiseTileable(u * freq, v * freq, freq, freq, seed + i * 131);
    norm += amp;
    amp *= gain;
    freq *= 2;
  }
  return sum / norm;
}

// Tileable ridged noise on a unit square (u, v in [0, 1)).
export function ridgedTileable(u, v, baseFreq = 8, octaves = 3, seed = 0, gain = 0.5) {
  let amp = 0.5;
  let freq = baseFreq;
  let sum = 0;
  let norm = 0;
  let prev = 1;
  for (let i = 0; i < octaves; i++) {
    const n = 1 - Math.abs(valueNoiseTileable(u * freq, v * freq, freq, freq, seed + i * 197) * 2 - 1);
    sum += amp * n * prev;
    norm += amp;
    prev = clamp01(n * 1.15);
    amp *= gain;
    freq *= 2;
  }
  return sum / norm;
}

// GLSL version for the ocean shader (value noise + 3-octave fBm).
export const GLSL_NOISE = /* glsl */ `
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
  float fbm2(vec2 p) {
    float v = 0.0;
    float a = 0.5;
    for (int i = 0; i < 3; i++) {
      v += a * vnoise(p);
      p = p * 2.07 + vec2(13.7, 7.3);
      a *= 0.5;
    }
    return v / 0.875;
  }
`;
