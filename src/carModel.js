import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeStatic } from './mergeUtil.js';

/* ==========================================================================
   Geometry helpers
   ========================================================================== */

function extrudeProfile(outline, width, bevel = 0.04, bevelSegments = 3) {
  const shape = new THREE.Shape();
  outline.forEach(([z, y], i) => {
    if (i === 0) shape.moveTo(z, y);
    else shape.lineTo(z, y);
  });
  shape.closePath();
  const depth = Math.max(0.02, width - bevel * 2);
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth,
    steps: 1,
    bevelEnabled: bevel > 0,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments,
    curveSegments: 4,
  });
  geo.translate(0, 0, -depth / 2);
  geo.rotateY(-Math.PI / 2);
  return geo;
}

function makeLowerBody(topOutline, { rearZ, frontZ, wheelZFront, wheelZRear, archR, archY, bottom, width, bevel = 0.04 }) {
  const pts = topOutline.map((p) => [p[0], p[1]]);
  const a0 = Math.asin((bottom - archY) / archR);
  const cosA = Math.cos(a0);
  const arcSteps = 10;
  const addArch = (zc) => {
    pts.push([zc + archR * cosA, bottom]);
    for (let i = 1; i <= arcSteps; i++) {
      const a = a0 + ((Math.PI - 2 * a0) * i) / arcSteps;
      pts.push([zc + archR * Math.cos(a), archY + archR * Math.sin(a)]);
    }
  };
  addArch(wheelZFront);
  pts.push([wheelZRear + archR * cosA, bottom]);
  for (let i = 1; i <= arcSteps; i++) {
    const a = a0 + ((Math.PI - 2 * a0) * i) / arcSteps;
    pts.push([wheelZRear + archR * Math.cos(a), archY + archR * Math.sin(a)]);
  }
  return extrudeProfile(pts, width, bevel);
}

function sideShape(pointsZY, material, x) {
  const shape = new THREE.Shape();
  pointsZY.forEach(([z, y], i) => {
    if (i === 0) shape.moveTo(z, y);
    else shape.lineTo(z, y);
  });
  shape.closePath();
  const geo = new THREE.ShapeGeometry(shape);
  geo.rotateY(-Math.PI / 2);
  const mesh = new THREE.Mesh(geo, material);
  mesh.position.x = x;
  return mesh;
}

function quad(points, material) {
  // points: [bl, br, tr, tl] as [x,y,z]
  const geo = new THREE.BufferGeometry();
  const arr = [];
  for (const p of points) arr.push(p[0], p[1], p[2]);
  geo.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2));
  geo.setIndex([0, 1, 2, 0, 2, 3]);
  geo.computeVertexNormals();
  return new THREE.Mesh(geo, material);
}

function RBox(w, h, d, r = 0.04, mat, x = 0, y = 0, z = 0, seg = 2) {
  const radius = Math.min(r, Math.min(w, h, d) * 0.48);
  const mesh = new THREE.Mesh(new RoundedBoxGeometry(w, h, d, seg, radius), mat);
  mesh.position.set(x, y, z);
  return mesh;
}

function box(w, h, d, mat, x = 0, y = 0, z = 0) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  mesh.position.set(x, y, z);
  return mesh;
}

function cylinderX(rTop, rBot, len, mat, x = 0, y = 0, z = 0, seg = 16) {
  const geo = new THREE.CylinderGeometry(rTop, rBot, len, seg);
  geo.rotateZ(Math.PI / 2);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(x, y, z);
  return mesh;
}

function cylinderZ(rTop, rBot, len, mat, x = 0, y = 0, z = 0, seg = 16) {
  const geo = new THREE.CylinderGeometry(rTop, rBot, len, seg);
  geo.rotateX(Math.PI / 2);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(x, y, z);
  return mesh;
}

/* ==========================================================================
   Textures (decals, badges, plates)
   ========================================================================== */

