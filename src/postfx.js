// Post-processing pipeline for APEX DRIVE.
//
// Chain (all in linear HDR until OutputPass):
//   RenderPass -> depth copy -> SSAO (ambient occlusion) -> UnrealBloom
//   -> sun shafts (volumetric light) -> motion blur -> OutputPass (ACES + sRGB)
//   -> colour grade -> FXAA (to screen).
//
// The composer is created with a HalfFloat render target that owns a depth
// texture. Every frame the buffers are reset so the RenderPass always draws
// into renderTarget2. Right after it, a tiny pass copies the scene depth into
// a standalone linear-depth texture. The AO, sun shaft and motion blur passes
// sample that copy, so no pass ever reads a texture attached to its own
// render target (no feedback loops) and the depth stays valid for the frame.

import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { FXAAPass } from 'three/addons/postprocessing/FXAAPass.js';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { SUN_DIR } from './world.js';

const MSAA_HIGH = 4;

// Tunables collected in one place so the look can be adjusted quickly.
export const POSTFX_TUNING = {
  // Screen-space ambient occlusion
  aoRadius: 1.15,
  aoBias: 0.035,
  aoIntensity: 1.0,
  aoStrength: 0.58,
  // Bloom
  bloomStrength: 0.34,
  bloomRadius: 0.5,
  bloomThreshold: 1.05,
  // Volumetric sun shafts
  godRayIntensity: 0.42,
  godRayThreshold: 0.72,
  godRayDecay: 0.955,
  godRayDensity: 0.85,
  godRayWeight: 0.055,
  // Motion blur
  motionBlurStrength: 0.55,
  motionBlurMax: 0.022,
  // Colour grade (display space)
  gradeContrast: 1.06,
  gradeSaturation: 1.09,
  gradeGain: 1.02,
  gradeLift: 0.002,
  gradeTemperature: 1.0,
  gradeSplit: 0.85,
  gradeVignette: 0.6,
  gradeGrain: 0.02,
};

const FULLSCREEN_VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

// Shared helpers. The depth texture used by the effects stores the linear
// view-space distance (metres) in its red channel; 0 marks the sky.
const DEPTH_GLSL = /* glsl */ `
  vec3 viewPosFromLinear(vec2 uv, float lin, mat4 invProj) {
    vec4 far = invProj * vec4(uv * 2.0 - 1.0, 1.0, 1.0);
    vec3 dir = far.xyz / far.w;
    return dir * (lin / max(-dir.z, 0.0001));
  }
  float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
`;

/* --------------------------------------------------------------------------
   Depth copy: raw depth buffer -> linear view distance (HalfFloat)
   -------------------------------------------------------------------------- */

const DEPTH_COPY_FRAGMENT = /* glsl */ `
  precision highp float;
  uniform sampler2D tDepth;
  uniform mat4 uInvProj;
  varying vec2 vUv;
  void main() {
    float d = texture2D(tDepth, vUv).x;
    if (d >= 0.99999) {
      gl_FragColor = vec4(0.0);
      return;
    }
    vec4 clip = vec4(vUv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
    vec4 view = uInvProj * clip;
    float lin = -view.z / view.w;
    gl_FragColor = vec4(lin, 0.0, 0.0, 1.0);
  }
`;

class DepthCopyPass extends Pass {
  constructor(rawDepthTexture, camera) {
    super();
    this.needsSwap = false;
    this.rawDepthTexture = rawDepthTexture;
    this.camera = camera;
    this.rt = new THREE.WebGLRenderTarget(2, 2, {
      type: THREE.HalfFloatType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
      stencilBuffer: false,
      generateMipmaps: false,
    });
    this.rt.texture.name = 'PostFX.linearDepth';
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        tDepth: { value: rawDepthTexture },
        uInvProj: { value: new THREE.Matrix4() },
      },
      vertexShader: FULLSCREEN_VERTEX,
      fragmentShader: DEPTH_COPY_FRAGMENT,
      depthTest: false,
      depthWrite: false,
      blending: THREE.NoBlending,
    });
    this.quad = new FullScreenQuad(this.material);
  }

  setSize(width, height) {
    this.rt.setSize(Math.max(1, Math.floor(width)), Math.max(1, Math.floor(height)));
  }

  render(renderer) {
    this.material.uniforms.tDepth.value = this.rawDepthTexture;
    this.material.uniforms.uInvProj.value.copy(this.camera.projectionMatrixInverse);
    this.quad.material = this.material;
    renderer.setRenderTarget(this.rt);
    this.quad.render(renderer);
  }

  dispose() {
    this.rt.dispose();
    this.material.dispose();
  }
}

