import * as THREE from 'three';

// Weather and time-of-day presets for Apex Drive.
//
// `createWeather(scene, env)` only changes existing scene/light/fog values and
// adds two lightweight decorative layers (stars and rain streaks). The first
// setCondition() call saves the original "sunset" look, and asking for
// 'sunset' again restores it exactly.

const CONDITIONS = ['sunset', 'night', 'rain'];

const PRESETS = {
  sunset: {
    grip: 1,
  },
  night: {
    grip: 0.97,
    background: 0x070b1c,
    backgroundIntensity: 1,
    environmentIntensity: 0.4,
    fogColor: 0x131b38,
    fogNear: 120,
    fogFar: 820,
    hemiSky: 0x6577c8,
    hemiGround: 0x232a40,
    hemiIntensity: 0.85,
    sunColor: 0xb8c8ff,
    sunIntensity: 1.45,
    fillColor: 0x6f8cff,
    fillIntensity: 0.8,
  },
  rain: {
    grip: 0.9,
    background: 0x798594,
    backgroundIntensity: 1,
    environmentIntensity: 0.65,
    fogColor: 0x98a4b3,
    fogNear: 60,
    fogFar: 480,
    hemiSky: 0xa9b8cc,
    hemiGround: 0x3d444c,
    hemiIntensity: 1.15,
    sunColor: 0xd5deea,
    sunIntensity: 1.7,
    fillColor: 0x8fa3c4,
    fillIntensity: 0.7,
  },
};

const RAIN_DROPS = 700;
const RAIN_RADIUS = 22;
const RAIN_TOP = 14;
const RAIN_BOTTOM = -2;

