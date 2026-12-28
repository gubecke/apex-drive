import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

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

  const rimR = R * 0.64;
  const faceX = side * (w / 2 - 0.058);

  // Rim barrel
  const barrel = new THREE.Mesh(
    new THREE.CylinderGeometry(rimR, rimR, w - 0.1, 28, 1, true),
    shared.rim
  );
  barrel.rotation.z = Math.PI / 2;
  g.add(barrel);

  // Outer lip
  const lipGeo = new THREE.TorusGeometry(rimR, 0.03, 8, 30);
  lipGeo.rotateY(Math.PI / 2);
  const lipMat = styleCfg.lip !== undefined ? shared.lip : shared.rim;
  for (const s of [-1, 1]) {
    const lip = new THREE.Mesh(lipGeo, lipMat);
    lip.position.x = s * (w / 2 - 0.048);
    g.add(lip);
  }

  // Brake disc
  const disc = new THREE.Mesh(
    new THREE.CylinderGeometry(R * 0.5, R * 0.5, 0.035, 26, 1, false),
    shared.brakeDisc
  );
  disc.rotation.z = Math.PI / 2;
  disc.position.x = side * (w * 0.06);
  g.add(disc);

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
  g.add(spokes);

  // Hub + centre cap
  const hub = cylinderX(R * 0.2, R * 0.2, 0.075, shared.rim, faceX, 0, 0, 18);
  g.add(hub);
  const cap = cylinderX(R * 0.085, R * 0.085, 0.03, styleCfg.capMat || shared.dark, faceX + side * 0.045, 0, 0, 14);
  g.add(cap);

  g.traverse((child) => {
    if (child.isMesh) {
      child.castShadow = child !== disc;
    }
  });

  // Brake caliper (kept outside the spinning group)
  const caliper = RBox(0.055, R * 0.4, R * 0.24, 0.025, shared.caliper, side * (w * 0.12), R * 0.37, 0.02, 1);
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
    opacity: 0.94,
    side: THREE.DoubleSide,
  });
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

  const shared = {
    tire: new THREE.MeshStandardMaterial({ color: 0x0e0f12, roughness: 0.93, metalness: 0.0 }),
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
    pivot.add(spin);
    pivot.add(caliper);
    group.add(pivot);
    wheels.push({ pivot, spin, radius, isFront, side, z });
  }

  if (spec.kind === 'falcon') buildFalcon(group, { paint, paintDark, glass, trim, carbon, chrome, headMat, tailMat, reverseMat, amberMat, whiteTrim, spec });
  else if (spec.kind === 'vortex') buildVortex(group, { paint, paintDark, glass, trim, carbon, chrome, headMat, tailMat, reverseMat, amberMat, whiteTrim, spec });
  else buildBandit(group, { paint, paintDark, glass, trim, carbon, chrome, headMat, tailMat, reverseMat, amberMat, whiteTrim, spec });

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

/* ==========================================================================
   FALCON GT — front-engine grand tourer
   ========================================================================== */

function buildFalcon(group, m) {
  const { paint, paintDark, glass, trim, carbon, chrome, headMat, tailMat, reverseMat, amberMat, whiteTrim } = m;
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

  // Glasshouse
  const cabinOutline = [
    [-1.48, 0.15],
    [-1.4, 0.225],
    [-0.8, 0.575],
    [-0.64, 0.615],
    [0.02, 0.62],
    [0.1, 0.59],
    [0.74, 0.18],
    [0.82, 0.135],
  ];
  const cabin = new THREE.Mesh(extrudeProfile(cabinOutline, 1.42, 0.028, 3), paint);
  cabin.castShadow = true;
  group.add(cabin);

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

  // Side skirts and aero
  for (const side of [-1, 1]) {
    group.add(RBox(0.08, 0.1, 1.76, 0.03, carbon, side * (half - 0.015), -0.295, 0.0));
    // Side vent behind the front wheel
    const vent = RBox(0.03, 0.085, 0.4, 0.02, trim, side * (half + 0.004), -0.045, -0.62);
    vent.rotation.x = -0.22;
    group.add(vent);
    group.add(RBox(0.022, 0.025, 0.2, 0.01, chrome, side * (half + 0.012), 0.075, -0.18, 1));
    // Dark wheel-arch lip accent
    const lip = RBox(0.035, 0.065, 0.95, 0.025, carbon, side * (half + 0.002), -0.31, 0);
    lip.visible = false;
    group.add(lip);
  }

  const splitter = RBox(1.86, 0.04, 0.34, 0.022, carbon, 0, -0.342, 2.12);
  group.add(splitter);
  group.add(RBox(0.06, 0.11, 0.3, 0.02, carbon, half - 0.04, -0.29, 2.08));
  group.add(RBox(0.06, 0.11, 0.3, 0.02, carbon, -(half - 0.04), -0.29, 2.08));

  // Front fascia
  group.add(RBox(0.94, 0.115, 0.06, 0.03, trim, 0, -0.155, 2.305));
  group.add(RBox(0.32, 0.1, 0.055, 0.025, trim, 0.66, -0.155, 2.265));
  group.add(RBox(0.32, 0.1, 0.055, 0.025, trim, -0.66, -0.155, 2.265));
  group.add(RBox(0.16, 0.035, 0.03, 0.012, chrome, 0, 0.005, 2.326, 1));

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
  const { paint, paintDark, glass, trim, carbon, chrome, headMat, tailMat, reverseMat, amberMat, whiteTrim } = m;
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

  const cabinOutline = [
    [-1.97, 0.25],
    [-1.92, 0.35],
    [-1.15, 0.72],
    [-1.0, 0.765],
    [0.22, 0.765],
    [0.34, 0.73],
    [0.93, 0.245],
    [0.98, 0.22],
  ];
  const cabin = new THREE.Mesh(extrudeProfile(cabinOutline, 1.48, 0.028, 3), paint);
  cabin.castShadow = true;
  group.add(cabin);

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
  }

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

  addSideDecals(group, spec, half, -0.035, -0.05, 0.44);
}

/* ==========================================================================
   BANDIT V8 — old-school muscle
   ========================================================================== */

function buildBandit(group, m) {
  const { paint, paintDark, glass, trim, carbon, chrome, headMat, tailMat, reverseMat, amberMat, whiteTrim } = m;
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

  const cabinOutline = [
    [-1.58, 0.17],
    [-1.47, 0.25],
    [-0.74, 0.635],
    [-0.58, 0.675],
    [0.0, 0.68],
    [0.09, 0.645],
    [0.58, 0.2],
    [0.66, 0.17],
  ];
  const cabin = new THREE.Mesh(extrudeProfile(cabinOutline, 1.5, 0.028, 3), paint);
  cabin.castShadow = true;
  group.add(cabin);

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
  }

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

  addSideDecals(group, spec, half, -0.035, -0.15, 0.46);
}
