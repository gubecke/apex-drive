// Circuit catalog for APEX DRIVE.
//
// Each circuit is a closed loop of control points on the same flat island.
// Every layout is checked to stay on the island, clear of the village and
// the lighthouse, and clear of itself (no two road sections closer than
// ~26 m). The start line sits on a straight with room for the grid and the
// grandstand on its left.
//
// This module is pure data + geometry helpers (Three.js math only, no DOM),
// so it can be tested in Node.

import * as THREE from 'three';

export const SAMPLE_COUNT = 720;
export const DEFAULT_CIRCUIT_ID = 'sunset';

const ZONE_NAMES = [
  'SUNSET SWEEPER', 'PALM HAIRPIN', 'FINAL BEND',
  'HARBOR HOOK', 'CLIFF EDGE', 'CORAL BEND', 'PALM SWEEP', 'DUNE DRIFT', 'OLD MILL',
  'SEA BREEZE', 'GOLDEN ARC', 'ROCK SLIDE', 'WAVE RIDER', 'LIGHTHOUSE', 'WINDMILL',
  'SUNSET DIP', 'SALT FLATS', 'MARINA TURN', 'RIVIERA', 'TIDEPOOL', 'ISLAND EDGE',
  'COSTA CURVE', 'BLUE BAY', 'AMBER BEND', 'NORTH GATE', 'SOUTH SWEEP', 'EASTERN ARC',
  'WEST WALL', 'GRAND CURVE', 'LAST CORNER', 'CASA ROSSA', 'VINEYARD', 'SAND DUNE',
  'FARO FINAL', 'QUAYSIDE', 'THE KINK',
];

const TRAP_NAMES = [
  'START STRAIGHT', 'COAST ROAD', 'CORAL RUN',
  'MARINA STRAIGHT', 'NORTH RUN', 'BEACH DASH', 'HARBOR SPRINT', 'CLIFF RUN', 'PIER ROAD',
  'TOWN STRAIGHT', 'VALLEY RUN', 'RIDGE ROAD', 'BADIA RUN', 'LIGHTHOUSE RUN', 'SUNSET DASH',
  'FLAT OUT', 'LONG MILE', 'QUATTRO RUN', 'CORSA DASH', 'OLD TOWN RUN', 'SEA VIEW',
  'PALM AVENUE', 'GRAND STAND', 'SALT ROAD', 'DUNE RUN', 'QUAY STRAIGHT', 'RIVIERA RUN',
  'BLUE MILE', 'GOLD COAST', 'WEST ROAD', 'EAST LINK', 'SOUTH RUN', 'BORGO SPRINT',
  'CASA DASH', 'VISTA RUN', 'HOME STRAIGHT',
];

// Exact Free Roam goal layout of the original Sunset Circuit (kept so old
// saves and best scores keep working).
const SUNSET_GOALS = {
  zones: [
    { id: 'sweeper', name: 'SUNSET SWEEPER', s0: 105, s1: 185, target: 200 },
    { id: 'hairpin', name: 'PALM HAIRPIN', s0: 462, s1: 508, target: 120 },
    { id: 'final', name: 'FINAL BEND', s0: 862, s1: 930, target: 180 },
  ],
  traps: [
    { id: 'start', name: 'START STRAIGHT', s0: 4, s1: 78, thresholds: { gold: 110, silver: 100, bronze: 88 } },
    { id: 'coast', name: 'COAST ROAD', s0: 772, s1: 856, thresholds: { gold: 136, silver: 124, bronze: 110 } },
    { id: 'coral', name: 'CORAL RUN', s0: 248, s1: 304, thresholds: { gold: 134, silver: 122, bronze: 108 } },
  ],
  coins: [
    { offset: 30, lateral: -8.2 }, { offset: 70, lateral: 8.3 }, { offset: 112, lateral: -8.3 },
    { offset: 140, lateral: 8.3 }, { offset: 222, lateral: 14.5 }, { offset: 262, lateral: -8.3 },
    { offset: 330, lateral: -8.3 }, { offset: 440, lateral: -15.0 }, { offset: 520, lateral: 8.3 },
    { offset: 580, lateral: -8.4 }, { offset: 700, lateral: -15.0 }, { offset: 815, lateral: 8.3 },
  ],
};