function decalTexture(spec) {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, 256, 256);
  ctx.beginPath();
  ctx.arc(128, 128, 104, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(9,11,18,0.88)';
  ctx.fill();
  ctx.lineWidth = 9;
  ctx.strokeStyle = 'rgba(255,248,238,0.95)';
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(128, 128, 88, 0, Math.PI * 2);
  ctx.lineWidth = 3;
  ctx.strokeStyle = spec.accentCss || '#ffb347';
  ctx.stroke();

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#fff8ef';
  ctx.font = 'italic 900 126px "Barlow Condensed", "Arial Narrow", Impact, sans-serif';
  ctx.fillText(spec.number, 128, 120);
  ctx.fillStyle = 'rgba(255,205,140,0.95)';
  ctx.font = '800 19px "Manrope Variable", Manrope, system-ui, sans-serif';
  ctx.fillText('APEX DRIVE', 128, 198);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function plateTexture(text) {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 64;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#f1ece2';
  ctx.fillRect(0, 0, 256, 64);
  ctx.strokeStyle = '#1a1c22';
  ctx.lineWidth = 4;
  ctx.strokeRect(4, 4, 248, 56);
  ctx.fillStyle = '#1a1c22';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = 'italic 900 42px "Barlow Condensed", "Arial Narrow", Impact, sans-serif';
  ctx.fillText(text, 128, 35);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/* ==========================================================================
   Wheels
   ========================================================================== */

function buildWheel(radius, width, side, styleCfg, shared) {
  const g = new THREE.Group();
  const R = radius;
  const w = width;

  // Tyre body with rounded shoulders
  const core = new THREE.Mesh(new THREE.CylinderGeometry(R - 0.045, R - 0.045, w - 0.12, 30, 1, false), shared.tire);
  core.rotation.z = Math.PI / 2;
  g.add(core);
  const shoulderGeo = new THREE.TorusGeometry(R - 0.075, 0.072, 9, 30);
  shoulderGeo.rotateY(Math.PI / 2);
  for (const s of [-1, 1]) {
    const shoulder = new THREE.Mesh(shoulderGeo, shared.tire);
    shoulder.position.x = s * (w / 2 - 0.068);
    g.add(shoulder);
  }

  // Tread grooves (geometry only, no textures)
  const grooveGeo = new THREE.TorusGeometry(R - 0.022, 0.011, 5, 30);
  grooveGeo.rotateY(Math.PI / 2);
  const grooveOffsets = w > 0.3 ? [-0.24, 0, 0.24] : [-0.2, 0.2];
  for (const k of grooveOffsets) {
    const groove = new THREE.Mesh(grooveGeo, shared.tireGroove);
    groove.position.x = k * w;
    g.add(groove);
  }
  // Sidewall ribs on both faces
  const ribGeo = new THREE.TorusGeometry(R - 0.115, 0.012, 5, 30);
  ribGeo.rotateY(Math.PI / 2);
  for (const s of [-1, 1]) {
    const rib = new THREE.Mesh(ribGeo, shared.tireGroove);
    rib.position.x = s * (w / 2 - 0.022);
    g.add(rib);
  }

  const rimR = R * 0.64;
  const faceX = side * (w / 2 - 0.058);

  // Rim barrel and dark inner barrel so the wheel is not see-through
  const barrel = new THREE.Mesh(
    new THREE.CylinderGeometry(rimR, rimR, w - 0.1, 28, 1, true),
    shared.rim
  );
  barrel.rotation.z = Math.PI / 2;
  g.add(barrel);
  const innerBarrel = new THREE.Mesh(
    new THREE.CylinderGeometry(rimR * 0.97, rimR * 0.97, w - 0.14, 20, 1, true),
    shared.brakeDisc
  );
  innerBarrel.rotation.z = Math.PI / 2;
  g.add(innerBarrel);

  // Outer lip
  const lipGeo = new THREE.TorusGeometry(rimR, 0.03, 8, 30);
  lipGeo.rotateY(Math.PI / 2);
  const lipMat = styleCfg.lip !== undefined ? shared.lip : shared.rim;
  for (const s of [-1, 1]) {
    const lip = new THREE.Mesh(lipGeo, lipMat);
    lip.position.x = s * (w / 2 - 0.048);
    g.add(lip);
  }

  // Brake disc with a centre hat
  const disc = new THREE.Mesh(
    new THREE.CylinderGeometry(R * 0.5, R * 0.5, 0.035, 26, 1, false),
    shared.brakeDisc
  );
  disc.rotation.z = Math.PI / 2;
  disc.position.x = side * (w * 0.06);
  g.add(disc);
  const discHat = new THREE.Mesh(
    new THREE.CylinderGeometry(R * 0.24, R * 0.27, 0.055, 18, 1, false),
    shared.dark
  );
  discHat.rotation.z = Math.PI / 2;
  discHat.position.x = side * (w * 0.06);
  g.add(discHat);

  // Spokes
  const spokeCount = styleCfg.spokes;
  const spokeLen = rimR - R * 0.16;
  const spokeGeo = new THREE.BoxGeometry(0.04, spokeLen, styleCfg.spokeW);
  spokeGeo.translate(0, spokeLen / 2 + R * 0.13, 0);
  const spokes = new THREE.Group();
  for (let i = 0; i < spokeCount; i++) {
    const spoke = new THREE.Mesh(spokeGeo, shared.rim);
    spoke.rotation.x = (i / spokeCount) * Math.PI * 2;
    spoke.position.x = faceX;
    spokes.add(spoke);
  }
  // Thin secondary spokes between the main ones (dished look)
  if (spokeCount <= 10) {
    const thinGeo = new THREE.BoxGeometry(0.026, spokeLen * 0.82, styleCfg.spokeW * 0.38);
    thinGeo.translate(0, (spokeLen * 0.82) / 2 + R * 0.2, 0);
    for (let i = 0; i < spokeCount; i++) {
      const spoke = new THREE.Mesh(thinGeo, shared.rim);
      spoke.rotation.x = ((i + 0.5) / spokeCount) * Math.PI * 2;
      spoke.position.x = faceX - side * 0.012;
      spokes.add(spoke);
    }
  }
  g.add(spokes);

  // Hub + centre cap + ring + lug nuts
  const hub = cylinderX(R * 0.2, R * 0.2, 0.075, shared.rim, faceX, 0, 0, 18);
  g.add(hub);
  const cap = cylinderX(R * 0.085, R * 0.085, 0.03, styleCfg.capMat || shared.dark, faceX + side * 0.045, 0, 0, 14);
  g.add(cap);
  const capRing = new THREE.Mesh(new THREE.TorusGeometry(R * 0.09, 0.008, 5, 16), shared.chrome);
  capRing.rotation.y = Math.PI / 2;
  capRing.position.x = faceX + side * 0.06;
  g.add(capRing);
  const nutGeo = new THREE.CylinderGeometry(0.017, 0.017, 0.045, 6);
  nutGeo.rotateZ(Math.PI / 2);
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2 + 0.3;
    const nut = new THREE.Mesh(nutGeo, shared.chrome);
    nut.position.set(faceX + side * 0.015, Math.cos(a) * R * 0.3, Math.sin(a) * R * 0.3);
    g.add(nut);
  }

  g.traverse((child) => {
    if (child.isMesh) {
      child.castShadow = child !== disc && child !== innerBarrel && child !== discHat;
    }
  });
  // Every wheel is built from ~30 small parts: merge them per material so the
  // spinning wheel costs a handful of draw calls instead of thirty.
  mergeStatic(g, { name: 'wheel' });

  // Brake caliper (kept outside the spinning group)
  const caliper = RBox(0.06, R * 0.42, R * 0.25, 0.03, shared.caliper, side * (w * 0.12), R * 0.38, 0.02, 1);
  caliper.castShadow = false;

  return { spin: g, caliper };
}

/* ==========================================================================
   Car model
   ========================================================================== */

export function createCarModel(spec, paintHex) {
  const group = new THREE.Group();
  group.name = spec.name;

  const paint = new THREE.MeshPhysicalMaterial({
    color: paintHex,
    metalness: 0.52,
    roughness: 0.25,
    clearcoat: 1.0,
    clearcoatRoughness: 0.06,
    envMapIntensity: 1.15,
  });
  const paintDark = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(paintHex).multiplyScalar(0.72),
    metalness: 0.45,
    roughness: 0.34,
    clearcoat: 0.8,
    clearcoatRoughness: 0.1,
    envMapIntensity: 1.0,
  });
  const glass = new THREE.MeshPhysicalMaterial({
    color: 0x0a131d,
    metalness: 0.55,
    roughness: 0.06,
    clearcoat: 1.0,
    clearcoatRoughness: 0.03,
    envMapIntensity: 1.5,
    transparent: true,
    opacity: 0.7,
    side: THREE.DoubleSide,
  });
  const seatMat = new THREE.MeshStandardMaterial({ color: 0x24262e, roughness: 0.88, metalness: 0.04 });
  const dashMat = new THREE.MeshStandardMaterial({ color: 0x111318, roughness: 0.8, metalness: 0.12 });
  const trim = new THREE.MeshStandardMaterial({ color: 0x0d0f13, roughness: 0.58, metalness: 0.25, envMapIntensity: 0.6 });
  const carbon = new THREE.MeshStandardMaterial({ color: 0x15171d, roughness: 0.32, metalness: 0.5, envMapIntensity: 0.95 });
  const chrome = new THREE.MeshStandardMaterial({ color: 0xd8dee4, roughness: 0.14, metalness: 1.0, envMapIntensity: 1.3 });
  const whiteTrim = new THREE.MeshPhysicalMaterial({ color: 0xf2eee6, metalness: 0.2, roughness: 0.3, clearcoat: 0.7, envMapIntensity: 0.9 });

  const headMat = new THREE.MeshStandardMaterial({
    color: 0x221a0e,
    emissive: 0xfff0cf,
    emissiveIntensity: 2.8,
    roughness: 0.25,
    metalness: 0.2,
    toneMapped: false,
  });
  const tailMat = new THREE.MeshStandardMaterial({
    color: 0x2a0303,
    emissive: 0xff1e14,
    emissiveIntensity: 1.9,
    roughness: 0.3,
    metalness: 0.1,
    toneMapped: false,
  });
  const reverseMat = new THREE.MeshStandardMaterial({
    color: 0x1e1e1e,
    emissive: 0xf2f6ff,
    emissiveIntensity: 0.12,
    roughness: 0.3,
    toneMapped: false,
  });
  const amberMat = new THREE.MeshStandardMaterial({
    color: 0x241400,
    emissive: 0xff8a1f,
    emissiveIntensity: 0.5,
    roughness: 0.35,
    toneMapped: false,
  });

  // Tread grooves share the tyre material so both merge into one mesh per wheel.
  const tireMat = new THREE.MeshStandardMaterial({ color: 0x0b0c0f, roughness: 0.94, metalness: 0.0 });
  const shared = {
    tire: tireMat,
    rim: new THREE.MeshStandardMaterial({
      color: spec.wheelStyle.rim,
      roughness: 0.24,
      metalness: 0.92,
      envMapIntensity: 1.25,
    }),
    lip: new THREE.MeshStandardMaterial({
      color: spec.wheelStyle.lip,
      roughness: 0.2,
      metalness: 0.95,
      envMapIntensity: 1.3,
    }),
    brakeDisc: new THREE.MeshStandardMaterial({ color: 0x7d838b, roughness: 0.42, metalness: 0.85, envMapIntensity: 0.8 }),
    caliper: new THREE.MeshStandardMaterial({ color: spec.wheelStyle.caliper, roughness: 0.4, metalness: 0.35 }),
    tireGroove: tireMat,
    chrome,
    dark: trim,
  };

  const wheels = [];
  const halfTrack = 0.82;
  const frontZ = spec.axleFront;
  const rearZ = spec.axleRear;
  for (let i = 0; i < 4; i++) {
    const isFront = i < 2;
    const side = i % 2 === 0 ? -1 : 1; // -1 = right side (-X), +1 = left side (+X)
    const x = side * halfTrack;
    const z = isFront ? frontZ : rearZ;
    const width = isFront ? (spec.wheelFrontWidth || 0.28) : (spec.wheelRearWidth || spec.wheelFrontWidth || 0.28);
    const radius = isFront ? spec.wheelRadius : (spec.wheelRadiusRear || spec.wheelRadius);
    const { spin, caliper } = buildWheel(radius, width, side, spec.wheelStyle, shared);
    const pivot = new THREE.Group();
    pivot.userData.isWheelPivot = true;
    pivot.add(spin);
    pivot.add(caliper);
    group.add(pivot);
    wheels.push({ pivot, spin, radius, isFront, side, z });
  }

  const mats = { paint, paintDark, glass, trim, carbon, chrome, headMat, tailMat, reverseMat, amberMat, whiteTrim, seatMat, dashMat, spec };
  if (spec.kind === 'falcon') buildFalcon(group, mats);
  else if (spec.kind === 'vortex') buildVortex(group, mats);
  else if (spec.kind === 'bandit') buildBandit(group, mats);
  else if (spec.kind === 'vipera') buildVipera(group, mats);
  else buildCalla(group, mats);

  // Merge the static body parts per material (about 150 parts become ~15
  // meshes). Wheel pivots stay separate because they steer and spin.
  mergeStatic(group, {
    skip: (obj) => !!(obj.userData && obj.userData.isWheelPivot) || obj.isSprite || obj.isLight,
    name: 'body',
  });

  group.traverse((obj) => {
    if (obj.isMesh) {
      if (obj.castShadow === undefined || obj.castShadow === false) {
        // leave explicitly disabled small bits alone
      }
      obj.receiveShadow = false;
    }
  });

  return {
    group,
    wheels,
    paint,
    paintDark,
    glass,
    headMat,
    tailMat,
    reverseMat,
    halfTrack,
    frontZ,
    rearZ,
  };
}

/* ---------- Shared exterior pieces ---------- */

function addMirrors(group, mat, xOff, y, z, armMat) {
  for (const side of [-1, 1]) {
    const stalk = RBox(0.16, 0.045, 0.08, 0.02, armMat, side * (xOff - 0.07), y - 0.02, z + 0.02, 1);
    group.add(stalk);
    const cap = RBox(0.2, 0.1, 0.15, 0.045, mat, side * (xOff + 0.03), y + 0.025, z - 0.02);
    group.add(cap);
    const mirrorFace = RBox(0.15, 0.075, 0.012, 0.01, armMat, side * (xOff + 0.03), y + 0.025, z - 0.098, 1);
    group.add(mirrorFace);
  }
}

function addSideDecals(group, spec, halfWidth, y, z, size = 0.5) {
  const tex = decalTexture(spec);
  const mat = new THREE.MeshStandardMaterial({
    map: tex,
    transparent: true,
    roughness: 0.5,
    metalness: 0.05,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    depthWrite: false,
  });
  const geo = new THREE.PlaneGeometry(size, size);
  for (const side of [-1, 1]) {
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(side * (halfWidth + 0.008), y, z);
    mesh.rotation.y = side > 0 ? Math.PI / 2 : -Math.PI / 2;
    mesh.renderOrder = 3;
    group.add(mesh);
  }
}

function addExhaust(group, x, y, z, radius, chrome, trim) {
  const outer = cylinderZ(radius, radius, 0.2, chrome, x, y, z, 16);
  group.add(outer);
  const inner = cylinderZ(radius * 0.76, radius * 0.76, 0.206, trim, x, y, z - 0.002, 16);
  group.add(inner);
}

function addPlate(group, text, y, z, facingBack = true) {
  const tex = plateTexture(text);
  const mat = new THREE.MeshBasicMaterial({ map: tex, toneMapped: true });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(0.44, 0.11), mat);
  mesh.position.set(0, y, z);
  if (facingBack) mesh.rotation.y = Math.PI;
  group.add(mesh);
}

/* ---------- Shape-detail helpers (geometry only, no textures) ---------- */

