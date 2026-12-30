// Draw-call reduction: merge many small static meshes that share a material
// into one mesh. Car models, gates, the grandstand and the village are built
// from hundreds of little parts; each part used to cost one draw call (and one
// more in the shadow pass). Merging per material keeps the exact same shapes
// and materials while cutting the draw-call count by roughly 80-90%.
//
// Only plain static meshes are merged. InstancedMesh, Points, Sprites, lights
// and animated subtrees (skipped with the `skip` callback) stay untouched.

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const _inv = new THREE.Matrix4();
const _rel = new THREE.Matrix4();

/**
 * Merge plain meshes under `root` that share a material into single meshes
 * added to `root`. Returns the number of draw calls removed.
 *
 * @param {THREE.Object3D} root
 * @param {object} [options]
 * @param {(obj: THREE.Object3D) => boolean} [options.skip] return true to keep a subtree as it is
 * @param {string} [options.name] name for the merged meshes
 */
export function mergeStatic(root, { skip = null, name = '' } = {}) {
  if (!root) return 0;
  root.updateMatrixWorld(true);
  _inv.copy(root.matrixWorld).invert();

  const buckets = new Map();

  const walk = (parent) => {
    for (const child of parent.children.slice()) {
      if (skip && skip(child)) continue;
      const plainMesh =
        child.isMesh &&
        !child.isInstancedMesh &&
        !child.isSkinnedMesh &&
        !child.isBatchedMesh &&
        !Array.isArray(child.material) &&
        child.visible !== false &&
        child.children.length === 0 &&
        child.geometry &&
        child.geometry.attributes &&
        child.geometry.attributes.position;
      if (!plainMesh) {
        walk(child);
        continue;
      }
      const mat = child.material;
      const key = `${mat.uuid}|${child.renderOrder || 0}`;
      let b = buckets.get(key);
      if (!b) {
        b = {
          material: mat,
          renderOrder: child.renderOrder || 0,
          castShadow: false,
          receiveShadow: false,
          geos: [],
          meshes: [],
        };
        buckets.set(key, b);
      }
      const geo = child.geometry;
      const clone = geo.index ? geo.toNonIndexed() : geo.clone();
      _rel.multiplyMatrices(_inv, child.matrixWorld);
      clone.applyMatrix4(_rel);
      b.geos.push(clone);
      b.meshes.push(child);
      if (child.castShadow) b.castShadow = true;
      if (child.receiveShadow) b.receiveShadow = true;
    }
  };
  walk(root);

  let removed = 0;
  for (const b of buckets.values()) {
    if (b.meshes.length < 2) {
      // Nothing to merge: drop the temporary clone and keep the original mesh.
      for (const g of b.geos) g.dispose();
      continue;
    }
    const merged = mergeGeometries(b.geos, false);
    for (const g of b.geos) g.dispose();
    if (!merged) continue; // Incompatible attributes: leave the originals alone.
    merged.computeBoundingBox();
    merged.computeBoundingSphere();
    const mesh = new THREE.Mesh(merged, b.material);
    if (name) mesh.name = name;
    mesh.castShadow = b.castShadow;
    mesh.receiveShadow = b.receiveShadow;
    mesh.renderOrder = b.renderOrder;
    root.add(mesh);
    for (const m of b.meshes) {
      if (m.parent) m.parent.remove(m);
    }
    removed += b.meshes.length - 1;
  }
  return removed;
}
