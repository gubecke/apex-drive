import * as THREE from 'three';
import { clamp, lerp, mulberry32, makeCanvas } from './utils.js';
import { createAsphaltNormalMap, createAsphaltRoughnessMap, createAsphaltAOMap } from './normalMaps.js';
import { getCircuit, DEFAULT_CIRCUIT_ID } from './circuits.js';

export const ROAD_HALF = 6.6;
export const ROAD_WIDTH = ROAD_HALF * 2;
export const KERB_WIDTH = 0.64;
export const TRACK_LENGTH_EST = 995;

// Control points of the original Sunset Circuit (x, z), in metres. Kept as an
// export for reference; the active circuit comes from src/circuits.js.
export const TRACK_POINTS = [
  [-92, 150],
  [-30, 150],
  [40, 150],
  [98, 144],
  [148, 112],
  [172, 62],
  [168, 5],
  [150, -42],
  [105, -68],
  [52, -62],
  [10, -38],
  [-35, -48],
  [-82, -76],
  [-136, -68],
  [-174, -25],
  [-178, 30],
  [-154, 84],
  [-124, 124],
];

export const GATE_COUNT = 10; // gate 0 is the start / finish line, gates 1..9 are checkpoints

const GATE_COLORS = {
  idle: new THREE.Color(0x8bb9ff),
  next: new THREE.Color(0xffb347),
  passed: new THREE.Color(0x6dffb0),
  free: new THREE.Color(0x9bb9e6),
};

const GATE_OPACITY = {
  idle: 0.34,
  next: 1.0,
  passed: 0.72,
  free: 0.22,
};