// A box stretched between two points (pillars, braces, columns).
function beam(group, p1, p2, w, h, mat, r = 0.018) {
  const a = new THREE.Vector3(p1[0], p1[1], p1[2]);
  const b = new THREE.Vector3(p2[0], p2[1], p2[2]);
  const len = a.distanceTo(b);
  const mesh = RBox(w, h, len, r, mat, 0, 0, 0, 1);
  mesh.position.copy(a).add(b).multiplyScalar(0.5);
  mesh.lookAt(b);
  mesh.castShadow = true;
  group.add(mesh);
  return mesh;
}

// A raised wheel-arch lip that hugs the arch cut in the body extrusion.
function archFlare(zc, archR, archY, bottom, half, mat, tube = 0.045) {
  const a0 = Math.asin((bottom - archY) / archR);
  const geo = new THREE.TorusGeometry(archR + 0.014, tube, 7, 22, Math.PI - 2 * a0);
  geo.rotateZ(a0);
  geo.rotateY(Math.PI / 2);
  const meshes = [];
  for (const side of [-1, 1]) {
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(side * (half + 0.002), archY, zc);
    mesh.castShadow = true;
    meshes.push(mesh);
  }
  return meshes;
}

// Cockpit furniture for the closed cars: dashboard, console, bucket seats and steering wheel.
function addCabinInterior(group, { seatMat, dashMat, trim, chrome }, cfg = {}) {
  const {
    floorY = 0.16, seatZ = -0.2, seatX = 0.36, dashZ = 0.7, dashY = 0.4,
    wheelX = 0.36, wheelY = 0.43, wheelZ = 0.42, width = 1.22,
  } = cfg;
  // Dashboard, binnacle and centre console
  group.add(RBox(width, 0.11, 0.26, 0.04, dashMat, 0, dashY, dashZ));
  group.add(RBox(0.32, 0.08, 0.15, 0.03, trim, wheelX, dashY + 0.08, dashZ - 0.04));
  group.add(RBox(0.16, 0.11, 0.86, 0.03, dashMat, 0, floorY + 0.06, seatZ + 0.22));
  group.add(RBox(0.05, 0.045, 0.11, 0.02, chrome, 0, floorY + 0.13, seatZ + 0.36, 1));
  // Bucket seats
  for (const side of [-1, 1]) {
    const x = side * seatX;
    group.add(RBox(0.4, 0.1, 0.5, 0.045, seatMat, x, floorY + 0.06, seatZ));
    group.add(RBox(0.08, 0.15, 0.46, 0.03, seatMat, side * (seatX + 0.175), floorY + 0.09, seatZ, 1));
    group.add(RBox(0.08, 0.15, 0.46, 0.03, seatMat, side * (seatX - 0.175), floorY + 0.09, seatZ, 1));
    const back = RBox(0.4, 0.34, 0.11, 0.045, seatMat, x, floorY + 0.16, seatZ - 0.26);
    back.rotation.x = -0.17;
    group.add(back);
  }
  // Steering wheel with three spokes and a column
  const sw = new THREE.Group();
  sw.add(new THREE.Mesh(new THREE.TorusGeometry(0.13, 0.022, 8, 20), trim));
  sw.add(cylinderZ(0.042, 0.042, 0.055, trim, 0, 0, 0, 12));
  const spGeo = new THREE.BoxGeometry(0.026, 0.125, 0.02);
  spGeo.translate(0, 0.0625, 0);
  for (const rot of [Math.PI / 2, Math.PI, -Math.PI / 2]) {
    const spoke = new THREE.Mesh(spGeo, trim);
    spoke.rotation.z = rot;
    sw.add(spoke);
  }
  sw.position.set(wheelX, wheelY, wheelZ);
  sw.rotation.x = 0.36;
  group.add(sw);
  beam(group, [wheelX, wheelY - 0.02, wheelZ - 0.07], [wheelX, dashY + 0.01, dashZ - 0.1], 0.04, 0.04, dashMat, 0.012);
}

/* ==========================================================================
   FALCON GT — front-engine grand tourer
   ========================================================================== */

function buildFalcon(group, m) {
  const { paint, paintDark, glass, trim, carbon, chrome, headMat, tailMat, reverseMat, amberMat, whiteTrim, seatMat, dashMat } = m;
  const spec = m.spec;
  const width = 1.88;
  const half = width / 2;
  const wheelZFront = 1.36;
  const wheelZRear = -1.36;
  const archR = 0.45;
  const archY = -0.25;
  const bottom = -0.33;

  const topOutline = [
    [-2.28, bottom],
    [-2.34, -0.13],
    [-2.31, 0.05],
    [-2.19, 0.145],
    [-1.78, 0.18],
    [-1.12, 0.165],
    [-0.35, 0.15],
    [0.42, 0.14],
    [1.05, 0.13],
    [1.62, 0.095],
    [2.02, 0.035],
    [2.24, -0.025],
    [2.33, -0.12],
    [2.23, -0.27],
    [2.08, bottom],
  ];
  const bodyGeo = makeLowerBody(topOutline, {
    rearZ: -2.28,
    frontZ: 2.08,
    wheelZFront,
    wheelZRear,
    archR,
    archY,
    bottom,
    width,
    bevel: 0.035,
  });
  const body = new THREE.Mesh(bodyGeo, paint);
  body.castShadow = true;
  group.add(body);

  // Wheel-arch flares
  for (const fl of [
    ...archFlare(wheelZFront, archR, archY, bottom, half, paint, 0.045),
    ...archFlare(wheelZRear, archR, archY, bottom, half, paint, 0.045),
  ]) group.add(fl);

  // Hollow greenhouse: roof slab, pillars and glass, so the cabin has real depth.
  const roofOutline = [
    [-0.74, 0.575],
    [-0.64, 0.618],
    [0.02, 0.622],
    [0.12, 0.586],
    [0.1, 0.52],
    [-0.68, 0.52],
  ];
  const roof = new THREE.Mesh(extrudeProfile(roofOutline, 1.44, 0.03, 3), paint);
  roof.castShadow = true;
  group.add(roof);
  for (const side of [-1, 1]) {
    // A-pillar, C-pillar sail panel, B-pillar and roof rail
    beam(group, [side * 0.625, 0.225, 0.855], [side * 0.54, 0.605, 0.12], 0.075, 0.07, paint, 0.025);
    beam(group, [side * 0.535, 0.585, -0.66], [side * 0.65, 0.235, -1.43], 0.13, 0.075, paint, 0.03);
    beam(group, [side * 0.715, 0.24, -0.285], [side * 0.705, 0.56, -0.285], 0.06, 0.055, trim, 0.015);
    beam(group, [side * 0.705, 0.585, 0.08], [side * 0.69, 0.575, -0.68], 0.07, 0.055, paint, 0.02);
    // Chrome beltline trim along the window sills
    group.add(RBox(0.02, 0.03, 1.75, 0.012, chrome, side * 0.713, 0.19, -0.3, 1));
  }

  // Glazing
  const wx = 0.714;
  const frontWin = [
    [0.57, 0.205],
    [0.11, 0.55],
    [-0.24, 0.55],
    [-0.24, 0.205],
  ];
  const rearWin = [
    [-0.33, 0.205],
    [-0.33, 0.548],
    [-0.59, 0.548],
    [-1.13, 0.2],
  ];
  for (const side of [-1, 1]) {
    group.add(sideShape(frontWin, glass, side * wx));
    group.add(sideShape(rearWin, glass, side * wx));
  }
  group.add(
    quad(
      [
        [-0.6, 0.235, 0.84],
        [0.6, 0.235, 0.84],
        [0.5, 0.668, 0.14],
        [-0.5, 0.668, 0.14],
      ],
      glass
    )
  );
  group.add(
    quad(
      [
        [-0.62, 0.245, -1.425],
        [0.62, 0.245, -1.425],
        [0.5, 0.66, -0.745],
        [-0.5, 0.66, -0.745],
      ],
      glass
    )
  );
  // Panoramic roof panel
  const roofGlass = RBox(0.58, 0.02, 0.46, 0.01, glass, 0, 0.648, -0.32, 1);
  group.add(roofGlass);
  addCabinInterior(group, { seatMat, dashMat, trim, chrome }, {
    floorY: 0.155, seatZ: -0.2, seatX: 0.36, dashZ: 0.7, dashY: 0.36, width: 1.2, wheelX: 0.36, wheelY: 0.41, wheelZ: 0.44,
  });

  // Side skirts and aero
  for (const side of [-1, 1]) {
    group.add(RBox(0.08, 0.1, 1.76, 0.03, carbon, side * (half - 0.015), -0.295, 0.0));
    // Side vent behind the front wheel
    const vent = RBox(0.03, 0.085, 0.4, 0.02, trim, side * (half + 0.004), -0.045, -0.62);
    vent.rotation.x = -0.22;
    group.add(vent);
    group.add(RBox(0.022, 0.025, 0.2, 0.01, chrome, side * (half + 0.012), 0.075, -0.18, 1));
    // Two chrome slats across the vent
    group.add(RBox(0.018, 0.014, 0.3, 0.006, chrome, side * (half + 0.022), -0.022, -0.62, 1));
    group.add(RBox(0.018, 0.014, 0.3, 0.006, chrome, side * (half + 0.022), -0.068, -0.62, 1));
    // Door shut lines and handle
    group.add(RBox(0.012, 0.31, 0.014, 0.006, trim, side * (half + 0.003), -0.08, 0.84, 1));
    group.add(RBox(0.012, 0.31, 0.014, 0.006, trim, side * (half + 0.003), -0.08, -0.56, 1));
    group.add(RBox(0.02, 0.028, 0.17, 0.01, chrome, side * (half + 0.014), 0.065, -0.4, 1));
  }
  // Fuel filler cap on the left rear quarter
  group.add(cylinderX(0.066, 0.066, 0.016, paintDark, half + 0.003, 0.085, -1.02, 16));
  group.add(cylinderX(0.055, 0.055, 0.024, chrome, half + 0.008, 0.085, -1.02, 16));

  const splitter = RBox(1.86, 0.04, 0.34, 0.022, carbon, 0, -0.342, 2.12);
  group.add(splitter);
  group.add(RBox(0.06, 0.11, 0.3, 0.02, carbon, half - 0.04, -0.29, 2.08));
  group.add(RBox(0.06, 0.11, 0.3, 0.02, carbon, -(half - 0.04), -0.29, 2.08));

  // Front fascia
  group.add(RBox(0.94, 0.115, 0.06, 0.03, trim, 0, -0.155, 2.305));
  group.add(RBox(0.32, 0.1, 0.055, 0.025, trim, 0.66, -0.155, 2.265));
  group.add(RBox(0.32, 0.1, 0.055, 0.025, trim, -0.66, -0.155, 2.265));
  group.add(RBox(0.16, 0.035, 0.03, 0.012, chrome, 0, 0.005, 2.326, 1));
  // Horizontal chrome bars inside the main intake
  group.add(RBox(0.86, 0.016, 0.03, 0.008, chrome, 0, -0.13, 2.326, 1));
  group.add(RBox(0.86, 0.016, 0.03, 0.008, chrome, 0, -0.183, 2.322, 1));
  for (const fx of [-0.34, -0.17, 0, 0.17, 0.34]) {
    group.add(RBox(0.018, 0.095, 0.028, 0.006, trim, fx, -0.155, 2.33, 1));
  }

  // Headlights (slim LED blades wrapping around the nose)
  for (const side of [-1, 1]) {
    const housing = RBox(0.47, 0.095, 0.07, 0.03, trim, side * 0.58, 0.022, 2.22);
    housing.rotation.y = side * 0.25;
    group.add(housing);
    const lamp = RBox(0.41, 0.052, 0.065, 0.02, headMat, side * 0.585, 0.026, 2.247);
    lamp.rotation.y = side * 0.25;
    group.add(lamp);
    const drl = RBox(0.08, 0.11, 0.03, 0.012, headMat, side * 0.775, 0.005, 2.135, 1);
    drl.rotation.y = side * 0.35;
    group.add(drl);
    // Twin projector lenses inside the LED blade
    group.add(cylinderZ(0.034, 0.034, 0.03, headMat, side * 0.49, 0.026, 2.282, 12));
    group.add(cylinderZ(0.034, 0.034, 0.03, headMat, side * 0.665, 0.028, 2.265, 12));
  }

  // Mirrors
  addMirrors(group, paint, 0.955, 0.205, 0.5, trim);

  // Rear spoiler
  const blade = RBox(1.62, 0.045, 0.27, 0.02, carbon, 0, 0.305, -2.03);
  blade.rotation.x = -0.09;
  group.add(blade);
  group.add(RBox(0.048, 0.15, 0.15, 0.02, carbon, 0.58, 0.225, -2.03));
  group.add(RBox(0.048, 0.15, 0.15, 0.02, carbon, -0.58, 0.225, -2.03));
  group.add(RBox(0.035, 0.085, 0.27, 0.015, carbon, 0.81, 0.315, -2.03));
  group.add(RBox(0.035, 0.085, 0.27, 0.015, carbon, -0.81, 0.315, -2.03));

  // Tail: light bar panel, wrap-around lamps, reverse lamps and plate
  group.add(RBox(1.68, 0.105, 0.055, 0.03, trim, 0, 0.08, -2.362));
  group.add(RBox(1.56, 0.058, 0.035, 0.018, tailMat, 0, 0.083, -2.39));
  for (const side of [-1, 1]) {
    group.add(RBox(0.075, 0.16, 0.04, 0.016, tailMat, side * 0.755, -0.005, -2.37));
    group.add(RBox(0.17, 0.036, 0.035, 0.012, reverseMat, side * 0.33, -0.03, -2.392, 1));
  }
  addPlate(group, spec.plate, -0.078, -2.4, true);

  // Rear valance, diffuser + exhausts
  group.add(RBox(1.66, 0.105, 0.055, 0.028, trim, 0, -0.275, -2.372));
  group.add(RBox(1.46, 0.075, 0.2, 0.025, carbon, 0, -0.3, -2.3));
  for (const fx of [-0.5, -0.17, 0.17, 0.5]) {
    group.add(box(0.025, 0.095, 0.19, carbon, fx, -0.3, -2.31));
  }
  addExhaust(group, 0.43, -0.265, -2.375, 0.058, chrome, trim);
  addExhaust(group, -0.43, -0.265, -2.375, 0.058, chrome, trim);

  // Wipers resting at the base of the windscreen, roof fin and side repeaters
  const wiperL = RBox(0.62, 0.022, 0.03, 0.01, trim, 0.18, 0.33, 0.68, 1);
  wiperL.rotation.x = 0.55;
  wiperL.rotation.z = 0.2;
  group.add(wiperL);
  const wiperR = RBox(0.5, 0.022, 0.03, 0.01, trim, -0.24, 0.31, 0.72, 1);
  wiperR.rotation.x = 0.55;
  wiperR.rotation.z = -0.16;
  group.add(wiperR);
  const fin = RBox(0.035, 0.075, 0.2, 0.018, paintDark, 0, 0.665, -0.58, 1);
  fin.rotation.x = -0.25;
  group.add(fin);
  for (const side of [-1, 1]) {
    const idc = RBox(0.018, 0.04, 0.1, 0.01, amberMat, side * (half + 0.006), 0.095, 0.76, 1);
    group.add(idc);
  }

  addSideDecals(group, spec, half, -0.04, -0.13, 0.46);
  // A subtle bonnet crease pair
  for (const side of [-1, 1]) {
    const crease = RBox(0.035, 0.012, 1.05, 0.008, paintDark, side * 0.47, 0.15, 1.04, 1);
    crease.rotation.x = 0.032;
    crease.castShadow = false;
    group.add(crease);
  }
}