/* --------------------------------------------------------------------------
   Ambient occlusion (depth-based SSAO, half resolution, separable blur)
   -------------------------------------------------------------------------- */

const AO_FRAGMENT = /* glsl */ `
  precision highp float;
  uniform sampler2D tDepth;
  uniform mat4 uProj;
  uniform mat4 uInvProj;
  uniform vec2 uTexel;
  uniform float uRadius;
  uniform float uBias;
  uniform float uIntensity;
  varying vec2 vUv;
  ${DEPTH_GLSL}

  float hash12(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }

  void main() {
    float lin = texture2D(tDepth, vUv).r;
    if (lin <= 0.0) {
      gl_FragColor = vec4(1.0);
      return;
    }
    vec3 pos = viewPosFromLinear(vUv, lin, uInvProj);
    vec2 ex = vec2(uTexel.x, 0.0);
    vec2 ey = vec2(0.0, uTexel.y);
    float ll = texture2D(tDepth, vUv - ex).r;
    float lr = texture2D(tDepth, vUv + ex).r;
    float ld = texture2D(tDepth, vUv - ey).r;
    float lu = texture2D(tDepth, vUv + ey).r;
    vec3 pl = viewPosFromLinear(vUv - ex, max(ll, 0.001), uInvProj);
    vec3 pr = viewPosFromLinear(vUv + ex, max(lr, 0.001), uInvProj);
    vec3 pd = viewPosFromLinear(vUv - ey, max(ld, 0.001), uInvProj);
    vec3 pu = viewPosFromLinear(vUv + ey, max(lu, 0.001), uInvProj);
    vec3 dx = pr - pl;
    vec3 dy = pu - pd;
    // Across silhouette edges the central differences explode; use one-sided
    // differences instead so the reconstructed normal stays stable.
    if (ll <= 0.0 || lr <= 0.0 || dot(dx, dx) > 6.0) dx = pos - pl;
    if (ld <= 0.0 || lu <= 0.0 || dot(dy, dy) > 6.0) dy = pos - pd;
    vec3 N = normalize(cross(dx, dy));

    // Per-pixel rotation hides the sample pattern under the blur.
    float ang0 = hash12(gl_FragCoord.xy) * 6.2831853;
    vec3 up = abs(N.z) < 0.985 ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0);
    vec3 T = normalize(cross(up, N));
    vec3 B = cross(N, T);

    float occ = 0.0;
    const int SAMPLES = 12;
    for (int i = 0; i < SAMPLES; i++) {
      float fi = (float(i) + 0.5) / float(SAMPLES);
      float a = ang0 + float(i) * 2.39996323;
      float z = 0.18 + 0.82 * fi;
      float s = sqrt(max(0.0, 1.0 - z * z));
      vec3 dir = T * (cos(a) * s) + B * (sin(a) * s) + N * z;
      vec3 sp = pos + dir * (uRadius * (0.2 + 0.8 * fi));
      vec4 clip = uProj * vec4(sp, 1.0);
      if (clip.w <= 0.0) continue;
      vec2 suv = clip.xy / clip.w * 0.5 + 0.5;
      if (suv.x < 0.0 || suv.x > 1.0 || suv.y < 0.0 || suv.y > 1.0) continue;
      float slin = texture2D(tDepth, suv).r;
      if (slin <= 0.0) continue;
      vec3 sPos = viewPosFromLinear(suv, slin, uInvProj);
      // View space: closer to the camera means a larger z. If the scene point
      // under the sample is closer than the sample itself, it occludes.
      float diff = sPos.z - sp.z;
      float range = smoothstep(0.0, 1.0, uRadius / max(abs(pos.z - sPos.z), 0.001));
      occ += step(uBias, diff) * range;
    }
    float ao = 1.0 - clamp((occ / float(SAMPLES)) * uIntensity, 0.0, 1.0);
    gl_FragColor = vec4(ao, ao, ao, 1.0);
  }
`;

