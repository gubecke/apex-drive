import '@fontsource/barlow-condensed/600.css';
import '@fontsource/barlow-condensed/700.css';
import '@fontsource/barlow-condensed/800.css';
import '@fontsource/barlow-condensed/700-italic.css';
import '@fontsource/barlow-condensed/800-italic.css';
import '@fontsource/barlow-condensed/900-italic.css';
import '@fontsource-variable/manrope/index.css';
import './styles.css';

import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { Car } from './car.js';
import { CAR_SPECS } from './carSpecs.js';
import { Track, GATE_COUNT, ROAD_HALF } from './track.js';
import { buildWorld, createEnvironmentTexture } from './world.js';
import { createPostFX } from './postfx.js';
import { FX } from './fx.js';
import { RaceAudio } from './audio.js';
import { clamp, damp, formatTime, smoothstep } from './utils.js';

const FIXED_STEP = 1 / 60;
const GAUGE_MAX = 280;
const STORAGE_SETTINGS = 'apexdrive.settings.v1';
const STORAGE_BEST = 'apexdrive.best.v1';

const $ = (id) => document.getElementById(id);
const nextFrame = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
const isTouchDevice =
  (typeof window !== 'undefined' && 'ontouchstart' in window) ||
  (typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0) ||
  (typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(pointer: coarse)').matches);

const CAMS = [
  { name: 'CHASE', dist: 7.4, height: 2.95, lookAhead: 4.4, lookH: 1.05, fov: 56, fovAdd: 11, lambda: 5.8 },
  { name: 'CLOSE', dist: 5.4, height: 2.2, lookAhead: 4.2, lookH: 1.0, fov: 60, fovAdd: 10, lambda: 7.2 },
  { name: 'HOOD', hood: true, fov: 66, fovAdd: 9, lambda: 30 },
  { name: 'CINEMATIC', dist: 11.6, height: 4.7, lookAhead: 3.6, lookH: 0.8, fov: 47, fovAdd: 8, lambda: 3.4 },
];

const ZERO_CONTROLS = { throttle: 0, brake: 0, steer: 0, handbrake: false };

/* --------------------------------------------------------------------------
   Persistent settings and best times
   -------------------------------------------------------------------------- */

function loadJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch (err) {
    return fallback;
  }
}

function saveJSON(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (err) {
    // Private mode or full storage: the game still works without persistence.
  }
}

const defaultSettings = {
  muted: false,
  tc: true,
  shake: true,
  touch: isTouchDevice,
  quality: isTouchDevice && (navigator.hardwareConcurrency || 8) <= 4 ? 'low' : 'high',
  car: 0,
  paints: {},
  camera: 0,
};

const settings = { ...defaultSettings, ...loadJSON(STORAGE_SETTINGS, {}) };
settings.paints = { ...(loadJSON(STORAGE_SETTINGS, {}).paints || {}) };
settings.car = clamp(Number(settings.car) || 0, 0, CAR_SPECS.length - 1);
settings.camera = clamp(Number(settings.camera) || 0, 0, CAMS.length - 1);
settings.quality = settings.quality === 'low' ? 'low' : 'high';
settings.touch = !!settings.touch;
const bestTimes = loadJSON(STORAGE_BEST, {});
const saveSettings = () => saveJSON(STORAGE_SETTINGS, settings);
const saveBest = () => saveJSON(STORAGE_BEST, bestTimes);

/* --------------------------------------------------------------------------
   Game state
   -------------------------------------------------------------------------- */

let renderer = null;
let scene = null;
let camera = null;
let physics = null;
let track = null;
let env = null;
let postfx = null;
let fx = null;
let audio = null;
let car = null;
let gateObjects = [];

let state = 'loading'; // loading | menu | countdown | playing | paused | finished
let mode = 'timeAttack';
let pausedFrom = 'playing';

let time = 0;
let lastFrame = performance.now();
let accumulator = 0;

let raceTime = 0;
let countdownRemaining = 0;
let countdownShown = null;
let goDisplayTimer = 0;
let startLightsTimer = 0;
let nextGate = 1;
let topSpeed = 0;
let styleTotal = 0;
let wrongWayTimer = 0;
let wrongWayVisible = false;
let hitCooldown = 0;
let shakeImpulse = 0;
let resultsTimer = 0;
let pendingResults = null;
let finishTimerFx = 0;

const drift = { active: false, pending: 0, mult: 1, time: 0, grace: 0, offRoad: 0 };

let cameraIndex = 0;
let camPos = new THREE.Vector3();
let camLook = new THREE.Vector3();
let camFov = 56;
let camInit = false;
let menuOrbit = 0;

let keys = new Set();
const touchInput = { left: false, right: false, gas: false, brake: false, handbrake: false };
let throttleSmoothed = 0;
let brakeSmoothed = 0;
let steerSmoothed = 0;
let debugControls = null;
let debugCam = null;
let debugFrozen = false;

const mapState = { off: null, s: 1, ox: 0, oy: 0, gates: [], W: 420, H: 280 };

const tmpV1 = new THREE.Vector3();
const tmpV2 = new THREE.Vector3();

let ui = {};

function cacheUI() {
  ui = {
    loader: $('loader'),
    loaderFill: $('loader-fill'),
    loaderPct: $('loader-pct'),
    loaderStatus: $('loader-status'),
    menu: $('menu'),
    hud: $('hud'),
    touchUi: $('touch-ui'),
    pause: $('pause'),
    help: $('help'),
    results: $('results'),
    countdown: $('countdown'),
    countdownLabel: $('countdown-label'),
    countdownNum: $('countdown-num'),
    countdownLights: $('countdown-lights'),
    toast: $('toast'),
    wrongWay: $('wrong-way'),
    speedFx: $('speed-fx'),
    racePanel: document.querySelector('.race-panel'),
    hudMode: $('hud-mode'),
    hudTimer: $('hud-timer'),
    hudCpLabel: $('hud-cp-label'),
    hudCp: $('hud-cp'),
    hudProgress: $('hud-progress'),
    navChip: $('nav-chip'),
    navArrow: document.querySelector('#nav-arrow svg'),
    navDist: $('nav-dist'),
    minimap: $('minimap'),
    driftPop: $('drift-pop'),
    driftScore: $('drift-score'),
    driftMult: $('drift-mult'),
    hudStyle: $('hud-style'),
    hudSpeed: $('hud-speed'),
    hudGear: $('hud-gear'),
    gaugeArc: $('gauge-arc'),
    shiftLights: Array.from(document.querySelectorAll('#shift-lights i')),
    speedoCar: $('speedo-car'),
    btnStart: $('btn-start'),
    btnFree: $('btn-free'),
    btnHelp: $('btn-help'),
    btnFullscreenMenu: $('btn-fullscreen-menu'),
    btnFullscreenHud: $('btn-fullscreen-hud'),
    btnSoundMenu: $('btn-sound-menu'),
    btnHelpX: $('btn-help-x'),
    btnHelpClose: $('btn-help-close'),
    carPrev: $('car-prev'),
    carNext: $('car-next'),
    carIndex: $('car-index'),
    carName: $('car-name'),
    carClass: $('car-class'),
    carDesc: $('car-desc'),
    carBadge: $('car-badge'),
    carSetup: $('car-setup'),
    statPower: $('stat-power'),
    statGrip: $('stat-grip'),
    statDrift: $('stat-drift'),
    statPowerVal: $('stat-power-val'),
    statGripVal: $('stat-grip-val'),
    statDriftVal: $('stat-drift-val'),
    paintSwatches: $('paint-swatches'),
    menuBest: $('menu-best'),
    menuTarget: $('menu-target'),
    btnCamera: $('btn-camera'),
    btnPause: $('btn-pause'),
    btnResume: $('btn-resume'),
    btnResumeX: $('btn-resume-x'),
    btnRestart: $('btn-restart'),
    btnFullscreen: $('btn-fullscreen'),
    btnQuit: $('btn-quit'),
    setSound: $('set-sound'),
    setTc: $('set-tc'),
    setShake: $('set-shake'),
    setTouch: $('set-touch'),
    setQHigh: $('set-quality-high'),
    setQLow: $('set-quality-low'),
    btnAgain: $('btn-again'),
    btnResultsFree: $('btn-results-free'),
    btnResultsMenu: $('btn-results-menu'),
    resultsMedal: $('results-medal'),
    medalLabel: $('medal-label'),
    resultsTime: $('results-time'),
    resultsNewBest: $('results-newbest'),
    resultsBest: $('results-best'),
    resultsSpeed: $('results-speed'),
    resultsStyle: $('results-style'),
    resultsCar: $('results-car'),
    resultsGold: $('results-gold'),
    resultsSilver: $('results-silver'),
    resultsBronze: $('results-bronze'),
    touchLeft: $('touch-left'),
    touchRight: $('touch-right'),
    touchGas: $('touch-gas'),
    touchBrake: $('touch-brake'),
    touchHandbrake: $('touch-handbrake'),
  };
}