/* ==========================================================================
   VORTEX RX — rally-bred all-wheel-drive hatch
   ========================================================================== */

function buildVortex(group, m) {
  const { paint, paintDark, glass, trim, carbon, chrome, headMat, tailMat, reverseMat, amberMat, whiteTrim, seatMat, dashMat } = m;
  const spec = m.spec;
  const width = 1.86;
  const half = width / 2;
  const wheelZFront = 1.24;
  const wheelZRear = -1.28;
  const archR = 0.45;
  const archY = -0.25;
  const bottom = -0.33;

  const topOutline = [
    [-2.06, bottom],
    [-2.11, -0.12],
    [-2.07, 0.09],
    [-1.98, 0.265],
    [-1.58, 0.275],
    [-0.9, 0.245],
    [-0.22, 0.225],
    [0.2, 0.22],
    [0.86, 0.225],
    [1.36, 0.19],
    [1.78, 0.12],
    [2.02, 0.04],
    [2.11, -0.06],
    [2.08, -0.2],
    [1.95, bottom],
  ];
  const body = new THREE.Mesh(
    makeLowerBody(topOutline, {
      rearZ: -2.06,
      frontZ: 1.95,
      wheelZFront,
      wheelZRear,
      archR,
      archY,
      bottom,
      width,
      bevel: 0.035,
    }),
    paint
  );
  body.castShadow = true;
  group.add(body);

  // Wide rally wheel-arch extensions
  for (const fl of [
    ...archFlare(wheelZFront, archR, archY, bottom, half, paintDark, 0.05),
    ...archFlare(wheelZRear, archR, archY, bottom, half, paintDark, 0.05),
  ]) group.add(fl);

  // Hollow greenhouse: roof slab, pillars and glass.
  const roofOutline = [
    [-1.12, 0.71],
    [-1.0, 0.768],
    [0.22, 0.768],
    [0.36, 0.725],
    [0.34, 0.66],
    [-1.08, 0.66],
  ];
  const roof = new THREE.Mesh(extrudeProfile(roofOutline, 1.52, 0.03, 3), paint);
  roof.castShadow = true;
  group.add(roof);
  for (const side of [-1, 1]) {
    beam(group, [side * 0.66, 0.29, 1.0], [side * 0.54, 0.765, 0.375], 0.075, 0.065, paint, 0.025);
    beam(group, [side * 0.535, 0.755, -1.0], [side * 0.66, 0.34, -1.92], 0.17, 0.07, paint, 0.03);
    beam(group, [side * 0.744, 0.31, -0.325], [side * 0.735, 0.71, -0.325], 0.065, 0.055, trim, 0.015);
    beam(group, [side * 0.745, 0.735, 0.3], [side * 0.725, 0.73, -1.02], 0.075, 0.055, paint, 0.02);
  }

  const wx = 0.744;
  const frontWin = [
    [0.7, 0.275],
    [0.27, 0.69],
    [-0.28, 0.69],
    [-0.28, 0.275],
  ];
  const rearWin = [
    [-0.37, 0.275],
    [-0.37, 0.69],
    [-0.94, 0.69],
    [-1.58, 0.31],
    [-1.58, 0.275],
  ];
  for (const side of [-1, 1]) {
    group.add(sideShape(frontWin, glass, side * wx));
    group.add(sideShape(rearWin, glass, side * wx));
  }
  group.add(
    quad(
      [
        [-0.63, 0.305, 0.985],
        [0.63, 0.305, 0.985],
        [0.52, 0.795, 0.375],
        [-0.52, 0.795, 0.375],
      ],
      glass
    )
  );
  // Rear hatch glass
  group.add(
    quad(
      [
        [-0.61, 0.385, -2.005],
        [0.61, 0.385, -2.005],
        [0.5, 0.808, -1.075],
        [-0.5, 0.808, -1.075],
      ],
      glass
    )
  );

  // Rally roof rails and scoop
  for (const side of [-1, 1]) {
    group.add(RBox(0.055, 0.045, 1.45, 0.02, trim, side * 0.58, 0.807, -0.42, 1));
    group.add(RBox(0.06, 0.06, 0.1, 0.02, trim, side * 0.58, 0.79, 0.25, 1));
    group.add(RBox(0.06, 0.06, 0.1, 0.02, trim, side * 0.58, 0.79, -1.08, 1));
  }
  const roofScoop = RBox(0.44, 0.12, 0.52, 0.045, paintDark, 0, 0.845, 0.05);
  group.add(roofScoop);
  group.add(RBox(0.34, 0.06, 0.06, 0.02, trim, 0, 0.835, 0.32, 1));

  // White rally stripe on the roof
  group.add(RBox(0.24, 0.012, 1.32, 0.006, whiteTrim, 0, 0.809, -0.42, 1));
  group.add(RBox(0.055, 0.012, 1.32, 0.006, whiteTrim, 0.24, 0.809, -0.42, 1));
  group.add(RBox(0.055, 0.012, 1.32, 0.006, whiteTrim, -0.24, 0.809, -0.42, 1));
  addCabinInterior(group, { seatMat, dashMat, trim, chrome }, {
    floorY: 0.265, seatZ: -0.22, seatX: 0.37, dashZ: 0.86, dashY: 0.5, width: 1.26, wheelX: 0.37, wheelY: 0.52, wheelZ: 0.55,
  });

  // Rear wing
  const wingBlade = RBox(1.74, 0.055, 0.38, 0.025, carbon, 0, 1.075, -1.86);
  wingBlade.rotation.x = -0.09;
  group.add(wingBlade);
  for (const side of [-1, 1]) {
    group.add(RBox(0.04, 0.25, 0.48, 0.015, paint, side * 0.87, 1.085, -1.86));
    const strut = RBox(0.055, 0.36, 0.17, 0.025, carbon, side * 0.57, 0.9, -1.8);
    strut.rotation.x = -0.2;
    group.add(strut);
    group.add(RBox(0.04, 0.04, 0.5, 0.015, carbon, side * 0.57, 0.775, -1.62));
  }

  // Rally light pod on the bonnet
  group.add(RBox(1.24, 0.09, 0.16, 0.035, trim, 0, 0.325, 1.28));
  for (const side of [-1, 1]) {
    group.add(RBox(0.06, 0.12, 0.14, 0.02, trim, side * 0.42, 0.27, 1.3, 1));
  }
  for (const lx of [-0.45, -0.15, 0.15, 0.45]) {
    group.add(cylinderZ(0.128, 0.128, 0.14, trim, lx, 0.42, 1.27, 18));
    const ring = cylinderZ(0.112, 0.112, 0.02, chrome, lx, 0.42, 1.345, 18);
    group.add(ring);
    group.add(cylinderZ(0.096, 0.096, 0.025, headMat, lx, 0.42, 1.352, 18));
  }

  // Front bumper
  group.add(RBox(1.84, 0.04, 0.32, 0.02, carbon, 0, -0.342, 1.95));
  group.add(RBox(1.04, 0.17, 0.055, 0.03, trim, 0, -0.215, 2.108));
  group.add(RBox(0.62, 0.115, 0.055, 0.028, trim, 0, -0.075, 2.132));
  // Grille bars: a horizontal chrome slat and vertical dark dividers
  group.add(RBox(0.94, 0.016, 0.03, 0.008, chrome, 0, -0.215, 2.136, 1));
  group.add(RBox(0.54, 0.014, 0.03, 0.007, chrome, 0, -0.075, 2.163, 1));
  for (const gx of [-0.3, -0.15, 0, 0.15, 0.3]) {
    group.add(RBox(0.018, 0.15, 0.028, 0.006, trim, gx, -0.215, 2.138, 1));
  }
  for (const side of [-1, 1]) {
    group.add(RBox(0.22, 0.13, 0.055, 0.03, trim, side * 0.69, -0.08, 2.065));
    // Main round headlights
    group.add(cylinderZ(0.165, 0.165, 0.1, trim, side * 0.54, 0.03, 2.085, 20));
    group.add(cylinderZ(0.14, 0.14, 0.02, chrome, side * 0.54, 0.03, 2.14, 20));
    group.add(cylinderZ(0.12, 0.12, 0.025, headMat, side * 0.54, 0.03, 2.148, 20));
    // Indicator
    group.add(RBox(0.17, 0.04, 0.04, 0.014, amberMat, side * 0.67, 0.06, 2.125, 1));
    // Mud flaps behind wheels
    group.add(RBox(0.26, 0.24, 0.035, 0.015, trim, side * 0.9, -0.39, wheelZRear - 0.47, 1));
    group.add(RBox(0.25, 0.21, 0.035, 0.015, trim, side * 0.9, -0.4, wheelZFront - 0.47, 1));
    // Side skirts
    group.add(RBox(0.075, 0.095, 1.62, 0.03, carbon, side * (half - 0.01), -0.31, -0.02));
    // Side white rally slash + vent
    const slash = RBox(0.014, 0.06, 0.72, 0.012, whiteTrim, side * (half + 0.014), 0.085, -0.85, 1);
    slash.rotation.x = -0.16;
    group.add(slash);
    group.add(RBox(0.03, 0.06, 0.34, 0.02, trim, side * (half + 0.002), -0.14, -0.68));
    // Door shut lines and handle
    group.add(RBox(0.012, 0.3, 0.014, 0.006, trim, side * (half + 0.003), -0.015, 0.82, 1));
    group.add(RBox(0.012, 0.3, 0.014, 0.006, trim, side * (half + 0.003), -0.015, -0.42, 1));
    group.add(RBox(0.022, 0.028, 0.15, 0.01, trim, side * (half + 0.012), 0.135, -0.24, 1));
  }
  // Fuel filler cap on the left rear quarter
  group.add(cylinderX(0.058, 0.058, 0.018, paintDark, half + 0.003, 0.115, -1.62, 16));
  group.add(cylinderX(0.048, 0.048, 0.024, chrome, half + 0.008, 0.115, -1.62, 16));

  addMirrors(group, paint, 0.945, 0.305, 0.63, trim);

  // Rear hatch details
  group.add(RBox(1.64, 0.12, 0.055, 0.03, trim, 0, 0.165, -2.13));
  for (const side of [-1, 1]) {
    group.add(RBox(0.085, 0.23, 0.045, 0.02, tailMat, side * 0.72, 0.155, -2.15));
    group.add(RBox(0.15, 0.035, 0.035, 0.012, reverseMat, side * 0.43, 0.105, -2.152, 1));
    group.add(RBox(0.07, 0.085, 0.035, 0.015, amberMat, side * 0.82, 0.155, -2.135, 1));
  }
  group.add(RBox(0.52, 0.115, 0.04, 0.02, trim, 0, 0.055, -2.155));
  addPlate(group, spec.plate, -0.015, -2.18, true);
  group.add(RBox(1.5, 0.08, 0.2, 0.025, carbon, 0, -0.3, -2.07));
  addExhaust(group, 0.4, -0.27, -2.155, 0.052, chrome, trim);
  addExhaust(group, -0.36, -0.27, -2.155, 0.052, chrome, trim);

  // Rear wiper + antenna
  const wiper = box(0.52, 0.025, 0.03, trim, 0.12, 0.45, -1.955);
  wiper.rotation.z = 0.18;
  wiper.rotation.x = 0.55;
  group.add(wiper);
  group.add(cylinderZ(0.015, 0.03, 0.55, trim, -0.5, 0.9, -1.16, 6));
  // Front wipers, roof fin and amber side repeaters
  const fw1 = RBox(0.56, 0.022, 0.03, 0.01, trim, 0.12, 0.465, 0.8, 1);
  fw1.rotation.x = 0.677;
  fw1.rotation.z = 0.2;
  group.add(fw1);
  const fw2 = RBox(0.46, 0.022, 0.03, 0.01, trim, -0.26, 0.535, 0.7, 1);
  fw2.rotation.x = 0.677;
  fw2.rotation.z = -0.16;
  group.add(fw2);
  const fin = RBox(0.04, 0.08, 0.24, 0.02, trim, 0, 0.795, -0.9, 1);
  fin.rotation.x = -0.3;
  group.add(fin);
  for (const side of [-1, 1]) {
    group.add(RBox(0.018, 0.035, 0.1, 0.01, amberMat, side * (half + 0.006), 0.015, 0.88, 1));
  }

  addSideDecals(group, spec, half, -0.035, -0.05, 0.44);
}

