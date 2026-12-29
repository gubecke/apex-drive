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
import { MusicEngine } from './music.js';
import { GhostRecorder, GhostView, ghostPoseAt, ghostSplitDelta, formatGhostDelta, saveGhost, loadGhost } from './ghost.js';
import { GamepadInput } from './gamepad.js';
import { AutoPerfMonitor } from './autoperf.js';
import { IslandGoals } from './goals.js';
import { RivalCar, createLapTracker } from './rival.js';
import { ProgressStore, PREMIUM_PAINTS } from './progression.js';
import { CIRCUITS, DEFAULT_CIRCUIT_ID, getCircuit, getCircuitRuntime, targetsFor, goalLayoutFor, circuitOutline } from './circuits.js';
import { clamp, damp, formatTime, smoothstep } from './utils.js';

const FIXED_STEP = 1 / 60;
const GAUGE_MAX = 280;
const STORAGE_SETTINGS = 'apexdrive.settings.v1';
const STORAGE_BEST = 'apexdrive.best.v1';
const STORAGE_GOALS = 'apexdrive.goals.v1';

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
  music: true,
  circuit: DEFAULT_CIRCUIT_ID,
};

const settings = { ...defaultSettings, ...loadJSON(STORAGE_SETTINGS, {}) };
settings.paints = { ...(loadJSON(STORAGE_SETTINGS, {}).paints || {}) };
settings.car = clamp(Number(settings.car) || 0, 0, CAR_SPECS.length - 1);
settings.camera = clamp(Number(settings.camera) || 0, 0, CAMS.length - 1);
settings.quality = settings.quality === 'low' ? 'low' : 'high';
settings.touch = !!settings.touch;
settings.music = settings.music !== false;
if (!CIRCUITS.some((c) => c.id === settings.circuit)) settings.circuit = DEFAULT_CIRCUIT_ID;
const bestTimes = loadJSON(STORAGE_BEST, {});
const saveSettings = () => saveJSON(STORAGE_SETTINGS, settings);
const saveBest = () => saveJSON(STORAGE_BEST, bestTimes);
// Best times and ghosts are stored per circuit. The original Sunset Circuit
// keeps the legacy keys so old saves keep working.
const bestKey = (specId, cid = circuitId) => (cid === DEFAULT_CIRCUIT_ID ? specId : `${cid}:${specId}`);
const goalsStorageKey = (cid = circuitId) => (cid === DEFAULT_CIRCUIT_ID ? STORAGE_GOALS : `${STORAGE_GOALS}.${cid}`);
const titleCase = (name) => String(name).toLowerCase().replace(/\b\w/g, (m) => m.toUpperCase());

/* --------------------------------------------------------------------------
   Game state
   -------------------------------------------------------------------------- */

let renderer = null;
let scene = null;
let camera = null;
let physics = null;
let track = null;
let circuit = null; // active circuit definition (src/circuits.js)
let circuitRuntime = null; // paces, targets and Free Roam goals for the active circuit
let circuitId = DEFAULT_CIRCUIT_ID;
let env = null;
let postfx = null;
let fx = null;
let audio = null;
let music = null;
let progress = null;
let padInput = null;
let padFrame = null;
let perfMonitor = null;
let autoPerfDone = false;
let goals = null;
let rival = null;
let lapTracker = null;
let ghostView = null;
let ghostData = null;
let ghostRecorder = null;
let runSplits = [];
let wakeLock = null;
let rotateDismissed = false;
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
let duelGapMeters = 0;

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
    btnDuel: $('btn-duel'),
    btnHelp: $('btn-help'),
    btnCircuit: $('btn-circuit'),
    circuitSelect: $('circuit-select'),
    circuitGrid: $('circuit-grid'),
    circuitCurrentName: $('circuit-current-name'),
    btnCircuitClose: $('btn-circuit-close'),
    menuKicker: $('menu-kicker'),
    brandCircuit: $('brand-circuit'),
    minimapLabel: $('minimap-label'),
    helpLead: $('help-lead'),
    splitDelta: $('split-delta'),
    duelChip: $('duel-chip'),
    duelPos: $('duel-pos'),
    duelGap: $('duel-gap'),
    freeGoals: $('free-goals'),
    fgCoins: $('fg-coins'),
    fgZones: $('fg-zones'),
    fgTraps: $('fg-traps'),
    fgLive: $('fg-live'),
    styleBank: $('style-bank'),
    rotateHint: $('rotate-hint'),
    setMusic: $('set-music'),
    resultsKicker: $('results-kicker'),
    resultsTitle: $('results-title'),
    resultsTargets: $('results-targets'),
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

    circuit = getCircuit(settings.circuit);
    circuitId = circuit.id;
    circuitRuntime = getCircuitRuntime(circuit);
    track = new Track(scene, renderer, circuit);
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
    music = new MusicEngine();
    progress = new ProgressStore();
    padInput = new GamepadInput();
    perfMonitor = new AutoPerfMonitor();

    try {
      goals = new IslandGoals(scene, track, { quality: settings.quality, layout: goalLayoutFor(circuitId) });
      goals.loadSave(loadJSON(goalsStorageKey(), {}));
      goals.setActive(false);
    } catch (err) {
      console.warn('Free roam goals unavailable:', err);
      goals = null;
    }

    cameraIndex = settings.camera;
    camFov = CAMS[cameraIndex].fov;

    createSelectedCar();
    try {
      const rivalSpec = CAR_SPECS.find((s) => s.id === 'bandit') || CAR_SPECS[0];
      rival = new RivalCar(scene, track, {
        spec: rivalSpec,
        paintHex: 0x24324f,
        quality: settings.quality,
        options: { cruiseKmh: circuitRuntime.rival.cruiseKmh },
      });
      rival.setVisible(false);
      lapTracker = createLapTracker(track);
    } catch (err) {
      console.warn('Rival car unavailable:', err);
      rival = null;
      lapTracker = null;
    }
    buildMinimap();
    buildCircuitCards();
    updateCircuitUI();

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