// Free Roam goals for the tiny Corsa Corta oval (the generator has no long
// straights to work with there, so its goals are set by hand).
const CORSA_GOALS = {
  zones: [
    { id: 'corsa-z1', name: 'WEST WALL', s0: 46, s1: 104, target: 140 },
    { id: 'corsa-z2', name: 'GRAND CURVE', s0: 120, s1: 158, target: 110 },
    { id: 'corsa-z3', name: 'LAST CORNER', s0: 254, s1: 314, target: 145 },
  ],
  traps: [
    { id: 'corsa-t1', name: 'CORSA DASH', s0: 4, s1: 36, thresholds: { gold: 104, silver: 94, bronze: 82 } },
    { id: 'corsa-t2', name: 'BLUE MILE', s0: 164, s1: 206, thresholds: { gold: 116, silver: 104, bronze: 92 } },
    { id: 'corsa-t3', name: 'FLAT OUT', s0: 214, s1: 250, thresholds: { gold: 112, silver: 100, bronze: 88 } },
  ],
};

const GOAL_OVERRIDES = {
  sunset: SUNSET_GOALS,
  corsa: CORSA_GOALS,
};

export const CIRCUITS = [
  {
    id: 'sunset',
    name: 'SUNSET CIRCUIT',
    region: 'Costa Sera',
    blurb: 'The classic coastal lap. Fast sweepers, one tight kink and a long start straight.',
    difficulty: 2,
    accent: '#ff8a3d',
    start: [2, 150.2],
    points: [
      [-92, 150], [-30, 150], [40, 150], [98, 144], [148, 112], [172, 62],
      [168, 5], [150, -42], [105, -68], [52, -62], [10, -38], [-35, -48],
      [-82, -76], [-136, -68], [-174, -25], [-178, 30], [-154, 84], [-124, 124],
    ],
  },
  {
    id: 'reverse',
    name: 'SUNSET REVERSE',
    region: 'Costa Sera',
    blurb: 'The classic lap run westbound. New braking points and a fast run to the first corner.',
    difficulty: 2,
    accent: '#ff6a3d',
    start: [40, 150],
    points: [
      [-124, 124], [-154, 84], [-178, 30], [-174, -25], [-136, -68], [-82, -76],
      [-35, -48], [10, -38], [52, -62], [105, -68], [150, -42], [168, 5],
      [172, 62], [148, 112], [98, 144], [40, 150], [-30, 150], [-92, 150],
    ],
  },
  {
    id: 'marina',
    name: 'MARINA SPRINT',
    region: 'Porto Vecchio',
    blurb: 'A long, fast outer ring with flowing bends and lots of full throttle.',
    difficulty: 1,
    accent: '#3fc8e0',
    start: [0, 150],
    points: [
      [-138, 142], [-92, 148], [-45, 151], [0, 150], [70, 150], [135, 135],
      [178, 95], [184, 40], [174, -14], [150, -56], [108, -88], [48, -100],
      [-18, -98], [-84, -86], [-140, -60], [-176, -14], [-182, 40], [-176, 88],
      [-160, 120], [-150, 136],
    ],
  },
  {
    id: 'borgo',
    name: 'BORGO GRANDE',
    region: 'Borgo Antico',
    blurb: 'A wide loop around the old town with long curves and a quick, clean finish.',
    difficulty: 2,
    accent: '#f2c14e',
    start: [-40, 122],
    points: [
      [-40, 122], [5, 122], [50, 120], [88, 112], [112, 88], [116, 50],
      [100, 20], [72, -6], [40, -26], [0, -36], [-45, -40], [-90, -36],
      [-128, -20], [-152, 10], [-160, 50], [-150, 88], [-122, 112], [-78, 120],
    ],
  },
  {
    id: 'oldtown',
    name: 'OLD TOWN TWIST',
    region: 'Borgo Antico',
    blurb: 'A short lap that hugs the village houses. Narrow, busy and all about rhythm.',
    difficulty: 3,
    accent: '#e8794a',
    start: [-25, 112],
    points: [
      [-25, 112], [-55, 112], [-90, 112], [-112, 102], [-132, 80], [-128, 45],
      [-120, 14], [-98, -16], [-58, -26], [-14, -26], [28, -19], [52, 0],
      [60, 34], [57, 70], [45, 100], [14, 112],
    ],
  },
  {
    id: 'eastcape',
    name: 'EAST CAPE RING',
    region: 'Capo Est',
    blurb: 'A compact stadium ring with two long straights and four wide corners.',
    difficulty: 2,
    accent: '#57c7c0',
    start: [103.4, -78],
    points: [
      [44, -44], [52, -68], [74, -78], [104, -78], [134, -76], [158, -70],
      [172, -50], [181, -20], [183, 14], [180, 44], [168, 68], [146, 84],
      [116, 93], [84, 93], [58, 84], [40, 66], [33, 40], [32, 6], [35, -22],
    ],
  },
  {
    id: 'beacon',
    name: 'BEACON LOOP',
    region: 'Faro',
    blurb: 'A tight paperclip above the village. Two hairpins, short chutes and a lighthouse view.',
    difficulty: 4,
    accent: '#f0b13a',
    start: [-15, 130],
    points: [
      [-15, 130], [10, 130], [55, 132], [78, 133], [94, 136], [106, 144],
      [112, 156], [112, 170], [102, 182], [86, 185], [70, 184], [40, 180],
      [10, 186], [-20, 181], [-50, 185], [-72, 184], [-90, 178], [-100, 166],
      [-98, 152], [-86, 138], [-70, 132], [-48, 130],
    ],
  },
  {
    id: 'cliffs',
    name: 'CLIFFSIDE RUN',
    region: 'Costa Sud',
    blurb: 'A wavy lap along the south cliffs with quick direction changes and a late hairpin.',
    difficulty: 3,
    accent: '#9b8cff',
    start: [-60, -30],
    points: [
      [-60, -30], [-20, -32], [25, -34], [70, -38], [102, -50], [122, -66],
      [134, -86], [124, -108], [98, -120], [68, -122], [44, -114], [10, -104],
      [-30, -108], [-70, -114], [-104, -112], [-136, -94], [-150, -68], [-136, -46],
      [-100, -34],
    ],
  },
  {
    id: 'harbor',
    name: 'HARBOR HAIRPINS',
    region: 'Molo',
    blurb: 'Three slow hairpins joined by short chutes. Brake early and steer late.',
    difficulty: 4,
    accent: '#4fa3ff',
    start: [0, -44],
    points: [
      [0, -44], [45, -46], [85, -50], [112, -64], [130, -86], [124, -108],
      [98, -124], [74, -112], [50, -96], [24, -88], [-6, -92], [-30, -104],
      [-48, -122], [-76, -128], [-102, -114], [-126, -94], [-138, -72], [-126, -52],
      [-98, -46], [-70, -46], [-35, -44],
    ],
  },
  {
    id: 'corsa',
    name: 'CORSA CORTA',
    region: 'Piazzale',
    blurb: 'A mini oval under 350 metres. Short laps, close racing and no time to rest.',
    difficulty: 3,
    accent: '#ff7aa8',
    start: [72.3, -29.8],
    points: [
      [62, -30], [92, -30], [122, -30], [142, -38], [156, -52], [158, -68],
      [148, -86], [132, -96], [112, -99], [88, -99], [66, -96], [44, -88],
      [28, -74], [24, -58], [32, -42], [46, -32],
    ],
  },
  {
    id: 'gp',
    name: 'GRAND PRIX COSTA',
    region: 'Circuito Grande',
    blurb: 'The big one: eighteen corners, an infield link and a long back straight.',
    difficulty: 5,
    accent: '#ff9d2e',
    start: [-45, 132],
    points: [
      [-45, 132], [0, 130], [45, 132], [92, 138], [132, 122], [164, 94],
      [176, 50], [170, 8], [146, -24], [148, -58], [118, -80], [72, -66],
      [38, -44], [-2, -30], [-40, -44], [-78, -62], [-118, -58], [-150, -32],
      [-156, 6], [-174, 42], [-160, 84], [-130, 112], [-90, 128],
    ],
  },
  {
    id: 'quattro',
    name: 'DIAMANTE',
    region: 'Quattro Venti',
    blurb: 'Four long straights and four fast corners in a diamond around the island.',
    difficulty: 3,
    accent: '#7be0a0',
    start: [95, 95],
    points: [
      [0, 190], [95, 95], [180, 0], [90, -70], [0, -132], [-90, -72], [-178, -4], [-90, 86],
    ],
  },
];