function show(el) {
  if (el) el.classList.remove('is-hidden');
}
function hide(el) {
  if (el) el.classList.add('is-hidden');
}
function setText(el, text) {
  if (el && el.__prevText !== text) {
    el.__prevText = text;
    el.textContent = text;
  }
}
function setLoader(pct, label) {
  if (ui.loaderFill) ui.loaderFill.style.width = `${pct}%`;
  if (ui.loaderPct) ui.loaderPct.textContent = `${Math.round(pct)}%`;
  if (label && ui.loaderStatus) ui.loaderStatus.textContent = label;
}

function toast(text, tone = '', duration = 1.4) {
  const el = ui.toast;
  if (!el) return;
  el.textContent = text;
  el.className = `toast is-visible ${tone}`.trim();
  clearTimeout(toast.__timer);
  toast.__timer = setTimeout(() => {
    el.classList.remove('is-visible');
  }, duration * 1000);
}

/* --------------------------------------------------------------------------
   Boot
   -------------------------------------------------------------------------- */

async function boot() {
  cacheUI();
  try {
    setLoader(6, 'WARMING THE TIRES');
    await nextFrame();

    // Make sure canvas textures (banners, signs, number plates) use the real fonts.
    if (document.fonts && document.fonts.load) {
      try {
        await Promise.all([
          document.fonts.load('900 italic 80px "Barlow Condensed"'),
          document.fonts.load('italic 900 118px "Barlow Condensed"'),
          document.fonts.load('800 20px "Barlow Condensed"'),
          document.fonts.load('700 20px "Manrope Variable"'),
          document.fonts.load('800 20px "Manrope Variable"'),
        ]);
        await document.fonts.ready;
      } catch (err) {
        // Fall back to system fonts.
      }
    }

    setLoader(14, 'LOADING PHYSICS ENGINE');
    await nextFrame();
    await RAPIER.init();

    setLoader(24, 'BUILDING THE COAST ROAD');
    await nextFrame();

    const canvas = $('game-canvas');
    renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance',
    });
    renderer.setClearColor(0xf0a27c, 1);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
    renderer.shadowMap.enabled = true;
    // VSM gives soft, blurry penumbras (sunLight.shadow.radius/blurSamples are set in world.js).
    renderer.shadowMap.type = THREE.VSMShadowMap;

    scene = new THREE.Scene();
    scene.background = new THREE.Color(0x1c1830);
    camera = new THREE.PerspectiveCamera(56, window.innerWidth / window.innerHeight, 0.12, 3600);
    camera.position.set(10, 3, 160);

    scene.environment = createEnvironmentTexture(renderer);
    scene.environmentIntensity = 0.85;

    physics = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    physics.timestep = FIXED_STEP;

    track = new Track(scene, renderer);
    track.addColliders(physics, RAPIER);
    gateObjects = [];
    for (let i = 0; i < GATE_COUNT; i++) gateObjects[i] = track.getGate(i);

    setLoader(48, 'PLANTING PALMS AND POURING ASPHALT');
    await nextFrame();

    env = buildWorld(scene, physics, RAPIER, track, 'high');

    setLoader(78, 'MIXING PAINT AND POLISHING CHROME');
    await nextFrame();

    fx = new FX(scene);
    audio = new RaceAudio();
    audio.setMuted(settings.muted);

    cameraIndex = settings.camera;
    camFov = CAMS[cameraIndex].fov;

    createSelectedCar();
    buildMinimap();

    wireEvents();
    syncSettingsUI();
    applyQuality(true);
    applyTouchMode();

    postfx = createPostFX(renderer, scene, camera, { quality: settings.quality });
    postfx.setSize(window.innerWidth, window.innerHeight);

    setLoader(94, 'CHECKING THE STARTING GRID');
    await nextFrame();

    enterMenu();
    setLoader(100, 'READY');
    await nextFrame();
    hide(ui.loader);

    lastFrame = performance.now();
    requestAnimationFrame(frame);
  } catch (err) {
    console.error('Apex Drive failed to start:', err);
    const detail = err && err.message ? err.message : String(err);
    setLoader(100, `UNABLE TO START 3D: ${detail}`);
    if (ui.loaderPct) ui.loaderPct.textContent = '!';
  }
}

/* --------------------------------------------------------------------------
   Car and garage
   -------------------------------------------------------------------------- */

function currentPaintIndex(spec) {
  const idx = settings.paints[spec.id];
  return clamp(Number.isFinite(idx) ? idx : 0, 0, spec.paints.length - 1);
}

function createSelectedCar() {
  if (car) {
    car.dispose();
    car = null;
  }
  const spec = CAR_SPECS[settings.car];
  const paintIndex = currentPaintIndex(spec);
  car = new Car({
    scene,
    world: physics,
    RAPIER,
    spec,
    paintIndex,
    quality: settings.quality,
  });
  const pose = track.getStartPose();
  car.placeAt(pose.x, pose.z, pose.yaw);
  resetControls();
}

function hexCss(hex) {
  return `#${hex.toString(16).padStart(6, '0')}`;
}

function updateGarageUI() {
  const spec = CAR_SPECS[settings.car];
  const idx = settings.car;
  setText(ui.carName, spec.name);
  setText(ui.carClass, spec.carClass);
  setText(ui.carDesc, spec.desc);
  setText(ui.carBadge, String(idx + 1).padStart(2, '0'));
  setText(ui.carIndex, `${String(idx + 1).padStart(2, '0')} / ${String(CAR_SPECS.length).padStart(2, '0')}`);
  setText(ui.carSetup, spec.setup);
  setText(ui.speedoCar, spec.name);
  ui.statPower.style.width = `${spec.stats.power}%`;
  ui.statGrip.style.width = `${spec.stats.grip}%`;
  ui.statDrift.style.width = `${spec.stats.drift}%`;
  setText(ui.statPowerVal, String(spec.stats.power));
  setText(ui.statGripVal, String(spec.stats.grip));
  setText(ui.statDriftVal, String(spec.stats.drift));

  const activePaint = currentPaintIndex(spec);
  ui.paintSwatches.innerHTML = '';
  spec.paints.forEach((paint, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `swatch${i === activePaint ? ' is-active' : ''}`;
    b.style.backgroundColor = hexCss(paint.hex);
    b.title = paint.name;
    b.setAttribute('aria-label', `Paint: ${paint.name}`);
    b.setAttribute('aria-pressed', i === activePaint ? 'true' : 'false');
    b.addEventListener('click', () => {
      unlockAudio();
      selectPaint(i);
    });
    ui.paintSwatches.appendChild(b);
  });

  const best = bestTimes[spec.id];
  setText(ui.menuBest, Number.isFinite(best) ? formatTime(best) : '--:--.--');
  setText(ui.menuTarget, formatTime(spec.targets.gold));
}