// Resolve the selected paint for a car: a stock index or an unlocked premium id.
function currentPaintFor(spec) {
  const sel = settings.paints[spec.id];
  if (typeof sel === 'string') {
    const prem = PREMIUM_PAINTS.find((p) => p.id === sel);
    if (prem && progress && progress.ownsPaint(sel)) {
      return { hex: prem.hex, stockIndex: -1, premiumId: sel, name: prem.name };
    }
  }
  const idx = clamp(Number.isFinite(Number(sel)) ? Number(sel) : 0, 0, spec.paints.length - 1);
  return { hex: spec.paints[idx].hex, stockIndex: idx, premiumId: null, name: spec.paints[idx].name };
}

function refreshGhostView() {
  if (ghostView) {
    ghostView.dispose();
    ghostView = null;
  }
  if (!scene || !car) return;
  try {
    const paint = currentPaintFor(car.spec);
    ghostView = new GhostView(scene, car.spec, paint.hex, { quality: settings.quality });
    ghostView.setVisible(false);
  } catch (err) {
    console.warn('Ghost view unavailable:', err);
    ghostView = null;
  }
}

function createSelectedCar() {
  if (car) {
    car.dispose();
    car = null;
  }
  const spec = CAR_SPECS[settings.car];
  const paint = currentPaintFor(spec);
  car = new Car({
    scene,
    world: physics,
    RAPIER,
    spec,
    paintIndex: paint.stockIndex >= 0 ? paint.stockIndex : 0,
    quality: settings.quality,
  });
  if (paint.stockIndex < 0) car.setPaintHex(paint.hex);
  const pose = track.getStartPose();
  car.placeAt(pose.x, pose.z, pose.yaw);
  resetControls();
  refreshGhostView();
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

  const activePaint = currentPaintFor(spec);
  ui.paintSwatches.innerHTML = '';
  spec.paints.forEach((paint, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `swatch${activePaint.stockIndex === i ? ' is-active' : ''}`;
    b.style.backgroundColor = hexCss(paint.hex);
    b.title = paint.name;
    b.setAttribute('aria-label', `Paint: ${paint.name}`);
    b.setAttribute('aria-pressed', activePaint.stockIndex === i ? 'true' : 'false');
    b.addEventListener('click', () => {
      unlockAudio();
      selectPaint(i);
    });
    ui.paintSwatches.appendChild(b);
  });
  if (progress) {
    const brk = document.createElement('span');
    brk.className = 'swatch-break';
    ui.paintSwatches.appendChild(brk);
    progress.getPaintCatalog().forEach((paint) => {
      const b = document.createElement('button');
      b.type = 'button';
      const active = activePaint.premiumId === paint.id;
      b.className = `swatch swatch-premium${active ? ' is-active' : ''}${paint.owned ? '' : ' is-locked'}`;
      b.style.backgroundColor = hexCss(paint.hex);
      b.title = paint.owned ? `${paint.name} — unlocked` : `${paint.name} — ${paint.cost} style points`;
      b.setAttribute('aria-label', paint.owned
        ? `Paint: ${paint.name}`
        : `Locked paint: ${paint.name}, costs ${paint.cost} style points`);
      b.setAttribute('aria-pressed', active ? 'true' : 'false');
      if (!paint.owned) {
        const lock = document.createElement('span');
        lock.className = 'swatch-lock';
        lock.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 10V8a5 5 0 0 1 10 0v2h1.5v10h-13V10H7Zm2 0h6V8a3 3 0 0 0-6 0v2Z" fill="currentColor"/></svg>';
        b.appendChild(lock);
        const tag = document.createElement('span');
        tag.className = 'swatch-cost';
        tag.textContent = paint.cost >= 1000 ? `${(paint.cost / 1000).toFixed(paint.cost % 1000 === 0 ? 0 : 1)}k` : String(paint.cost);
        b.appendChild(tag);
      }
      b.addEventListener('click', () => {
        unlockAudio();
        clickPremiumPaint(paint.id);
      });
      ui.paintSwatches.appendChild(b);
    });
  }

  updateStyleBankUI();
  const best = bestTimes[bestKey(spec.id)];
  setText(ui.menuBest, Number.isFinite(best) ? formatTime(best) : '--:--.--');
  setText(ui.menuTarget, formatTime(targetsFor(spec, circuitId).gold));
}

function updateStyleBankUI() {
  if (!ui.styleBank || !progress) return;
  setText(ui.styleBank, Math.floor(progress.styleBank).toLocaleString('en-US'));
}

function announceUnlocked(list) {
  if (!list || !list.length) return;
  for (const a of list) {
    toast(`ACHIEVEMENT · ${a.name}${a.styleReward ? ` +${a.styleReward}` : ''}`, 'gold', 2.4);
  }
  updateStyleBankUI();
}