const ISLAND_CENTER = { x: 0, z: 38 };
const HOUSES = [
  [-50, 30], [-29, 26], [-8, 32], [-64, 46], [-40, 52], [-16, 58],
  [8, 50], [-52, 72], [-26, 78], [-72, 28], [12, 76], [-13, 42],
];
const LIGHTHOUSE = { x: 88, z: 224 };

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const wrapIndex = (i, n) => ((i % n) + n) % n;

/* --------------------------------------------------------------------------
   Catalog helpers
   -------------------------------------------------------------------------- */

export function getCircuit(id) {
  return CIRCUITS.find((c) => c.id === id) || CIRCUITS[0];
}

export function getCircuitIndex(id) {
  const i = CIRCUITS.findIndex((c) => c.id === id);
  return i < 0 ? 0 : i;
}

/* --------------------------------------------------------------------------
   Geometry sampling (mirrors Track._sample so indices line up exactly)
   -------------------------------------------------------------------------- */

function buildSamples(points, n = SAMPLE_COUNT) {
  const curve = new THREE.CatmullRomCurve3(
    points.map(([x, z]) => new THREE.Vector3(x, 0, z)),
    true,
    'centripetal'
  );
  const length = curve.getLength();
  const spacing = length / n;
  const pts = [];
  for (let i = 0; i < n; i++) pts.push(curve.getPointAt(i / n));
  const tangents = [];
  const headings = [];
  for (let i = 0; i < n; i++) {
    const a = pts[wrapIndex(i - 1, n)];
    const b = pts[(i + 1) % n];
    const tx = b.x - a.x;
    const tz = b.z - a.z;
    const len = Math.hypot(tx, tz) || 1;
    tangents.push({ x: tx / len, z: tz / len });
    headings.push(Math.atan2(tx, tz));
  }
  const lefts = tangents.map((t) => ({ x: t.z, z: -t.x }));
  const curvatures = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const i0 = wrapIndex(i - 3, n);
    const i1 = (i + 3) % n;
    let d = headings[i1] - headings[i0];
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    curvatures[i] = d / (spacing * 6);
  }
  return { curve, length, spacing, points: pts, tangents, headings, lefts, curvatures, sampleCount: n };
}

