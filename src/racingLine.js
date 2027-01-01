import * as THREE from 'three';

/**
 * Optional driving aid: a coloured line on the road showing a smooth line
 * through the next corner, coloured green (flat out), amber (lift) or red
 * (brake). Only a window ahead of the car is drawn (about 80 m).
 */
export class RacingLine {
  constructor(scene, track) {
    this.track = track;
    this.mesh = null;
    this.samples = 0;
    this.length = track && Number.isFinite(track.length) ? track.length : 0;
    this.aheadMeters = 80;
    this._build(scene);
  }

  _build(scene) {
    const track = this.track;
    if (!track || !track.points || !track.lefts || !this.length) return;
    const n = track.sampleCount || track.points.length;
    const startIdx = Number.isFinite(track.startIndex) ? Math.round(track.startIndex) : 0;
    const curvatures = track.curvatures || [];
    const segLen = this.length / n;
    const extra = Math.max(8, Math.min(n, Math.ceil(this.aheadMeters / Math.max(segLen, 0.5)) + 3));
    const totalSeg = n + extra;
    this.samples = n;
    this.extra = extra;

    // Smooth the signed curvature so the line flows through corners instead of
    // snapping at each sample, then shift it toward the inside of the corner.
    const smoothed = new Float32Array(totalSeg);
    const offsets = new Float32Array(totalSeg);
    const rawCurv = (i) => {
      if (!curvatures.length) return 0;
      const idx = ((startIdx + i) % n + n) % n;
      return Number(curvatures[idx]) || 0;
    };
    for (let i = 0; i < totalSeg; i++) {
      const k = ((i % n) + n) % n;
      let sum = 0;
      let count = 0;
      for (let d = -4; d <= 4; d++) {
        sum += rawCurv(k + d);
        count += 1;
      }
      smoothed[i] = sum / count;
    }
    for (let i = 0; i < totalSeg; i++) {
      offsets[i] = Math.max(-2.8, Math.min(2.8, smoothed[i] * 95));
    }

    const positions = new Float32Array(totalSeg * 6 * 3);
    const colors = new Float32Array(totalSeg * 6 * 3);
    const green = new THREE.Color(0x5df2a4);
    const amber = new THREE.Color(0xffb347);
    const red = new THREE.Color(0xff5346);
    const col = new THREE.Color();
    const halfW = 0.24;
    const y = 0.055;

    const pointAt = (i, side) => {
      const k = ((i % n) + n) % n;
      const s = (k / n) * this.length + (i >= n ? this.length : 0) * Math.floor(i / n);
      const pose = track.poseFromStart(s, offsets[i]);
      const lx = Math.cos(pose.yaw);
      const lz = -Math.sin(pose.yaw);
      return { x: pose.x + lx * side * halfW, z: pose.z + lz * side * halfW };
    };

    for (let i = 0; i < totalSeg; i++) {
      const aL = pointAt(i, 1);
      const aR = pointAt(i, -1);
      const bL = pointAt(i + 1, 1);
      const bR = pointAt(i + 1, -1);
      const o = i * 6 * 3;
      const verts = [
        aL.x, y, aL.z,
        bL.x, y, bL.z,
        bR.x, y, bR.z,
        aL.x, y, aL.z,
        bR.x, y, bR.z,
        aR.x, y, aR.z,
      ];
      for (let v = 0; v < 6; v++) {
        positions[o + v * 3] = verts[v * 3];
        positions[o + v * 3 + 1] = verts[v * 3 + 1];
        positions[o + v * 3 + 2] = verts[v * 3 + 2];
      }
      // Colour by the tightest curvature just ahead of this segment.
      let worst = 0;
      for (let d = 0; d < 14; d++) {
        const c = Math.abs(smoothed[Math.min(totalSeg - 1, i + d)]);
        if (c > worst) worst = c;
      }
      const sev = Math.max(0, Math.min(1, worst * 150));
      if (sev > 0.66) col.copy(red);
      else if (sev > 0.32) col.copy(amber);
      else col.copy(green);
      for (let v = 0; v < 6; v++) {
        colors[o + v * 3] = col.r;
        colors[o + v * 3 + 1] = col.g;
        colors[o + v * 3 + 2] = col.b;
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
    const mat = new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.name = 'racing-line';
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
    this.mesh.visible = false;
    scene.add(this.mesh);
  }

  setVisible(visible) {
    if (this.mesh) this.mesh.visible = !!visible;
  }

  /** Show the window of line ahead of a lap-relative distance (metres). */
  update(progressMeters, visible) {
    if (!this.mesh) return;
    if (!visible) {
      this.mesh.visible = false;
      return;
    }
    this.mesh.visible = true;
    const n = this.samples;
    const wrapped = ((progressMeters % this.length) + this.length) % this.length;
    const startSeg = Math.floor((wrapped / this.length) * n) % n;
    const countSeg = Math.max(2, this.extra - 2);
    this.mesh.geometry.setDrawRange(startSeg * 6, countSeg * 6);
  }
}