function selectPaint(index) {
  if (!car) return;
  const spec = car.spec;
  const paintIndex = clamp(index, 0, spec.paints.length - 1);
  settings.paints[spec.id] = paintIndex;
  saveSettings();
  car.setPaint(paintIndex);
  if (audio) audio.click();
  updateGarageUI();
}

function selectCar(direction) {
  settings.car = (settings.car + direction + CAR_SPECS.length) % CAR_SPECS.length;
  saveSettings();
  createSelectedCar();
  updateGarageUI();
  if (audio) audio.click();
  camInit = false;
}

/* --------------------------------------------------------------------------
   Settings
   -------------------------------------------------------------------------- */

function unlockAudio() {
  if (!audio) return;
  if (!audio.ctx) {
    audio.init().then(() => audio.resume());
  } else {
    audio.resume();
  }
}

function toggleMute() {
  settings.muted = !settings.muted;
  saveSettings();
  if (audio) audio.setMuted(settings.muted);
  if (!settings.muted) unlockAudio();
  syncSettingsUI();
  if (audio && !settings.muted) audio.click();
}

function pixelRatio() {
  const dpr = window.devicePixelRatio || 1;
  return Math.min(dpr, settings.quality === 'high' ? 2 : 1);
}

function applyQuality(resize = true) {
  if (!renderer) return;
  renderer.setPixelRatio(pixelRatio());
  if (resize) {
    renderer.setSize(window.innerWidth, window.innerHeight, false);
  }
  if (env && env.sunLight) {
    const size = settings.quality === 'high' ? 2048 : 1024;
    env.sunLight.shadow.mapSize.set(size, size);
    if (env.sunLight.shadow.map) {
      env.sunLight.shadow.map.dispose();
      env.sunLight.shadow.map = null;
    }
  }
  if (car) car.setQuality(settings.quality);
  if (fx) fx.setViewport(renderer.domElement.height);
  if (env && env.setQuality) env.setQuality(settings.quality);
  if (env && env.ambient) {
    env.ambient.setViewport(renderer.domElement.height);
    env.ambient.setQuality(settings.quality);
  }
  if (postfx) {
    postfx.setQuality(settings.quality);
    postfx.setSize(window.innerWidth, window.innerHeight);
  }
}

function setQuality(quality) {
  settings.quality = quality === 'low' ? 'low' : 'high';
  saveSettings();
  applyQuality(true);
  syncSettingsUI();
  toast(`GRAPHICS · ${settings.quality.toUpperCase()}`, '', 1.1);
}

function applyTouchMode() {
  document.body.classList.toggle('touch-mode', settings.touch);
  const showTouch = settings.touch && (state === 'countdown' || state === 'playing');
  ui.touchUi.classList.toggle('is-hidden', !showTouch);
}

function syncSettingsUI() {
  ui.setSound.setAttribute('aria-checked', settings.muted ? 'false' : 'true');
  ui.setTc.setAttribute('aria-checked', settings.tc ? 'true' : 'false');
  ui.setShake.setAttribute('aria-checked', settings.shake ? 'true' : 'false');
  ui.setTouch.setAttribute('aria-checked', settings.touch ? 'true' : 'false');
  ui.btnSoundMenu.classList.toggle('is-muted', settings.muted);
  ui.setQHigh.classList.toggle('is-active', settings.quality === 'high');
  ui.setQLow.classList.toggle('is-active', settings.quality === 'low');
  ui.setQHigh.setAttribute('aria-pressed', settings.quality === 'high' ? 'true' : 'false');
  ui.setQLow.setAttribute('aria-pressed', settings.quality === 'low' ? 'true' : 'false');
}

/* --------------------------------------------------------------------------
   Controls
   -------------------------------------------------------------------------- */

function resetControls() {
  throttleSmoothed = 0;
  brakeSmoothed = 0;
  steerSmoothed = 0;
  debugControls = null;
}

function releaseTouchInputs() {
  for (const key of Object.keys(touchInput)) touchInput[key] = false;
  if (!ui.touchUi) return;
  ui.touchUi.querySelectorAll('.touch-btn.is-pressed').forEach((b) => b.classList.remove('is-pressed'));
}

function clickPointerNone() {
  // Blur buttons after a mouse/touch click so Space and Enter do not re-trigger them.
  if (document.activeElement && document.activeElement.tagName === 'BUTTON') {
    document.activeElement.blur();
  }
}

function readControls(dt) {
  if (debugControls) {
    return {
      throttle: clamp(debugControls.throttle || 0, 0, 1),
      brake: clamp(debugControls.brake || 0, 0, 1),
      steer: clamp(debugControls.steer || 0, -1, 1),
      handbrake: !!debugControls.handbrake,
    };
  }
  let throttle = 0;
  let brake = 0;
  let steerTarget = 0;
  let handbrake = false;

  if (keys.has('KeyW') || keys.has('ArrowUp') || touchInput.gas) throttle = 1;
  if (keys.has('KeyS') || keys.has('ArrowDown') || touchInput.brake) brake = 1;
  if (keys.has('KeyA') || keys.has('ArrowLeft') || touchInput.left) steerTarget += 1;
  if (keys.has('KeyD') || keys.has('ArrowRight') || touchInput.right) steerTarget -= 1;
  if (keys.has('Space') || touchInput.handbrake) handbrake = true;
  steerTarget = clamp(steerTarget, -1, 1);

  throttleSmoothed = damp(throttleSmoothed, throttle, 20, dt);
  brakeSmoothed = damp(brakeSmoothed, brake, 22, dt);
  steerSmoothed = damp(steerSmoothed, steerTarget, steerTarget === 0 ? 18 : 11, dt);
  if (steerTarget === 0 && Math.abs(steerSmoothed) < 0.002) steerSmoothed = 0;
  if (throttle === 0 && throttleSmoothed < 0.002) throttleSmoothed = 0;
  if (brake === 0 && brakeSmoothed < 0.002) brakeSmoothed = 0;

  return { throttle: throttleSmoothed, brake: brakeSmoothed, steer: steerSmoothed, handbrake };
}

function bindHoldButton(el, key) {
  if (!el) return;
  const setState = (on) => {
    touchInput[key] = on;
    el.classList.toggle('is-pressed', on);
    if (on) unlockAudio();
  };
  el.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    unlockAudio();
    try {
      el.setPointerCapture(e.pointerId);
    } catch (err) {
      // Some browsers do not allow capture; the press still works.
    }
    setState(true);
    if (ui.setTouch.getAttribute('aria-checked') !== 'true') {
      settings.touch = true;
      saveSettings();
      syncSettingsUI();
      applyTouchMode();
    }
  });
  el.addEventListener('pointerup', () => setState(false));
  el.addEventListener('pointercancel', () => setState(false));
  el.addEventListener('lostpointercapture', () => setState(false));
  el.addEventListener('contextmenu', (e) => e.preventDefault());
}

function cycleCamera() {
  cameraIndex = (cameraIndex + 1) % CAMS.length;
  settings.camera = cameraIndex;
  saveSettings();
  camInit = false;
  if (audio) audio.click();
  toast(`${CAMS[cameraIndex].name} CAM`, '', 0.9);
}

function resetCarToTrack() {
  if (state !== 'playing' || !car) return;
  const pos = car.body.translation();
  const near = track.nearest(pos.x, pos.z);
  car.placeAt(near.x + near.tx * 1.4, near.z + near.tz * 1.4, near.yaw);
  fx.clear();
  resetControls();
  wrongWayTimer = 0;
  wrongWayVisible = false;
  hide(ui.wrongWay);
  cancelDrift();
  shakeImpulse = 0;
  toast('BACK ON TRACK', '', 1.0);
}

function fullscreenElement() {
  return document.fullscreenElement || document.webkitFullscreenElement || null;
}

function lockLandscape() {
  try {
    if (screen.orientation && screen.orientation.lock) {
      const p = screen.orientation.lock('landscape');
      if (p && p.catch) p.catch(() => {});
    }
  } catch (err) {
    /* Orientation lock is optional; ignore unsupported browsers. */
  }
}