const shapeCache = new Map();
export function getCircuitShape(circuitOrId) {
  const c = typeof circuitOrId === 'string' ? getCircuit(circuitOrId) : circuitOrId || CIRCUITS[0];
  if (!shapeCache.has(c.id)) shapeCache.set(c.id, buildSamples(c.points));
  return shapeCache.get(c.id);
}

/** Simple outline for menu previews: array of {x, z}. */
export function circuitOutline(circuitOrId, count = 64) {
  const shape = getCircuitShape(circuitOrId).curve;
  const out = [];
  for (let i = 0; i < count; i++) {
    const p = shape.getPointAt(i / count);
    out.push({ x: p.x, z: p.z });
  }
  return out;
}

/** Curvatures re-indexed so index 0 is the start line (for the rival pace model). */
export function startRelativeCurvatures(track) {
  const n = track.sampleCount;
  const startIdx = Math.round((track.startMeters / track.length) * n) % n;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = track.curvatures[(startIdx + i) % n];
  return out;
}

/* --------------------------------------------------------------------------
   Pace simulation (shared by target scaling, rival pace and trap thresholds)
   -------------------------------------------------------------------------- */

// Reference "good driver" model, calibrated so the Sunset Circuit lap is ~43 s,
// the gold target of the three stock cars.
const REF_DRIVER = { cruiseKmh: 132, cornerSlow: 0.40, latAccel: 7.0, accel: 4.2, brake: 7.0, lookahead: 0.55 };
// Rival pace model (must match RIVAL_DEFAULTS in rival.js).
const RIVAL_PACE = { cornerSlow: 0.48, latAccel: 5.5, accel: 8.0, brake: 11.0, lookahead: 0.55 };