/* ==========================================================================
   BANDIT V8 — old-school muscle
   ========================================================================== */

function buildBandit(group, m) {
  const { paint, paintDark, glass, trim, carbon, chrome, headMat, tailMat, reverseMat, amberMat, whiteTrim, seatMat, dashMat } = m;
  const spec = m.spec;
  const width = 1.94;
  const half = width / 2;
  const wheelZFront = 1.42;
  const wheelZRear = -1.38;
  const archR = 0.47;
  const archY = -0.25;
  const bottom = -0.34;

  const topOutline = [
    [-2.34, bottom],
    [-2.4, -0.13],
    [-2.36, 0.06],
    [-2.22, 0.175],
    [-1.84, 0.205],
    [-1.2, 0.195],
    [-0.25, 0.185],
    [0.45, 0.18],
    [1.1, 0.175],
    [1.76, 0.145],
    [2.14, 0.09],
    [2.34, 0.02],
    [2.41, -0.08],
    [2.36, -0.22],
    [2.2, bottom],
  ];
  const body = new THREE.Mesh(
    makeLowerBody(topOutline, {
      rearZ: -2.34,
      frontZ: 2.2,
      wheelZFront,
      wheelZRear,
      archR,
      archY,
      bottom,
      width,
      bevel: 0.035,
    }),
    paint
  );
  body.castShadow = true;
  group.add(body);

  // Muscular wheel-arch flares
  for (const fl of [
    ...archFlare(wheelZFront, archR, archY, bottom, half, paint, 0.05),
    ...archFlare(wheelZRear, archR, archY, bottom, half, paint, 0.05),
  ]) group.add(fl);

  // Hollow greenhouse: roof slab, pillars and glass.
  const roofOutline = [
    [-0.86, 0.62],
    [-0.74, 0.635],
    [-0.58, 0.678],
    [0.0, 0.683],
    [0.1, 0.648],
    [0.1, 0.58],
    [-0.8, 0.58],
  ];
  const roof = new THREE.Mesh(extrudeProfile(roofOutline, 1.54, 0.03, 3), paint);
  roof.castShadow = true;
  group.add(roof);
  for (const side of [-1, 1]) {
    beam(group, [side * 0.63, 0.265, 0.675], [side * 0.53, 0.665, 0.055], 0.08, 0.065, paint, 0.025);
    beam(group, [side * 0.525, 0.635, -0.72], [side * 0.645, 0.275, -1.63], 0.14, 0.075, paint, 0.03);
    beam(group, [side * 0.754, 0.28, -0.315], [side * 0.745, 0.62, -0.315], 0.065, 0.055, trim, 0.015);
    beam(group, [side * 0.755, 0.648, 0.06], [side * 0.735, 0.635, -0.76], 0.075, 0.055, paint, 0.02);
    group.add(RBox(0.02, 0.03, 1.8, 0.012, chrome, side * 0.753, 0.225, -0.25, 1));
  }

  const wx = 0.754;
  const frontWin = [
    [0.42, 0.235],
    [0.02, 0.605],
    [-0.27, 0.605],
    [-0.27, 0.235],
  ];
  const rearWin = [
    [-0.36, 0.235],
    [-0.36, 0.602],
    [-0.58, 0.602],
    [-1.25, 0.27],
    [-1.25, 0.235],
  ];
  for (const side of [-1, 1]) {
    group.add(sideShape(frontWin, glass, side * wx));
    group.add(sideShape(rearWin, glass, side * wx));
  }
  group.add(
    quad(
      [
        [-0.64, 0.27, 0.675],
        [0.64, 0.27, 0.675],
        [0.52, 0.73, 0.055],
        [-0.52, 0.73, 0.055],
      ],
      glass
    )
  );
  group.add(
    quad(
      [
        [-0.63, 0.265, -1.63],
        [0.63, 0.265, -1.63],
        [0.5, 0.728, -0.725],
        [-0.5, 0.728, -0.725],
      ],
      glass
    )
  );

  // Matte black twin stripes on roof, bonnet and boot lid
  for (const side of [-1, 1]) {
    group.add(RBox(0.17, 0.012, 0.53, 0.006, trim, side * 0.14, 0.706, -0.3, 1));
    const hoodStripe = RBox(0.17, 0.012, 1.3, 0.006, trim, side * 0.36, 0.195, 1.25, 1);
    hoodStripe.rotation.x = 0.052;
    group.add(hoodStripe);
    const bootStripe = RBox(0.17, 0.012, 0.42, 0.006, trim, side * 0.14, 0.248, -2.0, 1);
    bootStripe.rotation.x = -0.03;
    group.add(bootStripe);
  }
  addCabinInterior(group, { seatMat, dashMat, trim, chrome }, {
    floorY: 0.19, seatZ: -0.2, seatX: 0.37, dashZ: 0.52, dashY: 0.42, width: 1.3, wheelX: 0.37, wheelY: 0.45, wheelZ: 0.3,
  });

  // Hood scoop
  const scoop = RBox(0.6, 0.14, 1.0, 0.045, carbon, 0, 0.26, 1.08);
  scoop.rotation.x = 0.04;
  group.add(scoop);
  group.add(RBox(0.5, 0.085, 0.08, 0.03, trim, 0, 0.255, 1.585));
  group.add(RBox(0.08, 0.025, 0.08, 0.015, chrome, 0.45, 0.19, 1.88, 1));
  group.add(RBox(0.08, 0.025, 0.08, 0.015, chrome, -0.45, 0.19, 1.88, 1));

  // Lower front
  group.add(RBox(1.94, 0.045, 0.38, 0.025, carbon, 0, -0.352, 2.2));
  group.add(RBox(0.86, 0.18, 0.06, 0.035, trim, 0, 0.0, 2.405));
  group.add(RBox(1.2, 0.15, 0.06, 0.035, trim, 0, -0.2, 2.37));
  group.add(RBox(1.72, 0.065, 0.07, 0.025, chrome, 0, -0.115, 2.425));
  // Lower grille bars
  group.add(RBox(1.06, 0.014, 0.03, 0.007, chrome, 0, -0.17, 2.404, 1));
  group.add(RBox(1.06, 0.014, 0.03, 0.007, chrome, 0, -0.23, 2.4, 1));
  for (const gx of [-0.42, -0.21, 0, 0.21, 0.42]) {
    group.add(RBox(0.02, 0.13, 0.028, 0.006, trim, gx, -0.2, 2.406, 1));
  }
  const badge = cylinderZ(0.07, 0.07, 0.035, chrome, 0, 0.0, 2.445, 16);
  group.add(badge);

  // Quad round headlights
  for (const side of [-1, 1]) {
    for (const [lx, r] of [[0.48, 0.105], [0.72, 0.1]]) {
      group.add(cylinderZ(r + 0.03, r + 0.03, 0.09, trim, side * lx, 0.055, 2.36, 20));
      group.add(cylinderZ(r + 0.012, r + 0.012, 0.02, chrome, side * lx, 0.055, 2.412, 20));
      group.add(cylinderZ(r - 0.012, r - 0.012, 0.025, headMat, side * lx, 0.055, 2.42, 20));
    }
    group.add(RBox(0.12, 0.035, 0.04, 0.012, amberMat, side * 0.88, -0.05, 2.33, 1));
    group.add(RBox(0.075, 0.1, 1.75, 0.03, carbon, side * (half - 0.008), -0.31, 0.02));
    group.add(RBox(0.025, 0.085, 0.84, 0.03, trim, side * (half + 0.002), -0.13, -0.74));
    // Door shut lines, chrome handle and side marker
    group.add(RBox(0.012, 0.32, 0.014, 0.006, trim, side * (half + 0.003), -0.065, 0.82, 1));
    group.add(RBox(0.012, 0.32, 0.014, 0.006, trim, side * (half + 0.003), -0.065, -0.52, 1));
    group.add(RBox(0.022, 0.03, 0.16, 0.01, chrome, side * (half + 0.014), 0.085, -0.34, 1));
    group.add(RBox(0.018, 0.04, 0.1, 0.01, amberMat, side * (half + 0.006), 0.02, 0.88, 1));
  }
  // Fuel filler cap on the left rear quarter
  group.add(cylinderX(0.07, 0.07, 0.018, paintDark, half + 0.003, 0.1, -1.7, 16));
  group.add(cylinderX(0.062, 0.062, 0.024, chrome, half + 0.008, 0.1, -1.7, 16));

  addMirrors(group, paint, 0.975, 0.265, 0.4, trim);

  // Rear wing + lip
  const blade = RBox(1.72, 0.05, 0.34, 0.025, carbon, 0, 0.46, -2.14);
  blade.rotation.x = -0.08;
  group.add(blade);
  for (const side of [-1, 1]) {
    group.add(RBox(0.05, 0.24, 0.15, 0.02, carbon, side * 0.6, 0.33, -2.13));
    group.add(RBox(0.038, 0.13, 0.4, 0.015, carbon, side * 0.86, 0.47, -2.14));
  }

  // Tail panel
  group.add(RBox(1.76, 0.24, 0.055, 0.03, trim, 0, 0.055, -2.402));
  for (const side of [-1, 1]) {
    for (const off of [0.56, 0.69, 0.82]) {
      group.add(RBox(0.085, 0.165, 0.035, 0.018, tailMat, side * off, 0.06, -2.435, 1));
    }
    group.add(RBox(0.13, 0.035, 0.03, 0.01, reverseMat, side * 0.6, -0.055, -2.436, 1));
  }
  group.add(RBox(1.8, 0.065, 0.07, 0.025, chrome, 0, -0.135, -2.44));
  addPlate(group, spec.plate, -0.055, -2.447, true);
  group.add(RBox(1.6, 0.085, 0.2, 0.025, carbon, 0, -0.3, -2.335));
  for (const fx of [-0.5, -0.17, 0.17, 0.5]) {
    group.add(box(0.028, 0.1, 0.18, carbon, fx, -0.305, -2.35));
  }
  addExhaust(group, 0.46, -0.27, -2.4, 0.062, chrome, trim);
  addExhaust(group, -0.46, -0.27, -2.4, 0.062, chrome, trim);

  // Front wipers resting on the windscreen and a low roof fin
  const bw1 = RBox(0.6, 0.022, 0.03, 0.01, trim, 0.16, 0.335, 0.56, 1);
  bw1.rotation.x = 0.64;
  bw1.rotation.z = 0.2;
  group.add(bw1);
  const bw2 = RBox(0.48, 0.022, 0.03, 0.01, trim, -0.24, 0.405, 0.42, 1);
  bw2.rotation.x = 0.64;
  bw2.rotation.z = -0.16;
  group.add(bw2);
  const fin = RBox(0.035, 0.07, 0.2, 0.018, paintDark, 0, 0.695, -0.52, 1);
  fin.rotation.x = -0.25;
  group.add(fin);

  addSideDecals(group, spec, half, -0.035, -0.15, 0.46);
}