function syncFullscreenUI() {
  const on = !!fullscreenElement();
  for (const btn of [ui.btnFullscreenMenu, ui.btnFullscreenHud]) {
    if (!btn) continue;
    btn.classList.toggle('is-fullscreen', on);
    btn.setAttribute('aria-label', on ? 'Exit fullscreen' : 'Enter fullscreen');
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  }
  if (ui.btnFullscreen) {
    const label = ui.btnFullscreen.querySelector('strong');
    if (label) label.textContent = on ? 'EXIT FULLSCREEN' : 'FULLSCREEN';
  }
}

function toggleFullscreen() {
  const el = document.documentElement;
  try {
    if (!fullscreenElement()) {
      const request = el.requestFullscreen || el.webkitRequestFullscreen;
      if (!request) {
        toast('FULLSCREEN NOT AVAILABLE', '', 1.3);
        return;
      }
      const result = request.call(el);
      if (result && result.then) {
        result
          .then(() => {
            lockLandscape();
            syncFullscreenUI();
          })
          .catch(() => toast('FULLSCREEN NOT AVAILABLE', '', 1.3));
      } else {
        lockLandscape();
        syncFullscreenUI();
      }
    } else {
      const exit = document.exitFullscreen || document.webkitExitFullscreen;
      if (exit) {
        const result = exit.call(document);
        if (result && result.catch) result.catch(() => {});
      }
    }
  } catch (err) {
    toast('FULLSCREEN NOT AVAILABLE', '', 1.3);
  }
}

/* --------------------------------------------------------------------------
   Race flow
   -------------------------------------------------------------------------- */

function resetDriftState() {
  drift.active = false;
  drift.pending = 0;
  drift.mult = 1;
  drift.time = 0;
  drift.grace = 0;
  drift.offRoad = 0;
}

function cancelDrift() {
  resetDriftState();
}

function bankDrift() {
  const points = Math.floor(drift.pending);
  if (points >= 10) {
    styleTotal += points;
    toast(`DRIFT BANKED +${points}`, 'gold', 1.25);
  }
  resetDriftState();
}

function resetRaceState() {
  raceTime = 0;
  nextGate = 1;
  topSpeed = 0;
  styleTotal = 0;
  wrongWayTimer = 0;
  wrongWayVisible = false;
  hitCooldown = 0;
  shakeImpulse = 0;
  resultsTimer = 0;
  pendingResults = null;
  goDisplayTimer = 0;
  startLightsTimer = 0;
  finishTimerFx = 0;
  resetDriftState();
  resetControls();
  updateHudStatic();
}

function enterMenu() {
  state = 'menu';
  mode = 'timeAttack';
  keys.clear();
  releaseTouchInputs();
  resetControls();
  hide(ui.pause);
  hide(ui.help);
  hide(ui.results);
  hide(ui.hud);
  hide(ui.countdown);
  hide(ui.wrongWay);
  show(ui.menu);
  cancelDrift();
  drift.pending = 0;
  if (car) {
    const pose = track.getStartPose();
    car.placeAt(pose.x, pose.z, pose.yaw);
  }
  if (fx) fx.clear();
  if (env) env.resetCones();
  if (track) track.setStartLights(0, false);
  menuOrbit = 0;
  camInit = false;
  applyTouchMode();
  updateGarageUI();
}

function startRace(newMode) {
  if (!car) return;
  mode = newMode === 'free' ? 'free' : 'timeAttack';
  keys.clear();
  releaseTouchInputs();
  hide(ui.menu);
  hide(ui.pause);
  hide(ui.help);
  hide(ui.results);
  hide(ui.countdown);
  hide(ui.wrongWay);
  show(ui.hud);
  ui.racePanel.classList.toggle('is-free', mode === 'free');
  ui.navChip.classList.toggle('is-hidden', mode === 'free');

  resetRaceState();
  const pose = track.getStartPose();
  car.placeAt(pose.x, pose.z, pose.yaw);
  fx.clear();
  env.resetCones();
  camInit = false;
  camFov = CAMS[cameraIndex].fov;
  accumulator = 0;
  lastFrame = performance.now();

  if (mode === 'timeAttack') {
    state = 'countdown';
    countdownRemaining = 3.0;
    countdownShown = null;
    show(ui.countdown);
    track.setStartLights(0, false);
    updateCountdownDisplay();
  } else {
    state = 'playing';
    hide(ui.countdown);
    track.setStartLights(0, false);
  }
  applyTouchMode();
  if (audio) audio.resume();
  updateHudStatic();
}

function updateCountdownDisplay() {
  const n = Math.max(1, Math.ceil(countdownRemaining));
  if (n === countdownShown) return;
  countdownShown = n;
  setText(ui.countdownLabel, 'GET READY');
  setText(ui.countdownNum, String(n));
  ui.countdownNum.classList.remove('is-go');
  // Restart the pop animation.
  ui.countdownNum.classList.remove('pulse');
  void ui.countdownNum.offsetWidth;
  ui.countdownNum.classList.add('pulse');
  const lights = ui.countdownLights.querySelectorAll('i');
  const lit = 3 - n + 1;
  lights.forEach((el, i) => {
    el.classList.remove('go');
    el.classList.toggle('on', i < lit);
  });
  track.setStartLights(3 + (3 - n), false);
  if (audio) audio.countdownBeep('count');
}

function goRace() {
  state = 'playing';
  raceTime = 0;
  countdownRemaining = 0;
  startLightsTimer = 2.8;
  goDisplayTimer = 1.05;
  setText(ui.countdownLabel, 'LIGHTS OUT · GO');
  setText(ui.countdownNum, 'GO!');
  ui.countdownNum.classList.remove('pulse');
  void ui.countdownNum.offsetWidth;
  ui.countdownNum.classList.add('is-go', 'pulse');
  ui.countdownLights.querySelectorAll('i').forEach((el) => {
    el.classList.remove('on');
    el.classList.add('go');
  });
  show(ui.countdown);
  track.setStartLights(0, true);
  if (audio) audio.countdownBeep('go');
}

function pauseGame() {
  if (state !== 'playing' && state !== 'countdown') return;
  pausedFrom = state;
  state = 'paused';
  keys.clear();
  releaseTouchInputs();
  resetControls();
  syncSettingsUI();
  show(ui.pause);
  applyTouchMode();
  if (audio) audio.click();
}

function resumeGame() {
  if (state !== 'paused') return;
  state = pausedFrom;
  hide(ui.pause);
  keys.clear();
  releaseTouchInputs();
  resetControls();
  accumulator = 0;
  lastFrame = performance.now();
  applyTouchMode();
  if (audio) {
    audio.resume();
    audio.click();
  }
}

function finishRace() {
  if (state !== 'playing' || mode !== 'timeAttack') return;
  state = 'finished';
  const finalTime = raceTime;
  const spec = car.spec;
  const previous = bestTimes[spec.id];
  const isNewBest = !Number.isFinite(previous) || finalTime < previous;
  if (isNewBest) {
    bestTimes[spec.id] = finalTime;
    saveBest();
  }
  const t = spec.targets;
  let medal = 'finisher';
  if (finalTime <= t.gold) medal = 'gold';
  else if (finalTime <= t.silver) medal = 'silver';
  else if (finalTime <= t.bronze) medal = 'bronze';

  pendingResults = {
    time: finalTime,
    best: bestTimes[spec.id],
    isNewBest,
    topSpeed,
    style: Math.floor(styleTotal),
    medal,
  };
  resultsTimer = 1.4;
  goDisplayTimer = 0;
  hide(ui.countdown);
  hide(ui.wrongWay);
  wrongWayTimer = 0;
  wrongWayVisible = false;
  keys.clear();
  releaseTouchInputs();
  resetControls();
  cancelDrift();
  hitCooldown = 0;
  applyTouchMode();
  if (audio) audio.finish();
}