function createGlowTexture(size = 128) {
  const c = makeCanvas(size, size);
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.22, 'rgba(255,255,255,0.85)');
  g.addColorStop(0.55, 'rgba(255,255,255,0.22)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createAsphaltTexture(anisotropy = 4) {
  const size = 512;
  const c = makeCanvas(size, size);
  const ctx = c.getContext('2d');
  const rand = mulberry32(99173);

  ctx.fillStyle = '#34363e';
  ctx.fillRect(0, 0, size, size);

  // Large soft tonal patches
  for (let i = 0; i < 26; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const r = 50 + rand() * 130;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    const light = rand() > 0.5;
    g.addColorStop(0, light ? 'rgba(255,255,255,0.035)' : 'rgba(0,0,0,0.07)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }

  // Fine aggregate speckles
  const img = ctx.getImageData(0, 0, size, size);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const n = (rand() - 0.5) * 28;
    d[i] = clamp(d[i] + n, 0, 255);
    d[i + 1] = clamp(d[i + 1] + n, 0, 255);
    d[i + 2] = clamp(d[i + 2] + n * 1.06, 0, 255);
  }
  ctx.putImageData(img, 0, 0);

  // Subtle longitudinal wear streaks (texture V maps to track length)
  for (let i = 0; i < 46; i++) {
    const x = rand() * size;
    const w = 2 + rand() * 14;
    ctx.fillStyle = rand() > 0.5 ? `rgba(255,255,255,${0.015 + rand() * 0.025})` : `rgba(0,0,0,${0.03 + rand() * 0.04})`;
    ctx.fillRect(x, 0, w, size);
  }

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = anisotropy;
  return tex;
}

function drawNumberSign(number, circuitName = 'SUNSET CIRCUIT') {
  const c = makeCanvas(384, 168);
  const ctx = c.getContext('2d');
  const rr = (x, y, w, h, r) => {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  };

  rr(8, 8, 368, 152, 30);
  ctx.fillStyle = 'rgba(9,12,21,0.86)';
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = 'rgba(255,255,255,0.42)';
  ctx.stroke();

  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillStyle = 'rgba(255,255,255,0.56)';
  ctx.font = '800 22px "Manrope Variable", Manrope, system-ui, sans-serif';
  ctx.fillText('CHECKPOINT', 40, 64);

  ctx.fillStyle = '#ffb65e';
  ctx.font = '700 18px "Manrope Variable", Manrope, system-ui, sans-serif';
  ctx.fillText(circuitName, 40, 98, 290);

  ctx.textAlign = 'right';
  ctx.fillStyle = '#fff8ef';
  ctx.font = 'italic 900 118px "Barlow Condensed", "Arial Narrow", Impact, sans-serif';
  ctx.fillText(String(number).padStart(2, '0'), 348, 88);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function createCurtainTexture() {
  const w = 64;
  const h = 128;
  const c = makeCanvas(w, h);
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(w, h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const nx = (x / (w - 1)) * 2 - 1;
      const ny = y / (h - 1); // 0 top, 1 bottom
      const edge = Math.pow(Math.abs(nx), 3.2);
      const vertical = Math.pow(ny, 1.35);
      const a = edge * vertical * 255;
      const i = (y * w + x) * 4;
      img.data[i] = 255;
      img.data[i + 1] = 255;
      img.data[i + 2] = 255;
      img.data[i + 3] = clamp(a, 0, 255);
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function drawBannerTexture(circuitName = 'SUNSET CIRCUIT', region = 'COSTA SERA') {
  const w = 1400;
  const h = 160;
  const c = makeCanvas(w, h);
  const ctx = c.getContext('2d');

  const bg = ctx.createLinearGradient(0, 0, 0, h);
  bg.addColorStop(0, '#141a29');
  bg.addColorStop(1, '#0a0d16');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  // Checkered end blocks
  const sq = 20;
  for (let bx = 0; bx < 2; bx++) {
    const startX = bx === 0 ? 0 : w - sq * 6;
    for (let cx = 0; cx < 6; cx++) {
      for (let cy = 0; cy < h / sq; cy++) {
        ctx.fillStyle = (cx + cy) % 2 === 0 ? '#f6efe2' : '#12141c';
        ctx.fillRect(startX + cx * sq, cy * sq, sq, sq);
      }
    }
  }

  // Orange accent rails
  ctx.fillStyle = '#ff8a3d';
  ctx.fillRect(132, 15, 10, h - 30);
  ctx.fillRect(w - 142, 15, 10, h - 30);

  // Sun stripes
  ctx.globalAlpha = 0.22;
  for (let i = 0; i < 4; i++) {
    ctx.fillStyle = i % 2 ? '#ffb347' : '#ff7a3d';
    ctx.beginPath();
    ctx.moveTo(170 + i * 22, h);
    ctx.lineTo(196 + i * 22, h);
    ctx.lineTo(232 + i * 22, 0);
    ctx.lineTo(206 + i * 22, 0);
    ctx.closePath();
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  const font = 'italic 900 104px "Barlow Condensed", "Arial Narrow", Impact, sans-serif';
  ctx.font = font;
  const apex = 'APEX ';
  const drive = 'DRIVE';
  const wApex = ctx.measureText(apex).width;
  const wDrive = ctx.measureText(drive).width;
  const total = wApex + wDrive + 118;
  const x0 = 700 - total / 2 + 30;
  ctx.fillStyle = '#fff8ef';
  ctx.fillText(apex, x0, 78);
  const grad = ctx.createLinearGradient(x0 + wApex, 0, x0 + wApex + wDrive, 0);
  grad.addColorStop(0, '#ffe19a');
  grad.addColorStop(0.5, '#ff9a49');
  grad.addColorStop(1, '#ff5b3b');
  ctx.fillStyle = grad;
  ctx.fillText(drive, x0 + wApex, 78);

  const spaced = (t) => t.toUpperCase().split('').join(' ');
  const label = `${spaced(circuitName)}   ·   ${spaced(region)}`;
  ctx.font = `800 ${label.length > 58 ? 14 : label.length > 46 ? 16 : 19}px "Manrope Variable", Manrope, system-ui, sans-serif`;
  ctx.fillStyle = 'rgba(255,244,232,0.62)';
  ctx.textAlign = 'center';
  ctx.fillText(label, 700, 138, 1000);
  ctx.fillStyle = '#ffb266';
  ctx.fillRect(700 - 240, 120, 70, 2);
  ctx.fillRect(700 + 170, 120, 70, 2);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

function createGridDecalTexture() {
  const w = 512;
  const h = 1024;
  const c = makeCanvas(w, h);
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, w, h);

  // The plane is 12 m long: canvas top = rear end, bottom = start line.
  // Two grid slots, with the player's slot on the left-hand column (u = 0.672).
  const drawSlot = (centerU, topY, bottomY, alpha) => {
    const cx = centerU * w;
    const half = 46;
    ctx.strokeStyle = `rgba(255,248,238,${alpha})`;
    ctx.lineWidth = 7;
    ctx.lineCap = 'square';
    ctx.beginPath();
    ctx.moveTo(cx - half, topY);
    ctx.lineTo(cx - half, bottomY);
    ctx.lineTo(cx + half, bottomY);
    ctx.lineTo(cx + half, topY);
    ctx.stroke();
  };
  drawSlot(0.672, 70, 436, 0.78);
  drawSlot(0.328, 70, 436, 0.34);
  drawSlot(0.672, 560, 700, 0.36);
  drawSlot(0.328, 560, 700, 0.22);

  // Checkered start line at the bottom edge of the plane.
  const cols = 20;
  const rows = 3;
  const margin = 16;
  const stripH = 150;
  const stripY = h - stripH - 6;
  const cellW = (w - margin * 2) / cols;
  const cellH = stripH / rows;
  for (let r = 0; r < rows; r++) {
    for (let col = 0; col < cols; col++) {
      ctx.fillStyle = (r + col) % 2 === 0 ? 'rgba(247,243,234,0.96)' : 'rgba(14,15,20,0.96)';
      ctx.fillRect(margin + col * cellW, stripY + r * cellH, cellW + 0.5, cellH + 0.5);
    }
  }
  ctx.strokeStyle = 'rgba(255,255,255,0.45)';
  ctx.lineWidth = 3;
  ctx.strokeRect(margin, stripY, w - margin * 2, stripH);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

export class Track {
  constructor(scene, renderer, circuit = null) {
    this.scene = scene;
    this.renderer = renderer;
    this.circuit = circuit || getCircuit(DEFAULT_CIRCUIT_ID);
    this.circuitName = this.circuit.name;
    this.circuitRegion = this.circuit.region;
    this.group = new THREE.Group();
    this.group.name = 'track';
    scene.add(this.group);

    this.sampleCount = 720;
    this.curve = new THREE.CatmullRomCurve3(
      this.circuit.points.map(([x, z]) => new THREE.Vector3(x, 0, z)),
      true,
      'centripetal'
    );
    this.length = this.curve.getLength();
    this._sample();
    this._findStart();
    this._buildRoad();
    this._buildDecals();
    this._buildGantry();
    this._buildGates();

    this.tempColor = new THREE.Color();
    this.flashIndex = -1;
    this.flashAmount = 0;
    this.gantryPulse = 0;
  }

  _sample() {
    const n = this.sampleCount;
    const pts = [];
    for (let i = 0; i < n; i++) {
      pts.push(this.curve.getPointAt(i / n));
    }
    this.points = pts;
    this.spacing = this.length / n;

    const tangents = [];
    const headings = [];
    for (let i = 0; i < n; i++) {
      const a = pts[(i - 1 + n) % n];
      const b = pts[(i + 1) % n];
      const tx = b.x - a.x;
      const tz = b.z - a.z;
      const len = Math.hypot(tx, tz) || 1;
      tangents.push(new THREE.Vector3(tx / len, 0, tz / len));
      headings.push(Math.atan2(tx, tz));
    }
    this.tangents = tangents;
    this.headings = headings;

    // Left vector when looking along the tangent (in world space with +Y up).
    this.lefts = tangents.map((t) => new THREE.Vector3(t.z, 0, -t.x));

    // Signed curvature, averaged over a small window to keep kerb placement tidy.
    const curv = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const i0 = (i - 3 + n) % n;
      const i1 = (i + 3) % n;
      let d = headings[i1] - headings[i0];
      while (d > Math.PI) d -= Math.PI * 2;
      while (d < -Math.PI) d += Math.PI * 2;
      const dist = this.spacing * 6;
      curv[i] = d / dist;
    }
    this.curvatures = curv;
  }

  _findStart() {
    const sx = this.circuit.start ? this.circuit.start[0] : 2;
    const sz = this.circuit.start ? this.circuit.start[1] : 150.2;
    let best = 0;
    let bestD = Infinity;
    for (let i = 0; i < this.sampleCount; i++) {
      const p = this.points[i];
      const d = (p.x - sx) ** 2 + (p.z - sz) ** 2;
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    this.startIndex = best;
    this.startMeters = (best / this.sampleCount) * this.length;
  }

  // Position, heading and lateral offset (positive = left of the track) at a
  // distance along the lap relative to the start line.
  poseFromStart(offsetMeters, lateral = 0) {
    const n = this.sampleCount;
    const iExact = this.startIndex + offsetMeters / this.spacing;
    const i0 = Math.floor(iExact);
    const frac = iExact - i0;
    const a = ((i0 % n) + n) % n;
    const b = (a + 1) % n;
    const pa = this.points[a];
    const pb = this.points[b];
    const ta = this.tangents[a];
    const tb = this.tangents[b];
    const la = this.lefts[a];
    const lb = this.lefts[b];
    const x = lerp(pa.x, pb.x, frac) + lerp(la.x, lb.x, frac) * lateral;
    const z = lerp(pa.z, pb.z, frac) + lerp(la.z, lb.z, frac) * lateral;
    const tx = lerp(ta.x, tb.x, frac);
    const tz = lerp(ta.z, tb.z, frac);
    const h = Math.hypot(tx, tz) || 1;
    return { x, z, yaw: Math.atan2(tx / h, tz / h) };
  }

  getStartPose() {
    // Front-left grid slot, just behind the start line.
    const pose = this.poseFromStart(-9.0, 2.2);
    return { x: pose.x, z: pose.z, yaw: pose.yaw };
  }

  getGate(index) {
    const clamped = ((index % GATE_COUNT) + GATE_COUNT) % GATE_COUNT;
    const pose = this.poseFromStart((clamped / GATE_COUNT) * this.length, 0);
    return { index: clamped, ...pose };
  }

  nearest(x, z) {
    const pts = this.points;
    const n = this.sampleCount;
    let best = 0;
    let bestD = Infinity;
    for (let i = 0; i < n; i++) {
      const p = pts[i];
      const dx = x - p.x;
      const dz = z - p.z;
      const d = dx * dx + dz * dz;
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    // Refine with a projection onto the two neighbouring segments.
    const candidates = [((best - 1) % n + n) % n, best];
    let proj = { index: best, t: 0, d2: bestD, x: pts[best].x, z: pts[best].z };
    for (const i of candidates) {
      const a = pts[i];
      const b = pts[(i + 1) % n];
      const abx = b.x - a.x;
      const abz = b.z - a.z;
      const len2 = abx * abx + abz * abz || 1;
      const t = clamp(((x - a.x) * abx + (z - a.z) * abz) / len2, 0, 1);
      const px = a.x + abx * t;
      const pz = a.z + abz * t;
      const d2 = (x - px) ** 2 + (z - pz) ** 2;
      if (d2 < proj.d2) proj = { index: i, t, d2, x: px, z: pz };
    }
    const a = pts[proj.index];
    const b = pts[(proj.index + 1) % n];
    const ta = this.tangents[proj.index];
    const tb = this.tangents[(proj.index + 1) % n];
    const la = this.lefts[proj.index];
    const lb = this.lefts[(proj.index + 1) % n];
    const tx = lerp(ta.x, tb.x, proj.t);
    const tz = lerp(ta.z, tb.z, proj.t);
    const tl = Math.hypot(tx, tz) || 1;
    const lx = lerp(la.x, lb.x, proj.t);
    const lz = lerp(la.z, lb.z, proj.t);
    const dx = x - proj.x;
    const dz = z - proj.z;
    const lateral = dx * lx + dz * lz;
    const dist = Math.sqrt(proj.d2);
    return {
      index: proj.t < 0.5 ? proj.index : (proj.index + 1) % n,
      dist,
      lateral,
      x: proj.x,
      z: proj.z,
      tx: tx / tl,
      tz: tz / tl,
      yaw: Math.atan2(tx / tl, tz / tl),
      meters: ((proj.index + proj.t) / n) * this.length,
    };
  }

  isOnRoad(x, z) {
    const near = this.nearest(x, z);
    return near.dist < ROAD_HALF + 0.35;
  }

  _ribbon(offset, width, y, material) {
    const n = this.sampleCount;
    const positions = [];
    const uvs = [];
    const indices = [];
    for (let i = 0; i <= n; i++) {
      const idx = i % n;
      const p = this.points[idx];
      const l = this.lefts[idx];
      const v = (i / n) * (this.length / 8);
      positions.push(p.x + l.x * (offset + width / 2), y, p.z + l.z * (offset + width / 2));
      positions.push(p.x + l.x * (offset - width / 2), y, p.z + l.z * (offset - width / 2));
      uvs.push(0, v, 1, v);
      if (i < n) {
        const k = i * 2;
        indices.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, material);
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    return mesh;
  }

  _buildRoad() {
    const maxAniso = Math.min(8, this.renderer?.capabilities?.getMaxAnisotropy?.() || 4);
    const asphaltTex = createAsphaltTexture(maxAniso);
    const asphaltNormal = createAsphaltNormalMap(maxAniso);
    const asphaltRoughness = createAsphaltRoughnessMap(maxAniso);
    const asphaltAO = createAsphaltAOMap(maxAniso);
    const asphaltMat = new THREE.MeshStandardMaterial({
      map: asphaltTex,
      normalMap: asphaltNormal,
      normalScale: new THREE.Vector2(0.38, 0.38),
      roughnessMap: asphaltRoughness,
      aoMap: asphaltAO,
      aoMapIntensity: 0.5,
      color: 0xffffff,
      roughness: 1.0,
      metalness: 0.04,
      envMapIntensity: 0.25,
    });

    const road = this._ribbon(0, ROAD_WIDTH, 0.02, asphaltMat);
    road.name = 'road';
    this.group.add(road);
    this.roadMesh = road;

    const lineMat = new THREE.MeshStandardMaterial({
      color: 0xf2eee6,
      roughness: 0.72,
      metalness: 0.02,
      envMapIntensity: 0.3,
    });
    const edgeLeft = this._ribbon(ROAD_HALF - 0.34, 0.17, 0.032, lineMat);
    const edgeRight = this._ribbon(-(ROAD_HALF - 0.34), 0.17, 0.032, lineMat);
    this.group.add(edgeLeft, edgeRight);

    // Kerbs appear through corners only, in classic red / cream blocks.
    const n = this.sampleCount;
    const positions = [];
    const colors = [];
    const indices = [];
    const red = new THREE.Color(0xe0442f);
    const cream = new THREE.Color(0xf3ead9);
    let vertexCount = 0;
    const kerbThreshold = 0.0046;
    const step = 2; // colour block length in samples
    for (let i = 0; i < n; i += 1) {
      const iNext = (i + 1) % n;
      const curve = Math.max(Math.abs(this.curvatures[i]), Math.abs(this.curvatures[iNext]));
      if (curve < kerbThreshold) continue;
      const s = i * this.spacing;
      const col = Math.floor(s / 3.1) % 2 === 0 ? red : cream;
      for (const side of [1, -1]) {
        const pA = this.points[i];
        const pB = this.points[iNext];
        const lA = this.lefts[i];
        const lB = this.lefts[iNext];
        const off = side * (ROAD_HALF + KERB_WIDTH / 2);
        const w = KERB_WIDTH / 2;
        const y = 0.036;
        positions.push(
          pA.x + lA.x * (off + w), y, pA.z + lA.z * (off + w),
          pA.x + lA.x * (off - w), y, pA.z + lA.z * (off - w),
          pB.x + lB.x * (off + w), y, pB.z + lB.z * (off + w),
          pB.x + lB.x * (off - w), y, pB.z + lB.z * (off - w)
        );
        for (let k = 0; k < 4; k++) colors.push(col.r, col.g, col.b);
        indices.push(vertexCount, vertexCount + 1, vertexCount + 2, vertexCount + 1, vertexCount + 3, vertexCount + 2);
        vertexCount += 4;
      }
    }
    const kerbGeo = new THREE.BufferGeometry();
    kerbGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    kerbGeo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    kerbGeo.setIndex(indices);
    kerbGeo.computeVertexNormals();
    const kerbMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.74,
      metalness: 0.02,
      envMapIntensity: 0.35,
    });
    const kerbs = new THREE.Mesh(kerbGeo, kerbMat);
    kerbs.receiveShadow = true;
    kerbs.matrixAutoUpdate = false;
    this.group.add(kerbs);
    this.kerbMesh = kerbs;
  }

  _buildDecals() {
    // Start grid + checkered line, 12 m long, ending exactly at the start line.
    const pose = this.poseFromStart(-6.0, 0);
    const tex = createGridDecalTexture();
    const geo = new THREE.PlaneGeometry(ROAD_WIDTH - 0.36, 12);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshStandardMaterial({
      map: tex,
      transparent: true,
      roughness: 0.8,
      metalness: 0.02,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      depthWrite: false,
      envMapIntensity: 0.25,
    });
    const grid = new THREE.Mesh(geo, mat);
    grid.position.set(pose.x, 0.043, pose.z);
    grid.rotation.y = pose.yaw;
    grid.receiveShadow = true;
    grid.renderOrder = 2;
    this.group.add(grid);
  }

  _buildGantry() {
    const gate = this.getGate(0);
    const g = new THREE.Group();
    g.name = 'start-gantry';
    g.position.set(gate.x, 0, gate.z);
    g.rotation.y = gate.yaw;

    const metal = new THREE.MeshStandardMaterial({
      color: 0x1d2330,
      roughness: 0.42,
      metalness: 0.72,
      envMapIntensity: 0.9,
    });
    const orange = new THREE.MeshStandardMaterial({
      color: 0xff8a3d,
      roughness: 0.45,
      metalness: 0.25,
      emissive: 0xff6a2a,
      emissiveIntensity: 0.22,
    });
    const checkerDark = new THREE.MeshStandardMaterial({ color: 0x11141c, roughness: 0.6, metalness: 0.2 });
    const px = ROAD_HALF + 1.85;
    const colW = 0.58;
    const height = 8.35;

    // Pillars
    for (const side of [-1, 1]) {
      const pillar = new THREE.Mesh(new THREE.BoxGeometry(colW, height, colW), metal);
      pillar.position.set(side * px, height / 2, 0);
      pillar.castShadow = true;
      pillar.receiveShadow = true;
      g.add(pillar);

      const foot = new THREE.Mesh(new THREE.BoxGeometry(colW + 0.28, 0.75, colW + 0.28), orange);
      foot.position.set(side * px, 0.38, 0);
      foot.castShadow = true;
      g.add(foot);

      const cap = new THREE.Mesh(new THREE.BoxGeometry(colW + 0.16, 0.32, colW + 0.16), orange);
      cap.position.set(side * px, height + 0.1, 0);
      g.add(cap);

      // Inner LED strip facing the track.
      const stripMat = new THREE.MeshBasicMaterial({ color: 0xffb668, toneMapped: false });
      const strip = new THREE.Mesh(new THREE.BoxGeometry(0.055, 5.6, 0.14), stripMat);
      strip.position.set(side * (px - colW / 2 - 0.005), 4.1, 0.26);
      g.add(strip);
      const stripB = strip.clone();
      stripB.position.z = -0.26;
      g.add(stripB);
      if (!this.gantryStrips) this.gantryStrips = [];
      this.gantryStrips.push(stripMat);
    }

    // Main beam
    const beam = new THREE.Mesh(new THREE.BoxGeometry(px * 2 + colW, 0.62, 0.82), metal);
    beam.position.set(0, 8.05, 0);
    beam.castShadow = true;
    g.add(beam);

    const topRail = new THREE.Mesh(new THREE.BoxGeometry(px * 2 - 0.6, 0.12, 0.22), orange);
    topRail.position.set(0, 8.46, 0);
    g.add(topRail);

    // Truss details
    for (let i = -5; i <= 5; i++) {
      const strut = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.55, 0.68), checkerDark);
      strut.position.set(i * 1.55, 8.05, 0);
      g.add(strut);
    }

    // Banner on both sides
    const bannerTex = drawBannerTexture(this.circuitName, this.circuitRegion);
    const bannerGeo = new THREE.PlaneGeometry(px * 2 - 1.0, 1.55);
    const bannerMat = new THREE.MeshBasicMaterial({ map: bannerTex, toneMapped: false });
    const bannerBack = new THREE.Mesh(bannerGeo, bannerMat);
    bannerBack.position.set(0, 6.98, -0.43);
    bannerBack.rotation.y = Math.PI;
    g.add(bannerBack);
    const bannerFront = new THREE.Mesh(bannerGeo, bannerMat);
    bannerFront.position.set(0, 6.98, 0.43);
    g.add(bannerFront);

    const frameMat = new THREE.MeshStandardMaterial({ color: 0x0e1119, roughness: 0.6, metalness: 0.3 });
    const frame = new THREE.Mesh(new THREE.BoxGeometry(px * 2 - 0.72, 1.9, 0.68), frameMat);
    frame.position.set(0, 6.98, 0);
    g.add(frame);

    // Start lights, visible to drivers approaching the line (local -Z side).
    const lightPanel = new THREE.Mesh(new THREE.BoxGeometry(4.7, 0.96, 0.2), frameMat);
    lightPanel.position.set(0, 5.78, -0.38);
    g.add(lightPanel);
    const halo = new THREE.Mesh(new THREE.BoxGeometry(4.86, 1.12, 0.1), orange);
    halo.position.set(0, 5.78, -0.34);
    g.add(halo);
    lightPanel.position.z = -0.43;
    lightPanel.renderOrder = 1;

    const glowTex = createGlowTexture();
    this.startLights = [];
    const podGeo = new THREE.CircleGeometry(0.27, 24);
    for (let i = 0; i < 5; i++) {
      const mat = new THREE.MeshBasicMaterial({ color: 0x3a1111, toneMapped: false });
      const pod = new THREE.Mesh(podGeo, mat);
      pod.position.set((i - 2) * 0.82, 5.78, -0.545);
      pod.rotation.y = Math.PI;
      g.add(pod);
      const glowMat = new THREE.SpriteMaterial({
        map: glowTex,
        color: 0xff4a3a,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false,
      });
      const glow = new THREE.Sprite(glowMat);
      glow.position.set((i - 2) * 0.82, 5.78, -0.62);
      glow.scale.set(1.45, 1.45, 1);
      g.add(glow);
      this.startLights.push({ mat, glowMat });
    }

    // Small flags on top corners
    const flagMat = new THREE.MeshBasicMaterial({ color: 0xff8a3d, side: THREE.DoubleSide });
    const flagMat2 = new THREE.MeshBasicMaterial({ color: 0xffe5bd, side: THREE.DoubleSide });
    for (const side of [-1, 1]) {
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 2.1, 6), metal);
      pole.position.set(side * (px - 0.2), height + 1.2, 0);
      g.add(pole);
      const flag = new THREE.Mesh(new THREE.PlaneGeometry(0.95, 0.52, 4, 1), side < 0 ? flagMat : flagMat2);
      flag.position.set(side * (px - 0.2) + side * 0.5, height + 1.85, 0);
      flag.userData.flagSide = side;
      g.add(flag);
      if (!this.flags) this.flags = [];
      this.flags.push(flag);
    }

    this.gantry = g;
    this.gantryGate = gate;
    this.group.add(g);

    // Soft pools of light on the start straight at dusk? Kept cheap: just accents.
    this.setStartLights(0, false);
  }

  setStartLights(count = 0, green = false) {
    if (!this.startLights) return;
    for (let i = 0; i < this.startLights.length; i++) {
      const { mat, glowMat } = this.startLights[i];
      if (green) {
        mat.color.setHex(0x6dffb0);
        glowMat.color.setHex(0x57ff9e);
        glowMat.opacity = 0.95;
      } else if (i < count) {
        mat.color.setHex(0xff4638);
        glowMat.color.setHex(0xff4638);
        glowMat.opacity = 0.9;
      } else {
        mat.color.setHex(0x3a1111);
        glowMat.opacity = 0;
      }
    }
  }

  _buildGates() {
    this.gates = [];
    const curtainTex = createCurtainTexture();
    const postMat = new THREE.MeshStandardMaterial({
      color: 0x1a1f2d,
      roughness: 0.45,
      metalness: 0.65,
      envMapIntensity: 0.8,
    });
    const px = ROAD_HALF + 1.42;
    const halfW = ROAD_HALF + 1.0;
    const stripGeo = new THREE.BoxGeometry(0.11, 3.7, 0.16);
    const beamGeo = new THREE.BoxGeometry(px * 2 - 0.1, 0.14, 0.18);
    const glowGeo = new THREE.BoxGeometry(0.34, 4.0, 0.34);
    const curtainGeo = new THREE.PlaneGeometry(halfW * 2, 5.2);
    const signGeo = new THREE.PlaneGeometry(2.6, 1.14);
    const postGeo = new THREE.CylinderGeometry(0.105, 0.15, 5.35, 10);
    const baseGeo = new THREE.CylinderGeometry(0.42, 0.5, 0.2, 14);

    for (let i = 1; i < GATE_COUNT; i++) {
      const gate = this.getGate(i);
      const g = new THREE.Group();
      g.position.set(gate.x, 0, gate.z);
      g.rotation.y = gate.yaw;

      const stripMat = new THREE.MeshBasicMaterial({
        color: GATE_COLORS.idle,
        transparent: true,
        opacity: GATE_OPACITY.idle,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false,
      });
      const haloMat = new THREE.MeshBasicMaterial({
        color: GATE_COLORS.idle,
        transparent: true,
        opacity: 0.14,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false,
      });
      const curtainMat = new THREE.MeshBasicMaterial({
        map: curtainTex,
        color: GATE_COLORS.idle,
        transparent: true,
        opacity: 0.04,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
        toneMapped: false,
      });
      const signTex = drawNumberSign(i, this.circuitName);
      const signMat = new THREE.MeshBasicMaterial({
        map: signTex,
        transparent: true,
        opacity: 0.6,
        depthWrite: false,
        toneMapped: false,
      });

      for (const side of [-1, 1]) {
        const post = new THREE.Mesh(postGeo, postMat);
        post.position.set(side * px, 2.68, 0);
        post.castShadow = true;
        g.add(post);
        const base = new THREE.Mesh(baseGeo, postMat);
        base.position.set(side * px, 0.1, 0);
        g.add(base);

        const strip = new THREE.Mesh(stripGeo, stripMat);
        strip.position.set(side * (px - 0.22), 2.85, 0);
        g.add(strip);
        const halo = new THREE.Mesh(glowGeo, haloMat);
        halo.position.set(side * (px - 0.22), 2.85, 0);
        g.add(halo);
      }

      const beam = new THREE.Mesh(beamGeo, stripMat);
      beam.position.set(0, 5.22, 0);
      g.add(beam);
      const beamHalo = new THREE.Mesh(new THREE.BoxGeometry(px * 2, 0.44, 0.42), haloMat);
      beamHalo.position.set(0, 5.22, 0);
      g.add(beamHalo);

      const curtain = new THREE.Mesh(curtainGeo, curtainMat);
      curtain.position.set(0, 2.64, 0);
      curtain.renderOrder = 4;
      g.add(curtain);

      const signBack = new THREE.Mesh(signGeo, signMat);
      signBack.position.set(0, 6.05, -0.02);
      signBack.rotation.y = Math.PI;
      g.add(signBack);
      const signFront = new THREE.Mesh(signGeo, signMat);
      signFront.position.set(0, 6.05, 0.02);
      g.add(signFront);

      this.group.add(g);
      this.gates[i] = {
        index: i,
        group: g,
        gate,
        stripMat,
        haloMat,
        curtainMat,
        signMat,
        state: 'idle',
        color: GATE_COLORS.idle.clone(),
        opacity: GATE_OPACITY.idle,
        phase: i * 1.37,
      };
    }
  }

  flashGate(index) {
    this.flashIndex = index;
    this.flashAmount = 1;
  }

  updateGates(dt, time, mode, nextGateIndex) {
    for (let i = 1; i < GATE_COUNT; i++) {
      const gate = this.gates[i];
      if (!gate) continue;
      let state = 'idle';
      if (mode !== 'timeAttack') {
        state = 'free';
      } else {
        const nextMod = nextGateIndex % GATE_COUNT;
        if (nextMod === i) state = 'next';
        else if (this.flashIndex === i && this.flashAmount > 0) state = 'passed';
      }
      const targetColor = GATE_COLORS[state];
      const targetOpacity = GATE_OPACITY[state];
      gate.color.lerp(targetColor, 1 - Math.exp(-6 * dt));
      gate.opacity += (targetOpacity - gate.opacity) * (1 - Math.exp(-7 * dt));
      let pulse = 0;
      if (state === 'next') {
        pulse = 0.5 + 0.5 * Math.sin(time * 4.2 + gate.phase);
      }
      const intensity = gate.opacity * (0.82 + 0.18 * pulse) + (state === 'next' ? pulse * 0.2 : 0);
      gate.stripMat.color.copy(gate.color);
      gate.stripMat.opacity = clamp(intensity, 0, 1);
      gate.haloMat.color.copy(gate.color);
      gate.haloMat.opacity = state === 'next' ? 0.2 + 0.08 * pulse : 0.11 * gate.opacity;
      gate.curtainMat.color.copy(gate.color);
      gate.curtainMat.opacity = state === 'next' ? 0.085 + 0.035 * pulse : (state === 'passed' ? 0.12 * this.flashAmount : 0.022);
      gate.signMat.opacity = state === 'next' ? 1 : (state === 'free' ? 0.35 : 0.62);
      const s = state === 'next' ? 1 + 0.03 * pulse : 1;
      gate.group.scale.set(1, 1, 1);
      gate.group.position.y = (s - 1) * 2.2;
    }

    if (this.flashAmount > 0) {
      this.flashAmount = Math.max(0, this.flashAmount - dt * 2.4);
    }

    // Gantry strip glow tracks how urgent the finish is.
    if (this.gantryStrips) {
      const isFinishNext = mode === 'timeAttack' && nextGateIndex % GATE_COUNT === 0;
      const pulse = 0.5 + 0.5 * Math.sin(time * 4.6);
      const col = isFinishNext ? new THREE.Color(0xffb347).lerp(new THREE.Color(0x6dffb0), 0.35 + 0.35 * pulse) : new THREE.Color(0xffb668);
      for (const mat of this.gantryStrips) mat.color.lerp(col, 1 - Math.exp(-5 * dt));
    }

    // Flag flutter
    if (this.flags) {
      for (const flag of this.flags) {
        flag.rotation.y = Math.sin(time * 2.7 + flag.userData.flagSide) * 0.22;
        flag.position.y = this.gantry.position.y + 8.35 + 1.75 + Math.sin(time * 3.1 + flag.userData.flagSide) * 0.05;
      }
    }
  }

  addColliders(world, RAPIER) {
    const gate = this.gantryGate;
    const fixed = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    const px = ROAD_HALF + 1.85;
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), gate.yaw);
    for (const side of [-1, 1]) {
      const local = new THREE.Vector3(side * px, 3.2, 0).applyQuaternion(q);
      const desc = RAPIER.ColliderDesc.cuboid(0.42, 3.2, 0.42)
        .setTranslation(gate.x + local.x, local.y, gate.z + local.z)
        .setRotation({ x: q.x, y: q.y, z: q.z, w: q.w })
        .setRestitution(0.15);
      world.createCollider(desc, fixed);
    }
  }
}