/* ==========================================================================
   VIPERA SV — mid-engine supercar
   ========================================================================== */

function buildVipera(group, m) {
  const { paint, paintDark, glass, trim, carbon, chrome, headMat, tailMat, reverseMat, amberMat, whiteTrim, seatMat, dashMat } = m;
  const spec = m.spec;
  const width = 1.98;
  const half = width / 2;
  const wheelZFront = 1.42;
  const wheelZRear = -1.22;
  const archR = 0.45;
  const archY = -0.25;
  const bottom = -0.34;

  const topOutline = [
    [-2.22, bottom],
    [-2.28, -0.14],
    [-2.26, 0.06],
    [-2.16, 0.2],
    [-1.9, 0.255],
    [-1.25, 0.28],
    [-0.55, 0.26],
    [0.2, 0.2],
    [0.78, 0.175],
    [1.3, 0.115],
    [1.82, 0.035],
    [2.14, -0.04],
    [2.26, -0.14],
    [2.18, -0.28],
    [2.02, bottom],
  ];
  const body = new THREE.Mesh(
    makeLowerBody(topOutline, {
      rearZ: -2.22, frontZ: 2.02, wheelZFront, wheelZRear, archR, archY, bottom, width, bevel: 0.045,
    }),
    paint
  );
  body.castShadow = true;
  group.add(body);
  for (const fl of [
    ...archFlare(wheelZFront, archR, archY, bottom, half, paint, 0.05),
    ...archFlare(wheelZRear, archR, archY, bottom, half, paint, 0.055),
  ]) group.add(fl);

  // Teardrop greenhouse: roof slab, pillars and glass
  const roofOutline = [
    [-0.72, 0.555],
    [-0.6, 0.602],
    [0.04, 0.604],
    [0.2, 0.56],
    [0.16, 0.5],
    [-0.62, 0.5],
  ];
  const roof = new THREE.Mesh(extrudeProfile(roofOutline, 1.36, 0.03, 3), paint);
  roof.castShadow = true;
  group.add(roof);
  const wx = 0.675;
  for (const side of [-1, 1]) {
    beam(group, [side * 0.61, 0.215, 0.9], [side * 0.53, 0.585, 0.22], 0.07, 0.06, paint, 0.022);
    beam(group, [side * 0.52, 0.57, -0.64], [side * 0.64, 0.265, -1.17], 0.12, 0.075, paint, 0.03);
    beam(group, [side * 0.675, 0.24, -0.27], [side * 0.66, 0.53, -0.27], 0.055, 0.05, trim, 0.014);
    beam(group, [side * 0.66, 0.565, 0.16], [side * 0.65, 0.562, -0.66], 0.065, 0.05, paint, 0.018);
    group.add(sideShape([[0.66, 0.2], [0.2, 0.548], [-0.21, 0.548], [-0.21, 0.2]], glass, side * wx));
    group.add(sideShape([[-0.3, 0.2], [-0.3, 0.545], [-0.44, 0.545], [-0.92, 0.3], [-0.92, 0.2]], glass, side * wx));
    group.add(RBox(0.02, 0.028, 1.4, 0.01, chrome, side * 0.678, 0.185, -0.15, 1));
  }
  group.add(quad([[-0.58, 0.235, 0.9], [0.58, 0.235, 0.9], [0.49, 0.632, 0.22], [-0.49, 0.632, 0.22]], glass));
  group.add(quad([[-0.5, 0.31, -1.12], [0.5, 0.31, -1.12], [0.43, 0.6, -0.64], [-0.43, 0.6, -0.64]], glass));
  addCabinInterior(group, { seatMat, dashMat, trim, chrome }, {
    floorY: 0.195, seatZ: -0.2, seatX: 0.35, dashZ: 0.72, dashY: 0.36, width: 1.16, wheelX: 0.35, wheelY: 0.38, wheelZ: 0.45,
  });

  // Side skirts, intakes, door lines
  for (const side of [-1, 1]) {
    group.add(RBox(0.09, 0.1, 1.72, 0.03, carbon, side * (half - 0.02), -0.3, 0.06));
    group.add(RBox(0.035, 0.1, 0.5, 0.02, carbon, side * (half - 0.005), -0.17, -0.86));
    // Deep side air intake ahead of the rear wheel
    group.add(RBox(0.06, 0.2, 0.42, 0.04, trim, side * (half - 0.012), 0.07, -0.62));
    group.add(RBox(0.03, 0.03, 0.44, 0.014, paintDark, side * (half + 0.012), 0.17, -0.62));
    group.add(RBox(0.022, 0.16, 0.035, 0.01, carbon, side * (half + 0.014), 0.07, -0.79, 1));
    group.add(RBox(0.022, 0.16, 0.035, 0.01, carbon, side * (half + 0.014), 0.07, -0.45, 1));
    group.add(RBox(0.022, 0.16, 0.035, 0.01, carbon, side * (half + 0.014), 0.07, -0.62, 1));
    // Door shut lines and handle
    group.add(RBox(0.012, 0.3, 0.014, 0.006, trim, side * (half + 0.004), -0.06, 0.76, 1));
    group.add(RBox(0.012, 0.3, 0.014, 0.006, trim, side * (half + 0.004), -0.06, -0.3, 1));
    group.add(RBox(0.02, 0.026, 0.15, 0.01, trim, side * (half + 0.012), 0.09, -0.16, 1));
    // Lower vent blade behind the front wheel
    group.add(RBox(0.025, 0.06, 0.28, 0.015, carbon, side * (half + 0.006), -0.16, 0.9));
  }

  // Front splitter, canards and intakes
  group.add(RBox(1.94, 0.045, 0.38, 0.025, carbon, 0, -0.352, 2.08));
  for (const side of [-1, 1]) {
    group.add(RBox(0.07, 0.09, 0.28, 0.02, carbon, side * (half - 0.035), -0.295, 2.04));
    group.add(RBox(0.44, 0.16, 0.06, 0.03, trim, side * 0.63, -0.17, 2.2));
    group.add(RBox(0.025, 0.14, 0.04, 0.012, carbon, side * 0.5, -0.17, 2.225, 1));
    group.add(RBox(0.025, 0.14, 0.04, 0.012, carbon, side * 0.72, -0.17, 2.215, 1));
    // Swept LED headlights
    const housing = RBox(0.44, 0.085, 0.075, 0.03, trim, side * 0.62, 0.045, 2.11);
    housing.rotation.y = side * 0.3;
    group.add(housing);
    const lamp = RBox(0.38, 0.045, 0.065, 0.018, headMat, side * 0.625, 0.048, 2.14);
    lamp.rotation.y = side * 0.3;
    group.add(lamp);
    group.add(cylinderZ(0.036, 0.036, 0.03, headMat, side * 0.5, 0.05, 2.165, 12));
    group.add(cylinderZ(0.036, 0.036, 0.03, headMat, side * 0.68, 0.052, 2.15, 12));
    // Vertical daytime light blade on the fender corner
    const drl = RBox(0.045, 0.12, 0.03, 0.012, headMat, side * 0.845, 0.01, 2.02, 1);
    drl.rotation.y = side * 0.45;
    group.add(drl);
  }
  group.add(RBox(0.52, 0.1, 0.06, 0.025, trim, 0, -0.19, 2.25));
  group.add(RBox(0.16, 0.03, 0.03, 0.01, chrome, 0, -0.06, 2.268, 1));
  // Bonnet vents (dark recesses) and creases
  for (const side of [-1, 1]) {
    const vent = RBox(0.28, 0.022, 0.36, 0.01, trim, side * 0.42, 0.13, 1.42, 1);
    vent.rotation.x = -0.115;
    group.add(vent);
    const crease = RBox(0.025, 0.012, 1.05, 0.006, paintDark, side * 0.72, 0.1, 1.5, 1);
    crease.rotation.x = -0.14;
    group.add(crease);
  }
  // Wipers and side mirrors
  const vw1 = RBox(0.52, 0.02, 0.028, 0.01, trim, 0.14, 0.3, 0.8, 1);
  vw1.rotation.x = 0.53;
  vw1.rotation.z = 0.2;
  group.add(vw1);
  const vw2 = RBox(0.42, 0.02, 0.028, 0.01, trim, -0.26, 0.305, 0.8, 1);
  vw2.rotation.x = 0.53;
  vw2.rotation.z = -0.16;
  group.add(vw2);
  addMirrors(group, paint, 1.005, 0.28, 0.62, trim);

  // Roof air scoop
  group.add(RBox(0.26, 0.11, 0.44, 0.04, paintDark, 0, 0.655, -0.16));
  group.add(RBox(0.18, 0.06, 0.05, 0.02, trim, 0, 0.655, 0.05, 1));

  // Engine deck louvres
  for (let i = 0; i < 6; i++) {
    const slat = RBox(0.88 - i * 0.025, 0.02, 0.075, 0.01, trim, 0, 0.3 - i * 0.006, -1.16 - i * 0.14);
    slat.rotation.x = -0.07;
    group.add(slat);
  }

  // Low rear wing
  const blade = RBox(1.74, 0.045, 0.3, 0.02, carbon, 0, 0.5, -2.02);
  blade.rotation.x = -0.1;
  group.add(blade);
  for (const side of [-1, 1]) {
    group.add(RBox(0.05, 0.22, 0.14, 0.02, carbon, side * 0.55, 0.37, -1.98));
    group.add(RBox(0.035, 0.13, 0.36, 0.015, carbon, side * 0.88, 0.5, -2.02));
  }

  // Tail: light bar, wrap lamps, mesh and plate
  group.add(RBox(1.82, 0.13, 0.055, 0.03, trim, 0, 0.075, -2.265));
  group.add(RBox(1.62, 0.05, 0.035, 0.016, tailMat, 0, 0.105, -2.297));
  for (const side of [-1, 1]) {
    group.add(RBox(0.075, 0.14, 0.04, 0.016, tailMat, side * 0.845, 0.03, -2.255));
    group.add(RBox(0.15, 0.03, 0.03, 0.01, reverseMat, side * 0.32, -0.03, -2.302, 1));
    group.add(RBox(0.09, 0.035, 0.03, 0.01, amberMat, side * 0.54, -0.03, -2.302, 1));
  }
  addPlate(group, spec.plate, -0.085, -2.305, true);
  for (let i = -3; i <= 3; i++) {
    group.add(RBox(0.018, 0.12, 0.03, 0.006, carbon, i * 0.2, 0.0, -2.292, 1));
  }

  // Diffuser and twin centre exhausts
  group.add(RBox(1.78, 0.1, 0.26, 0.025, carbon, 0, -0.3, -2.22));
  for (const fx of [-0.66, -0.44, -0.22, 0, 0.22, 0.44, 0.66]) {
    group.add(box(0.026, 0.12, 0.25, carbon, fx, -0.3, -2.24));
  }
  addExhaust(group, 0.115, -0.265, -2.29, 0.062, chrome, trim);
  addExhaust(group, -0.115, -0.265, -2.29, 0.062, chrome, trim);

  addSideDecals(group, spec, half, -0.03, 0.18, 0.4);
}