function showResults() {
  const r = pendingResults;
  if (!r) return;
  const spec = car.spec;
  setText(ui.resultsTime, formatTime(r.time));
  ui.resultsNewBest.classList.toggle('is-hidden', !r.isNewBest);
  setText(ui.resultsBest, formatTime(r.best));
  ui.resultsSpeed.innerHTML = `${Math.round(r.topSpeed)} <small>KM/H</small>`;
  setText(ui.resultsStyle, r.style.toLocaleString('en-US'));
  setText(ui.resultsCar, spec.name);
  setText(ui.resultsGold, spec.targets.gold.toFixed(2));
  setText(ui.resultsSilver, spec.targets.silver.toFixed(2));
  setText(ui.resultsBronze, spec.targets.bronze.toFixed(2));
  const medalClass = r.medal === 'gold' ? 'medal' : `medal ${r.medal}`;
  ui.resultsMedal.className = medalClass;
  setText(ui.medalLabel, r.medal === 'finisher' ? 'FINISHER' : r.medal.toUpperCase());
  hide(ui.pause);
  show(ui.results);
  hide(ui.touchUi);
}

/* --------------------------------------------------------------------------
   Physics step and race logic
   -------------------------------------------------------------------------- */

function stepPhysics(dt) {
  if (!car) return;
  const v = car.vehicle;

  if (state === 'menu') {
    car.update(dt, ZERO_CONTROLS, { onRoad: true, tc: true });
    physics.step();
    return;
  }

  if (state === 'countdown') {
    car.update(dt, ZERO_CONTROLS, { onRoad: true, tc: true });
    physics.step();
    countdownRemaining -= dt;
    if (countdownRemaining <= 0) {
      goRace();
    } else {
      updateCountdownDisplay();
    }
    return;
  }

  if (state === 'paused') return;

  const posBefore = car.body.translation();
  const near = track.nearest(posBefore.x, posBefore.z);
  const onRoad = state === 'playing' ? near.dist <= ROAD_HALF + 0.45 : true;

  let ctrl;
  if (state === 'playing') {
    ctrl = readControls(dt);
  } else {
    // Finished: brake gently to a stop without engaging reverse.
    const speed = v.planarSpeed;
    if (speed > 1.4 && v.forwardSpeed > 0.6) ctrl = { throttle: 0, brake: 0.5, steer: 0, handbrake: false };
    else if (speed > 0.05) ctrl = { throttle: 0, brake: 0, steer: 0, handbrake: true };
    else ctrl = { throttle: 0, brake: 0, steer: 0, handbrake: true };
  }

  const preVel = car.body.linvel();
  const preVx = preVel.x;
  const preVz = preVel.z;
  const preVy = preVel.y;

  car.update(dt, ctrl, { onRoad, tc: settings.tc });
  physics.step();

  if (hitCooldown > 0) hitCooldown -= dt;
  if (shakeImpulse > 0) shakeImpulse = Math.max(0, shakeImpulse - dt * 2.6);
  if (startLightsTimer > 0) {
    startLightsTimer -= dt;
    if (startLightsTimer <= 0 && track) track.setStartLights(0, false);
  }
  if (goDisplayTimer > 0) {
    goDisplayTimer -= dt;
    if (goDisplayTimer <= 0) hide(ui.countdown);
  }

  const postVel = car.body.linvel();
  const dvx = postVel.x - preVx;
  const dvy = postVel.y - preVy;
  const dvz = postVel.z - preVz;
  const dv = Math.hypot(dvx, dvy, dvz);

  if (state === 'playing') {
    // Impacts: lost kinetic speed becomes sparks, noise and a camera kick.
    const relativeDv = Math.abs(dv);
    if (relativeDv > 2.0 && hitCooldown <= 0) {
      hitCooldown = 0.22;
      const strength = clamp(relativeDv / 14, 0.18, 1);
      const p = car.body.translation();
      const fxX = p.x + (Math.random() - 0.5) * 1.2;
      const fxZ = p.z + (Math.random() - 0.5) * 1.2;
      fx.sparkBurst(fxX, 0.55, fxZ, 5 + Math.round(strength * 12), 0.55 + strength * 0.65);
      shakeImpulse = Math.min(1.2, shakeImpulse + strength * 0.9);
      if (audio) audio.collision(strength);
      if (relativeDv > 4.2) cancelDrift();
    }
    updateRaceStep(dt, near, postVel);
  }
}

function updateRaceStep(dt, near, postVel) {
  if (!car || state !== 'playing') return;
  const v = car.vehicle;
  const pos = car.body.translation();
  raceTime += dt;
  if (v.speedKmh > topSpeed) topSpeed = v.speedKmh;

  // Gate progression
  if (mode === 'timeAttack') {
    const gate = gateObjects[nextGate % GATE_COUNT];
    const dx = pos.x - gate.x;
    const dz = pos.z - gate.z;
    const d2 = dx * dx + dz * dz;
    if (d2 < 11.5 * 11.5) {
      if (nextGate === 0) {
        finishRace();
        return;
      }
      const passed = nextGate;
      track.flashGate(passed);
      if (audio) audio.checkpoint(passed / 9);
      nextGate = (passed + 1) % GATE_COUNT;
      if (nextGate === 0) toast('FINAL SECTOR · TAKE THE CHEQUERED FLAG', 'gold', 1.8);
      else toast(`CHECKPOINT ${passed} / 9`, '', 0.85);
    }
  }

  // Wrong-way detection
  const fwd = car.vehicle._fwd;
  const align = fwd.x * near.tx + fwd.z * near.tz;
  if (v.planarSpeed * 3.6 > 22 && align < -0.3) wrongWayTimer += dt;
  else wrongWayTimer = Math.max(0, wrongWayTimer - dt * 2.5);
  const wrong = wrongWayTimer > 0.65;
  if (wrong !== wrongWayVisible) {
    wrongWayVisible = wrong;
    ui.wrongWay.classList.toggle('is-hidden', !wrong);
  }

  updateDrift(dt, near);
}

function updateDrift(dt, near) {
  const v = car.vehicle;
  const speed = v.speedKmh;
  const lat = Math.abs(v.lateralSpeed);
  const d = drift;
  const drifting =
    v.grounded && speed > 34 && lat > 2.6 && !v.reversing && near.dist < ROAD_HALF + 3.2;

  if (drifting) {
    if (!d.active) {
      d.active = true;
      d.pending = 0;
      d.time = 0;
      d.mult = 1;
      d.grace = 0;
      d.offRoad = 0;
    }
    d.grace = 0;
    d.time += dt;
    d.mult = 1 + Math.min(3, Math.floor(d.time / 1.1) * 0.5);
    const slip = clamp(lat / 7.5, 0, 1.4);
    d.pending += speed * slip * 2.6 * d.mult * dt;
    if (v.offRoad) {
      d.offRoad += dt;
      if (d.offRoad > 0.22) cancelDrift();
    } else {
      d.offRoad = 0;
    }
  } else if (d.active) {
    d.grace += dt;
    if (d.grace > 0.55) bankDrift();
  }
}

/* --------------------------------------------------------------------------
   Frame update: camera, effects, HUD
   -------------------------------------------------------------------------- */