function awardStyle(points, reason = '') {
  const n = Math.floor(Number(points) || 0);
  if (n <= 0 || !progress) return null;
  const res = progress.addStyle(n, reason);
  if (res && res.unlocked && res.unlocked.length) announceUnlocked(res.unlocked);
  if (state === 'menu') updateStyleBankUI();
  return res;
}

function clickPremiumPaint(id) {
  if (!progress) return;
  const paint = PREMIUM_PAINTS.find((p) => p.id === id);
  if (!paint) return;
  if (!progress.ownsPaint(id)) {
    const res = progress.buyPaint(id);
    if (!res.ok) {
      if (audio) audio.click();
      if (res.reason === 'poor') toast(`NEED ${res.missing} MORE STYLE POINTS`, '', 1.6);
      return;
    }
    if (audio) {
      audio.click();
      audio.checkpoint(1);
    }
    toast(`PAINT UNLOCKED · ${paint.name}`, 'gold', 2.0);
    if (res.unlocked && res.unlocked.length) announceUnlocked(res.unlocked);
  } else if (audio) {
    audio.click();
  }
  selectPaint(id);
}

function selectPaint(sel) {
  if (!car) return;
  const spec = car.spec;
  if (typeof sel === 'string') {
    const prem = PREMIUM_PAINTS.find((p) => p.id === sel);
    if (!prem || !progress || !progress.ownsPaint(sel)) return;
    settings.paints[spec.id] = sel;
    saveSettings();
    car.setPaintHex(prem.hex);
  } else {
    const paintIndex = clamp(sel, 0, spec.paints.length - 1);
    settings.paints[spec.id] = paintIndex;
    saveSettings();
    car.setPaint(paintIndex);
  }
  updateStyleBankUI();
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
  if (audio) {
    if (!audio.ctx) audio.init().then(() => audio.resume());
    else audio.resume();
  }
  if (music && settings.music) {
    music.start().then(() => {
      if (music) music.setMuted(settings.muted);
    }).catch(() => {});
  }
}

function toggleMute() {
  settings.muted = !settings.muted;
  saveSettings();
  if (audio) audio.setMuted(settings.muted);
  if (music) music.setMuted(settings.muted);
  if (!settings.muted) unlockAudio();
  syncSettingsUI();
  if (audio && !settings.muted) audio.click();
}

function toggleMusic() {
  settings.music = !settings.music;
  saveSettings();
  syncSettingsUI();
  if (settings.music) {
    unlockAudio();
    if (music) {
      music.setMuted(settings.muted);
      music.start().catch(() => {});
    }
    toast('MUSIC ON', '', 1.0);
  } else {
    if (music) music.stop();
    toast('MUSIC OFF', '', 1.0);
  }
}

function haptic(ms) {
  if (!settings.touch) return;
  try {
    if (typeof navigator !== 'undefined' && navigator.vibrate) navigator.vibrate(ms);
  } catch (err) {
    /* Vibration is optional. */
  }
}

async function acquireWakeLock() {
  try {
    if (typeof navigator === 'undefined' || !('wakeLock' in navigator)) return;
    if (document.visibilityState !== 'visible' || wakeLock) return;
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener('release', () => {
      wakeLock = null;
    });
  } catch (err) {
    wakeLock = null;
  }
}

function releaseWakeLock() {
  try {
    if (wakeLock) wakeLock.release();
  } catch (err) {
    /* Ignore release errors. */
  }
  wakeLock = null;
}

function updateRotateHint() {
  if (!ui.rotateHint) return;
  const portrait = window.innerHeight > window.innerWidth * 1.08;
  const racing = state === 'countdown' || state === 'playing';
  const showHint = settings.touch && portrait && racing && !rotateDismissed;
  ui.rotateHint.classList.toggle('is-hidden', !showHint);
  ui.rotateHint.setAttribute('aria-hidden', showHint ? 'false' : 'true');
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
  if (rival) rival.setQuality(settings.quality);
  if (goals) goals.setQuality(settings.quality);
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
  updateRotateHint();
}

function syncSettingsUI() {
  ui.setSound.setAttribute('aria-checked', settings.muted ? 'false' : 'true');
  if (ui.setMusic) ui.setMusic.setAttribute('aria-checked', settings.music ? 'true' : 'false');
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
  if (padFrame && padFrame.connected) {
    throttle = Math.max(throttle, clamp(padFrame.throttle || 0, 0, 1));
    brake = Math.max(brake, clamp(padFrame.brake || 0, 0, 1));
    steerTarget += padFrame.steer || 0;
    handbrake = handbrake || !!padFrame.handbrake;
  }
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
    awardStyle(points, 'drift');
    if (progress) {
      const res = progress.recordDrift(points);
      if (res && res.unlocked && res.unlocked.length) announceUnlocked(res.unlocked);
    }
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
  duelGapMeters = 0;
  runSplits = [];
  hide(ui.splitDelta);
  resetDriftState();
  resetControls();
  if (perfMonitor) perfMonitor.reset();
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
  hide(ui.circuitSelect);
  hide(ui.results);
  hide(ui.hud);
  hide(ui.countdown);
  hide(ui.wrongWay);
  show(ui.menu);
  updateCircuitUI();
  cancelDrift();
  drift.pending = 0;
  if (car) {
    const pose = track.getStartPose();
    car.placeAt(pose.x, pose.z, pose.yaw);
  }
  if (fx) fx.clear();
  if (env) env.resetCones();
  if (track) track.setStartLights(0, false);
  if (ghostView) ghostView.setVisible(false);
  if (rival) rival.setVisible(false);
  if (goals) goals.setActive(false);
  releaseWakeLock();
  hide(ui.duelChip);
  hide(ui.freeGoals);
  hide(ui.splitDelta);
  menuOrbit = 0;
  camInit = false;
  applyTouchMode();
  updateGarageUI();
}