const AO_BLUR_FRAGMENT = /* glsl */ `
  precision highp float;
  uniform sampler2D tAO;
  uniform vec2 uDir;
  varying vec2 vUv;
  void main() {
    float s = texture2D(tAO, vUv).x * 0.227;
    s += (texture2D(tAO, vUv + uDir * 1.3846).x + texture2D(tAO, vUv - uDir * 1.3846).x) * 0.316;
    s += (texture2D(tAO, vUv + uDir * 3.2307).x + texture2D(tAO, vUv - uDir * 3.2307).x) * 0.070;
    gl_FragColor = vec4(s, s, s, 1.0);
  }
`;

const AO_COMPOSITE_FRAGMENT = /* glsl */ `
  precision highp float;
  uniform sampler2D tDiffuse;
  uniform sampler2D tAO;
  uniform sampler2D tDepth;
  uniform float uStrength;
  varying vec2 vUv;
  void main() {
    vec4 c = texture2D(tDiffuse, vUv);
    float lin = texture2D(tDepth, vUv).r;
    float ao = texture2D(tAO, vUv).x;
    float k = lin <= 0.0 ? 1.0 : mix(1.0, ao, uStrength);
    gl_FragColor = vec4(c.rgb * k, c.a);
  }
`;

class AOPass extends Pass {
  constructor(linearDepthTexture, camera) {
    super();
    this.needsSwap = true;
    this.depthTexture = linearDepthTexture;
    this.camera = camera;

    const rtOptions = {
      type: THREE.UnsignedByteType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
      stencilBuffer: false,
      generateMipmaps: false,
    };
    this.aoRT = new THREE.WebGLRenderTarget(2, 2, rtOptions);
    this.blurRT = new THREE.WebGLRenderTarget(2, 2, rtOptions);
    this.aoRT.texture.name = 'PostFX.ao';
    this.blurRT.texture.name = 'PostFX.aoBlur';

    this.aoMaterial = new THREE.ShaderMaterial({
      uniforms: {
        tDepth: { value: linearDepthTexture },
        uProj: { value: new THREE.Matrix4() },
        uInvProj: { value: new THREE.Matrix4() },
        uTexel: { value: new THREE.Vector2(1 / 512, 1 / 512) },
        uRadius: { value: POSTFX_TUNING.aoRadius },
        uBias: { value: POSTFX_TUNING.aoBias },
        uIntensity: { value: POSTFX_TUNING.aoIntensity },
      },
      vertexShader: FULLSCREEN_VERTEX,
      fragmentShader: AO_FRAGMENT,
      depthTest: false,
      depthWrite: false,
      blending: THREE.NoBlending,
    });
    this.blurMaterial = new THREE.ShaderMaterial({
      uniforms: {
        tAO: { value: null },
        uDir: { value: new THREE.Vector2() },
      },
      vertexShader: FULLSCREEN_VERTEX,
      fragmentShader: AO_BLUR_FRAGMENT,
      depthTest: false,
      depthWrite: false,
      blending: THREE.NoBlending,
    });
    this.compositeMaterial = new THREE.ShaderMaterial({
      uniforms: {
        tDiffuse: { value: null },
        tAO: { value: null },
        tDepth: { value: linearDepthTexture },
        uStrength: { value: POSTFX_TUNING.aoStrength },
      },
      vertexShader: FULLSCREEN_VERTEX,
      fragmentShader: AO_COMPOSITE_FRAGMENT,
      depthTest: false,
      depthWrite: false,
      blending: THREE.NoBlending,
    });
    this.quad = new FullScreenQuad(this.aoMaterial);
    this.halfW = 2;
    this.halfH = 2;
  }

  setSize(width, height) {
    const w = Math.max(1, Math.floor(width));
    const h = Math.max(1, Math.floor(height));
    this.halfW = Math.max(1, Math.floor(w * 0.5));
    this.halfH = Math.max(1, Math.floor(h * 0.5));
    this.aoRT.setSize(this.halfW, this.halfH);
    this.blurRT.setSize(this.halfW, this.halfH);
    this.aoMaterial.uniforms.uTexel.value.set(1 / w, 1 / h);
  }

