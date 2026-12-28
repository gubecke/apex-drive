// Small shared helpers used across the game.

export const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
export const lerp = (a, b, t) => a + (b - a) * t;
export const invLerp = (a, b, v) => clamp((v - a) / (b - a), 0, 1);
export const smoothstep = (a, b, v) => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

// Frame-rate independent exponential smoothing.
export const damp = (current, target, lambda, dt) =>
  current + (target - current) * (1 - Math.exp(-lambda * dt));

export const moveToward = (current, target, maxDelta) => {
  if (Math.abs(target - current) <= maxDelta) return target;
  return current + Math.sign(target - current) * maxDelta;
};

export const formatTime = (seconds) => {
  if (!Number.isFinite(seconds) || seconds < 0) return '--:--.--';
  const totalCs = Math.floor(seconds * 100 + 1e-6);
  const cs = totalCs % 100;
  const totalSec = Math.floor(totalCs / 100);
  const sec = totalSec % 60;
  const min = Math.floor(totalSec / 60);
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
};

export const formatShortTime = (seconds) => {
  if (!Number.isFinite(seconds)) return '--';
  return seconds.toFixed(2);
};

// Deterministic pseudo-random generator so scenery stays the same each visit.
export const mulberry32 = (seed) => {
  let a = seed >>> 0;
  return function rand() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

export const pick = (rand, arr) => arr[Math.floor(rand() * arr.length) % arr.length];
export const randRange = (rand, a, b) => a + rand() * (b - a);

export const makeCanvas = (width, height) => {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
};

export const canvasTexture = (canvas, { srgb = true, anisotropy = 1 } = {}) => {
  const tex = new THREE.CanvasTexture(canvas);
  if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = anisotropy;
  tex.needsUpdate = true;
  return tex;
};

// THREE is used by canvasTexture; imported lazily to avoid a circular import cost.
import * as THREE from 'three';