/**
 * Simulate a lap on a start-relative curvature profile.
 * @param {Float32Array} curv
 * @param {object} params cruiseKmh, cornerSlow, latAccel, accel, brake, lookahead
 * @param {Array<[number, number]>} windows optional [s0, s1] ranges to record top speed
 */
export function simulateLap(curv, params, windows = []) {
  const n = curv.length;
  const L = params.length;
  const sp = params.spacing;
  const cAt = (m) => curv[wrapIndex(Math.floor((m / L) * n), n)];
  let s = -9;
  let v = 0;
  let t = 0;
  let target = 0;
  const dt = 1 / 60;
  const vmax = windows.map(() => 0);
  const cruise = params.cruiseKmh / 3.6;
  let guard = 0;
  while (s < L && t < 400 && guard < 40000) {
    guard++;
    t += dt;
    for (let w = 0; w < windows.length; w++) {
      const [a, b] = windows[w];
      const sm = ((s % L) + L) % L;
      if (sm >= a && sm <= b && v > vmax[w]) vmax[w] = v;
    }
    let worst = 0;
    const steps = Math.max(1, Math.round(clamp(v * params.lookahead, 10, 26) / sp));
    const stride = Math.max(1, Math.floor(steps / 10));
    for (let k = 0; k <= steps; k += stride) {
      const c = Math.abs(cAt(s + k * sp));
      if (c > worst) worst = c;
    }
    const here = Math.abs(cAt(s + 3));
    if (here > worst) worst = here;
    let bt = worst > 1e-5 ? Math.sqrt(params.latAccel / worst) : cruise;
    bt = clamp(bt, cruise * params.cornerSlow, cruise);
    target = target <= 0 ? bt : target + (bt - target) * (1 - Math.exp(-3.2 * dt));
    if (v < target) {
      const launch = v < 4 ? params.accel * 1.15 : params.accel;
      v = Math.min(target, v + launch * dt);
    } else {
      v = Math.max(target, v - params.brake * dt);
    }
    s += v * dt;
  }
  return { time: t, vmaxKmh: vmax.map((x) => x * 3.6) };
}

/* --------------------------------------------------------------------------
   Goal layout generator (Free Roam)
   -------------------------------------------------------------------------- */

function smoothAbs(curv, from, to, radiusM, sp) {
  const n = curv.length;
  let sum = 0;
  let count = 0;
  const steps = Math.max(1, Math.round(radiusM / sp));
  for (let k = -steps; k <= steps; k++) {
    sum += Math.abs(curv[wrapIndex(from + k, n)]);
    count++;
  }
  return sum / count;
}