  render(renderer, writeBuffer, readBuffer) {
    const cam = this.camera;
    const u = this.aoMaterial.uniforms;
    u.tDepth.value = this.depthTexture;
    u.uProj.value.copy(cam.projectionMatrix);
    u.uInvProj.value.copy(cam.projectionMatrixInverse);

    // 1. Occlusion into the half-resolution buffer.
    this.quad.material = this.aoMaterial;
    renderer.setRenderTarget(this.aoRT);
    this.quad.render(renderer);

    // 2. Separable blur (horizontal, then vertical back into aoRT).
    const b = this.blurMaterial.uniforms;
    this.quad.material = this.blurMaterial;
    b.tAO.value = this.aoRT.texture;
    b.uDir.value.set(1 / this.halfW, 0);
    renderer.setRenderTarget(this.blurRT);
    this.quad.render(renderer);
    b.tAO.value = this.blurRT.texture;
    b.uDir.value.set(0, 1 / this.halfH);
    renderer.setRenderTarget(this.aoRT);
    this.quad.render(renderer);

    // 3. Multiply into the HDR colour buffer.
    const c = this.compositeMaterial.uniforms;
    c.tDiffuse.value = readBuffer.texture;
    c.tAO.value = this.aoRT.texture;
    c.tDepth.value = this.depthTexture;
    this.quad.material = this.compositeMaterial;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.quad.render(renderer);
  }

  dispose() {
    this.aoRT.dispose();
    this.blurRT.dispose();
    this.aoMaterial.dispose();
    this.blurMaterial.dispose();
    this.compositeMaterial.dispose();
  }
}

/* --------------------------------------------------------------------------
   Generic full-screen shader pass (reads tDiffuse from the read buffer)
   -------------------------------------------------------------------------- */

class QuadPass extends Pass {
  constructor(fragmentShader, uniforms, options = {}) {
    super();
    this.needsSwap = options.needsSwap !== false;
    this.uniforms = uniforms;
    this.material = new THREE.ShaderMaterial({
      uniforms,
      vertexShader: FULLSCREEN_VERTEX,
      fragmentShader,
      depthTest: false,
      depthWrite: false,
      blending: options.blending ?? THREE.NoBlending,
    });
    this.quad = new FullScreenQuad(this.material);
    this._usesDiffuse = Object.prototype.hasOwnProperty.call(uniforms, 'tDiffuse');
    this._onSize = options.onSize || null;
  }

  setSize(width, height) {
    if (this._onSize) this._onSize(this, Math.max(1, Math.floor(width)), Math.max(1, Math.floor(height)));
  }

  render(renderer, writeBuffer, readBuffer) {
    if (this._usesDiffuse) this.uniforms.tDiffuse.value = readBuffer.texture;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.quad.render(renderer);
  }

  dispose() {
    this.material.dispose();
  }
}

/* --------------------------------------------------------------------------
   Volumetric light: screen-space sun shafts (radial light scattering)
   -------------------------------------------------------------------------- */

const GOD_RAYS_FRAGMENT = /* glsl */ `
  precision highp float;
  uniform sampler2D tDiffuse;
  uniform sampler2D tDepth;
  uniform vec2 uSunPos;
  uniform float uAspect;
  uniform float uIntensity;
  uniform float uThreshold;
  uniform float uDecay;
  uniform float uDensity;
  uniform float uWeight;
  uniform vec3 uColor;
  varying vec2 vUv;
  ${DEPTH_GLSL}

  void main() {
    vec4 base = texture2D(tDiffuse, vUv);
    if (uIntensity <= 0.0005) {
      gl_FragColor = base;
      return;
    }
    const int STEPS = 28;
    vec2 delta = (vUv - uSunPos) * vec2(uAspect, 1.0) * (uDensity / float(STEPS));
    vec2 uv = vUv;
    float illum = 1.0;
    vec3 acc = vec3(0.0);
    for (int i = 0; i < STEPS; i++) {
      uv -= delta;
      float w = illum;
      illum *= uDecay;
      if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) break;
      // Linear depth is 0 for the sky; hills, buildings and the car block the shafts.
      if (texture2D(tDepth, uv).r > 0.0) continue;
      vec3 s = texture2D(tDiffuse, uv).rgb;
      float m = smoothstep(uThreshold, uThreshold + 0.9, luma(s));
      acc += s * (m * w * uWeight);
    }
    gl_FragColor = vec4(base.rgb + acc * uColor * uIntensity, base.a);
  }
`;

/* --------------------------------------------------------------------------
   Motion blur: depth reprojection against the previous view-projection
   -------------------------------------------------------------------------- */

