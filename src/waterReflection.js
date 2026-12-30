import * as THREE from 'three';
import { clamp } from './utils.js';

// Planar reflection for the ocean: renders the scene from a camera mirrored
// across the water plane (y = planeY) into a linear HDR render target. The
// ocean shader then samples this texture with the projected texture matrix.
// The mirror maths follow three's Reflector (oblique near-plane clipping
// included), with extra guards so the extra render pass can never recurse.

const _cameraWorldPosition = new THREE.Vector3();
const _lookAtPosition = new THREE.Vector3();
const _rotationMatrix = new THREE.Matrix4();

export class PlanarReflection {
  constructor({
    planeY = -0.95,
    resolutionScale = 0.5,
    minWidth = 192,
    minHeight = 128,
    maxWidth = 1024,
    maxHeight = 512,
    clipBias = 0.003,
  } = {}) {
    this.planeY = planeY;
    this.resolutionScale = resolutionScale;
    this.minWidth = minWidth;
    this.minHeight = minHeight;
    this.maxWidth = maxWidth;
    this.maxHeight = maxHeight;
    this.clipBias = clipBias;

    this.enabled = true;
    this.updating = false;

    this.target = new THREE.WebGLRenderTarget(512, 320, {
      type: THREE.HalfFloatType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: true,
      stencilBuffer: false,
      generateMipmaps: false,
    });
    this.target.texture.name = 'OceanReflection';
    this.target.texture.wrapS = THREE.ClampToEdgeWrapping;
    this.target.texture.wrapT = THREE.ClampToEdgeWrapping;

    this.textureMatrix = new THREE.Matrix4();
    this.virtualCamera = new THREE.PerspectiveCamera();

    // Scratch objects (no per-frame allocations).
    this._normal = new THREE.Vector3(0, 1, 0);
    this._planePoint = new THREE.Vector3(0, planeY, 0);
    this._view = new THREE.Vector3();
    this._target = new THREE.Vector3();
    this._reflectorPlane = new THREE.Plane();
    this._clipPlane = new THREE.Vector4();
    this._q = new THREE.Vector4();
    this._bufferSize = new THREE.Vector2();
  }

  setSize(width, height) {
    const tw = clamp(Math.round(width * this.resolutionScale), this.minWidth, this.maxWidth);
    const th = clamp(Math.round(height * this.resolutionScale), this.minHeight, this.maxHeight);
    if (this.target.width !== tw || this.target.height !== th) {
      this.target.setSize(tw, th);
    }
  }