function buildGoalLayout(runtime, circuit) {
  const { length: L, spacing: sp, relCurv, sampleCount: n, sampleAtRelative } = runtime;
  const idxAt = (s) => wrapIndex(Math.round(((s / L) * n) % n), n);
  const atRel = (s, d = 0) => sampleAtRelative(s, d);
  const circDist = (a, b) => {
    const d = Math.abs(a - b) % L;
    return Math.min(d, L - d);
  };
  const zoneStartIdx = getCircuitIndex(circuit.id) * 3;
  const trapStartIdx = getCircuitIndex(circuit.id) * 3;

  // --- Drift zones: the three best corners -------------------------------
  const peaks = [];
  const step = Math.max(1, Math.round(4 / sp));
  for (let i = 0; i < n; i += step) {
    const c = Math.abs(relCurv[i]);
    if (c < 0.010) continue;
    let isPeak = true;
    for (let k = -4; k <= 4 && isPeak; k++) {
      if (!k) continue;
      if (Math.abs(relCurv[wrapIndex(i + k * step, n)]) > c) isPeak = false;
    }
    if (!isPeak) continue;
    // Corner score: integral of |curvature| over +/- 40 m.
    const span = Math.round(Math.min(40, L * 0.05) / sp);
    let score = 0;
    for (let k = -span; k <= span; k += 2) score += Math.abs(relCurv[wrapIndex(i + k, n)]);
    peaks.push({ idx: i, s: (i / n) * L, c, score });
  }
  peaks.sort((a, b) => b.score - a.score);
  let chosen = [];
  for (const minSep of [L * 0.22, L * 0.18, 46]) {
    chosen = [];
    for (const p of peaks) {
      if (chosen.every((q) => circDist(p.s, q.s) >= minSep)) chosen.push(p);
      if (chosen.length === 3) break;
    }
    if (chosen.length === 3) break;
  }
  // Fallback (very smooth track): spread three evenly spaced zones.
  if (chosen.length < 3) {
    chosen = [0, 1, 2].map((i) => ({ s: ((i + 0.4) / 3) * L, c: 0.02 }));
  }
  const zones = chosen.map((p) => {
    // Zone width: where curvature stays above ~40% of the peak.
    let half = 10;
    const limit = Math.min(46, L * 0.075);
    while (half < limit) {
      const c = Math.abs(relCurv[idxAt(p.s + half + 3)]);
      if (c < p.c * 0.4) break;
      half += 3;
    }
    while (half < limit) {
      const c = Math.abs(relCurv[idxAt(p.s - half - 3)]);
      if (c < p.c * 0.4) break;
      half += 3;
    }
    half = clamp(Math.round(half + 8), 23, 44);
    let s0 = p.s - half;
    let s1 = p.s + half;
    // Keep zones away from the start line.
    const shift = s1 > L - 8 ? L - 8 - s1 : s0 < 8 ? 8 - s0 : 0;
    s0 = Math.round(s0 + shift);
    s1 = Math.round(s1 + shift);
    const len = s1 - s0;
    return { s0, s1, len, s: p.s, target: Math.max(90, Math.round((len * 2.4) / 10) * 10) };
  });
  zones.sort((a, b) => a.s0 - b.s0);
  // Keep zones inside the lap and never overlapping each other.
  for (const z of zones) {
    if (z.s0 < 10) {
      const shift = 10 - z.s0;
      z.s0 += shift;
      z.s1 = Math.min(L - 10, z.s1 + shift);
    }
    if (z.s1 > L - 10) {
      const shift = z.s1 - (L - 10);
      z.s1 -= shift;
      z.s0 = Math.max(10, z.s0 - shift);
    }
    z.target = Math.max(90, Math.round(((z.s1 - z.s0) * 2.4) / 10) * 10);
  }
  for (let i = 0; i < zones.length - 1; i++) {
    const a = zones[i];
    const b = zones[i + 1];
    if (a.s1 > b.s0 - 8) {
      const mid = Math.round((a.s1 + b.s0) / 2 - 4);
      a.s1 = mid;
      b.s0 = mid + 8;
      a.target = Math.max(90, Math.round(((a.s1 - a.s0) * 2.4) / 10) * 10);
      b.target = Math.max(90, Math.round(((b.s1 - b.s0) * 2.4) / 10) * 10);
    }
  }

  // --- Speed traps: the three longest straights ---------------------------
  const R = Math.max(2, Math.round(11 / sp));
  const smooth = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let sum = 0;
    for (let k = -R; k <= R; k++) sum += Math.abs(relCurv[wrapIndex(i + k, n)]);
    smooth[i] = sum / (2 * R + 1);
  }
  const runs = [];
  let runStart = -1;
  for (let i = 0; i <= n; i++) {
    const iw = i % n;
    const straight = i < n && smooth[iw] < 0.0068;
    if (straight && runStart < 0) runStart = i;
    if (!straight && runStart >= 0) {
      const s0 = (runStart / n) * L;
      const s1 = (i / n) * L;
      let a = s0 + Math.max(3, (s1 - s0) * 0.1);
      let b = s1 - Math.max(3, (s1 - s0) * 0.1);
      if (b - a > 100) {
        const mid = (a + b) / 2;
        a = mid - 50;
        b = mid + 50;
      }
      if (b - a >= 22 && s0 > 4 && s1 < L - 4) runs.push({ a, b, len: b - a });
      runStart = -1;
    }
  }
  runs.sort((x, y) => y.len - x.len);
  const picked = [];
  const clearOfZones = (a, b) => zones.every((z) => b < z.s0 - 8 || a > z.s1 + 8);
  const separated = (a, b) => picked.every((p) => b + 8 <= p.a || a >= p.b + 8);
  for (const r of runs) {
    if (!clearOfZones(r.a, r.b)) continue;
    if (!separated(r.a, r.b)) continue;
    picked.push(r);
    if (picked.length === 3) break;
  }
  // Fallback: add traps on the calmest remaining stretches.
  if (picked.length < 3) {
    const order = [...Array(n).keys()].sort((x, y) => smooth[x] - smooth[y]);
    for (const i of order) {
      if (picked.length >= 3) break;
      const sc = (i / n) * L;
      for (const len of [44, 36, 28]) {
        const a = clamp(sc - len / 2, 6, L - 6 - len);
        const b = a + len;
        if (!clearOfZones(a, b)) continue;
        if (!separated(a, b)) continue;
        picked.push({ a, b, len });
        break;
      }
    }
  }
  picked.sort((x, y) => x.a - y.a);
  const refLap = simulateLap(relCurv, { ...REF_DRIVER, length: L, spacing: sp }, picked.map((p) => [p.a, p.b]));
  const traps = picked.map((p, i) => {
    const vmax = refLap.vmaxKmh[i] || 90;
    const round2 = (v) => Math.round(v / 2) * 2;
    const gold = Math.max(84, round2(vmax * 1.1));
    return {
      s0: Math.round(p.a),
      s1: Math.round(p.b),
      thresholds: { gold, silver: round2(gold * 0.9), bronze: round2(gold * 0.8) },
    };
  });

  // --- Sun Coins: 12 spots along the lap ----------------------------------
  const coinLats = [-8.2, 8.3, -8.3, 8.3, 14.5, -8.3, -8.3, -15.0, 8.3, -8.4, -15.0, 8.3];
  const coins = [];
  for (let i = 0; i < 12; i++) {
    const offset = Math.round(((i + 0.5) / 12) * L);
    let lateral = coinLats[i];
    if (Math.abs(lateral) > 10) {
      const p = atRel(offset, lateral);
      const r = Math.hypot(p.x - ISLAND_CENTER.x, p.z - ISLAND_CENTER.z);
      const nearHouse = HOUSES.some(([hx, hz]) => Math.hypot(p.x - hx, p.z - hz) < 14);
      const nearLight = Math.hypot(p.x - LIGHTHOUSE.x, p.z - LIGHTHOUSE.z) < 14;
      // Explorer coins only go on open grass. Otherwise use the safe shoulder.
      if (r > 188 || nearHouse || nearLight) lateral = Math.sign(lateral) * 8.3;
    }
    coins.push({ offset, lateral });
  }

  return {
    zones: zones.map((z, i) => ({
      id: `${circuit.id}-z${i + 1}`,
      name: ZONE_NAMES[zoneStartIdx + i] || `DRIFT ZONE ${i + 1}`,
      s0: z.s0,
      s1: z.s1,
      target: z.target,
    })),
    traps: traps.map((t, i) => ({
      id: `${circuit.id}-t${i + 1}`,
      name: TRAP_NAMES[trapStartIdx + i] || `SPEED TRAP ${i + 1}`,
      s0: t.s0,
      s1: t.s1,
      thresholds: t.thresholds,
    })),
    coins,
  };
}