const MOTION_BLUR_FRAGMENT = /* glsl */ `
  precision highp float;
  uniform sampler2D tDiffuse;
  uniform sampler2D tDepth;
  uniform mat4 uInvProj;
  uniform mat4 uCamWorld;
  uniform mat4 uPrevViewProj;
  uniform float uStrength;
  uniform float uMaxBlur;
  varying vec2 vUv;
  ${DEPTH_GLSL}

  void main() {
    vec4 c = texture2D(tDiffuse, vUv);
    float lin = texture2D(tDepth, vUv).r;
    if (lin <= 0.0 || uStrength <= 0.0005) {
      gl_FragColor = c;
      return;
    }
    vec3 viewPos = viewPosFromLinear(vUv, lin, uInvProj);
    vec4 world = uCamWorld * vec4(viewPos, 1.0);
    vec4 prevClip = uPrevViewProj * world;
    if (prevClip.w <= 0.0) {
      gl_FragColor = c;
      return;
    }
    vec2 prevUv = prevClip.xy / prevClip.w * 0.5 + 0.5;
    vec2 vel = (vUv - prevUv) * uStrength;
    float len = length(vel);
    if (len < 0.0006) {
      gl_FragColor = c;
      return;
    }
    vel *= min(1.0, uMaxBlur / len);
    vec3 acc = vec3(0.0);
    const int TAPS = 10;
    for (int i = 0; i < TAPS; i++) {
      float t = (float(i) + 0.5) / float(TAPS) - 0.5;
      acc += texture2D(tDiffuse, clamp(vUv + vel * t, 0.001, 0.999)).rgb;
    }
    gl_FragColor = vec4(acc / float(TAPS), c.a);
  }
`;

/* --------------------------------------------------------------------------
   Colour grade (display space, after tone mapping + sRGB conversion)
   -------------------------------------------------------------------------- */

const COLOR_GRADE_FRAGMENT = /* glsl */ `
  precision highp float;
  uniform sampler2D tDiffuse;
  uniform float uTime;
  uniform vec2 uRes;
  uniform float uContrast;
  uniform float uSaturation;
  uniform float uGain;
  uniform float uLift;
  uniform float uTemperature;
  uniform float uSplit;
  uniform float uVignette;
  uniform float uGrain;
  varying vec2 vUv;

  float hash(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }

  void main() {
    vec3 col = texture2D(tDiffuse, vUv).rgb;

    // Warm sunset white balance.
    col.r *= 1.0 + 0.05 * uTemperature;
    col.b *= 1.0 - 0.06 * uTemperature;
    col.g *= 1.0 + 0.008 * uTemperature;

    // Split toning: cool teal in the shadows, warm amber in the highlights.
    float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
    float sh = 1.0 - smoothstep(0.0, 0.55, l);
    float hi = smoothstep(0.42, 1.0, l);
    col += vec3(-0.014, 0.018, 0.034) * (sh * uSplit);
    col += vec3(0.040, 0.020, -0.020) * (hi * uSplit);

    // Filmic contrast around a 0.42 pivot.
    col = (col - 0.42) * uContrast + 0.42;
    float l2 = dot(col, vec3(0.2126, 0.7152, 0.0722));
    col = mix(vec3(l2), col, uSaturation);
    col = col * uGain + uLift;

    // Soft vignette.
    vec2 q = vUv - 0.5;
    q.x *= 0.9;
    float vig = 1.0 - smoothstep(0.32, 0.82, length(q));
    col *= mix(1.0, vig, uVignette);

    // Fine film grain, strongest in the mid tones.
    float n = hash(vUv * uRes + fract(uTime * 0.37) * 91.7) - 0.5;
    float mid = 1.0 - abs(clamp(l2, 0.0, 1.0) * 2.0 - 1.0);
    col += n * (uGrain * (0.35 + 0.65 * mid));

    gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
  }
`;

/* --------------------------------------------------------------------------
   Factory
   -------------------------------------------------------------------------- */