export function createWeather(scene, env) {
  if (!scene) throw new Error('createWeather needs a scene');

  let original = null;
  let condition = 'sunset';
  let skyColor = new THREE.Color(0x070b1c);

  // --- Optional stars for night -------------------------------------------------
  let stars = null;
  function ensureStars() {
    if (stars) return stars;
    const count = 320;
    const positions = new Float32Array(count * 3);
    let seed = 1337;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    for (let i = 0; i < count; i++) {
      // Upper hemisphere around the horizon, at a large radius.
      const az = rand() * Math.PI * 2;
      const elev = Math.pow(rand(), 0.7) * 1.15 + 0.12;
      const r = 900;
      positions[i * 3] = Math.cos(elev) * Math.cos(az) * r;
      positions[i * 3 + 1] = Math.sin(elev) * r + 120;
      positions[i * 3 + 2] = Math.cos(elev) * Math.sin(az) * r;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const mat = new THREE.PointsMaterial({
      color: 0xdfe8ff,
      size: 1.7,
      sizeAttenuation: false,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
      fog: false,
      toneMapped: false,
    });
    stars = new THREE.Points(geo, mat);
    stars.name = 'weather-stars';
    stars.frustumCulled = false;
    stars.renderOrder = 2;
    stars.visible = false;
    scene.add(stars);
    return stars;
  }

  // --- Rain streaks around the camera ------------------------------------------
  let rain = null;
  let rainPositions = null;
  let rainData = null;
  function ensureRain() {
    if (rain) return rain;
    rainPositions = new Float32Array(RAIN_DROPS * 2 * 3);
    rainData = new Float32Array(RAIN_DROPS * 4); // y, length, speed, x/z packed below
    const drops = [];
    let seed = 4242;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    for (let i = 0; i < RAIN_DROPS; i++) {
      const x = (rand() * 2 - 1) * RAIN_RADIUS;
      const z = (rand() * 2 - 1) * RAIN_RADIUS;
      const y = RAIN_BOTTOM + rand() * (RAIN_TOP - RAIN_BOTTOM);
      const len = 0.45 + rand() * 0.65;
      const speed = 17 + rand() * 10;
      drops.push({ x, z, y, len, speed });
      const o = i * 6;
      rainPositions[o] = x;
      rainPositions[o + 1] = y + len;
      rainPositions[o + 2] = z;
      rainPositions[o + 3] = x + 0.12;
      rainPositions[o + 4] = y;
      rainPositions[o + 5] = z;
    }
    rainData = drops;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(rainPositions, 3));
    const mat = new THREE.LineBasicMaterial({
      color: 0xcfe3f7,
      transparent: true,
      opacity: 0.4,
      depthWrite: false,
      fog: true,
      toneMapped: false,
    });
    rain = new THREE.LineSegments(geo, mat);
    rain.name = 'weather-rain';
    rain.frustumCulled = false;
    rain.renderOrder = 3;
    rain.visible = false;
    scene.add(rain);
    return rain;
  }

  function captureOriginal() {
    if (original) return;
    const sun = env && env.sunLight;
    const hemi = env && env.hemi;
    const fill = env && env.fill;
    const fog = scene.fog;
    original = {
      background: scene.background || null,
      backgroundIntensity: Number.isFinite(scene.backgroundIntensity) ? scene.backgroundIntensity : 1,
      environmentIntensity: Number.isFinite(scene.environmentIntensity) ? scene.environmentIntensity : 1,
      fog: fog && fog.isFog ? { color: fog.color.getHex(), near: fog.near, far: fog.far } : null,
      hadFog: !!fog,
      sun: sun ? { color: sun.color.getHex(), intensity: sun.intensity } : null,
      hemi: hemi ? { color: hemi.color.getHex(), groundColor: hemi.groundColor ? hemi.groundColor.getHex() : 0x444444, intensity: hemi.intensity } : null,
      fill: fill ? { color: fill.color.getHex(), intensity: fill.intensity } : null,
    };
  }

  function applyFog(color, near, far) {
    if (!scene.fog || !scene.fog.isFog) {
      scene.fog = new THREE.Fog(color, near, far);
      return;
    }
    scene.fog.color.setHex(color);
    scene.fog.near = near;
    scene.fog.far = far;
  }

  function restoreSunset() {
    if (!original) return;
    scene.background = original.background;
    scene.backgroundIntensity = original.backgroundIntensity;
    scene.environmentIntensity = original.environmentIntensity;
    if (original.fog) {
      applyFog(original.fog.color, original.fog.near, original.fog.far);
    } else if (!original.hadFog) {
      scene.fog = null;
    }
    const sun = env && env.sunLight;
    if (sun && original.sun) {
      sun.color.setHex(original.sun.color);
      sun.intensity = original.sun.intensity;
    }
    const hemi = env && env.hemi;
    if (hemi && original.hemi) {
      hemi.color.setHex(original.hemi.color);
      if (hemi.groundColor) hemi.groundColor.setHex(original.hemi.groundColor);
      hemi.intensity = original.hemi.intensity;
    }
    const fill = env && env.fill;
    if (fill && original.fill) {
      fill.color.setHex(original.fill.color);
      fill.intensity = original.fill.intensity;
    }
  }

  function setCondition(name) {
    const next = CONDITIONS.includes(name) ? name : 'sunset';
    captureOriginal();
    condition = next;

    if (next === 'sunset') {
      restoreSunset();
      if (rain) rain.visible = false;
      if (stars) stars.visible = false;
      return;
    }

    const p = PRESETS[next];
    skyColor.setHex(p.background);
    scene.background = skyColor;
    scene.backgroundIntensity = p.backgroundIntensity;
    scene.environmentIntensity = p.environmentIntensity;
    applyFog(p.fogColor, p.fogNear, p.fogFar);

    const sun = env && env.sunLight;
    if (sun) {
      sun.color.setHex(p.sunColor);
      sun.intensity = p.sunIntensity;
    }
    const hemi = env && env.hemi;
    if (hemi) {
      hemi.color.setHex(p.hemiSky);
      if (hemi.groundColor) hemi.groundColor.setHex(p.hemiGround);
      hemi.intensity = p.hemiIntensity;
    }
    const fill = env && env.fill;
    if (fill) {
      fill.color.setHex(p.fillColor);
      fill.intensity = p.fillIntensity;
    }

    if (next === 'night') {
      if (rain) rain.visible = false;
      ensureStars().visible = true;
    } else if (next === 'rain') {
      if (stars) stars.visible = false;
      ensureRain().visible = true;
    }
  }

  function update(dt, time, camera) {
    if (!camera) return;
    if (stars && stars.visible) {
      stars.position.set(camera.position.x, 0, camera.position.z);
    }
    if (!rain || !rain.visible) return;
    // Storm cloud local to the camera; drops wrap vertically around the eye.
    rain.position.set(camera.position.x, 0, camera.position.z);
    const step = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.05) : 0;
    if (step <= 0) return;
    const camY = camera.position.y;
    for (let i = 0; i < RAIN_DROPS; i++) {
      const d = rainData[i];
      d.y -= d.speed * step;
      if (d.y < camY + RAIN_BOTTOM) {
        d.y = camY + RAIN_TOP + Math.random() * 2;
      }
      const o = i * 6;
      rainPositions[o + 1] = d.y + d.len;
      rainPositions[o + 4] = d.y;
    }
    rain.geometry.attributes.position.needsUpdate = true;
  }

  return {
    setCondition,
    update,
    get condition() {
      return condition;
    },
    get grip() {
      return PRESETS[condition] ? PRESETS[condition].grip : 1;
    },
  };
}