/* --------------------------------------------------------------------------
   Runtime (lazily built once per circuit)
   -------------------------------------------------------------------------- */

const runtimeCache = new Map();

export function getCircuitRuntime(circuitOrId) {
  const circuit = typeof circuitOrId === 'string' ? getCircuit(circuitOrId) : circuitOrId || CIRCUITS[0];
  if (runtimeCache.has(circuit.id)) return runtimeCache.get(circuit.id);
  const shape = getCircuitShape(circuit);
  const { length, spacing, sampleCount: n, points, tangents, headings, lefts, curvatures } = shape;

  // Start line: sample nearest to circuit.start.
  let startIndex = 0;
  let best = Infinity;
  for (let i = 0; i < n; i++) {
    const d = (points[i].x - circuit.start[0]) ** 2 + (points[i].z - circuit.start[1]) ** 2;
    if (d < best) {
      best = d;
      startIndex = i;
    }
  }
  const relCurv = new Float32Array(n);
  for (let i = 0; i < n; i++) relCurv[i] = curvatures[(startIndex + i) % n];

  // Sample at a lap offset (metres from the start line) + lateral offset.
  const sampleAtRelative = (offsetMeters, lateral = 0) => {
    const iExact = startIndex + offsetMeters / spacing;
    const i0 = Math.floor(iExact);
    const frac = iExact - i0;
    const a = wrapIndex(i0, n);
    const b = (a + 1) % n;
    const pa = points[a];
    const pb = points[b];
    const la = lefts[a];
    const lb = lefts[b];
    return {
      x: pa.x + (pb.x - pa.x) * frac + (la.x + (lb.x - la.x) * frac) * lateral,
      z: pa.z + (pb.z - pa.z) * frac + (la.z + (lb.z - la.z) * frac) * lateral,
    };
  };

  const refLap = simulateLap(relCurv, { ...REF_DRIVER, length, spacing }).time;
  const runtime = {
    id: circuit.id,
    circuit,
    shape,
    length,
    spacing,
    sampleCount: n,
    startIndex,
    startMeters: (startIndex / n) * length,
    relCurv,
    sampleAtRelative,
    startPoint: points[startIndex],
    startYaw: headings[startIndex],
  };
  runtimeCache.set(circuit.id, runtime);
  // Reference lap of the original Sunset Circuit (~43 s) is the 1.0 scale.
  const SUNSET_REF_LAP = getSunsetRefLap();
  runtime.refLap = refLap;
  runtime.scale = refLap / SUNSET_REF_LAP;
  if (GOAL_OVERRIDES[circuit.id]) {
    const override = GOAL_OVERRIDES[circuit.id];
    if (override.coins) {
      runtime.goalLayout = override;
    } else {
      const generated = buildGoalLayout(runtime, circuit);
      runtime.goalLayout = { zones: override.zones, traps: override.traps, coins: generated.coins };
    }
  } else {
    runtime.goalLayout = buildGoalLayout(runtime, circuit);
  }
  runtime.rival = solveRivalPace(runtime, runtime.scale);
  return runtime;
}