function frame(now) {
  requestAnimationFrame(frame);
  if (!renderer) return;
  let dt = (now - lastFrame) / 1000;
  lastFrame = now;
  if (!Number.isFinite(dt) || dt < 0) dt = 0;
  dt = Math.min(dt, 0.05);

  time += dt;

  if (state !== 'paused' && state !== 'loading' && !debugFrozen) {
    accumulator += dt;
    let steps = 0;
    const maxSteps = 4;
    while (accumulator >= FIXED_STEP && steps < maxSteps) {
      stepPhysics(FIXED_STEP);
      accumulator -= FIXED_STEP;
      steps++;
      if (state === 'paused') break;
    }
    if (accumulator > FIXED_STEP * maxSteps) accumulator = 0;
  }

  if (car) {
    car.syncVisuals(dt);
    car.group.updateMatrixWorld(true);
  }

  if (state !== 'paused' && !debugFrozen) {
    if (fx && car) fx.update(dt, car, { onRoad: state === 'menu' ? true : car.vehicle.onRoad });
    if (state === 'finished' && resultsTimer > 0) {
      resultsTimer -= dt;
      if (resultsTimer <= 0) showResults();
    }
  }

  updateCamera(dt);

  const gateMode = state === 'menu' ? 'free' : mode;
  track.updateGates(dt, time, gateMode, nextGate);

  if (car) {
    const t = car.body.translation();
    env.update(dt, time, camera, { x: t.x, y: t.y, z: t.z });
  } else {
    env.update(dt, time, camera, { x: 0, y: 0, z: 0 });
  }

  if (audio) audio.update(dt, car, state, settings);

  if (state === 'countdown' || state === 'playing' || state === 'finished') {
    updateHUD(dt);
    drawMinimap();
  }

  // WorldFX hook: render the planar water reflection before the main pass.
  if (env && env.updateReflection) env.updateReflection(renderer, camera);

  if (postfx) postfx.render(dt, time);
  else renderer.render(scene, camera);
}

function updateCamera(dt) {
  if (!car) return;
  const t = car.body.translation();
  const v = car.vehicle;

  if (debugCam) {
    camera.up.set(0, 1, 0);
    camera.position.set(debugCam.pos[0], debugCam.pos[1], debugCam.pos[2]);
    camera.lookAt(debugCam.target[0], debugCam.target[1], debugCam.target[2]);
    camera.fov = debugCam.fov || 40;
    camera.updateProjectionMatrix();
    return;
  }

  if (state === 'menu' || state === 'loading') {
    const yaw = v.getYaw();
    menuOrbit += dt;
    const a = yaw + Math.PI + 0.62 + Math.sin(menuOrbit * 0.17) * 0.22;
    const aspect = Math.max(0.3, window.innerWidth / Math.max(1, window.innerHeight));
    const r = 7.0 * clamp(1.25 / aspect, 1, 1.8);
    camera.up.set(0, 1, 0);
    camera.position.set(t.x + Math.sin(a) * r, t.y + 1.3, t.z + Math.cos(a) * r);
    camera.lookAt(t.x, t.y + 0.55, t.z);
    if (Math.abs(camera.fov - 38) > 0.01) {
      camera.fov = 38;
      camera.updateProjectionMatrix();
    }
    camFov = 38;
    camPos.copy(camera.position);
    camLook.set(t.x, t.y + 0.55, t.z);
    camInit = true;
    return;
  }

  const cfg = CAMS[cameraIndex];
  const speedNorm = clamp(Math.abs(v.forwardSpeed) / 62, 0, 1);
  let shakeAmp = 0;

  if (cfg.hood) {
    tmpV1.set(0, 0.54, 0.38);
    car.group.localToWorld(tmpV1);
    tmpV2.set(0, 0.48, 14);
    car.group.localToWorld(tmpV2);
    camPos.copy(tmpV1);
    camLook.copy(tmpV2);
    camera.position.copy(tmpV1);
    camera.up.set(0, 1, 0).applyQuaternion(car.group.quaternion);
    camera.lookAt(tmpV2);
    camInit = true;
  } else {
    const yaw = v.getYaw();
    const fxDir = Math.sin(yaw);
    const fzDir = Math.cos(yaw);
    const targetX = t.x - fxDir * cfg.dist;
    const targetZ = t.z - fzDir * cfg.dist;
    const targetY = Math.max(0.55, t.y + cfg.height - 0.62);
    const lookX = t.x + fxDir * cfg.lookAhead;
    const lookY = t.y + cfg.lookH;
    const lookZ = t.z + fzDir * cfg.lookAhead;

    if (!camInit) {
      camPos.set(targetX, targetY, targetZ);
      camLook.set(lookX, lookY, lookZ);
      camFov = cfg.fov;
      camInit = true;
    } else {
      const kp = 1 - Math.exp(-cfg.lambda * dt);
      const kl = 1 - Math.exp(-9.5 * dt);
      camPos.x += (targetX - camPos.x) * kp;
      camPos.y += (targetY - camPos.y) * kp;
      camPos.z += (targetZ - camPos.z) * kp;
      camLook.x += (lookX - camLook.x) * kl;
      camLook.y += (lookY - camLook.y) * kl;
      camLook.z += (lookZ - camLook.z) * kl;
    }
    camera.up.set(0, 1, 0);
    camera.position.copy(camPos);
    camera.lookAt(camLook);
  }

  if (settings.shake && (state === 'playing' || state === 'finished' || state === 'countdown')) {
    if (state === 'playing') {
      shakeAmp += speedNorm * speedNorm * 0.03;
      if (v.offRoad && v.planarSpeed > 4) shakeAmp += Math.min(0.06, v.planarSpeed * 0.0035);
      shakeAmp += shakeImpulse * 0.24;
    } else if (state === 'finished') {
      shakeAmp += shakeImpulse * 0.18;
    }
    if (cfg.hood) shakeAmp *= 0.5;
  }
  if (shakeAmp > 0.0004) {
    camera.position.x += (Math.random() - 0.5) * 2 * shakeAmp;
    camera.position.y += (Math.random() - 0.5) * 1.4 * shakeAmp;
    camera.position.z += (Math.random() - 0.5) * 2 * shakeAmp;
  }

  const targetFov = cfg.fov + (state === 'countdown' ? 0 : cfg.fovAdd * speedNorm);
  camFov = damp(camFov, targetFov, cfg.hood ? 6 : 3.2, dt);
  if (Math.abs(camera.fov - camFov) > 0.01) {
    camera.fov = camFov;
    camera.updateProjectionMatrix();
  }
}

/* --------------------------------------------------------------------------
   HUD and minimap
   -------------------------------------------------------------------------- */

function updateHudStatic() {
  if (!ui.hudMode) return;
  const free = mode === 'free';
  setText(ui.hudMode, free ? 'FREE ROAM' : 'TIME ATTACK');
  setText(ui.hudCpLabel, free ? 'TIMER' : 'CHECKPOINT');
  setText(ui.hudCp, free ? 'OFF' : `${nextGate % GATE_COUNT || GATE_COUNT} / 10`);
  ui.racePanel.classList.toggle('is-free', free);
}

let lastShiftState = '';
let lastDriftActive = false;

