import * as THREE from 'three';

// Fake subsurface scattering for MeshStandardMaterial / MeshPhysicalMaterial.
//
// It patches the material fragment shader with two cheap, stable terms that
// are added to the direct diffuse light:
//   1. Wrap lighting: light bleeds a little past the terminator (softens
//      shaded sides of leaves, fabric and petals).
//   2. Back-lit transmission: when the sun sits behind a thin surface relative
//      to the camera, warm light appears to shine through it.
//
// The patch is applied once per material and is safe to call on materials
// with maps, vertex colours and InstancedMesh.

export const SUBSURFACE_DEFAULTS = {
  // Tint of the transmitted light (sRGB hex, converted to linear by THREE.Color).
  color: 0xffb24d,
  // Overall strength of the back-lit transmission term.
  strength: 0.5,
  // Higher = tighter, more focused forward-scattering lobe.
  power: 2.5,
  // How far light wraps past the terminator (0 = physically plain diffuse).
  wrap: 0.25,
  // Forward-scatter distortion along the surface normal.
  thickness: 0.5,
  // Extra diffuse added by the wrap term (kept low so shadowed sides stay dark).
  spread: 0.6,
};

const patched = new WeakSet();

const UNIFORM_DECLARATIONS = /* glsl */ `
uniform vec3 uSSSColor;
uniform float uSSSStrength;
uniform float uSSSPower;
uniform float uSSSWrap;
uniform float uSSSThickness;
uniform float uSSSSpread;
`;

// Injected right after <lights_fragment_end>. At that point the meshphysical
// shader has `geometryNormal`, `geometryViewDir`, `material`, `reflectedLight`
// and the directionalLights[] uniform array in scope. The added light flows
// into reflectedLight.directDiffuse, so it receives AO, tone mapping and fog
// like normal direct light.
const SSS_CHUNK = /* glsl */ `
#if NUM_DIR_LIGHTS > 0
	for ( int sssI = 0; sssI < NUM_DIR_LIGHTS; sssI ++ ) {
		vec3 sssL = normalize( directionalLights[ sssI ].direction );
		vec3 sssLight = directionalLights[ sssI ].color;
		float sssNL = dot( geometryNormal, sssL );
		float sssWrapped = saturate( ( sssNL + uSSSWrap ) / ( 1.0 + uSSSWrap ) );
		float sssWrapExtra = sssWrapped - saturate( sssNL );
		vec3 sssTransVec = normalize( - sssL + geometryNormal * uSSSThickness );
		float sssBack = pow( saturate( dot( geometryViewDir, sssTransVec ) ), uSSSPower ) * uSSSStrength;
		vec3 sssTint = uSSSColor * 0.65 + material.diffuseColor * 0.55;
		reflectedLight.directDiffuse += sssLight * (
			material.diffuseColor * ( RECIPROCAL_PI * sssWrapExtra * uSSSSpread ) +
			sssTint * sssBack
		);
	}
#endif
`;

function writeUniforms(uniforms, opts) {
  uniforms.uSSSColor.value.set(opts.color);
  uniforms.uSSSStrength.value = opts.strength;
  uniforms.uSSSPower.value = opts.power;
  uniforms.uSSSWrap.value = opts.wrap;
  uniforms.uSSSThickness.value = opts.thickness;
  uniforms.uSSSSpread.value = opts.spread;
}

/**
 * Patch a MeshStandardMaterial / MeshPhysicalMaterial with fake subsurface
 * scattering. Returns the same material for chaining.
 *
 * @param {THREE.MeshStandardMaterial} material
 * @param {Partial<typeof SUBSURFACE_DEFAULTS>} [options]
 */
export function applySubsurface(material, options = {}) {
  if (!material || !material.isMeshStandardMaterial) {
    console.warn('applySubsurface: expected a MeshStandardMaterial or MeshPhysicalMaterial.');
    return material;
  }
  const opts = { ...SUBSURFACE_DEFAULTS, ...options };

  // Re-applying only updates the uniform values (the GLSL is unchanged).
  if (patched.has(material)) {
    const existing = material.userData.sssUniforms;
    if (existing) writeUniforms(existing, opts);
    material.userData.sssOptions = opts;
    return material;
  }
  patched.add(material);

  const uniforms = {
    uSSSColor: { value: new THREE.Color(opts.color) },
    uSSSStrength: { value: opts.strength },
    uSSSPower: { value: opts.power },
    uSSSWrap: { value: opts.wrap },
    uSSSThickness: { value: opts.thickness },
    uSSSSpread: { value: opts.spread },
  };
  material.userData.sssUniforms = uniforms;
  material.userData.sssOptions = opts;

  const previous = material.onBeforeCompile;
  material.onBeforeCompile = function onBeforeCompile(shader, renderer) {
    if (typeof previous === 'function') previous.call(this, shader, renderer);
    Object.assign(shader.uniforms, uniforms);
    if (shader.fragmentShader.includes('#include <lights_fragment_end>')) {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>\n${SSS_CHUNK}`
      );
    }
    if (shader.fragmentShader.includes('void main() {')) {
      shader.fragmentShader = shader.fragmentShader.replace(
        'void main() {',
        `${UNIFORM_DECLARATIONS}\nvoid main() {`
      );
    }
  };
  // Every SSS material compiles the same GLSL; only the uniform values differ.
  material.customProgramCacheKey = () => 'apex-sss-v1';
  material.needsUpdate = true;
  return material;
}

export default applySubsurface;