let sunsetRefLap = 0;
function getSunsetRefLap() {
  if (!sunsetRefLap) {
    const shape = getCircuitShape('sunset');
    const c = getCircuit('sunset');
    const shape2 = shape;
    let si = 0;
    let best = Infinity;
    for (let i = 0; i < shape2.sampleCount; i++) {
      const d = (shape2.points[i].x - c.start[0]) ** 2 + (shape2.points[i].z - c.start[1]) ** 2;
      if (d < best) {
        best = d;
        si = i;
      }
    }
    const rel = new Float32Array(shape2.sampleCount);
    for (let i = 0; i < shape2.sampleCount; i++) rel[i] = shape2.curvatures[(si + i) % shape2.sampleCount];
    sunsetRefLap = simulateLap(rel, { ...REF_DRIVER, length: shape2.length, spacing: shape2.spacing }).time;
  }
  return sunsetRefLap;
}

// Find the rival cruise speed that makes the rival lap about 4% slower than
// the reference lap (same margin as the original Sunset tuning: 44.8 s vs 43 s).
function solveRivalPace(runtime, scale) {
  const targetLap = 44.75 * scale;
  const base = { ...RIVAL_PACE, length: runtime.length, spacing: runtime.spacing };
  let lo = 82;
  let hi = 185;
  for (let i = 0; i < 14; i++) {
    const mid = (lo + hi) / 2;
    const lap = simulateLap(runtime.relCurv, { ...base, cruiseKmh: mid }).time;
    if (lap > targetLap) lo = mid;
    else hi = mid;
  }
  const cruiseKmh = Math.round(((lo + hi) / 2) * 10) / 10;
  const lap = simulateLap(runtime.relCurv, { ...base, cruiseKmh }).time;
  return { cruiseKmh, lap, targetLap };
}

/** Medal targets for a car on a circuit, scaled to the lap length and layout. */
export function targetsFor(spec, circuitId) {
  const runtime = getCircuitRuntime(circuitId);
  const t = spec.targets;
  const round2 = (v) => Math.round(v * 10) / 10;
  return {
    gold: round2(t.gold * runtime.scale),
    silver: round2(t.silver * runtime.scale),
    bronze: round2(t.bronze * runtime.scale),
  };
}

/** Free Roam goal layout (drift zones, speed traps, coins) for a circuit. */
export function goalLayoutFor(circuitId) {
  return getCircuitRuntime(circuitId).goalLayout;
}