  // Render the mirrored scene. Returns true when the target was refreshed.
  // `hidden` is a list of objects that must not appear in the reflection
  // (the ocean surface itself, the foam ring, transparent particle clouds).
  update(renderer, scene, camera, hidden = []) {
    if (!this.enabled || this.updating) return false;
    if (!camera || !camera.isPerspectiveCamera || camera.position.y <= this.planeY + 0.05) {
      // Underwater or unsupported camera: keep the last texture, skip the pass.
      return false;
    }
    this.updating = true;
    try {
      // Keep the reflection target at half the drawing buffer, capped.
      renderer.getDrawingBufferSize(this._bufferSize);
      this.setSize(this._bufferSize.x, this._bufferSize.y);

      const vcam = this.virtualCamera;
      const normal = this._normal;
      const planePoint = this._planePoint;
      camera.updateMatrixWorld();
      _cameraWorldPosition.setFromMatrixPosition(camera.matrixWorld);

      // Mirror the camera position across the water plane.
      const view = this._view.subVectors(planePoint, _cameraWorldPosition);
      view.reflect(normal).negate();
      view.add(planePoint);

      // Mirror the forward direction to get the look-at target.
      _rotationMatrix.extractRotation(camera.matrixWorld);
      _lookAtPosition.set(0, 0, -1).applyMatrix4(_rotationMatrix).add(_cameraWorldPosition);
      const target = this._target.subVectors(planePoint, _lookAtPosition);
      target.reflect(normal).negate();
      target.add(planePoint);

      vcam.position.copy(view);
      vcam.up.set(0, 1, 0).applyMatrix4(_rotationMatrix).reflect(normal);
      vcam.lookAt(target);
      vcam.near = camera.near;
      vcam.far = camera.far;
      vcam.updateMatrixWorld();
      vcam.projectionMatrix.copy(camera.projectionMatrix);
      // The mirrored view is flipped horizontally, so is its projection offset.
      vcam.projectionMatrix.elements[8] *= -1;
      vcam.projectionMatrix.elements[12] *= -1;

      // Texture matrix: world position -> reflection texture UV (0..1, bias included).
      this.textureMatrix.set(
        0.5, 0.0, 0.0, 0.5,
        0.0, 0.5, 0.0, 0.5,
        0.0, 0.0, 0.5, 0.5,
        0.0, 0.0, 0.0, 1.0
      );
      this.textureMatrix.multiply(vcam.projectionMatrix);
      this.textureMatrix.multiply(vcam.matrixWorldInverse);

      // Oblique near plane: clip everything behind the water surface
      // (terrain below the sea, seabed, hidden geometry) from the mirror view.
      const reflectorPlane = this._reflectorPlane.setFromNormalAndCoplanarPoint(normal, planePoint);
      reflectorPlane.applyMatrix4(vcam.matrixWorldInverse);
      const clipPlane = this._clipPlane.set(
        reflectorPlane.normal.x,
        reflectorPlane.normal.y,
        reflectorPlane.normal.z,
        reflectorPlane.constant
      );
      const pm = vcam.projectionMatrix;
      const q = this._q;
      q.x = (Math.sign(clipPlane.x) + pm.elements[8]) / pm.elements[0];
      q.y = (Math.sign(clipPlane.y) + pm.elements[9]) / pm.elements[5];
      q.z = -1.0;
      q.w = (1.0 + pm.elements[10]) / pm.elements[14];
      clipPlane.multiplyScalar(2.0 / clipPlane.dot(q));
      pm.elements[2] = clipPlane.x;
      pm.elements[6] = clipPlane.y;
      pm.elements[10] = clipPlane.z + 1.0 - this.clipBias;
      pm.elements[14] = clipPlane.w;

      // Save renderer state.
      const prevTarget = renderer.getRenderTarget();
      const prevCubeFace = renderer.getActiveCubeFace ? renderer.getActiveCubeFace() : 0;
      const prevMipLevel = renderer.getActiveMipmapLevel ? renderer.getActiveMipmapLevel() : 0;
      const prevXr = renderer.xr ? renderer.xr.enabled : false;
      const prevShadowAuto = renderer.shadowMap ? renderer.shadowMap.autoUpdate : false;
      const prevShadowNeeds = renderer.shadowMap ? renderer.shadowMap.needsUpdate : false;

      // Hide the reflective surface and other non-reflecting objects.
      const prevVisibility = new Array(hidden.length);
      for (let i = 0; i < hidden.length; i++) {
        prevVisibility[i] = hidden[i].visible;
        hidden[i].visible = false;
      }

      if (renderer.xr) renderer.xr.enabled = false;
      if (renderer.shadowMap) {
        renderer.shadowMap.autoUpdate = false;
        // Do not consume a pending shadow update inside the mirror pass: the
        // main pass right after refreshes the shadow map once for both views.
        renderer.shadowMap.needsUpdate = false;
      }

      renderer.setRenderTarget(this.target);
      if (renderer.state && renderer.state.buffers && renderer.state.buffers.depth) {
        renderer.state.buffers.depth.setMask(true);
      }
      if (renderer.autoClear === false) renderer.clear();
      renderer.render(scene, vcam);

      // Restore renderer state.
      renderer.setRenderTarget(prevTarget, prevCubeFace, prevMipLevel);
      if (renderer.xr) renderer.xr.enabled = prevXr;
      if (renderer.shadowMap) {
        renderer.shadowMap.autoUpdate = prevShadowAuto;
        renderer.shadowMap.needsUpdate = prevShadowNeeds;
      }
      for (let i = 0; i < hidden.length; i++) hidden[i].visible = prevVisibility[i];

      return true;
    } finally {
      this.updating = false;
    }
  }

  dispose() {
    this.target.dispose();
  }
}