/* ==========================================================================
   CALLA 500 — lightweight classic roadster
   ========================================================================== */

function buildCalla(group, m) {
  const { paint, paintDark, glass, trim, carbon, chrome, headMat, tailMat, reverseMat, amberMat, whiteTrim, seatMat, dashMat } = m;
  const spec = m.spec;
  const width = 1.72;
  const half = width / 2;
  const wheelZFront = 1.18;
  const wheelZRear = -1.16;
  const archR = 0.42;
  const archY = -0.24;
  const bottom = -0.3;

  const topOutline = [
    [-1.94, bottom],
    [-2.0, -0.13],
    [-1.96, 0.02],
    [-1.84, 0.13],
    [-1.5, 0.16],
    [-0.9, 0.15],
    [-0.3, 0.13],
    [0.3, 0.12],
    [0.85, 0.125],
    [1.32, 0.11],
    [1.72, 0.075],
    [1.92, 0.01],
    [1.99, -0.09],
    [1.93, -0.22],
    [1.8, bottom],
  ];
  const body = new THREE.Mesh(
    makeLowerBody(topOutline, {
      rearZ: -1.94, frontZ: 1.8, wheelZFront, wheelZRear, archR, archY, bottom, width, bevel: 0.045,
    }),
    paint
  );
  body.castShadow = true;
  group.add(body);
  for (const fl of [
    ...archFlare(wheelZFront, archR, archY, bottom, half, paint, 0.04),
    ...archFlare(wheelZRear, archR, archY, bottom, half, paint, 0.04),
  ]) group.add(fl);

  // Open cockpit: dark tub and body-coloured coaming rails
  group.add(RBox(1.14, 0.04, 0.92, 0.015, seatMat, 0, 0.13, -0.02));
  for (const side of [-1, 1]) {
    group.add(RBox(0.1, 0.065, 1.0, 0.03, paint, side * 0.57, 0.155, -0.02));
    group.add(RBox(0.08, 0.1, 0.34, 0.035, paint, side * 0.6, 0.135, 0.55));
  }

  // Bucket seats, dashboard and steering wheel
  for (const side of [-1, 1]) {
    const x = side * 0.31;
    group.add(RBox(0.42, 0.12, 0.5, 0.05, seatMat, x, 0.215, -0.06));
    group.add(RBox(0.07, 0.15, 0.44, 0.03, seatMat, x + side * 0.18, 0.25, -0.06, 1));
    group.add(RBox(0.07, 0.15, 0.44, 0.03, seatMat, x - side * 0.18, 0.25, -0.06, 1));
    const back = RBox(0.42, 0.32, 0.12, 0.05, seatMat, x, 0.32, -0.34);
    back.rotation.x = -0.2;
    group.add(back);
  }
  group.add(RBox(1.24, 0.12, 0.22, 0.04, dashMat, 0, 0.27, 0.36));
  group.add(RBox(0.3, 0.08, 0.14, 0.03, trim, 0.31, 0.345, 0.3));
  const sw = new THREE.Group();
  sw.add(new THREE.Mesh(new THREE.TorusGeometry(0.15, 0.02, 8, 22), trim));
  sw.add(cylinderZ(0.045, 0.045, 0.05, chrome, 0, 0, 0, 12));
  const spGeo = new THREE.BoxGeometry(0.028, 0.14, 0.02);
  spGeo.translate(0, 0.07, 0);
  for (const rot of [Math.PI / 2, Math.PI, -Math.PI / 2]) {
    const spoke = new THREE.Mesh(spGeo, chrome);
    spoke.rotation.z = rot;
    sw.add(spoke);
  }
  sw.position.set(0.31, 0.41, 0.16);
  sw.rotation.x = 0.55;
  group.add(sw);
  beam(group, [0.31, 0.39, 0.1], [0.31, 0.3, 0.32], 0.04, 0.04, dashMat, 0.012);

  // Windscreen: raked glass with a chrome frame
  group.add(quad([[-0.62, 0.16, 0.52], [0.62, 0.16, 0.52], [0.55, 0.45, 0.38], [-0.55, 0.45, 0.38]], glass));
  for (const side of [-1, 1]) {
    beam(group, [side * 0.625, 0.15, 0.525], [side * 0.555, 0.455, 0.38], 0.035, 0.035, chrome, 0.012);
  }
  beam(group, [-0.56, 0.458, 0.378], [0.56, 0.458, 0.378], 0.04, 0.04, chrome, 0.014);
  const cw1 = RBox(0.3, 0.018, 0.025, 0.008, trim, 0.18, 0.18, 0.5, 1);
  cw1.rotation.x = 0.5;
  group.add(cw1);
  const cw2 = RBox(0.26, 0.018, 0.025, 0.008, trim, -0.16, 0.19, 0.49, 1);
  cw2.rotation.x = 0.5;
  group.add(cw2);

  // Rear deck humps, folded soft top and chrome roll hoops
  for (const side of [-1, 1]) {
    const hump = RBox(0.36, 0.2, 0.66, 0.095, paint, side * 0.34, 0.2, -0.86);
    hump.rotation.x = -0.06;
    group.add(hump);
  }
  group.add(RBox(1.0, 0.09, 0.22, 0.04, trim, 0, 0.2, -0.6));
  const hoopGeo = new THREE.TorusGeometry(0.15, 0.02, 6, 16, Math.PI);
  for (const side of [-1, 1]) {
    const hoop = new THREE.Mesh(hoopGeo, chrome);
    hoop.position.set(side * 0.31, 0.24, -0.46);
    group.add(hoop);
  }

  // Bonnet stripe and creases
  const stripe = RBox(0.2, 0.012, 1.42, 0.006, whiteTrim, 0, 0.128, 0.98, 1);
  stripe.rotation.x = 0.06;
  group.add(stripe);
  for (const side of [-1, 1]) {
    const crease = RBox(0.03, 0.012, 1.1, 0.006, paintDark, side * 0.4, 0.128, 1.02, 1);
    crease.rotation.x = 0.06;
    group.add(crease);
  }

  // Chrome side trim, door lines, handles and round mirrors
  for (const side of [-1, 1]) {
    group.add(RBox(0.016, 0.03, 1.55, 0.01, chrome, side * (half + 0.004), 0.03, -0.1, 1));
    group.add(RBox(0.012, 0.25, 0.014, 0.006, trim, side * (half + 0.003), -0.02, 0.62, 1));
    group.add(RBox(0.012, 0.25, 0.014, 0.006, trim, side * (half + 0.003), -0.02, -0.38, 1));
    group.add(RBox(0.026, 0.028, 0.14, 0.01, chrome, side * (half + 0.014), 0.075, -0.2, 1));
    group.add(RBox(0.12, 0.04, 0.05, 0.018, chrome, side * (half + 0.025), 0.19, 0.42, 1));
    group.add(cylinderZ(0.065, 0.065, 0.1, chrome, side * (half + 0.055), 0.235, 0.42, 14));
  }
  // Fuel filler cap on the left front of the rear arch
  group.add(cylinderX(0.062, 0.062, 0.02, chrome, half + 0.006, 0.085, -0.64, 16));

  // Front: chrome bumper, oval grille, fender-mounted round headlights
  group.add(RBox(1.5, 0.075, 0.09, 0.035, chrome, 0, -0.17, 2.0));
  for (const side of [-1, 1]) {
    group.add(RBox(0.06, 0.15, 0.1, 0.025, chrome, side * 0.42, -0.16, 2.01));
    group.add(cylinderZ(0.2, 0.2, 0.14, paint, side * 0.55, 0.055, 1.88, 22));
    group.add(cylinderZ(0.17, 0.17, 0.035, chrome, side * 0.55, 0.055, 1.96, 22));
    group.add(cylinderZ(0.145, 0.145, 0.03, headMat, side * 0.55, 0.055, 1.972, 22));
    group.add(RBox(0.13, 0.045, 0.05, 0.02, amberMat, side * 0.68, -0.075, 1.93, 1));
  }
  group.add(RBox(0.8, 0.22, 0.06, 0.085, chrome, 0, -0.03, 1.965));
  group.add(RBox(0.7, 0.15, 0.065, 0.06, trim, 0, -0.03, 1.985));
  for (const gy of [-0.075, -0.03, 0.015]) {
    group.add(RBox(0.64, 0.016, 0.03, 0.008, chrome, 0, gy, 2.012, 1));
  }
  group.add(RBox(0.14, 0.05, 0.03, 0.015, chrome, 0, -0.03, 2.02, 1));

  // Rear: chrome bumper, round lamps, boot rack, plate and exhaust
  group.add(RBox(1.5, 0.075, 0.09, 0.035, chrome, 0, -0.15, -2.0));
  for (const side of [-1, 1]) {
    group.add(RBox(0.06, 0.14, 0.1, 0.025, chrome, side * 0.42, -0.14, -2.01));
    for (const [lx, r, mat] of [[0.5, 0.07, tailMat], [0.67, 0.058, tailMat], [0.36, 0.04, reverseMat]]) {
      group.add(cylinderZ(r + 0.022, r + 0.022, 0.06, chrome, side * lx, 0.05, -1.955, 16));
      group.add(cylinderZ(r, r, 0.03, mat, side * lx, 0.05, -1.985, 16));
    }
    group.add(RBox(0.1, 0.035, 0.04, 0.012, amberMat, side * 0.76, -0.04, -1.93, 1));
  }
  addPlate(group, spec.plate, -0.055, -2.02, true);
  for (const ry of [0.2, 0.235]) {
    group.add(RBox(0.72, 0.022, 0.03, 0.01, chrome, 0, ry, -1.66, 1));
  }
  for (const side of [-1, 1]) {
    group.add(RBox(0.03, 0.06, 0.03, 0.01, chrome, side * 0.3, 0.18, -1.66, 1));
    group.add(RBox(0.03, 0.06, 0.03, 0.01, chrome, side * 0.3, 0.18, -1.5, 1));
  }
  addExhaust(group, 0.46, -0.255, -1.985, 0.056, chrome, trim);

  addSideDecals(group, spec, half, 0.0, -0.02, 0.36);
}