function updateHUD(dt) {
  if (!car || !ui.hud) return;
  const v = car.vehicle;
  const free = mode === 'free';

  // Timer / checkpoint
  if (free) {
    setText(ui.hudTimer, 'FREE');
    setText(ui.hudCpLabel, 'TIMER');
    setText(ui.hudCp, 'OFF');
    if (ui.hudProgress.style.width !== '0%') ui.hudProgress.style.width = '0%';
  } else {
    setText(ui.hudTimer, formatTime(raceTime));
    const atFinish = nextGate % GATE_COUNT === 0;
    setText(ui.hudCpLabel, atFinish ? 'FINISH' : 'CHECKPOINT');
    setText(ui.hudCp, `${atFinish ? 10 : nextGate} / 10`);
    const progress = atFinish ? 90 : (nextGate - 1) * 10;
    const w = `${progress}%`;
    if (ui.hudProgress.style.width !== w) ui.hudProgress.style.width = w;
  }

  // Speed, gear, gauge
  const speed = Math.round(v.speedKmh);
  setText(ui.hudSpeed, String(speed));
  setText(ui.hudGear, v.getGearLabel());
  const pct = clamp(speed / GAUGE_MAX, 0, 1) * 100;
  const dash = `${pct.toFixed(1)} 100`;
  if (ui.gaugeArc.__dash !== dash) {
    ui.gaugeArc.__dash = dash;
    ui.gaugeArc.style.strokeDasharray = dash;
  }

  // Shift lights
  const rpmN = v.rpmNorm;
  let shiftKey = '';
  const thresholds = [0.62, 0.7, 0.77, 0.84, 0.9, 0.955];
  for (let i = 0; i < thresholds.length; i++) {
    const on = rpmN >= thresholds[i] && v.gear > 0;
    if (on) shiftKey += '1'; else shiftKey += '0';
  }
  if (shiftKey !== lastShiftState) {
    lastShiftState = shiftKey;
    ui.shiftLights.forEach((el, i) => {
      const on = shiftKey[i] === '1';
      el.classList.toggle('on', on);
      el.classList.toggle('hot', on && i >= 2 && i < 5);
      el.classList.toggle('red', on && i >= 5);
    });
  }

  // Drift pop and style
  const popActive = drift.active;
  if (popActive !== lastDriftActive) {
    lastDriftActive = popActive;
    ui.driftPop.classList.toggle('is-active', popActive);
  }
  if (popActive) {
    setText(ui.driftScore, String(Math.floor(drift.pending)));
    setText(ui.driftMult, `×${drift.mult.toFixed(1)}`);
  }
  setText(ui.hudStyle, Math.floor(styleTotal + (popActive ? drift.pending : 0)).toLocaleString('en-US'));

  // Navigation chip + minimap target (time attack only)
  if (!free && mode === 'timeAttack' && state !== 'finished') {
    const pos = car.body.translation();
    const gate = gateObjects[nextGate % GATE_COUNT];
    const dx = gate.x - pos.x;
    const dz = gate.z - pos.z;
    const dist = Math.hypot(dx, dz);
    const yaw = v.getYaw();
    const bearing = Math.atan2(dx, dz) - yaw;
    const deg = clamp(-bearing * (180 / Math.PI), -180, 180);
    const rot = `rotate(${deg.toFixed(0)}deg)`;
    if (ui.navArrow.__rot !== rot) {
      ui.navArrow.__rot = rot;
      ui.navArrow.style.transform = rot;
    }
    setText(ui.navDist, dist >= 1000 ? `${(dist / 1000).toFixed(2)} km` : `${Math.round(dist)} m`);
    ui.navChip.classList.remove('is-hidden');
  } else {
    ui.navChip.classList.add('is-hidden');
  }

  // Speed vignette
  const speedNorm = clamp(v.planarSpeed / 62, 0, 1);
  const vig = (speedNorm * speedNorm * 0.85).toFixed(2);
  if (ui.speedFx.__vig !== vig) {
    ui.speedFx.__vig = vig;
    ui.speedFx.style.opacity = vig;
  }
}

function buildMinimap() {
  const cv = ui.minimap;
  const W = cv.width;
  const H = cv.height;
  mapState.W = W;
  mapState.H = H;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const p of track.points) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.z < minZ) minZ = p.z;
    if (p.z > maxZ) maxZ = p.z;
  }
  const padX = 46;
  const padY = 36;
  const s = Math.min((W - padX * 2) / (maxX - minX), (H - padY * 2) / (maxZ - minZ));
  const ox = (W - (maxX - minX) * s) / 2 - minX * s;
  const oy = (H - (maxZ - minZ) * s) / 2 - minZ * s;
  mapState.s = s;
  mapState.ox = ox;
  mapState.oy = oy;

  const off = document.createElement('canvas');
  off.width = W;
  off.height = H;
  const o = off.getContext('2d');
  const tracePath = () => {
    o.beginPath();
    const n = track.sampleCount;
    for (let i = 0; i <= n; i++) {
      const p = track.points[i % n];
      const x = p.x * s + ox;
      const y = p.z * s + oy;
      if (i === 0) o.moveTo(x, y);
      else o.lineTo(x, y);
    }
    o.closePath();
  };
  o.lineJoin = 'round';
  o.lineCap = 'round';
  // Soft drop shadow
  o.save();
  o.shadowColor = 'rgba(0,0,0,0.55)';
  o.shadowBlur = 10;
  tracePath();
  o.strokeStyle = 'rgba(6,8,16,0.75)';
  o.lineWidth = 15;
  o.stroke();
  o.restore();
  // Road surface
  tracePath();
  o.strokeStyle = 'rgba(255,255,255,0.18)';
  o.lineWidth = 9;
  o.stroke();
  tracePath();
  o.strokeStyle = 'rgba(255,241,226,0.92)';
  o.lineWidth = 3;
  o.stroke();

  // Start / finish tick mark
  const st = gateObjects[0];
  const sx = st.x * s + ox;
  const sy = st.z * s + oy;
  const tx = Math.sin(st.yaw);
  const tz = Math.cos(st.yaw);
  o.strokeStyle = '#ffb65e';
  o.lineWidth = 3;
  o.beginPath();
  o.moveTo(sx - tz * 8, sy + tx * 8);
  o.lineTo(sx + tz * 8, sy - tx * 8);
  o.stroke();

  mapState.off = off;
  mapState.gates = gateObjects.map((g) => ({ x: g.x * s + ox, y: g.z * s + oy }));
}