const smooth01 = (a, b, v) => {
  const t = Math.max(0, Math.min(1, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export function createPostFX(renderer, scene, camera, options = {}) {
  const sunDir = (options.sunDir || SUN_DIR).clone().normalize();
  const T = { ...POSTFX_TUNING, ...(options.tuning || {}) };
  let quality = null;
  // Phones get 2x MSAA instead of 4x on HIGH: much cheaper, still smooth.
  const highSamples = options.mobile ? Math.min(2, MSAA_HIGH) : MSAA_HIGH;

  // --- Scene target: HalfFloat HDR colour + depth texture, optional MSAA.
  const dbs = renderer.getDrawingBufferSize(new THREE.Vector2());
  const startW = Math.max(1, Math.floor(dbs.x));
  const startH = Math.max(1, Math.floor(dbs.y));
  const sceneRT = new THREE.WebGLRenderTarget(startW, startH, {
    type: THREE.HalfFloatType,
    format: THREE.RGBAFormat,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: true,
    stencilBuffer: false,
    samples: (options.quality || 'high') === 'high' ? highSamples : 0,
  });
  sceneRT.texture.name = 'PostFX.scene';
  sceneRT.texture.generateMipmaps = false;
  const rawDepth = new THREE.DepthTexture(startW, startH);
  rawDepth.format = THREE.DepthFormat;
  rawDepth.type = THREE.UnsignedIntType;
  rawDepth.minFilter = THREE.NearestFilter;
  rawDepth.magFilter = THREE.NearestFilter;
  sceneRT.depthTexture = rawDepth;

  const composer = new EffectComposer(renderer, sceneRT);
  // RenderPass writes into the composer's read buffer. We reset the buffers at
  // the start of every frame, so it is always renderTarget2.
  const sceneBuffer = composer.renderTarget2;
  const sceneRawDepth = sceneBuffer.depthTexture;
  // EffectComposer stores its logical (CSS pixel) size. The constructor set it
  // to the pixel size of our custom target, so convert it once here before any
  // pass is added (this avoids oversized intermediate targets).
  const cssSize = renderer.getSize(new THREE.Vector2());
  composer._width = Math.max(1, cssSize.x);
  composer._height = Math.max(1, cssSize.y);

  // --- Passes
  const renderPass = new RenderPass(scene, camera);
  renderPass.clear = true;

  const depthPass = new DepthCopyPass(sceneRawDepth, camera);
  const linearDepth = depthPass.rt.texture;

  const aoPass = new AOPass(linearDepth, camera);

  const bloomPass = new UnrealBloomPass(new THREE.Vector2(startW, startH), T.bloomStrength, T.bloomRadius, T.bloomThreshold);

  const godRays = new QuadPass(
    GOD_RAYS_FRAGMENT,
    {
      tDiffuse: { value: null },
      tDepth: { value: linearDepth },
      uSunPos: { value: new THREE.Vector2(0.5, 0.5) },
      uAspect: { value: startW / startH },
      uIntensity: { value: 0 },
      uThreshold: { value: T.godRayThreshold },
      uDecay: { value: T.godRayDecay },
      uDensity: { value: T.godRayDensity },
      uWeight: { value: T.godRayWeight },
      uColor: { value: new THREE.Color(1.0, 0.62, 0.32) },
    },
    {
      onSize: (pass, w, h) => {
        pass.uniforms.uAspect.value = w / h;
      },
    }
  );

  const motionBlur = new QuadPass(MOTION_BLUR_FRAGMENT, {
    tDiffuse: { value: null },
    tDepth: { value: linearDepth },
    uInvProj: { value: new THREE.Matrix4() },
    uCamWorld: { value: new THREE.Matrix4() },
    uPrevViewProj: { value: new THREE.Matrix4() },
    uStrength: { value: T.motionBlurStrength },
    uMaxBlur: { value: T.motionBlurMax },
  });

  const outputPass = new OutputPass();
  outputPass.material.depthTest = false;
  outputPass.material.depthWrite = false;
  outputPass.material.blending = THREE.NoBlending;

  const gradePass = new QuadPass(
    COLOR_GRADE_FRAGMENT,
    {
      tDiffuse: { value: null },
      uTime: { value: 0 },
      uRes: { value: new THREE.Vector2(startW, startH) },
      uContrast: { value: T.gradeContrast },
      uSaturation: { value: T.gradeSaturation },
      uGain: { value: T.gradeGain },
      uLift: { value: T.gradeLift },
      uTemperature: { value: T.gradeTemperature },
      uSplit: { value: T.gradeSplit },
      uVignette: { value: T.gradeVignette },
      uGrain: { value: T.gradeGrain },
    },
    {
      onSize: (pass, w, h) => {
        pass.uniforms.uRes.value.set(w, h);
      },
    }
  );

  const fxaaPass = new FXAAPass();
  fxaaPass.material.depthTest = false;
  fxaaPass.material.depthWrite = false;
  fxaaPass.material.blending = THREE.NoBlending;

  composer.addPass(renderPass);
  composer.addPass(depthPass);
  composer.addPass(aoPass);
  composer.addPass(bloomPass);
  composer.addPass(godRays);
  composer.addPass(motionBlur);
  composer.addPass(outputPass);
  composer.addPass(gradePass);
  composer.addPass(fxaaPass);

  // --- Quality
  function setQuality(next) {
    const q = next === 'low' ? 'low' : 'high';
    const high = q === 'high';
    quality = q;
    // HIGH runs the full chain. LOW skips the expensive effects (depth copy,
    // SSAO, bloom, sun shafts, motion blur) and keeps the colour grade and
    // FXAA, which are single cheap full-screen passes.
    depthPass.enabled = high;
    aoPass.enabled = high;
    bloomPass.enabled = high;
    godRays.enabled = high;
    motionBlur.enabled = high;
    bloomPass.strength = high ? T.bloomStrength : T.bloomStrength * 0.75;

    const wantSamples = high ? highSamples : 0;
    let samplesChanged = false;
    for (const rt of [composer.renderTarget1, composer.renderTarget2]) {
      if (rt.samples !== wantSamples) {
        rt.samples = wantSamples;
        samplesChanged = true;
      }
    }
    if (samplesChanged) {
      // MSAA sample count is fixed when a target is created: release the old
      // GL objects and let the next setSize/render recreate them.
      composer.renderTarget1.dispose();
      composer.renderTarget2.dispose();
      composer.setSize(composer._width, composer._height);
    }
  }

  function setSize(width, height) {
    composer.setPixelRatio(renderer.getPixelRatio());
    composer.setSize(Math.max(1, Math.floor(width)), Math.max(1, Math.floor(height)));
  }

  // --- Per-frame state
  const sunNdc = new THREE.Vector3();
  const camForward = new THREE.Vector3();
  const currentVP = new THREE.Matrix4();
  const prevVP = new THREE.Matrix4();
  let hasPrevVP = false;

  function render(dt, time) {
    // Camera matrices must be current before projecting the sun or building
    // the motion blur reprojection matrices.
    camera.updateMatrixWorld();
    camera.matrixWorldInverse.copy(camera.matrixWorld).invert();

    // Sun position on screen + visibility for the volumetric shafts.
    sunNdc.copy(camera.position).addScaledVector(sunDir, 1500).project(camera);
    camera.getWorldDirection(camForward);
    const facing = camForward.dot(sunDir);
    let visibility = smooth01(0.02, 0.4, facing);
    const edge = Math.max(Math.abs(sunNdc.x), Math.abs(sunNdc.y));
    visibility *= 1 - smooth01(1.0, 1.45, edge);
    godRays.uniforms.uSunPos.value.set(sunNdc.x * 0.5 + 0.5, sunNdc.y * 0.5 + 0.5);
    godRays.uniforms.uIntensity.value = T.godRayIntensity * visibility;

    // Motion blur reprojection: camera inverse projection + world matrix and
    // the previous frame's view-projection.
    currentVP.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    motionBlur.uniforms.uInvProj.value.copy(camera.projectionMatrixInverse);
    motionBlur.uniforms.uCamWorld.value.copy(camera.matrixWorld);
    if (hasPrevVP) {
      motionBlur.uniforms.uPrevViewProj.value.copy(prevVP);
    } else {
      motionBlur.uniforms.uPrevViewProj.value.copy(currentVP);
      hasPrevVP = true;
    }
    prevVP.copy(currentVP);

    gradePass.uniforms.uTime.value = time;

    // Always start from the same buffers so the RenderPass draws into
    // renderTarget2 whose depth texture the depth copy reads.
    composer.writeBuffer = composer.renderTarget1;
    composer.readBuffer = sceneBuffer;
    composer.render(dt);
  }

  function dispose() {
    for (const p of [depthPass, aoPass, bloomPass, godRays, motionBlur, outputPass, gradePass, fxaaPass]) {
      if (p && typeof p.dispose === 'function') p.dispose();
    }
    composer.dispose();
    sceneRT.dispose();
    if (rawDepth) rawDepth.dispose();
  }

  setQuality(options.quality || 'high');
  setSize(composer._width, composer._height);

  return {
    render,
    setSize,
    setQuality,
    dispose,
    composer,
    tuning: T,
    get quality() {
      return quality;
    },
    passes: {
      renderPass,
      depth: depthPass,
      ao: aoPass,
      bloom: bloomPass,
      godRays,
      motionBlur,
      output: outputPass,
      grade: gradePass,
      fxaa: fxaaPass,
    },
  };
}