function startRace(newMode) {
  if (!car) return;
  mode = newMode === 'free' ? 'free' : newMode === 'duel' ? 'duel' : 'timeAttack';
  keys.clear();
  releaseTouchInputs();
  hide(ui.menu);
  hide(ui.pause);
  hide(ui.help);
  hide(ui.results);
  hide(ui.countdown);
  hide(ui.wrongWay);
  hide(ui.duelChip);
  show(ui.hud);
  ui.racePanel.classList.toggle('is-free', mode === 'free');
  ui.racePanel.classList.toggle('is-duel', mode === 'duel');
  ui.navChip.classList.toggle('is-hidden', mode === 'free');
  ui.freeGoals.classList.toggle('is-hidden', mode !== 'free');

  resetRaceState();
  const pose = track.getStartPose();
  car.placeAt(pose.x, pose.z, pose.yaw);
  fx.clear();
  env.resetCones();
  camInit = false;
  camFov = CAMS[cameraIndex].fov;
  accumulator = 0;
  lastFrame = performance.now();

  // Free roam goals
  if (goals) {
    goals.setActive(mode === 'free');
    if (mode === 'free') goals.resetSession();
  }

  // Duel rival
  if (rival) {
    const duel = mode === 'duel';
    rival.setVisible(duel);
    if (duel) {
      rival.reset();
      if (lapTracker) lapTracker.reset(pose.x, pose.z);
    }
  }

  // Time attack ghost recording + best ghost playback
  if (mode === 'timeAttack') {
    ghostRecorder = new GhostRecorder({ sampleRate: 20 });
    runSplits = new Array(10).fill(null);
    ghostData = loadGhost(car.spec.id, circuitId);
  } else {
    ghostRecorder = null;
    ghostData = null;
  }
  if (ghostView) ghostView.setVisible(false);

  if (mode !== 'free') {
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
    acquireWakeLock();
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
  if (ghostRecorder) ghostRecorder.reset();
  acquireWakeLock();
  updateRotateHint();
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
  releaseWakeLock();
  applyTouchMode();
  updateRotateHint();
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
  acquireWakeLock();
  applyTouchMode();
  if (perfMonitor) perfMonitor.reset();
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
  const key = bestKey(spec.id);
  const previous = bestTimes[key];
  const isNewBest = !Number.isFinite(previous) || finalTime < previous;
  if (isNewBest) {
    bestTimes[key] = finalTime;
    saveBest();
  }
  // Finish ghost recording: a new best time becomes the ghost to chase.
  runSplits[9] = finalTime;
  if (isNewBest && ghostRecorder) {
    const data = ghostRecorder.finish(finalTime, runSplits);
    if (data) {
      saveGhost(spec.id, data, circuitId);
      ghostData = data;
    }
  }
  const t = targetsFor(spec, circuitId);
  let medal = 'finisher';
  if (finalTime <= t.gold) medal = 'gold';
  else if (finalTime <= t.silver) medal = 'silver';
  else if (finalTime <= t.bronze) medal = 'bronze';

  const medalBonus = medal === 'gold' ? 900 : medal === 'silver' ? 450 : medal === 'bronze' ? 200 : 80;
  const bonus = 150 + medalBonus + (isNewBest ? 300 : 0);
  awardStyle(bonus, 'race');
  if (progress) {
    const res = progress.recordRace({
      mode: 'timeAttack',
      time: finalTime,
      medal,
      newBest: isNewBest,
      style: Math.floor(styleTotal),
      won: false,
    });
    if (res && res.unlocked && res.unlocked.length) announceUnlocked(res.unlocked);
  }

  pendingResults = {
    time: finalTime,
    best: bestTimes[key],
    isNewBest,
    topSpeed,
    style: Math.floor(styleTotal) + bonus,
    medal,
  };
  resultsTimer = 1.4;
  goDisplayTimer = 0;
  hide(ui.countdown);
  hide(ui.wrongWay);
  hide(ui.duelChip);
  hide(ui.splitDelta);
  wrongWayTimer = 0;
  wrongWayVisible = false;
  keys.clear();
  releaseTouchInputs();
  resetControls();
  cancelDrift();
  hitCooldown = 0;
  releaseWakeLock();
  applyTouchMode();
  if (audio) audio.finish();
}

function finishDuel(won) {
  if (state !== 'playing' || mode !== 'duel') return;
  state = 'finished';
  const finalTime = raceTime;
  const gapM = rival && lapTracker ? Math.abs(rival.s - lapTracker.meters) : duelGapMeters;
  const rivalTime = rival && rival.finished ? rival.finishTime : null;
  const bonus = won ? 1100 : 200;
  awardStyle(bonus, 'duel');
  if (progress) {
    const res = progress.recordRace({
      mode: 'duel',
      time: finalTime,
      won: !!won,
      medal: null,
      newBest: false,
      style: Math.floor(styleTotal),
    });
    if (res && res.unlocked && res.unlocked.length) announceUnlocked(res.unlocked);
  }
  pendingResults = {
    duel: true,
    won: !!won,
    gap: gapM,
    rivalTime,
    time: finalTime,
    best: bestTimes[bestKey(car.spec.id)],
    isNewBest: false,
    topSpeed,
    style: Math.floor(styleTotal) + bonus,
    medal: won ? 'gold' : 'finisher',
  };
  resultsTimer = 1.4;
  goDisplayTimer = 0;
  hide(ui.countdown);
  hide(ui.wrongWay);
  hide(ui.duelChip);
  hide(ui.splitDelta);
  wrongWayTimer = 0;
  wrongWayVisible = false;
  keys.clear();
  releaseTouchInputs();
  resetControls();
  cancelDrift();
  hitCooldown = 0;
  releaseWakeLock();
  applyTouchMode();
  if (audio) audio.finish();
}

function showResults() {
  const r = pendingResults;
  if (!r) return;
  const spec = car.spec;
  const duel = !!r.duel;
  setText(ui.resultsKicker, duel ? 'DUEL COMPLETE' : 'TIME ATTACK COMPLETE');
  setText(ui.resultsTitle, duel ? (r.won ? 'VICTORY' : 'DEFEATED') : circuit.name);
  setText(ui.resultsTime, formatTime(r.time));
  ui.resultsNewBest.classList.toggle('is-hidden', duel ? false : !r.isNewBest);
  if (duel) {
    let note = r.won ? 'YOU BEAT THE RIVAL' : 'THE RIVAL WON';
    if (r.won && r.rivalTime == null) note = `YOU BEAT THE RIVAL · ${Math.max(1, Math.round(r.gap))} M AHEAD`;
    else if (!r.won && r.rivalTime != null) note = `RIVAL TIME ${formatTime(r.rivalTime)}`;
    setText(ui.resultsNewBest, note);
  } else {
    setText(ui.resultsNewBest, 'NEW PERSONAL BEST');
  }
  setText(ui.resultsBest, formatTime(r.best));
  ui.resultsSpeed.innerHTML = `${Math.round(r.topSpeed)} <small>KM/H</small>`;
  setText(ui.resultsStyle, r.style.toLocaleString('en-US'));
  setText(ui.resultsCar, spec.name);
  const targets = targetsFor(spec, circuitId);
  setText(ui.resultsGold, targets.gold.toFixed(2));
  setText(ui.resultsSilver, targets.silver.toFixed(2));
  setText(ui.resultsBronze, targets.bronze.toFixed(2));
  if (ui.resultsTargets) ui.resultsTargets.classList.toggle('is-hidden', duel);
  const medalClass = r.medal === 'gold' ? 'medal' : `medal ${r.medal}`;
  ui.resultsMedal.className = duel ? 'medal is-hidden' : medalClass;
  if (!duel) setText(ui.medalLabel, r.medal === 'finisher' ? 'FINISHER' : r.medal.toUpperCase());
  hide(ui.pause);
  show(ui.results);
  hide(ui.touchUi);
}

function showSplitDelta(gateIndex) {
  if (!ui.splitDelta) return;
  const delta = ghostSplitDelta(ghostData, gateIndex, raceTime);
  if (delta === null || delta === undefined) {
    hide(ui.splitDelta);
    return;
  }
  ui.splitDelta.textContent = formatGhostDelta(delta);
  ui.splitDelta.className = `split-delta ${delta <= 0 ? 'is-ahead' : 'is-behind'}`;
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
      if (padInput) padInput.rumble(Math.min(0.85, 0.3 + strength * 0.6), 90 + strength * 80);
      haptic(25 + strength * 45);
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

  // Ghost recording (time attack only): sample the car pose about 20 times a second.
  if (ghostRecorder && mode === 'timeAttack') {
    ghostRecorder.addSample(raceTime, pos.x, pos.y, pos.z, v.getYaw());
  }

  // Gate progression (time attack and duel)
  if (mode === 'timeAttack' || mode === 'duel') {
    const gate = gateObjects[nextGate % GATE_COUNT];
    const dx = pos.x - gate.x;
    const dz = pos.z - gate.z;
    const d2 = dx * dx + dz * dz;
    if (d2 < 11.5 * 11.5) {
      if (nextGate === 0) {
        if (mode === 'duel') finishDuel(true);
        else finishRace();
        return;
      }
      const passed = nextGate;
      track.flashGate(passed);
      if (audio) {
        audio.checkpoint(passed / 9);
        audio.gateWhoosh(passed === 9);
      }
      if (padInput) padInput.rumble(passed === 9 ? 0.4 : 0.22, passed === 9 ? 70 : 40);
      haptic(passed === 9 ? 35 : 16);
      if (mode === 'timeAttack') {
        runSplits[passed - 1] = raceTime;
        showSplitDelta(passed);
      }
      nextGate = (passed + 1) % GATE_COUNT;
      if (nextGate === 0) toast('FINAL SECTOR · TAKE THE CHEQUERED FLAG', 'gold', 1.8);
      else toast(`CHECKPOINT ${passed} / 9`, '', 0.85);
    }
  }

  // Duel rival: follows the circuit; if it reaches the finish first the duel is lost.
  if (mode === 'duel' && rival) {
    if (lapTracker) lapTracker.update(pos.x, pos.z);
    rival.update(dt, time, lapTracker ? { meters: lapTracker.meters } : null);
    if (rival.finished && state === 'playing') {
      finishDuel(false);
      return;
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
    const prevMult = d.mult;
    d.mult = 1 + Math.min(3, Math.floor(d.time / 1.1) * 0.5);
    if (d.mult > prevMult + 0.01 && audio) audio.driftTick(d.mult);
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
   Gamepad, free roam goals and helpers
   -------------------------------------------------------------------------- */

function handlePadFrame(pf) {
  if (!padInput) return;
  if (pf.justConnected) {
    unlockAudio();
    toast(`GAMEPAD · ${(pf.name || 'CONNECTED').toUpperCase().slice(0, 26)}`, 'green', 1.6);
    if (progress) {
      const r = progress.record('gamepad', {});
      if (r && r.unlocked && r.unlocked.length) announceUnlocked(r.unlocked);
    }
  } else if (pf.justDisconnected) {
    toast('GAMEPAD DISCONNECTED', '', 1.2);
  }
  if (!pf.connected) return;
  const racing = state === 'playing' || state === 'countdown';
  if (pf.cameraPressed) {
    if (racing || state === 'finished') cycleCamera();
  }
  if (pf.pausePressed) {
    if (racing) pauseGame();
    else if (state === 'paused') resumeGame();
  }
  if (pf.confirmPressed) {
    unlockAudio();
    if (state === 'menu' && ui.help.classList.contains('is-hidden')) {
      if (audio) audio.click();
      startRace('timeAttack');
    }
  }
  if (pf.resetPressed && state === 'playing') resetCarToTrack();
}

function updateGoalsStep(dt) {
  if (!goals || !car || state !== 'playing' || mode !== 'free') return;
  const pos = car.body.translation();
  const v = car.vehicle;
  const near = track.nearest(pos.x, pos.z);
  const events = goals.update(dt, time, {
    x: pos.x,
    y: pos.y,
    z: pos.z,
    yaw: v.getYaw(),
    speedKmh: v.speedKmh,
    lateralSpeed: v.lateralSpeed,
    drifting: drift.active,
    onRoad: !v.offRoad,
    near,
  });
  if (events && events.length) handleGoalEvents(events);
}

function handleGoalEvents(events) {
  let changed = false;
  for (const e of events) {
    if (!e || !e.type) continue;
    if (e.type === 'coin') {
      changed = true;
      if (audio) audio.checkpoint(clamp(e.count / Math.max(1, e.total), 0, 1));
      haptic(24);
      awardStyle(150, 'coin');
      toast(e.allCollected ? `ALL ${e.total} SUN COINS COLLECTED` : `SUN COIN ${e.count} / ${e.total}`, 'gold', 1.5);
      if (progress) {
        const r = progress.record('coin', { collected: e.count, total: e.total });
        if (r && r.unlocked && r.unlocked.length) announceUnlocked(r.unlocked);
      }
    } else if (e.type === 'driftZoneStart') {
      toast(`DRIFT ZONE · ${e.name}`, 'green', 1.3);
    } else if (e.type === 'driftZoneProgress') {
      toast('TARGET HIT · KEEP SLIDING', 'gold', 1.1);
    } else if (e.type === 'driftZone') {
      changed = true;
      if (e.completed) {
        awardStyle(250, 'zone');
        if (audio) audio.checkpoint(1);
        toast(`DRIFT ZONE CLEARED · ${e.name} +${Math.round(e.score)}`, 'green', 1.9);
      } else if (e.isNewBest) {
        toast(`ZONE BEST · ${e.name} ${Math.round(e.score)}`, '', 1.4);
      }
      if (progress) {
        const r = progress.record('zone', { id: e.id, score: e.score, total: e.target, completed: !!e.completed });
        if (r && r.unlocked && r.unlocked.length) announceUnlocked(r.unlocked);
      }
    } else if (e.type === 'speedTrap') {
      changed = true;
      const kmh = Math.round(e.speedKmh);
      if (e.isNewBest) {
        awardStyle(e.grade === 'gold' ? 300 : e.grade === 'silver' ? 180 : 90, 'trap');
        const tone = e.grade === 'gold' ? 'gold' : e.grade === 'silver' || e.grade === 'bronze' ? 'green' : '';
        toast(`SPEED TRAP · ${e.name} · ${kmh} KM/H`, tone, 1.9);
        if (e.grade === 'gold' || e.grade === 'silver') haptic(20);
      }
      if (progress) {
        const r = progress.record('trap', { id: e.id, speedKmh: kmh, grade: e.grade });
        if (r && r.unlocked && r.unlocked.length) announceUnlocked(r.unlocked);
      }
    }
  }
  if (changed) saveJSON(goalsStorageKey(), goals.getSave());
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

  if (padInput) {
    padFrame = padInput.poll();
    if (padFrame) handlePadFrame(padFrame);
  }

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

  // Best-time ghost playback (time attack).
  if (ghostView) {
    let showGhost = false;
    if (ghostData && mode === 'timeAttack' && (state === 'playing' || state === 'paused')) {
      const gp = ghostPoseAt(ghostData, raceTime);
      if (gp) {
        ghostView.setPose(gp.x, gp.y, gp.z, gp.yaw);
        showGhost = true;
      }
    }
    ghostView.setVisible(showGhost);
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
  if (music) {
    music.setPaused(state === 'paused' || state === 'loading');
    if (car) music.setIntensity(clamp(car.vehicle.planarSpeed / 60, 0, 1));
  }

  if (state === 'playing' && mode === 'free') updateGoalsStep(dt);

  // Auto quality: drop to low graphics once if the high preset runs too slowly.
  if (perfMonitor && !autoPerfDone) {
    const verdict = perfMonitor.sample(dt, state === 'playing' && !document.hidden && settings.quality === 'high');
    if (verdict === 'downgrade') {
      autoPerfDone = true;
      setQuality('low');
      toast('AUTO GRAPHICS · LOW', '', 1.9);
    }
  }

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
  setText(ui.hudMode, free ? 'FREE ROAM' : mode === 'duel' ? 'DUEL · RIVAL' : 'TIME ATTACK');
  setText(ui.hudCpLabel, free ? 'TIMER' : 'CHECKPOINT');
  setText(ui.hudCp, free ? 'OFF' : `${nextGate % GATE_COUNT || GATE_COUNT} / 10`);
  ui.racePanel.classList.toggle('is-free', free);
  ui.racePanel.classList.toggle('is-duel', mode === 'duel');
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

  // Navigation chip + minimap target (time attack and duel)
  if (!free && state !== 'finished') {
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

  // Duel gap chip
  if (ui.duelChip) {
    if (mode === 'duel' && rival && lapTracker && state !== 'finished') {
      if (ui.duelChip.classList.contains('is-hidden')) show(ui.duelChip);
      const gap = rival.s - lapTracker.meters; // positive = rival ahead
      duelGapMeters = gap;
      const playerAhead = gap < 0;
      setText(ui.duelPos, playerAhead ? 'P1' : 'P2');
      ui.duelPos.classList.toggle('is-lead', playerAhead);
      setText(ui.duelGap, `${playerAhead ? '+' : '−'}${Math.abs(Math.round(gap))} m`);
    } else if (!ui.duelChip.classList.contains('is-hidden')) {
      hide(ui.duelChip);
    }
  }

  // Free roam goals panel
  if (ui.freeGoals && goals) {
    if (free && state !== 'finished') {
      if (ui.freeGoals.classList.contains('is-hidden')) show(ui.freeGoals);
      const gs = goals.state;
      setText(ui.fgCoins, `${gs.coinsCollected}/${gs.coinTotal}`);
      let zonesDone = 0;
      for (const z of gs.zones) if (z.completed) zonesDone++;
      let trapsDone = 0;
      for (const t of gs.traps) if (t.best > 0) trapsDone++;
      setText(ui.fgZones, `${zonesDone}/${gs.zones.length}`);
      setText(ui.fgTraps, `${trapsDone}/${gs.traps.length}`);
      const liveZone = gs.zones.find((z) => z.active);
      if (liveZone) {
        setText(ui.fgLive, `${liveZone.name} · ${Math.floor(liveZone.score)} / ${liveZone.target}`);
        show(ui.fgLive);
      } else {
        hide(ui.fgLive);
      }
    } else if (!ui.freeGoals.classList.contains('is-hidden')) {
      hide(ui.freeGoals);
    }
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

  // Rival marker (duel)
  if (mode === 'duel' && rival && rival.group && rival.group.visible) {
    const rp = rival.position;
    const rx0 = rp.x * s + ox;
    const ry0 = rp.z * s + oy;
    ctx.beginPath();
    ctx.arc(rx0, ry0, 6, 0, Math.PI * 2);
    ctx.fillStyle = '#67d8ff';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#06131f';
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
   Circuit select
   -------------------------------------------------------------------------- */

function updateCircuitUI() {
  if (!circuit) return;
  const c = circuit;
  const pretty = titleCase(c.name);
  if (ui.circuitCurrentName) setText(ui.circuitCurrentName, c.name);
  if (ui.brandCircuit) setText(ui.brandCircuit, c.name);
  if (ui.minimapLabel) setText(ui.minimapLabel, c.name);
  if (ui.menuKicker) setText(ui.menuKicker, `${c.region.toUpperCase()} · ${c.name}`);
  if (ui.helpLead) {
    setText(
      ui.helpLead,
      `Race through all 10 gates on the ${pretty} and cross the finish gantry. The clock starts when the lights turn green. Free Roam removes the timer so you can learn the track and chase drift style points.`
    );
  }
  document.title = `Apex Drive — ${pretty}`;
}

function buildCircuitCards() {
  if (!ui.circuitGrid) return;
  ui.circuitGrid.innerHTML = '';
  for (const c of CIRCUITS) {
    const rt = getCircuitRuntime(c.id);
    const outline = circuitOutline(c, 72);
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const p of outline) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.z < minZ) minZ = p.z;
      if (p.z > maxZ) maxZ = p.z;
    }
    const W = 100;
    const H = 70;
    const pad = 9;
    const sc = Math.min((W - pad * 2) / (maxX - minX || 1), (H - pad * 2) / (maxZ - minZ || 1));
    const ox = (W - (maxX - minX) * sc) / 2 - minX * sc;
    const oy = (H - (maxZ - minZ) * sc) / 2 - minZ * sc;
    const poly = outline.map((p) => `${(p.x * sc + ox).toFixed(1)},${(p.z * sc + oy).toFixed(1)}`).join(' ');
    const dots = [1, 2, 3, 4, 5]
      .map((i) => `<i class="diff-dot${i <= c.difficulty ? ' is-on' : ''}"></i>`)
      .join('');

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'circuit-card';
    btn.dataset.circuit = c.id;
    btn.style.setProperty('--accent', c.accent || '#ffb347');
    btn.innerHTML =
      `<svg class="circuit-preview" viewBox="0 0 ${W} ${H}" aria-hidden="true"><polyline points="${poly}" vector-effect="non-scaling-stroke" stroke="currentColor" stroke-width="3" stroke-linejoin="round" stroke-linecap="round" fill="none"></polyline></svg>` +
      `<span class="circuit-card-name">${c.name}</span>` +
      `<span class="circuit-card-region">${c.region}</span>` +
      `<span class="circuit-card-meta"><span class="circuit-len">${Math.round(rt.length)} M</span><span class="circuit-diff" aria-label="Difficulty ${c.difficulty} of 5">${dots}</span></span>` +
      `<span class="circuit-card-best"></span>` +
      `<span class="circuit-card-blurb">${c.blurb}</span>`;
    btn.addEventListener('click', () => {
      unlockAudio();
      if (audio) audio.click();
      selectCircuit(c.id);
    });
    ui.circuitGrid.appendChild(btn);
  }
  refreshCircuitCards();
}

function refreshCircuitCards() {
  if (!ui.circuitGrid) return;
  const spec = car ? car.spec : CAR_SPECS[0];
  ui.circuitGrid.querySelectorAll('.circuit-card').forEach((el) => {
    const id = el.dataset.circuit;
    const active = id === circuitId;
    el.classList.toggle('is-active', active);
    el.setAttribute('aria-pressed', active ? 'true' : 'false');
    const bestEl = el.querySelector('.circuit-card-best');
    if (bestEl) {
      const b = bestTimes[bestKey(spec.id, id)];
      bestEl.textContent = Number.isFinite(b) ? `BEST ${formatTime(b)}` : '';
    }
  });
}

function openCircuitSelect() {
  if (!ui.circuitSelect) return;
  refreshCircuitCards();
  show(ui.circuitSelect);
  const active = ui.circuitGrid && ui.circuitGrid.querySelector('.circuit-card.is-active');
  if (active && typeof active.scrollIntoView === 'function') active.scrollIntoView({ block: 'nearest' });
}

function closeCircuitSelect() {
  if (ui.circuitSelect) hide(ui.circuitSelect);
}

function selectCircuit(id) {
  if (!CIRCUITS.some((c) => c.id === id)) return;
  if (id === circuitId) {
    closeCircuitSelect();
    return;
  }
  settings.circuit = id;
  saveSettings();
  closeCircuitSelect();
  toast(`LOADING ${getCircuit(id).name}`, 'gold', 1.6);
  // The island, road, scenery, goals and rival are built from the circuit at
  // boot, so a reload is the clean way to switch without leaking GPU memory.
  window.location.reload();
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
  bindClick(ui.btnDuel, () => startRace('duel'));
  if (ui.rotateHint) {
    ui.rotateHint.addEventListener('click', () => {
      rotateDismissed = true;
      updateRotateHint();
    });
  }
  bindClick(ui.btnCircuit, openCircuitSelect);
  bindClick(ui.btnCircuitClose, closeCircuitSelect);
  if (ui.circuitSelect) {
    ui.circuitSelect.addEventListener('click', (e) => {
      if (e.target === ui.circuitSelect) closeCircuitSelect();
    });
  }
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

  bindClick(ui.btnAgain, () => startRace(mode === 'duel' ? 'duel' : 'timeAttack'));
  bindClick(ui.btnResultsFree, () => startRace('free'));
  bindClick(ui.btnResultsMenu, enterMenu);

  bindClick(ui.setSound, toggleMute);
  bindClick(ui.setMusic, toggleMusic);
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
      if (ui.circuitSelect && !ui.circuitSelect.classList.contains('is-hidden')) {
        closeCircuitSelect();
      } else if (!ui.help.classList.contains('is-hidden')) {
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
      if (state === 'menu' && ui.help.classList.contains('is-hidden') && ui.circuitSelect && ui.circuitSelect.classList.contains('is-hidden')) {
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
      releaseWakeLock();
    } else if (state === 'playing' || state === 'countdown') {
      acquireWakeLock();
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
  updateRotateHint();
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
  get circuit() { return circuit; },
  get circuitId() { return circuitId; },
  get circuitRuntime() { return circuitRuntime; },
  get circuits() { return CIRCUITS; },
  get drift() { return drift; },
  get fx() { return fx; },
  get ui() { return ui; },
  get music() { return music; },
  get progress() { return progress; },
  get goals() { return goals; },
  get rival() { return rival; },
  get lapTracker() { return lapTracker; },
  get ghostData() { return ghostData; },
  get ghostView() { return ghostView; },
  get padFrame() { return padFrame; },
  get perfMonitor() { return perfMonitor; },
  startRace,
  enterMenu,
  pauseGame,
  resumeGame,
  showResults,
  cycleCamera,
  toggleFullscreen,
  resetCarToTrack,
  selectCar,
  selectPaint,
  selectCircuit,
  openCircuitSelect,
  closeCircuitSelect,
  refreshCircuitCards,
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
      if (goals && state === 'playing' && mode === 'free') updateGoalsStep(FIXED_STEP);
    }
    if (car) {
      car.syncVisuals(0);
      car.group.updateMatrixWorld(true);
    }
  },
};

boot();