function drawMinimap() {
  if (!mapState.off || !car) return;
  const cv = ui.minimap;
  const ctx = cv.getContext('2d');
  const W = mapState.W;
  const H = mapState.H;
  const { s, ox, oy } = mapState;
  ctx.clearRect(0, 0, W, H);
  ctx.drawImage(mapState.off, 0, 0);

  const free = mode !== 'timeAttack';
  const activeGate = nextGate % GATE_COUNT;
  const pulse = 0.5 + 0.5 * Math.sin(time * 5.2);

  // Gate dots
  for (let i = 1; i < GATE_COUNT; i++) {
    const p = mapState.gates[i];
    let color = 'rgba(255,255,255,0.28)';
    let r = 3.2;
    if (!free) {
      if (i === activeGate) {
        color = '#ffb65e';
        r = 5.2 + pulse * 1.6;
      } else if (activeGate === 0 || i < activeGate) {
        color = 'rgba(109,255,176,0.85)';
      }
    }
    ctx.beginPath();
    ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
  }

  // Start/finish marker
  const startP = mapState.gates[0];
  const finishNext = !free && activeGate === 0;
  ctx.beginPath();
  ctx.arc(startP.x, startP.y, finishNext ? 5.4 + pulse * 1.8 : 3.5, 0, Math.PI * 2);
  ctx.fillStyle = finishNext ? '#6dffb0' : '#ffb65e';
  ctx.fill();
  if (finishNext) {
    ctx.lineWidth = 2;
    ctx.strokeStyle = 'rgba(109,255,176,0.5)';
    ctx.beginPath();
    ctx.arc(startP.x, startP.y, 9 + pulse * 4, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Car arrow
  const pos = car.body.translation();
  const px = pos.x * s + ox;
  const py = pos.z * s + oy;
  const yaw = car.vehicle.getYaw();
  const fxDir = Math.sin(yaw);
  const fzDir = Math.cos(yaw);
  const rx = -fzDir;
  const ry = fxDir;
  ctx.save();
  ctx.shadowColor = 'rgba(255,140,60,0.9)';
  ctx.shadowBlur = 10;
  ctx.beginPath();
  ctx.moveTo(px + fxDir * 11, py + fzDir * 11);
  ctx.lineTo(px - fxDir * 7 + rx * 6.5, py - fzDir * 7 + ry * 6.5);
  ctx.lineTo(px - fxDir * 3.5, py - fzDir * 3.5);
  ctx.lineTo(px - fxDir * 7 - rx * 6.5, py - fzDir * 7 - ry * 6.5);
  ctx.closePath();
  ctx.fillStyle = '#ffb347';
  ctx.fill();
  ctx.shadowBlur = 0;
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#fff6ea';
  ctx.stroke();
  ctx.restore();
}

/* --------------------------------------------------------------------------
   Events
   -------------------------------------------------------------------------- */

function wireEvents() {
  const bindClick = (el, fn) => {
    if (!el) return;
    el.addEventListener('click', (e) => {
      unlockAudio();
      if (audio) audio.click();
      fn(e);
      if (e.detail > 0) clickPointerNone();
    });
  };

  bindClick(ui.btnStart, () => startRace('timeAttack'));
  bindClick(ui.btnFree, () => startRace('free'));
  bindClick(ui.btnHelp, () => show(ui.help));
  bindClick(ui.btnHelpX, () => hide(ui.help));
  bindClick(ui.btnHelpClose, () => hide(ui.help));
  bindClick(ui.btnSoundMenu, toggleMute);
  bindClick(ui.carPrev, () => selectCar(-1));
  bindClick(ui.carNext, () => selectCar(1));

  bindClick(ui.btnCamera, cycleCamera);
  bindClick(ui.btnPause, pauseGame);
  bindClick(ui.btnResume, resumeGame);
  bindClick(ui.btnResumeX, resumeGame);
  bindClick(ui.btnRestart, () => startRace(mode));
  bindClick(ui.btnQuit, enterMenu);
  bindClick(ui.btnFullscreen, toggleFullscreen);
  bindClick(ui.btnFullscreenMenu, toggleFullscreen);
  bindClick(ui.btnFullscreenHud, toggleFullscreen);
  document.addEventListener('fullscreenchange', syncFullscreenUI);
  document.addEventListener('webkitfullscreenchange', syncFullscreenUI);
  syncFullscreenUI();

  bindClick(ui.btnAgain, () => startRace('timeAttack'));
  bindClick(ui.btnResultsFree, () => startRace('free'));
  bindClick(ui.btnResultsMenu, enterMenu);

  bindClick(ui.setSound, toggleMute);
  bindClick(ui.setTc, () => {
    settings.tc = !settings.tc;
    saveSettings();
    syncSettingsUI();
    toast(settings.tc ? 'TRACTION CONTROL ON' : 'TRACTION CONTROL OFF', '', 1.0);
  });
  bindClick(ui.setShake, () => {
    settings.shake = !settings.shake;
    saveSettings();
    syncSettingsUI();
  });
  bindClick(ui.setTouch, () => {
    settings.touch = !settings.touch;
    saveSettings();
    syncSettingsUI();
    applyTouchMode();
  });
  bindClick(ui.setQHigh, () => setQuality('high'));
  bindClick(ui.setQLow, () => setQuality('low'));

  // Overlay backdrop clicks (clicking outside the modal closes help, not pause).
  ui.help.addEventListener('click', (e) => {
    if (e.target === ui.help) hide(ui.help);
  });

  // Touch driving buttons
  bindHoldButton(ui.touchLeft, 'left');
  bindHoldButton(ui.touchRight, 'right');
  bindHoldButton(ui.touchGas, 'gas');
  bindHoldButton(ui.touchBrake, 'brake');
  bindHoldButton(ui.touchHandbrake, 'handbrake');

  // First interaction anywhere wakes the audio context.
  window.addEventListener('pointerdown', unlockAudio, { capture: true, passive: true });
  window.addEventListener('keydown', unlockAudio, { capture: true });

  // Keyboard
  const gameKeys = new Set([
    'ArrowUp',
    'ArrowDown',
    'ArrowLeft',
    'ArrowRight',
    'Space',
    'KeyW',
    'KeyA',
    'KeyS',
    'KeyD',
  ]);
  window.addEventListener('keydown', (e) => {
    const racing = state === 'playing' || state === 'countdown';
    if (e.repeat) {
      if (racing && gameKeys.has(e.code)) e.preventDefault();
      return;
    }
    if (racing && gameKeys.has(e.code)) e.preventDefault();

    if (e.code === 'KeyF') {
      toggleFullscreen();
      return;
    }
    if (e.code === 'KeyM') {
      toggleMute();
      return;
    }
    if (e.code === 'Escape') {
      if (!ui.help.classList.contains('is-hidden')) {
        hide(ui.help);
      } else if (racing) {
        pauseGame();
      } else if (state === 'paused') {
        resumeGame();
      }
      return;
    }
    if (e.code === 'KeyP') {
      if (racing) pauseGame();
      else if (state === 'paused') resumeGame();
      return;
    }
    if (e.code === 'KeyC') {
      if (racing || state === 'finished') cycleCamera();
      return;
    }
    if (e.code === 'KeyR') {
      if (state === 'playing') resetCarToTrack();
      return;
    }
    if (e.code === 'Enter') {
      if (state === 'menu' && ui.help.classList.contains('is-hidden')) {
        if (audio) audio.click();
        startRace('timeAttack');
      }
      return;
    }

    // Driving keys are only held while the car is actually under driver control.
    if (racing) keys.add(e.code);
  });

  window.addEventListener('keyup', (e) => {
    keys.delete(e.code);
  });

  // Losing focus: stop inputs and pause an active run.
  window.addEventListener('blur', () => {
    keys.clear();
    releaseTouchInputs();
    if (state === 'playing' || state === 'countdown') pauseGame();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      keys.clear();
      releaseTouchInputs();
      if (state === 'playing' || state === 'countdown') pauseGame();
    }
  });

  window.addEventListener('resize', onResize);
  window.addEventListener('orientationchange', () => setTimeout(onResize, 120));

  const touchRoot = ui.touchUi;
  touchRoot.addEventListener('contextmenu', (e) => e.preventDefault());
  const canvas = $('game-canvas');
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
}

function onResize() {
  if (!renderer) return;
  const w = Math.max(1, window.innerWidth);
  const h = Math.max(1, window.innerHeight);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setPixelRatio(pixelRatio());
  renderer.setSize(w, h, false);
  if (fx) fx.setViewport(renderer.domElement.height);
  if (env && env.ambient) env.ambient.setViewport(renderer.domElement.height);
  if (postfx) postfx.setSize(w, h);
}

/* --------------------------------------------------------------------------
   Debug / test hooks (used for automated checks, not shown in the UI)
   -------------------------------------------------------------------------- */

window.__apex = {
  get state() { return state; },
  get mode() { return mode; },
  get car() { return car; },
  get track() { return track; },
  get scene() { return scene; },
  get camera() { return camera; },
  get renderer() { return renderer; },
  get postfx() { return postfx; },
  get physics() { return physics; },
  get settings() { return settings; },
  get raceTime() { return raceTime; },
  get nextGate() { return nextGate; },
  get styleTotal() { return styleTotal; },
  get topSpeed() { return topSpeed; },
  get bestTimes() { return bestTimes; },
  get drift() { return drift; },
  get fx() { return fx; },
  get ui() { return ui; },
  startRace,
  enterMenu,
  pauseGame,
  resumeGame,
  cycleCamera,
  toggleFullscreen,
  resetCarToTrack,
  selectCar,
  selectPaint,
  setQuality,
  setDebugControls(c) { debugControls = c ? { ...c } : null; },
  setFrozen(v) { debugFrozen = !!v; },
  setDebugCamera(pos, target, fov = 40) {
    debugCam = pos ? { pos, target, fov } : null;
  },
  setTime(seconds) { raceTime = seconds; },
  jumpToGate(index, lateral = 0) {
    if (!car) return;
    const g = track.getGate(index);
    car.placeAt(g.x - Math.sin(g.yaw) * 4 + Math.cos(g.yaw) * lateral, g.z - Math.cos(g.yaw) * 4 - Math.sin(g.yaw) * lateral, g.yaw);
    camInit = false;
  },
  forceLightsOut() {
    if (state === 'countdown') {
      countdownRemaining = 0.001;
    }
  },
  advance(seconds = 1) {
    // Deterministic physics fast-forward for automated checks (no rendering).
    const steps = Math.min(3600, Math.round(seconds / FIXED_STEP));
    for (let i = 0; i < steps; i++) {
      if (state === 'paused' || state === 'loading') break;
      stepPhysics(FIXED_STEP);
      if (fx && car) {
        car.syncVisuals(FIXED_STEP);
        car.group.updateMatrixWorld(true);
        fx.update(FIXED_STEP, car, { onRoad: state === 'menu' ? true : car.vehicle.onRoad });
      }
    }
    if (car) {
      car.syncVisuals(0);
      car.group.updateMatrixWorld(true);
    }
  },
};

boot();
