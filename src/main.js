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
import { AutoPerfMonitor, AdaptiveResolution } from './autoperf.js';
import { IslandGoals } from './goals.js';
import { RivalCar, createLapTracker } from './rival.js';
import { ProgressStore, PREMIUM_PAINTS, UPGRADES, applyUpgrades } from './progression.js';
import { CIRCUITS, DEFAULT_CIRCUIT_ID, getCircuit, getCircuitRuntime, targetsFor, goalLayoutFor, circuitOutline } from './circuits.js';
import { CUPS, getCup, getCupIndex, getCupEntry, cupProgress, cupSkill, isCupUnlocked, nextRoundIndex, recordCupRound, normalizeCupSave, AI_NAMES, ROUND_TYPES, CONDITION_LABELS, roundTypeOf, roundConditionOf } from './cups.js';
import { TrafficSystem } from './traffic.js';
import { FreeTasks, taskLayoutFor } from './tasks.js';
import { clamp, damp, formatTime, smoothstep } from './utils.js';
import { createWeather } from './weather.js';
import { RacingLine } from './racingLine.js';
import { getWeeklyChallenge, normalizeWeeklyStore, recordWeeklyTime } from './weekly.js';

const FIXED_STEP = 1 / 60;
const GAUGE_MAX = 280;
const STORAGE_SETTINGS = 'apexdrive.settings.v1';
const STORAGE_BEST = 'apexdrive.best.v1';
const STORAGE_GOALS = 'apexdrive.goals.v1';
const STORAGE_CUPS = 'apexdrive.cups.v1';
const STORAGE_CUP_PENDING = 'apexdrive.cupsession.v1';
const STORAGE_CUP_RESUME = 'apexdrive.cupresume.v1';
const STORAGE_TASKS = 'apexdrive.tasks.v1';
const STORAGE_RACE_RESUME = 'apexdrive.raceresume.v1';
const STORAGE_WEEKLY = 'apexdrive.weekly.v1';
const STORAGE_WEEKLY_PENDING = 'apexdrive.weekly.pending.v1';
const SECTORS_PREFIX = 'apexdrive.sectors.v1.';

// Rival grid: one car per slot beside and behind the player's grid box.
const RIVAL_ROSTER = [
  { specId: 'bandit', paint: 0x24324f, name: 'BANDIT' },
  { specId: 'vortex', paint: 0x17a7be, name: 'VORTEX' },
  { specId: 'vipera', paint: 0x8f1420, name: 'VIPERA' },
];
// Grid boxes in finishing order (s = metres from the start line, lateral
// positive = left). The player takes the box of their grid position.
const GRID_SLOTS = [
  { s: -9, lateral: 2.2 },
  { s: -9, lateral: -2.2 },
  { s: -15.5, lateral: 2.2 },
  { s: -15.5, lateral: -2.2 },
];
const RIVAL_DIFFICULTY = { easy: 0.93, normal: 1.0, hard: 1.055 };
const RIVAL_SPREAD = [1.0, 0.965, 0.93];
// Contact with a rival: circle distance in metres, then a short cooldown so a
// single hit is not counted on every physics step.
const RIVAL_CONTACT_RADIUS = 2.3;
const RIVAL_CONTACT_COOLDOWN = 0.45;
// Slipstream: behind a rival, lined up and above ~54 km/h the car gets a push.
const SLIPSTREAM_RANGE_M = 22;
const SLIPSTREAM_LANE_M = 6.5;
const SLIPSTREAM_ACCEL = 3.2;
// Back on track in Duel and Cup costs this many seconds of race time.
const RESET_PENALTY_S = 2;
const STEER_SENSITIVITY = { low: 0.78, normal: 1, high: 1.28 };
const HAPTIC_STRENGTH = { low: 0.6, normal: 1, high: 1.45 };
const FPS_CAPS = { auto: 0, 60: 60, 30: 30 };
const RIVAL_LAT_ACCEL_BASE = 5.5;
const PURSUIT_HEADSTART_M = 35;
const ELIMINATION_GATES = [4, 8];
const TOUCH_LAYOUT_LIMIT = 180;
const TOUCH_SCALE_PRESETS = { small: 0.82, normal: 1, large: 1.2 };
// Location echo for the engine sound: town streets resonate more than open coast.
const ECHO_PLACES = {
  sunset: { echo: 0.16, kind: 'coast' },
  reverse: { echo: 0.16, kind: 'coast' },
  corsa: { echo: 0.2, kind: 'open' },
  eastcape: { echo: 0.18, kind: 'coast' },
  beacon: { echo: 0.14, kind: 'coast' },
  cliffs: { echo: 0.12, kind: 'coast' },
  marina: { echo: 0.34, kind: 'harbor' },
  borgo: { echo: 0.55, kind: 'town' },
  oldtown: { echo: 0.58, kind: 'town' },
  harbor: { echo: 0.48, kind: 'harbor' },
  quattro: { echo: 0.26, kind: 'open' },
  gp: { echo: 0.2, kind: 'open' },
};

const DEFAULT_KEYS = {
  throttle: 'KeyW',
  brake: 'KeyS',
  left: 'KeyA',
  right: 'KeyD',
  handbrake: 'Space',
  camera: 'KeyC',
  lookBack: 'KeyB',
  reset: 'KeyR',
  pause: 'KeyP',
};
const KEY_ACTIONS = [
  { id: 'throttle', label: 'Accelerate' },
  { id: 'brake', label: 'Brake / reverse' },
  { id: 'left', label: 'Steer left' },
  { id: 'right', label: 'Steer right' },
  { id: 'handbrake', label: 'Handbrake' },
  { id: 'camera', label: 'Change camera' },
  { id: 'lookBack', label: 'Look behind' },
  { id: 'reset', label: 'Reset to track' },
  { id: 'pause', label: 'Pause' },
];

const $ = (id) => document.getElementById(id);
const nextFrame = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
const isTouchDevice =
  (typeof window !== 'undefined' && 'ontouchstart' in window) ||
  (typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0) ||
  (typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
// Handheld = a phone or tablet (coarse pointer or a mobile user agent). These
// devices get the lighter graphics settings: lower DPR caps, fewer shadow and
// reflection updates, dynamic resolution and the LOW preset by default.
const isHandheld =
  isTouchDevice &&
  ((typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(pointer: coarse)').matches) ||
    /Android|iPhone|iPad|iPod|Mobile/i.test((typeof navigator !== 'undefined' && navigator.userAgent) || ''));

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
  autoGas: isTouchDevice,
  touchLeft: false,
  vibrate: true,
  gripHaptics: true,
  hapticStrength: 'normal',
  steerSensitivity: 'normal',
  racingLine: false,
  brakeAssist: false,
  conditions: 'auto',
  touchScale: 1,
  touchOffsets: { pedals: [0, 0], steer: [0, 0], reset: [0, 0] },
  fpsCap: 'auto',
  eco: false,
  quality: isHandheld ? 'low' : 'high',
  car: 0,
  paints: {},
  camera: 0,
  music: true,
  musicTrack: 0,
  musicVolume: 0.85,
  sfxVolume: 1,
  ambient: true,
  ambientVolume: 0.85,
  laps: 1,
  rivals: 2,
  rivalDifficulty: 'normal',
  hudSize: 'normal',
  keys: { ...DEFAULT_KEYS },
  circuit: DEFAULT_CIRCUIT_ID,
};

const loadedSettings = loadJSON(STORAGE_SETTINGS, {});
const settings = { ...defaultSettings, ...loadedSettings };
settings.paints = { ...(loadedSettings.paints || {}) };
settings.car = clamp(Number(settings.car) || 0, 0, CAR_SPECS.length - 1);
settings.camera = clamp(Number(settings.camera) || 0, 0, CAMS.length - 1);
settings.quality = settings.quality === 'low' ? 'low' : 'high';
settings.touch = !!settings.touch;
settings.autoGas = settings.autoGas !== false;
settings.touchLeft = !!settings.touchLeft;
settings.vibrate = settings.vibrate !== false;
settings.gripHaptics = settings.gripHaptics !== false;
settings.hapticStrength = ['low', 'normal', 'high'].includes(settings.hapticStrength) ? settings.hapticStrength : 'normal';
settings.steerSensitivity = ['low', 'normal', 'high'].includes(settings.steerSensitivity) ? settings.steerSensitivity : 'normal';
settings.racingLine = !!settings.racingLine;
settings.brakeAssist = !!settings.brakeAssist;
settings.conditions = ['auto', 'sunset', 'night', 'rain'].includes(settings.conditions) ? settings.conditions : 'auto';
settings.touchScale = clamp(Number.isFinite(Number(settings.touchScale)) ? Number(settings.touchScale) : 1, 0.78, 1.28);
settings.touchOffsets = { pedals: [0, 0], steer: [0, 0], reset: [0, 0] };
for (const key of ['pedals', 'steer', 'reset']) {
  const arr = loadedSettings.touchOffsets && Array.isArray(loadedSettings.touchOffsets[key]) ? loadedSettings.touchOffsets[key] : null;
  const dx = arr && Number.isFinite(Number(arr[0])) ? clamp(Number(arr[0]), -TOUCH_LAYOUT_LIMIT, TOUCH_LAYOUT_LIMIT) : 0;
  const dy = arr && Number.isFinite(Number(arr[1])) ? clamp(Number(arr[1]), -TOUCH_LAYOUT_LIMIT, TOUCH_LAYOUT_LIMIT) : 0;
  settings.touchOffsets[key] = [Math.round(dx), Math.round(dy)];
}
settings.fpsCap = ['auto', '60', '30'].includes(String(settings.fpsCap)) ? String(settings.fpsCap) : 'auto';
settings.eco = !!settings.eco;
settings.music = settings.music !== false;
settings.laps = [1, 3, 5].includes(Number(settings.laps)) ? Number(settings.laps) : 1;
settings.rivals = [1, 2, 3].includes(Number(settings.rivals)) ? Number(settings.rivals) : 2;
settings.rivalDifficulty = ['easy', 'normal', 'hard'].includes(settings.rivalDifficulty) ? settings.rivalDifficulty : 'normal';
settings.hudSize = ['small', 'normal', 'large'].includes(settings.hudSize) ? settings.hudSize : 'normal';
settings.musicTrack = clamp(Math.floor(Number(settings.musicTrack) || 0), 0, 2);
settings.musicVolume = clamp(Number.isFinite(Number(settings.musicVolume)) ? Number(settings.musicVolume) : 0.85, 0, 1);
settings.sfxVolume = clamp(Number.isFinite(Number(settings.sfxVolume)) ? Number(settings.sfxVolume) : 1, 0, 1);
settings.ambientVolume = clamp(Number.isFinite(Number(settings.ambientVolume)) ? Number(settings.ambientVolume) : 0.85, 0, 1);
settings.ambient = settings.ambient !== false;
settings.keys = { ...DEFAULT_KEYS };
if (loadedSettings.keys && typeof loadedSettings.keys === 'object') {
  for (const action of Object.keys(DEFAULT_KEYS)) {
    const code = loadedSettings.keys[action];
    if (typeof code === 'string' && code.length > 0 && code.length < 40) settings.keys[action] = code;
  }
}
if (!CIRCUITS.some((c) => c.id === settings.circuit)) settings.circuit = DEFAULT_CIRCUIT_ID;
const bestTimes = loadJSON(STORAGE_BEST, {});
const cupSave = normalizeCupSave(loadJSON(STORAGE_CUPS, {}));
const saveCups = () => saveJSON(STORAGE_CUPS, cupSave);
let cupResume = loadCupResume();
let weeklyStore = normalizeWeeklyStore(loadJSON(STORAGE_WEEKLY, {}));
const saveWeeklyStore = () => saveJSON(STORAGE_WEEKLY, weeklyStore);
let weeklyChallenge = getWeeklyChallenge(new Date());
const tasksStorageKey = (cid = circuitId) => `${STORAGE_TASKS}.${cid}`;
const sectorsStorageKey = (carId, cid = circuitId) => `${SECTORS_PREFIX}${cid}.${carId}`;
const saveSettings = () => saveJSON(STORAGE_SETTINGS, settings);
const saveBest = () => saveJSON(STORAGE_BEST, bestTimes);

// A cup round can run on a circuit other than the active one. The circuit is
// built at boot, so the pending round is saved, the page reloads on the
// round's circuit, and boot resumes the round.
function savePendingCupRound(session) {
  saveJSON(STORAGE_CUP_PENDING, { cupId: session.cupId, roundIndex: session.roundIndex });
}

function loadPendingCupRound() {
  const raw = loadJSON(STORAGE_CUP_PENDING, null);
  if (!raw || typeof raw.cupId !== 'string') return null;
  const cup = CUPS.find((c) => c.id === raw.cupId);
  const roundIndex = Math.floor(Number(raw.roundIndex));
  if (!cup || !Number.isFinite(roundIndex)) return null;
  return { cupId: cup.id, roundIndex: clamp(roundIndex, 0, cup.rounds.length - 1) };
}

function clearPendingCupRound() {
  try {
    localStorage.removeItem(STORAGE_CUP_PENDING);
  } catch (err) {
    // Storage unavailable: nothing to clear.
  }
}

// A cup round left mid-race (pause -> GARAGE) can be resumed from the cup
// screen: it restarts on the grid of that round, with its circuit loaded.
function loadCupResume() {
  const raw = loadJSON(STORAGE_CUP_RESUME, null);
  if (!raw || typeof raw.cupId !== 'string') return null;
  const cup = CUPS.find((c) => c.id === raw.cupId);
  const roundIndex = Math.floor(Number(raw.roundIndex));
  if (!cup || !Number.isFinite(roundIndex)) return null;
  return { cupId: cup.id, roundIndex: clamp(roundIndex, 0, cup.rounds.length - 1) };
}

function saveCupResume(session) {
  if (!session || typeof session.cupId !== 'string') return;
  const cup = CUPS.find((c) => c.id === session.cupId);
  if (!cup) return;
  cupResume = { cupId: cup.id, roundIndex: clamp(Math.floor(Number(session.roundIndex) || 0), 0, cup.rounds.length - 1) };
  saveJSON(STORAGE_CUP_RESUME, cupResume);
}

function clearCupResume() {
  cupResume = null;
  try {
    localStorage.removeItem(STORAGE_CUP_RESUME);
  } catch (err) {
    // Storage unavailable: nothing to clear.
  }
}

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
let weather = null;
let racingLine = null;
let frameCarry = 0;
let postfx = null;
let fx = null;
let audio = null;
let music = null;
let progress = null;
let padInput = null;
let padFrame = null;
let perfMonitor = null;
let adaptive = null;
let renderScale = 1;
let minimapTimer = 0;
let shadowTick = 0;
let autoPerfDone = false;
let goals = null;
let tasks = null;
let traffic = null;
let rival = null;
let rivals = [];
let lapTracker = null;
let ghostView = null;
let ghostData = null;
let ghostRecorder = null;
let runSplits = [];
let cupSession = null; // { cupId, roundIndex } while a cup round is active
let resultsPrimary = 'again'; // 'again' | 'nextRound' | 'cupStandings'
let remapAction = null; // key action id waiting for a new key, or null
let resetArmTimer = 0;
let resetArmed = false;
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
let lapsTotal = 1;
let lapIndex = 0;
let lapStartTime = 0;
let lapSplits = new Array(GATE_COUNT).fill(null);
let lapTimes = [];
let bestLapRun = Infinity;
let bestLapRunSectors = null;
let runNewBest = false;
let rivalFinishOrder = [];
let rivalFinishedFlags = [];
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
let lastGridPos = 0;
let slipstreamActive = false;
let slipstreamStrength = 0;
let rivalContactCooldown = [0, 0, 0];
let raceType = 'race'; // 'race' | 'timeAttack' | 'pursuit' | 'elimination'
let raceCondition = 'sunset';
let rivalEliminated = [false, false, false];
let weeklyActive = null;
let gripHapticTimer = 0;
let resumeSaveTimer = 0;
let assistBrakeDemand = 0;

const drift = { active: false, pending: 0, mult: 1, time: 0, grace: 0, offRoad: 0 };

let cameraIndex = 0;
let camPos = new THREE.Vector3();
let camLook = new THREE.Vector3();
let camFov = 56;
let camInit = false;
let menuOrbit = 0;

let keys = new Set();
const touchInput = { left: false, right: false, gas: false, brake: false, handbrake: false, look: false, steer: 0 };
let throttleSmoothed = 0;
let brakeSmoothed = 0;
let steerSmoothed = 0;
let debugControls = null;
let debugCam = null;
let debugFrozen = false;
let touchEdit = false;
let touchDrag = null;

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
    slipChip: $('slip-chip'),
    rearRadar: $('rear-radar'),
    rearDots: Array.from(document.querySelectorAll('#rear-radar .rear-dot')),
    btnLook: $('btn-look'),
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
    btnResultsRetry: $('btn-results-retry'),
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
    touchReset: $('touch-reset'),
    touchSteerStrip: $('touch-steer-strip'),
    touchSteerThumb: $('touch-steer-thumb'),
    // Cup select
    btnWeekly: $('btn-weekly'),
    weeklyCurrentName: $('weekly-current-name'),
    weekly: $('weekly'),
    weeklyTitle: $('weekly-title'),
    weeklyBody: $('weekly-body'),
    btnWeeklyStart: $('weekly-start'),
    btnWeeklyClose: $('btn-weekly-close'),
    btnCup: $('btn-cup'),
    cupSelect: $('cup-select'),
    cupGrid: $('cup-grid'),
    cupCurrentName: $('cup-current-name'),
    btnCupClose: $('btn-cup-close'),
    // Menu quick setup
    setLaps: $('set-laps'),
    setRivals: $('set-rivals'),
    setSkill: $('set-skill'),
    // Pause extras
    setSfxVol: $('set-sfx-vol'),
    setMusicVol: $('set-music-vol'),
    setAmbient: $('set-ambient'),
    setRadioNext: $('set-radio-next'),
    radioName: $('radio-name'),
    setAutoGas: $('set-autogas'),
    setTouchLeft: $('set-touch-left'),
    setVibrate: $('set-vibrate'),
    setSteerLow: $('set-steer-low'),
    setSteerNormal: $('set-steer-normal'),
    setSteerHigh: $('set-steer-high'),
    setRacingLine: $('set-racing-line'),
    setBrakeAssist: $('set-brake-assist'),
    setGripHaptics: $('set-grip-haptics'),
    setVibLow: $('set-vib-low'),
    setVibNormal: $('set-vib-normal'),
    setVibHigh: $('set-vib-high'),
    setFpsAuto: $('set-fps-auto'),
    setFps60: $('set-fps-60'),
    setFps30: $('set-fps-30'),
    setEco: $('set-eco'),
    btnTouchLayout: $('btn-touch-layout'),
    touchLayoutBar: $('touch-layout-bar'),
    btnTouchLayoutDone: $('touch-layout-done'),
    btnTouchLayoutReset: $('touch-layout-reset'),
    touchSizeButtons: Array.from(document.querySelectorAll('#touch-layout-bar [data-touch-size]')),
    setConditions: $('set-conditions'),
    touchSteerArea: document.querySelector('.touch-steer-area'),
    touchPedals: document.querySelector('.touch-pedals'),
    setHudSmall: $('set-hud-small'),
    setHudNormal: $('set-hud-normal'),
    setHudLarge: $('set-hud-large'),
    btnControls: $('btn-controls'),
    controls: $('controls'),
    controlsModal: document.querySelector('.controls-modal'),
    keyList: $('key-list'),
    btnControlsClose: $('btn-controls-close'),
    btnControlsDone: $('btn-controls-done'),
    btnKeysReset: $('btn-keys-reset'),
    btnResetProgress: $('btn-reset-progress'),
    resetProgressLabel: $('reset-progress-label'),
    // Results extras
    rowBestLap: $('row-bestlap'),
    resultsBestLap: $('results-bestlap'),
    resultsSectors: $('results-sectors'),
    resultsLaps: $('results-laps'),
    resultsStandings: $('results-standings'),
    btnAgainLabel: $('btn-again-label'),
    // Free roam task counters
    fgDeliv: $('fg-deliv'),
    fgPhotos: $('fg-photos'),
    // Garage upgrades
    upgradeList: $('upgrade-list'),
    upgradeBank: $('upgrade-bank'),
    duelCopyLabel: $('duel-copy-label'),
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
      // No MSAA on the canvas: all drawing goes through the post-processing
      // pipeline, which does its own anti-aliasing (MSAA on the scene target
      // or the FXAA pass). A multisampled canvas would only waste memory.
      antialias: false,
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

    scene.environment = createEnvironmentTexture(renderer, { lowRes: isHandheld || settings.quality === 'low' });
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
    try {
      weather = createWeather(scene, env);
    } catch (err) {
      console.warn('Weather unavailable:', err);
      weather = null;
    }
    try {
      racingLine = new RacingLine(scene, track);
    } catch (err) {
      console.warn('Racing line unavailable:', err);
      racingLine = null;
    }
    audio = new RaceAudio();
    audio.setMuted(settings.muted);
    audio.setVolume(settings.sfxVolume);
    audio.setAmbientVolume(settings.ambient ? settings.ambientVolume : 0);
    music = new MusicEngine();
    music.setVolume(settings.musicVolume);
    music.setTrack(settings.musicTrack);
    progress = new ProgressStore();
    padInput = new GamepadInput();
    perfMonitor = new AutoPerfMonitor();
    adaptive = new AdaptiveResolution();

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
      rivals = RIVAL_ROSTER.map((entry) => {
        const spec = CAR_SPECS.find((s) => s.id === entry.specId) || CAR_SPECS[0];
        const r = new RivalCar(scene, track, {
          spec,
          paintHex: entry.paint,
          quality: settings.quality,
          options: { cruiseKmh: circuitRuntime.rival.cruiseKmh },
        });
        r.setVisible(false);
        return r;
      });
      rival = rivals[0] || null;
      lapTracker = createLapTracker(track);
    } catch (err) {
      console.warn('Rival car unavailable:', err);
      rivals = [];
      rival = null;
      lapTracker = null;
    }

    try {
      traffic = new TrafficSystem(scene, track, { quality: settings.quality });
    } catch (err) {
      console.warn('Traffic unavailable:', err);
      traffic = null;
    }
    try {
      tasks = new FreeTasks(scene, track, { quality: settings.quality, layout: taskLayoutFor(circuitId) });
      tasks.loadSave(loadJSON(tasksStorageKey(), {}));
      tasks.setActive(false);
    } catch (err) {
      console.warn('Free roam tasks unavailable:', err);
      tasks = null;
    }
    buildMinimap();
    buildCircuitCards();
    buildCupCards();
    updateCircuitUI();

    wireEvents();
    syncSettingsUI();
    applyQuality(true);
    applyTouchMode();

    postfx = createPostFX(renderer, scene, camera, { quality: settings.quality, mobile: isHandheld });
    postfx.setSize(window.innerWidth, window.innerHeight);

    setLoader(94, 'CHECKING THE STARTING GRID');
    await nextFrame();

    // Compile every material now (rivals, traffic, free roam props) so the
    // first seconds of a race never stall on shader compilation. Bounded by a
    // short timeout so a slow driver can never block the start.
    try {
      if (typeof renderer.compileAsync === 'function') {
        await Promise.race([
          renderer.compileAsync(scene, camera),
          new Promise((resolve) => setTimeout(resolve, 5000)),
        ]);
      } else if (typeof renderer.compile === 'function') {
        renderer.compile(scene, camera);
      }
    } catch (err) {
      /* Pre-compilation is optional. */
    }

    const bootResume = loadRaceResume();
    enterMenu();
    setLoader(100, 'READY');
    await nextFrame();
    hide(ui.loader);
    registerServiceWorker();

    // A cup round or weekly challenge waiting for its circuit: start it now
    // that the circuit is built. Otherwise resume a race left in progress.
    const pendingCup = loadPendingCupRound();
    if (pendingCup) {
      clearPendingCupRound();
      startCupRound(pendingCup.cupId, pendingCup.roundIndex);
    } else if (loadPendingWeekly()) {
      clearPendingWeekly();
      startWeeklyChallenge();
    } else if (bootResume) {
      resumeRaceFromSnapshot(bootResume);
    }

    lastFrame = performance.now();
    frameCarry = 0;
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

// Base spec plus the upgrades bought for this car in the garage.
function effectiveSpec(baseSpec) {
  const levels = progress ? progress.getUpgrades(baseSpec.id) : null;
  return applyUpgrades(baseSpec, levels);
}

function createSelectedCar() {
  if (car) {
    car.dispose();
    car = null;
  }
  const baseSpec = CAR_SPECS[settings.car];
  const spec = effectiveSpec(baseSpec);
  const paint = currentPaintFor(baseSpec);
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
  const baseSpec = CAR_SPECS[settings.car];
  const spec = effectiveSpec(baseSpec);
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

  renderUpgradeList(baseSpec);
  updateStyleBankUI();
  const best = bestTimes[bestKey(spec.id)];
  setText(ui.menuBest, Number.isFinite(best) ? formatTime(best) : '--:--.--');
  setText(ui.menuTarget, formatTime(targetsFor(spec, circuitId).gold));
}

function renderUpgradeList(baseSpec) {
  if (!ui.upgradeList) return;
  ui.upgradeList.innerHTML = '';
  const catalog = progress ? progress.getUpgradeCatalog(baseSpec.id) : [];
  for (const u of catalog) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `upgrade-chip${u.maxed ? ' is-max' : ''}${u.affordable ? ' is-ready' : ''}`;
    b.title = `${u.name} · ${u.desc} (level ${u.level} of ${u.maxLevel})`;
    b.setAttribute(
      'aria-label',
      `${u.name}, level ${u.level} of ${u.maxLevel}${u.maxed ? ', fully upgraded' : `, next level costs ${u.cost} style points`}`
    );
    const pips = Array.from({ length: u.maxLevel }, (_, i) => `<i class="${i < u.level ? 'is-on' : ''}"></i>`).join('');
    b.innerHTML = `<span class="up-name">${u.name}</span><span class="up-pips" aria-hidden="true">${pips}</span><span class="up-cost">${u.maxed ? 'MAX' : u.cost}</span>`;
    b.addEventListener('click', () => {
      unlockAudio();
      clickUpgrade(u.id);
    });
    ui.upgradeList.appendChild(b);
  }
  if (ui.upgradeBank) setText(ui.upgradeBank, progress ? Math.floor(progress.styleBank).toLocaleString('en-US') : '0');
}

function clickUpgrade(id) {
  if (!progress || !car) return;
  const baseSpec = CAR_SPECS[settings.car];
  const res = progress.buyUpgrade(baseSpec.id, id);
  if (!res.ok) {
    if (audio) audio.click();
    if (res.reason === 'poor') toast(`NEED ${res.missing} MORE STYLE POINTS`, '', 1.6);
    else if (res.reason === 'max') toast('FULLY UPGRADED', '', 1.2);
    return;
  }
  if (audio) {
    audio.click();
    audio.checkpoint(1);
  }
  toast(`${res.upgrade.name} · LEVEL ${res.level}`, 'gold', 1.8);
  if (res.unlocked && res.unlocked.length) announceUnlocked(res.unlocked);
  createSelectedCar();
  updateGarageUI();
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
  if (state === 'menu' && ui.upgradeBank && progress) setText(ui.upgradeBank, Math.floor(progress.styleBank).toLocaleString('en-US'));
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

function applyAudioSettings() {
  if (audio) {
    audio.setMuted(settings.muted);
    audio.setVolume(settings.sfxVolume);
    audio.setAmbientVolume(settings.ambient ? settings.ambientVolume : 0);
  }
  if (music) {
    try {
      music.setMuted(settings.muted);
      music.setVolume(settings.musicVolume);
      music.setTrack(settings.musicTrack);
    } catch (err) {
      /* Music is optional. */
    }
  }
}

function unlockAudio() {
  if (audio) {
    if (!audio.ctx) audio.init().then(() => { audio.resume(); applyAudioSettings(); });
    else audio.resume();
  }
  if (music && settings.music) {
    music.start().then(() => {
      applyAudioSettings();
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

function setSfxVolume(v) {
  settings.sfxVolume = clamp(Number(v) || 0, 0, 1);
  saveSettings();
  if (audio) audio.setVolume(settings.sfxVolume);
}

function setMusicVolume(v) {
  settings.musicVolume = clamp(Number(v) || 0, 0, 1);
  saveSettings();
  if (music) music.setVolume(settings.musicVolume);
}

function toggleAmbient() {
  settings.ambient = !settings.ambient;
  saveSettings();
  if (audio) audio.setAmbientVolume(settings.ambient ? settings.ambientVolume : 0);
  syncSettingsUI();
  toast(settings.ambient ? 'COAST AMBIENCE ON' : 'COAST AMBIENCE OFF', '', 1.1);
}

function cycleRadio() {
  if (!music) return;
  let index = settings.musicTrack;
  try {
    const next = music.nextTrack();
    index = clamp(Number.isFinite(music.trackIndex) ? music.trackIndex : Number(next), 0, 2);
  } catch (err) {
    index = (index + 1) % 3;
    try { music.setTrack(index); } catch (err2) { /* ignore */ }
  }
  settings.musicTrack = index;
  saveSettings();
  if (settings.music) {
    unlockAudio();
    music.start().catch(() => {});
  }
  syncSettingsUI();
  let name = 'RADIO';
  try { name = music.trackName || name; } catch (err) { /* ignore */ }
  toast(`RADIO · ${String(name).toUpperCase()}`, 'gold', 1.5);
}

function toggleAutoGas() {
  settings.autoGas = !settings.autoGas;
  saveSettings();
  syncSettingsUI();
  toast(settings.autoGas ? 'AUTO GAS ON' : 'AUTO GAS OFF', '', 1.1);
}

function applyHudSize() {
  document.body.classList.toggle('hud-small', settings.hudSize === 'small');
  document.body.classList.toggle('hud-large', settings.hudSize === 'large');
}

function setHudSize(size) {
  settings.hudSize = ['small', 'normal', 'large'].includes(size) ? size : 'normal';
  saveSettings();
  applyHudSize();
  syncSettingsUI();
}

function keyLabel(code) {
  if (!code) return '—';
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code.startsWith('Numpad')) return `NUM ${code.slice(6)}`;
  const map = {
    Space: 'SPACE', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→',
    ShiftLeft: 'L SHIFT', ShiftRight: 'R SHIFT', ControlLeft: 'L CTRL', ControlRight: 'R CTRL',
    AltLeft: 'L ALT', AltRight: 'R ALT', Enter: 'ENTER', Tab: 'TAB', Backspace: 'BACKSPACE',
    Escape: 'ESC', CapsLock: 'CAPS', Comma: ',', Period: '.', Slash: '/', Semicolon: ';',
    Quote: "'", BracketLeft: '[', BracketRight: ']', Backslash: '\\', Minus: '-', Equal: '=', Backquote: '`',
  };
  return map[code] || String(code).toUpperCase();
}

const MODIFIER_CODES = new Set([
  'ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight', 'CapsLock', 'Tab',
]);

function renderKeyList() {
  if (!ui.keyList) return;
  ui.keyList.innerHTML = '';
  for (const action of KEY_ACTIONS) {
    const row = document.createElement('div');
    row.className = 'key-row';
    const label = document.createElement('span');
    label.textContent = action.label;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `key-cap${remapAction === action.id ? ' is-waiting' : ''}`;
    btn.textContent = remapAction === action.id ? 'PRESS A KEY…' : keyLabel(settings.keys[action.id]);
    btn.setAttribute('aria-label', `Change key for ${action.label}. Current key: ${keyLabel(settings.keys[action.id])}`);
    btn.addEventListener('click', () => {
      unlockAudio();
      if (audio) audio.click();
      remapAction = remapAction === action.id ? null : action.id;
      renderKeyList();
    });
    row.append(label, btn);
    ui.keyList.appendChild(row);
  }
}

function assignKey(actionId, code) {
  const old = settings.keys[actionId];
  for (const other of Object.keys(settings.keys)) {
    if (other !== actionId && settings.keys[other] === code) settings.keys[other] = old;
  }
  settings.keys[actionId] = code;
  remapAction = null;
  saveSettings();
  renderKeyList();
  if (audio) audio.click();
  const action = KEY_ACTIONS.find((a) => a.id === actionId);
  toast(`${action ? action.label.toUpperCase() : 'KEY'} · ${keyLabel(code)}`, '', 1.4);
}

function resetKeys() {
  settings.keys = { ...DEFAULT_KEYS };
  remapAction = null;
  saveSettings();
  renderKeyList();
  toast('KEYS RESET', '', 1.1);
}

function openControls() {
  remapAction = null;
  renderKeyList();
  show(ui.controls);
}

function closeControls() {
  remapAction = null;
  hide(ui.controls);
}

function disarmReset() {
  resetArmed = false;
  clearTimeout(resetArmTimer);
  if (ui.resetProgressLabel) setText(ui.resetProgressLabel, 'RESET ALL DATA');
  if (ui.btnResetProgress) ui.btnResetProgress.classList.remove('is-armed');
}

function clickResetProgress() {
  if (!resetArmed) {
    resetArmed = true;
    if (ui.resetProgressLabel) setText(ui.resetProgressLabel, 'PRESS AGAIN TO ERASE');
    if (ui.btnResetProgress) ui.btnResetProgress.classList.add('is-armed');
    clearTimeout(resetArmTimer);
    resetArmTimer = setTimeout(disarmReset, 4000);
    return;
  }
  disarmReset();
  try {
    const doomed = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith('apexdrive.')) doomed.push(k);
    }
    for (const k of doomed) localStorage.removeItem(k);
  } catch (err) {
    /* Storage blocked: nothing to erase. */
  }
  window.location.reload();
}

function registerServiceWorker() {
  if (!import.meta.env.PROD) return;
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  try {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  } catch (err) {
    /* Offline support is optional. */
  }
}

function pulseVibrate(ms) {
  try {
    if (typeof navigator !== 'undefined' && navigator.vibrate) navigator.vibrate(ms);
  } catch (err) {
    /* Vibration is optional. */
  }
}

function haptic(ms) {
  if (!settings.touch || !settings.vibrate) return;
  const mult = HAPTIC_STRENGTH[settings.hapticStrength] ?? 1;
  pulseVibrate(Math.max(1, Math.round(ms * mult)));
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
  // Desktop HIGH keeps the native pixel ratio up to 2x. Handhelds are capped
  // at 1.5x, LOW at 1x, and the adaptive render scale multiplies the result.
  // Eco mode renders at 70% of that resolution to save battery and heat.
  const cap = settings.quality === 'high' ? (isHandheld ? 1.5 : 2) : 1;
  const ecoMul = settings.eco ? 0.7 : 1;
  return Math.min(dpr, cap) * renderScale * ecoMul;
}

function resizeRenderTargets() {
  if (!renderer) return;
  renderer.setPixelRatio(pixelRatio());
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  if (fx) fx.setViewport(renderer.domElement.height);
  if (env && env.ambient) env.ambient.setViewport(renderer.domElement.height);
  if (postfx) postfx.setSize(window.innerWidth, window.innerHeight);
}

// Dynamic resolution step (called by the adaptive monitor).
function applyRenderScale(scale) {
  if (!renderer) return;
  const next = clamp(Number(scale) || 1, 0.5, 1);
  if (Math.abs(next - renderScale) < 0.001) return;
  renderScale = next;
  resizeRenderTargets();
}

// HIGH renders soft VSM shadows at 2048 (1024 on handhelds). LOW uses the
// cheaper PCF filter at 1024, which saves the VSM blur passes every frame.
function applyShadowSettings() {
  if (!renderer) return;
  const high = settings.quality === 'high';
  const type = high ? THREE.VSMShadowMap : THREE.PCFShadowMap;
  if (renderer.shadowMap.type !== type) {
    renderer.shadowMap.type = type;
    renderer.shadowMap.needsUpdate = true;
    // The shadow filter is baked into the shaders: ask for a recompile.
    if (scene) {
      scene.traverse((obj) => {
        const mat = obj.material;
        if (!mat) return;
        if (Array.isArray(mat)) {
          for (const m of mat) if (m) m.needsUpdate = true;
        } else {
          mat.needsUpdate = true;
        }
      });
    }
  }
  if (env && env.sunLight) {
    const size = high ? (isHandheld ? 1024 : 2048) : 1024;
    env.sunLight.shadow.mapSize.set(size, size);
    if (env.sunLight.shadow.map) {
      env.sunLight.shadow.map.dispose();
      env.sunLight.shadow.map = null;
    }
  }
  renderer.shadowMap.needsUpdate = true;
  shadowTick = 0;
}

// On handhelds the sun shadow map is refreshed every other frame: one frame
// of lag is invisible in play and it halves the cost of the shadow pass.
function prepareShadows() {
  if (!renderer || !renderer.shadowMap || !renderer.shadowMap.enabled) return;
  if (isHandheld) {
    shadowTick = (shadowTick + 1) % 2;
    renderer.shadowMap.autoUpdate = false;
    renderer.shadowMap.needsUpdate = shadowTick === 0;
  } else {
    renderer.shadowMap.autoUpdate = true;
  }
}

function applyQuality(resize = true) {
  if (!renderer) return;
  // A new preset starts again at full resolution; the adaptive monitor may
  // step it down again if the device is still too slow.
  renderScale = 1;
  if (adaptive) adaptive.resetAll();
  applyShadowSettings();
  renderer.setPixelRatio(pixelRatio());
  if (resize) {
    renderer.setSize(window.innerWidth, window.innerHeight, false);
  }
  if (car) car.setQuality(settings.quality);
  if (rival) rival.setQuality(settings.quality);
  for (const r of rivals) r.setQuality(settings.quality);
  if (goals) goals.setQuality(settings.quality);
  if (traffic) traffic.setQuality(settings.quality);
  if (tasks) tasks.setQuality(settings.quality);
  if (fx) fx.setViewport(renderer.domElement.height);
  if (env && env.setQuality) env.setQuality(settings.quality, { handheld: isHandheld });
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
  document.body.classList.toggle('touch-left', settings.touchLeft);
  const showTouch = settings.touch && (state === 'countdown' || state === 'playing' || touchEdit);
  ui.touchUi.classList.toggle('is-hidden', !showTouch);
  applyTouchLayout();
  updateRotateHint();
}

function applyTouchLayout() {
  if (!ui.touchUi) return;
  const o = settings.touchOffsets;
  ui.touchUi.style.setProperty('--touch-scale', String(settings.touchScale));
  ui.touchUi.style.setProperty('--steer-dx', `${o.steer[0]}px`);
  ui.touchUi.style.setProperty('--steer-dy', `${o.steer[1]}px`);
  ui.touchUi.style.setProperty('--ped-dx', `${o.pedals[0]}px`);
  ui.touchUi.style.setProperty('--ped-dy', `${o.pedals[1]}px`);
  ui.touchUi.style.setProperty('--reset-dx', `${o.reset[0]}px`);
  ui.touchUi.style.setProperty('--reset-dy', `${o.reset[1]}px`);
}

function updateTouchSizeButtons() {
  for (const b of ui.touchSizeButtons || []) {
    const preset = TOUCH_SCALE_PRESETS[b.dataset.touchSize];
    const on = preset !== undefined && Math.abs(settings.touchScale - preset) < 0.03;
    b.classList.toggle('is-active', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  }
}

function openTouchLayout() {
  if (!settings.touch) {
    settings.touch = true;
    saveSettings();
    syncSettingsUI();
  }
  touchEdit = true;
  touchDrag = null;
  hide(ui.pause);
  document.body.classList.add('touch-edit');
  show(ui.touchLayoutBar);
  updateTouchSizeButtons();
  applyTouchLayout();
  applyTouchMode();
  releaseTouchInputs();
}

function closeTouchLayout() {
  if (!touchEdit) return;
  touchEdit = false;
  touchDrag = null;
  for (const key of Object.keys(touchInput)) touchInput[key] = key === 'steer' ? 0 : false;
  document.body.classList.remove('touch-edit');
  hide(ui.touchLayoutBar);
  saveSettings();
  applyTouchMode();
  if (state === 'paused') {
    show(ui.pause);
    syncSettingsUI();
  }
}

function syncMenuSetupUI() {
  const mark = (root, attr, current) => {
    if (!root) return;
    root.querySelectorAll('button').forEach((b) => {
      const on = String(b.dataset[attr]) === String(current);
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  };
  mark(ui.setLaps, 'laps', settings.laps);
  mark(ui.setRivals, 'rivals', settings.rivals);
  mark(ui.setSkill, 'skill', settings.rivalDifficulty);
  mark(ui.setConditions, 'cond', settings.conditions);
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
  if (ui.setSfxVol) ui.setSfxVol.value = String(Math.round(settings.sfxVolume * 100));
  if (ui.setMusicVol) ui.setMusicVol.value = String(Math.round(settings.musicVolume * 100));
  if (ui.setAmbient) ui.setAmbient.setAttribute('aria-checked', settings.ambient ? 'true' : 'false');
  if (ui.setAutoGas) ui.setAutoGas.setAttribute('aria-checked', settings.autoGas ? 'true' : 'false');
  if (ui.setTouchLeft) ui.setTouchLeft.setAttribute('aria-checked', settings.touchLeft ? 'true' : 'false');
  if (ui.setVibrate) ui.setVibrate.setAttribute('aria-checked', settings.vibrate ? 'true' : 'false');
  for (const [el, level] of [[ui.setSteerLow, 'low'], [ui.setSteerNormal, 'normal'], [ui.setSteerHigh, 'high']]) {
    if (!el) continue;
    const on = settings.steerSensitivity === level;
    el.classList.toggle('is-active', on);
    el.setAttribute('aria-pressed', on ? 'true' : 'false');
  }
  if (ui.setRacingLine) ui.setRacingLine.setAttribute('aria-checked', settings.racingLine ? 'true' : 'false');
  if (ui.setBrakeAssist) ui.setBrakeAssist.setAttribute('aria-checked', settings.brakeAssist ? 'true' : 'false');
  if (ui.setGripHaptics) ui.setGripHaptics.setAttribute('aria-checked', settings.gripHaptics ? 'true' : 'false');
  for (const [el, level] of [[ui.setVibLow, 'low'], [ui.setVibNormal, 'normal'], [ui.setVibHigh, 'high']]) {
    if (!el) continue;
    const on = settings.hapticStrength === level;
    el.classList.toggle('is-active', on);
    el.setAttribute('aria-pressed', on ? 'true' : 'false');
  }
  for (const [el, cap] of [[ui.setFpsAuto, 'auto'], [ui.setFps60, '60'], [ui.setFps30, '30']]) {
    if (!el) continue;
    const on = settings.fpsCap === cap;
    el.classList.toggle('is-active', on);
    el.setAttribute('aria-pressed', on ? 'true' : 'false');
  }
  if (ui.setEco) ui.setEco.setAttribute('aria-checked', settings.eco ? 'true' : 'false');
  if (ui.setConditions) {
    ui.setConditions.querySelectorAll('button').forEach((b) => {
      const on = b.dataset.cond === settings.conditions;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }
  updateTouchSizeButtons();
  applyTouchLayout();
  if (ui.radioName) {
    let name = ['SUNSET FM', 'NIGHT DRIVE', 'COAST RADIO'][settings.musicTrack] || 'SUNSET FM';
    try { if (music && music.trackName) name = music.trackName; } catch (err) { /* ignore */ }
    setText(ui.radioName, String(name).toUpperCase());
  }
  for (const [el, size] of [[ui.setHudSmall, 'small'], [ui.setHudNormal, 'normal'], [ui.setHudLarge, 'large']]) {
    if (!el) continue;
    const on = settings.hudSize === size;
    el.classList.toggle('is-active', on);
    el.setAttribute('aria-pressed', on ? 'true' : 'false');
  }
  applyHudSize();
  syncMenuSetupUI();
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
  for (const key of Object.keys(touchInput)) touchInput[key] = key === 'steer' ? 0 : false;
  if (ui.touchSteerThumb) ui.touchSteerThumb.style.left = '50%';
  if (ui.touchSteerStrip) {
    ui.touchSteerStrip.classList.remove('is-active');
    ui.touchSteerStrip.setAttribute('aria-valuenow', '0');
  }
  if (!ui.touchUi) return;
  ui.touchUi.querySelectorAll('.touch-btn.is-pressed').forEach((b) => b.classList.remove('is-pressed'));
}

function clickPointerNone() {
  // Blur buttons after a mouse/touch click so Space and Enter do not re-trigger them.
  if (document.activeElement && document.activeElement.tagName === 'BUTTON') {
    document.activeElement.blur();
  }
}

function surfaceGrip() {
  return weather ? weather.grip : 1;
}

// Apply the visual light/weather preset and the matching location echo.
function applyCondition(condition) {
  const next = ['sunset', 'night', 'rain'].includes(condition) ? condition : 'sunset';
  raceCondition = next;
  if (weather) weather.setCondition(next);
  const place = ECHO_PLACES[circuitId] || ECHO_PLACES.sunset;
  const echo = clamp(place.echo + (next === 'rain' ? 0.06 : 0), 0, 0.85);
  if (audio && typeof audio.setEnvironment === 'function') {
    audio.setEnvironment({ echo, kind: place.kind });
  }
}

// Optional brake assist: if the next corner is tighter than the current speed
// allows, add brake and cut throttle. Returns 0 (off) to 1 (full brake).
function brakeAssistDemand() {
  if (!settings.brakeAssist || !car || !track || !track.curvatures || !track.curvatures.length) return 0;
  const v = car.vehicle;
  const speed = v.planarSpeed;
  if (speed < 6 || v.reversing) return 0;
  const p = car.body.translation();
  const near = track.nearest(p.x, p.z);
  const n = track.sampleCount || track.curvatures.length;
  const spacing = track.length / n;
  const look = clamp(speed * 0.9 + 10, 12, 95);
  const steps = Math.max(2, Math.ceil(look / Math.max(spacing, 0.2)));
  let worst = 0;
  const stride = Math.max(1, Math.floor(steps / 12));
  for (let k = 1; k <= steps; k += stride) {
    const idx = ((near.index + k) % n + n) % n;
    const c = Math.abs(track.curvatures[idx] || 0);
    if (c > worst) worst = c;
  }
  if (worst < 0.004) return 0;
  const safe = Math.sqrt((7.2 * surfaceGrip()) / worst);
  const target = safe * 1.06;
  if (speed <= target) return 0;
  return clamp((speed - target) / 5.5, 0, 1);
}

function updateGripHaptics(dt, near) {
  gripHapticTimer = Math.max(0, gripHapticTimer - dt);
  if (!settings.touch || !settings.vibrate || !settings.gripHaptics || !car) return;
  const v = car.vehicle;
  if (!v.grounded || v.planarSpeed < 4) return;
  let mode = '';
  if (!v.onRoad) mode = 'rough';
  else if (near && near.dist > ROAD_HALF - 0.55) mode = 'kerb';
  else if (v.planarSpeed > 9 && Math.abs(v.lateralSpeed) > 3.0) mode = 'slide';
  if (!mode || gripHapticTimer > 0) return;
  const mult = HAPTIC_STRENGTH[settings.hapticStrength] ?? 1;
  const base = mode === 'slide' ? 8 : mode === 'kerb' ? 6 : 11;
  const gap = mode === 'slide' ? 0.17 : mode === 'kerb' ? 0.11 : 0.22;
  pulseVibrate(Math.max(3, Math.round(base * mult)));
  gripHapticTimer = gap;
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

  const binds = settings.keys;
  if (keys.has(binds.throttle) || keys.has('ArrowUp') || touchInput.gas) throttle = 1;
  if (keys.has(binds.brake) || keys.has('ArrowDown') || touchInput.brake) brake = 1;
  if (keys.has(binds.left) || keys.has('ArrowLeft') || touchInput.left) steerTarget += 1;
  if (keys.has(binds.right) || keys.has('ArrowRight') || touchInput.right) steerTarget -= 1;
  if (Number.isFinite(touchInput.steer) && touchInput.steer !== 0) steerTarget += touchInput.steer;
  if (keys.has(binds.handbrake) || touchInput.handbrake) handbrake = true;
  // Touch auto gas: the car accelerates by itself unless the brake is held.
  if (settings.autoGas && settings.touch && !touchInput.brake) {
    throttle = Math.max(throttle, touchInput.gas ? 1 : 0.8);
  }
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

  const sens = STEER_SENSITIVITY[settings.steerSensitivity] ?? 1;
  let outThrottle = throttleSmoothed;
  let outBrake = brakeSmoothed;
  const demand = state === 'playing' ? brakeAssistDemand() : 0;
  assistBrakeDemand = demand;
  if (demand > 0.02) {
    outThrottle *= 1 - demand;
    outBrake = Math.max(outBrake, demand);
  }
  return { throttle: outThrottle, brake: outBrake, steer: clamp(steerSmoothed * sens, -1, 1), handbrake };
}

function bindHoldButton(el, key, autoTouch = true) {
  if (!el) return;
  const setState = (on) => {
    touchInput[key] = on;
    el.classList.toggle('is-pressed', on);
    if (on) unlockAudio();
  };
  el.addEventListener('pointerdown', (e) => {
    if (touchEdit) return;
    e.preventDefault();
    unlockAudio();
    try {
      el.setPointerCapture(e.pointerId);
    } catch (err) {
      // Some browsers do not allow capture; the press still works.
    }
    setState(true);
    if (autoTouch && ui.setTouch.getAttribute('aria-checked') !== 'true') {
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

// Steering pad: press and slide left or right for analog steering. The steering
// stays where the thumb stops and returns to centre when the finger lifts.
function bindSteerStrip() {
  const strip = ui.touchSteerStrip;
  if (!strip) return;
  let activeId = null;
  let startX = 0;
  const setThumb = (v) => {
    const rect = strip.getBoundingClientRect();
    if (rect.width <= 0) return;
    const x = rect.width / 2 + v * (rect.width / 2 - 24);
    if (ui.touchSteerThumb) ui.touchSteerThumb.style.left = `${x}px`;
  };
  const update = (e) => {
    const rect = strip.getBoundingClientRect();
    const range = Math.max(40, rect.width * 0.34);
    const v = clamp((e.clientX - startX) / range, -1, 1);
    touchInput.steer = Math.abs(v) < 0.06 ? 0 : v;
    setThumb(v);
    strip.setAttribute('aria-valuenow', String(Math.round(v * 100)));
    if (ui.setTouch && ui.setTouch.getAttribute('aria-checked') !== 'true') {
      settings.touch = true;
      saveSettings();
      syncSettingsUI();
      applyTouchMode();
    }
  };
  const release = (e) => {
    if (activeId === null) return;
    if (e && e.pointerId !== undefined && e.pointerId !== activeId) return;
    activeId = null;
    touchInput.steer = 0;
    strip.classList.remove('is-active');
    strip.setAttribute('aria-valuenow', '0');
    if (ui.touchSteerThumb) ui.touchSteerThumb.style.left = '50%';
  };
  strip.addEventListener('pointerdown', (e) => {
    if (touchEdit) return;
    e.preventDefault();
    unlockAudio();
    activeId = e.pointerId;
    startX = e.clientX;
    try {
      strip.setPointerCapture(e.pointerId);
    } catch (err) {
      /* Capture is optional. */
    }
    strip.classList.add('is-active');
    update(e);
  });
  strip.addEventListener('pointermove', (e) => {
    if (activeId !== e.pointerId) return;
    e.preventDefault();
    update(e);
  });
  strip.addEventListener('pointerup', release);
  strip.addEventListener('pointercancel', release);
  strip.addEventListener('lostpointercapture', release);
  strip.addEventListener('contextmenu', (e) => e.preventDefault());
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
  if (state !== 'playing' || !car || touchEdit) return;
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
  if (mode === 'duel' || mode === 'cup') {
    raceTime += RESET_PENALTY_S;
    toast(`BACK ON TRACK · +${RESET_PENALTY_S.toFixed(1)} S PENALTY`, 'gold', 1.5);
    haptic(20);
  } else {
    toast('BACK ON TRACK', '', 1.0);
  }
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
  lapIndex = 0;
  lapStartTime = 0;
  lapSplits = new Array(GATE_COUNT).fill(null);
  lapTimes = [];
  bestLapRun = Infinity;
  bestLapRunSectors = null;
  runNewBest = false;
  rivalFinishOrder = [];
  rivalFinishedFlags = [];
  lastGridPos = 0;
  slipstreamActive = false;
  slipstreamStrength = 0;
  rivalContactCooldown = [0, 0, 0];
  rivalEliminated = [false, false, false];
  assistBrakeDemand = 0;
  gripHapticTimer = 0;
  resultsPrimary = 'again';
  hide(ui.splitDelta);
  hide(ui.slipChip);
  resetDriftState();
  resetControls();
  if (perfMonitor) perfMonitor.reset();
  updateHudStatic();
}

function enterMenu() {
  clearRaceResume();
  if (touchEdit) {
    touchEdit = false;
    touchDrag = null;
    document.body.classList.remove('touch-edit');
    hide(ui.touchLayoutBar);
  }
  if (mode === 'cup' && cupSession && (state === 'playing' || state === 'countdown' || state === 'paused')) {
    saveCupResume(cupSession);
  }
  weeklyActive = null;
  state = 'menu';
  mode = 'timeAttack';
  keys.clear();
  releaseTouchInputs();
  resetControls();
  hide(ui.pause);
  hide(ui.help);
  hide(ui.circuitSelect);
  if (ui.cupSelect) hide(ui.cupSelect);
  closeControls();
  hide(ui.results);
  hide(ui.hud);
  hide(ui.countdown);
  hide(ui.wrongWay);
  show(ui.menu);
  updateCircuitUI();
  cancelDrift();
  drift.pending = 0;
  cupSession = null;
  if (car) {
    const pose = track.getStartPose();
    car.placeAt(pose.x, pose.z, pose.yaw);
  }
  if (fx) fx.clear();
  if (env) env.resetCones();
  if (track) track.setStartLights(0, false);
  if (ghostView) ghostView.setVisible(false);
  for (const r of rivals) r.setVisible(false);
  if (rival) rival.setVisible(false);
  if (goals) goals.setActive(false);
  if (tasks) tasks.setActive(false);
  if (traffic) traffic.setVisible(false);
  releaseWakeLock();
  hide(ui.duelChip);
  hide(ui.slipChip);
  hide(ui.freeGoals);
  hide(ui.splitDelta);
  hide(ui.weekly);
  hide(ui.rearRadar);
  if (racingLine) racingLine.setVisible(false);
  slipstreamActive = false;
  slipstreamStrength = 0;
  menuOrbit = 0;
  camInit = false;
  applyCondition(settings.conditions !== 'auto' ? settings.conditions : 'sunset');
  updateWeeklyUI();
  applyTouchMode();
  updateGarageUI();
  updateCupUI();
}

function cupRoundOf(cupId, roundIndex) {
  const cup = getCup(cupId);
  const idx = clamp(Math.floor(roundIndex), 0, cup.rounds.length - 1);
  return { cup, roundIndex: idx, round: cup.rounds[idx] };
}

function activeRivalCount() {
  if (mode === 'cup') return raceType === 'timeAttack' ? 0 : Math.min(2, rivals.length);
  if (mode === 'duel') return Math.min(settings.rivals, rivals.length);
  return 0;
}

function startRace(newMode, options = {}) {
  if (!car) return;
  clearRaceResume();
  mode = newMode === 'free' ? 'free' : newMode === 'duel' ? 'duel' : newMode === 'cup' ? 'cup' : 'timeAttack';
  if (mode !== 'cup') cupSession = null;
  weeklyActive = options.weekly || null;
  let cupInfoRound = null;
  if (mode === 'cup' && cupSession) {
    cupInfoRound = cupRoundOf(cupSession.cupId, cupSession.roundIndex);
    cupSession = { cupId: cupInfoRound.cup.id, roundIndex: cupInfoRound.roundIndex };
  }
  raceType = mode === 'cup' && cupInfoRound ? roundTypeOf(cupInfoRound.round) : 'race';
  const grid = mode === 'duel' || (mode === 'cup' && raceType !== 'timeAttack');
  let condition = 'sunset';
  if (mode === 'cup' && cupInfoRound) condition = roundConditionOf(cupInfoRound.round);
  else if (options.condition && ['sunset', 'night', 'rain'].includes(options.condition)) condition = options.condition;
  else if (settings.conditions !== 'auto') condition = settings.conditions;
  applyCondition(condition);
  keys.clear();
  releaseTouchInputs();
  hide(ui.menu);
  hide(ui.pause);
  hide(ui.help);
  hide(ui.results);
  hide(ui.circuitSelect);
  if (ui.cupSelect) hide(ui.cupSelect);
  closeControls();
  hide(ui.countdown);
  hide(ui.wrongWay);
  hide(ui.duelChip);
  show(ui.hud);
  ui.racePanel.classList.toggle('is-free', mode === 'free');
  ui.racePanel.classList.toggle('is-duel', grid);
  ui.navChip.classList.toggle('is-hidden', mode === 'free');
  ui.freeGoals.classList.toggle('is-hidden', mode !== 'free');

  resetRaceState();
  if (mode === 'cup' && cupInfoRound) clearCupResume();
  // Cup rounds start the player further back: pole in round 1, then P2, then P3.
  const playerSlotIndex = mode === 'cup' && cupInfoRound ? clamp(cupInfoRound.roundIndex, 0, 2) : 0;
  const playerSlot = GRID_SLOTS[playerSlotIndex];
  const pose = grid ? track.poseFromStart(playerSlot.s, playerSlot.lateral) : track.getStartPose();
  car.placeAt(pose.x, pose.z, pose.yaw);
  fx.clear();
  env.resetCones();
  camInit = false;
  camFov = CAMS[cameraIndex].fov;
  accumulator = 0;
  lastFrame = performance.now();

  // Race length
  if (mode === 'cup' && cupInfoRound) {
    lapsTotal = clamp(Math.floor(Number(cupInfoRound.round.laps) || 1), 1, 6);
  } else if (mode === 'timeAttack') {
    lapsTotal = clamp(Math.floor(Number(options.laps) || settings.laps), 1, 6);
  } else if (mode === 'duel') {
    lapsTotal = 1;
  } else {
    lapsTotal = 0;
  }

  // Free roam goals, tasks and traffic
  if (goals) {
    goals.setActive(mode === 'free');
    if (mode === 'free') goals.resetSession();
  }
  if (tasks) {
    tasks.setActive(mode === 'free');
    if (mode === 'free') tasks.resetSession();
  }
  if (traffic) {
    traffic.setVisible(mode === 'free');
    if (mode === 'free') traffic.reset(-9);
  }

  // Rival grid: 1-3 cars in Duel, always 2 in a cup round. Each cup has its
  // own rival skill; Duel uses the skill chosen in the menu.
  const count = activeRivalCount();
  const skill = mode === 'cup' && cupInfoRound ? cupSkill(cupInfoRound.cup) : settings.rivalDifficulty;
  const diff = RIVAL_DIFFICULTY[skill] ?? 1;
  const baseCruise = circuitRuntime.rival.cruiseKmh;
  const rivalSlots = GRID_SLOTS.filter((_, idx) => idx !== playerSlotIndex);
  const startGrip = surfaceGrip();
  rivals.forEach((r, i) => {
    const on = i < count;
    r.setVisible(on);
    r.setQuality(settings.quality);
    r.eliminated = false;
    if (!on) return;
    const slot = rivalSlots[i] || rivalSlots[rivalSlots.length - 1];
    r.motion.options.cruiseKmh = Math.round(baseCruise * diff * RIVAL_SPREAD[i] * 10) / 10;
    r.motion.options.laps = lapsTotal || 1;
    r.motion.options.startOffsetMeters = slot.s;
    r.motion.options.latAccel = RIVAL_LAT_ACCEL_BASE * startGrip;
    r.baseLateral = slot.lateral;
    r.lateral = slot.lateral;
    r._laneOffset = 0;
    r.reset(slot.s + (raceType === 'pursuit' ? PURSUIT_HEADSTART_M : 0));
  });
  rival = rivals[0] || null;
  if (lapTracker) lapTracker.reset(pose.x, pose.z);

  // Time attack ghost recording + best ghost playback
  if (mode === 'timeAttack') {
    ghostRecorder = new GhostRecorder({ sampleRate: 20 });
    runSplits = new Array(GATE_COUNT).fill(null);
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
  if (mode === 'cup') {
    if (raceType === 'pursuit') toast('PURSUIT · CHASE THE PACK', 'gold', 1.8);
    else if (raceType === 'elimination') toast('ELIMINATION · AVOID LAST AT CP 4 & 8', 'gold', 2.0);
    else if (raceType === 'timeAttack') toast('TIME ATTACK · BEAT THE TARGET', 'gold', 1.8);
  } else if (weeklyActive) {
    toast(`WEEKLY CHALLENGE · ${weeklyActive.conditionLabel}`, 'gold', 1.9);
  }
}

function loadRaceResume() {
  try {
    const raw = localStorage.getItem(STORAGE_RACE_RESUME);
    if (!raw) return null;
    const snap = JSON.parse(raw);
    if (!snap || typeof snap !== 'object' || snap.version !== 1) return null;
    if (snap.circuitId !== circuitId) return null;
    if (!['timeAttack', 'duel', 'cup'].includes(snap.mode)) return null;
    if (Date.now() - (Number(snap.savedAt) || 0) > 12 * 60 * 60 * 1000) return null;
    return snap;
  } catch (err) {
    return null;
  }
}

function clearRaceResume() {
  try {
    localStorage.removeItem(STORAGE_RACE_RESUME);
  } catch (err) {
    /* Storage is optional. */
  }
}

function saveRaceResume() {
  if (state !== 'playing' && state !== 'countdown' && state !== 'paused') return;
  if (!car || mode === 'free' || !['timeAttack', 'duel', 'cup'].includes(mode)) return;
  if (mode === 'cup' && !cupSession) return;
  try {
    const p = car.body.translation();
    const q = car.body.rotation();
    const lv = car.body.linvel();
    const av = car.body.angvel();
    const count = activeRivalCount();
    const snap = {
      version: 1,
      savedAt: Date.now(),
      mode,
      circuitId,
      condition: raceCondition,
      raceTime,
      lapIndex,
      lapStartTime,
      nextGate,
      lapsTotal,
      lapTimes: lapTimes.slice(),
      bestLapRun: Number.isFinite(bestLapRun) ? bestLapRun : null,
      topSpeed,
      styleTotal,
      cupSession: cupSession ? { ...cupSession } : null,
      playerMeters: lapTracker ? lapTracker.meters : 0,
      player: {
        x: p.x, y: p.y, z: p.z,
        rx: q.x, ry: q.y, rz: q.z, rw: q.w,
        vx: lv.x, vy: lv.y, vz: lv.z,
        avx: av.x, avy: av.y, avz: av.z,
      },
      rivals: rivals.map((r, i) => ({
        on: i < count && !r.eliminated,
        eliminated: !!(i < count && r.eliminated),
        s: r.s,
        speed: r.speed,
        lateral: r.lateral,
        baseLateral: r.baseLateral,
        finished: r.finished,
        finishTime: r.finishTime,
        time: r.time,
      })),
    };
    localStorage.setItem(STORAGE_RACE_RESUME, JSON.stringify(snap));
  } catch (err) {
    /* Storage is optional. */
  }
}

function resumeRaceFromSnapshot(snap) {
  if (!car || !snap) return false;
  let weekly = null;
  if (snap.weeklyKey) {
    const c = getWeeklyChallenge(new Date());
    if (c && c.key === snap.weeklyKey) weekly = c;
  }
  if (snap.mode === 'cup') {
    if (!snap.cupSession || !snap.cupSession.cupId) return false;
    const info = cupRoundOf(snap.cupSession.cupId, snap.cupSession.roundIndex);
    if (!info || info.round.circuit !== circuitId) return false;
    cupSession = { cupId: info.cup.id, roundIndex: info.roundIndex };
  }
  startRace(snap.mode, { condition: snap.condition, laps: snap.lapsTotal, weekly });
  if (!car) return false;
  state = 'playing';
  raceTime = Number(snap.raceTime) || 0;
  lapIndex = Math.max(0, Math.floor(Number(snap.lapIndex) || 0));
  lapStartTime = Number(snap.lapStartTime) || 0;
  nextGate = ((Number(snap.nextGate) || 0) % GATE_COUNT + GATE_COUNT) % GATE_COUNT;
  lapsTotal = clamp(Math.floor(Number(snap.lapsTotal) || 1), 1, 40);
  lapTimes = Array.isArray(snap.lapTimes) ? snap.lapTimes.slice() : [];
  bestLapRun = Number.isFinite(snap.bestLapRun) ? snap.bestLapRun : Infinity;
  topSpeed = Number(snap.topSpeed) || 0;
  styleTotal = Number(snap.styleTotal) || 0;
  const p = snap.player || {};
  if (Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z)) {
    car.body.setTranslation({ x: p.x, y: p.y, z: p.z }, true);
    car.body.setRotation({ x: p.rx || 0, y: p.ry || 0, z: p.rz || 0, w: Number.isFinite(p.rw) ? p.rw : 1 }, true);
    car.body.setLinvel({ x: p.vx || 0, y: p.vy || 0, z: p.vz || 0 }, true);
    car.body.setAngvel({ x: p.avx || 0, y: p.avy || 0, z: p.avz || 0 }, true);
    if (typeof car._readState === 'function') car._readState();
    if (car.vehicle) car.vehicle.steer = 0;
    car.syncVisuals(0);
  }
  if (lapTracker && Number.isFinite(snap.playerMeters) && typeof lapTracker.restore === 'function') {
    lapTracker.restore(snap.playerMeters);
  }
  const savedRivals = Array.isArray(snap.rivals) ? snap.rivals : [];
  const count = activeRivalCount();
  for (let i = 0; i < rivals.length; i++) {
    const r = rivals[i];
    if (!r) continue;
    const sr = savedRivals[i];
    if (i >= count) continue;
    if (!sr || sr.eliminated) {
      r.eliminated = true;
      rivalEliminated[i] = true;
      r.setVisible(false);
      continue;
    }
    r.eliminated = false;
    if (Number.isFinite(sr.lateral)) {
      r.baseLateral = Number.isFinite(sr.baseLateral) ? sr.baseLateral : sr.lateral;
      r.lateral = sr.lateral;
    }
    r.motion.s = Number(sr.s) || 0;
    r.motion.speed = Number(sr.speed) || 0;
    r.finished = !!sr.finished;
    r.finishTime = Number(sr.finishTime) || 0;
    r.time = Number(sr.time) || 0;
    r.motion._laneOffset = 0;
    if (typeof r.motion._applyPose === 'function') r.motion._applyPose(0);
    r.setVisible(true);
  }
  hide(ui.countdown);
  camInit = false;
  accumulator = 0;
  lastFrame = performance.now();
  frameCarry = 0;
  applyTouchMode();
  updateHudStatic();
  toast('RACE RESUMED', 'gold', 1.6);
  return true;
}

function maybeAutoResumeRace() {
  const snap = loadRaceResume();
  if (snap) resumeRaceFromSnapshot(snap);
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
  saveRaceResume();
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
  frameCarry = 0;
  acquireWakeLock();
  applyTouchMode();
  if (perfMonitor) perfMonitor.reset();
  if (audio) {
    audio.resume();
    audio.click();
  }
}

function endRaceCleanup() {
  resultsTimer = 1.4;
  goDisplayTimer = 0;
  hide(ui.countdown);
  hide(ui.wrongWay);
  hide(ui.duelChip);
  hide(ui.slipChip);
  hide(ui.splitDelta);
  slipstreamActive = false;
  slipstreamStrength = 0;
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

/** Sector durations (S1, S2, S3) from lap split times at gates 3, 6 and 10. */
function sectorTimesFrom(splits, lapTime) {
  const s1 = splits[2];
  const s2 = splits[5];
  if (!Number.isFinite(s1) || !Number.isFinite(s2) || s2 < s1) return null;
  const out = [s1, s2 - s1, lapTime - s2];
  if (out.some((v) => !Number.isFinite(v) || v < 0)) return null;
  return out;
}

function loadSectorBest(specId) {
  const data = loadJSON(sectorsStorageKey(specId), {});
  const raw = Array.isArray(data.best) ? data.best : [];
  const best = [0, 1, 2].map((i) => {
    const v = Number(raw[i]);
    return Number.isFinite(v) && v > 0 ? v : null;
  });
  const lap = Number(data.lap);
  return { best, lap: Number.isFinite(lap) && lap > 0 ? lap : null };
}

function saveSectorBest(specId, data) {
  saveJSON(sectorsStorageKey(specId), data);
}

/** Record one finished lap: best time, ghost, sector bests and run best lap. */
function recordLap(specId, lapTime) {
  if (Number.isFinite(lapTime) && lapTime > 0) lapTimes.push(lapTime);
  const sectors = sectorTimesFrom(lapSplits, lapTime);
  const key = bestKey(specId);
  const previous = bestTimes[key];
  const isNewBest = !Number.isFinite(previous) || lapTime < previous;
  if (isNewBest) {
    bestTimes[key] = lapTime;
    saveBest();
    if (ghostRecorder) {
      const data = ghostRecorder.finish(lapTime, lapSplits);
      if (data) {
        saveGhost(specId, data, circuitId);
        ghostData = data;
      }
    }
    runNewBest = true;
  }
  let sectorBest = loadSectorBest(specId);
  if (sectors) {
    const nextBest = sectorBest.best.slice();
    let changed = false;
    for (let i = 0; i < 3; i++) {
      const v = Math.round(sectors[i] * 1000) / 1000;
      if (nextBest[i] == null || v < nextBest[i]) {
        nextBest[i] = v;
        changed = true;
      }
    }
    if (changed || sectorBest.lap == null) {
      sectorBest = { lap: sectorBest.lap == null ? Math.round(lapTime * 1000) / 1000 : sectorBest.lap, best: nextBest };
      saveSectorBest(specId, sectorBest);
    }
  }
  if (lapTime < bestLapRun) {
    bestLapRun = lapTime;
    bestLapRunSectors = sectors;
  }
  return { isNewBest, sectors, sectorBest };
}

/** Called when the car crosses the finish line: ends the run or starts the next lap. */
function completeLap() {
  if (!car) return;
  const lapTime = raceTime - lapStartTime;
  lapSplits[9] = lapTime;
  const res = recordLap(car.spec.id, lapTime);
  if (audio) audio.checkpoint(res.isNewBest ? 1 : 0.6);
  if (lapIndex + 1 >= lapsTotal) {
    finishRace();
    return;
  }
  lapIndex += 1;
  lapStartTime = raceTime;
  lapSplits = new Array(GATE_COUNT).fill(null);
  nextGate = 1;
  ghostRecorder = new GhostRecorder({ sampleRate: 20 });
  hide(ui.splitDelta);
  toast(`LAP ${lapIndex + 1} / ${lapsTotal} · LAST ${formatTime(lapTime)}`, 'gold', 1.8);
  haptic(24);
  updateHudStatic();
}

function finishRace() {
  if (state !== 'playing' || mode !== 'timeAttack') return;
  state = 'finished';
  const spec = car.spec;
  const key = bestKey(spec.id);
  const finalTime = raceTime;
  let weeklyInfo = null;
  if (weeklyActive) {
    const wr = recordWeeklyTime(weeklyStore, weeklyActive.key, finalTime);
    weeklyStore = wr.store;
    saveWeeklyStore();
    weeklyInfo = {
      key: weeklyActive.key,
      weekLabel: weeklyActive.weekLabel,
      challenge: { ...weeklyActive },
      rank: wr.rank,
      total: weeklyStore.attempts.length,
      newBest: wr.newBest,
      improved: wr.improved,
      bestTime: wr.bestTime,
    };
    updateWeeklyUI();
  }
  const bestLap = Number.isFinite(bestLapRun) ? bestLapRun : finalTime;
  const t = targetsFor(spec, circuitId);
  let medal = 'finisher';
  if (bestLap <= t.gold) medal = 'gold';
  else if (bestLap <= t.silver) medal = 'silver';
  else if (bestLap <= t.bronze) medal = 'bronze';

  const medalBonus = medal === 'gold' ? 900 : medal === 'silver' ? 450 : medal === 'bronze' ? 200 : 80;
  const lapsBonus = 120 * Math.max(0, lapsTotal - 1);
  const bonus = 150 + medalBonus + (runNewBest ? 300 : 0) + lapsBonus;
  awardStyle(bonus, 'race');
  if (progress) {
    const res = progress.recordRace({
      mode: 'timeAttack',
      time: bestLap,
      medal,
      newBest: runNewBest,
      style: Math.floor(styleTotal),
      won: false,
    });
    if (res && res.unlocked && res.unlocked.length) announceUnlocked(res.unlocked);
  }
  const sectorBest = loadSectorBest(spec.id);
  pendingResults = {
    time: finalTime,
    best: bestTimes[key],
    bestLap,
    laps: lapsTotal,
    lapTimes: lapTimes.slice(),
    sectors: bestLapRunSectors,
    sectorBest: sectorBest.best,
    isNewBest: runNewBest,
    weekly: weeklyInfo,
    topSpeed,
    style: Math.floor(styleTotal) + bonus,
    medal,
  };
  resultsPrimary = 'again';
  clearRaceResume();
  endRaceCleanup();
}

/** Player crosses the finish line in a grid race: next lap, or finish on the last lap. */
function completeGridLap() {
  if (lapIndex + 1 >= lapsTotal) {
    finishGridRace(true);
    return;
  }
  const lapTime = raceTime - lapStartTime;
  if (lapTime > 0.01) {
    lapTimes.push(lapTime);
    if (lapTime < bestLapRun) bestLapRun = lapTime;
  }
  lapIndex += 1;
  lapStartTime = raceTime;
  lapSplits = new Array(GATE_COUNT).fill(null);
  nextGate = 1;
  if (audio) {
    audio.checkpoint(0.8);
    audio.gateWhoosh(true);
  }
  haptic(30);
  toast(`LAP ${lapIndex + 1} / ${lapsTotal} · ${formatTime(lapTime)}`, 'gold', 1.8);
  updateHudStatic();
}

/** Duel and cup races: the player against one to three kinematic rivals. */
function finishGridRace(playerFinished) {
  if (state !== 'playing' || (mode !== 'duel' && mode !== 'cup')) return;
  state = 'finished';
  const finalTime = raceTime;
  if (playerFinished) {
    const lastLap = finalTime - lapStartTime;
    if (lastLap > 0.01) {
      lapTimes.push(lastLap);
      if (lastLap < bestLapRun) bestLapRun = lastLap;
    }
  }
  const count = activeRivalCount();
  const active = rivals.slice(0, count);
  const live = active.filter((r) => !r.eliminated);
  const isCupTimeAttack = mode === 'cup' && raceType === 'timeAttack';

  // Final order: finished cars first (by finish time), then by track progress.
  // Eliminated rivals stay out of the order; a cup time attack is ranked by
  // its target times instead of by rivals.
  const entries = [
    {
      key: 'player',
      finished: !!playerFinished,
      time: playerFinished ? finalTime : Infinity,
      s: playerFinished ? Infinity : (lapTracker ? lapTracker.meters : 0),
    },
  ];
  active.forEach((r, i) => {
    if (r.eliminated) return;
    entries.push({
      key: `r${i}`,
      finished: r.finished,
      time: r.finished ? r.finishTime : Infinity,
      s: r.finished ? Infinity : r.s,
    });
  });
  entries.sort((a, b) => {
    if (a.finished !== b.finished) return a.finished ? -1 : 1;
    if (a.finished && b.finished) return a.time - b.time;
    return b.s - a.s;
  });
  let pos = entries.findIndex((e) => e.key === 'player') + 1;
  if (isCupTimeAttack) {
    const t = targetsFor(car.spec, circuitId);
    pos = finalTime <= t.gold ? 1 : finalTime <= t.bronze ? 2 : 3;
  }
  const field = mode === 'cup' ? (isCupTimeAttack ? 3 : Math.min(2, rivals.length) + 1) : count + 1;
  const aiPos = isCupTimeAttack
    ? [2, 3]
    : active.map((r, i) => (r.eliminated ? 3 : entries.findIndex((e) => e.key === `r${i}`) + 1));
  const won = pos === 1;
  const bestRivalTime = live.reduce((m, r) => (r.finished && r.finishTime > 0 ? Math.min(m, r.finishTime) : m), Infinity);
  const nearestGap = live.length && lapTracker
    ? Math.min(...live.map((r) => Math.abs(r.s - lapTracker.meters)))
    : duelGapMeters;

  let cupInfo = null;
  let bonus = 0;
  if (mode === 'cup' && cupSession) {
    const info = cupRoundOf(cupSession.cupId, cupSession.roundIndex);
    const rec = recordCupRound(cupSave, info.cup.id, info.roundIndex, { pos, time: finalTime, aiPositions: aiPos });
    saveCups();
    const prog = rec.progress;
    bonus = 150 + (pos === 1 ? 500 : pos === 2 ? 250 : 100) + rec.reward;
    awardStyle(bonus, 'cup');
    if (progress) {
      const res = progress.record('cup', { won: !!prog.champion });
      if (res && res.unlocked && res.unlocked.length) announceUnlocked(res.unlocked);
    }
    cupInfo = {
      cupId: info.cup.id,
      cupName: info.cup.name,
      roundIndex: info.roundIndex,
      rounds: info.cup.rounds.length,
      pos,
      field,
      points: rec.candidate ? rec.candidate.points : 0,
      improved: rec.improved,
      standings: prog.standings,
      rank: prog.rank,
      complete: prog.complete,
      champion: prog.champion,
      reward: rec.reward,
      completedNow: rec.completedNow,
      nextRound: nextRoundIndex(rec.entry),
      roundType: raceType,
      condition: raceCondition,
    };
    clearCupResume();
    updateCupUI();
  } else {
    bonus = won ? 1100 : pos === 2 ? 450 : 250;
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
  }

  pendingResults = {
    grid: true,
    duel: mode === 'duel',
    cup: cupInfo,
    won,
    pos,
    field,
    gap: nearestGap,
    rivalTime: Number.isFinite(bestRivalTime) ? bestRivalTime : null,
    time: finalTime,
    best: bestTimes[bestKey(car.spec.id)],
    isNewBest: false,
    laps: lapsTotal,
    lapTimes: lapTimes.slice(),
    bestLap: Number.isFinite(bestLapRun) ? bestLapRun : finalTime,
    topSpeed,
    style: Math.floor(styleTotal) + bonus,
    medal: won ? 'gold' : 'finisher',
  };
  clearRaceResume();
  endRaceCleanup();
}

function ordinal(n) {
  const v = n % 100;
  if (v >= 11 && v <= 13) return `${n}TH`;
  return `${n}${['TH', 'ST', 'ND', 'RD'][n % 10] || 'TH'}`;
}

function showResults() {
  const r = pendingResults;
  if (!r) return;
  const spec = car.spec;
  const grid = !!r.grid;
  const cup = r.cup || null;
  let kicker = 'TIME ATTACK COMPLETE';
  let title = circuit.name;
  let note = 'NEW PERSONAL BEST';
  let noteVisible = !grid && r.isNewBest;
  let weeklyNote = null;
  if (!grid && r.weekly) {
    kicker = `WEEKLY CHALLENGE · ${r.weekly.challenge.conditionLabel} · ${circuit.name}`;
    weeklyNote = `WEEKLY BEST ${formatTime(r.weekly.bestTime)} · #${r.weekly.rank} LOCAL${r.weekly.newBest ? ' · NEW BEST' : ''}`;
  }
  if (grid) {
    if (cup) {
      const cupRound = cupRoundOf(cup.cupId, cup.roundIndex);
      const cupType = ROUND_TYPES[roundTypeOf(cupRound.round)] || 'RACE';
      kicker = `CUP · R${cup.roundIndex + 1}/${cup.rounds} · ${cupType} · ${cup.cupName}`;
      if (cup.complete && cup.champion) title = 'CUP CHAMPION';
      else if (cup.complete) title = 'CUP COMPLETE';
      else title = r.pos === 1 ? 'VICTORY' : `${ordinal(r.pos)} PLACE`;
      note = `P${r.pos} OF ${r.field} · +${cup.points} PTS`;
      if (cup.complete) note += ` · ${ordinal(cup.rank)} OVERALL${cup.reward > 0 ? ` · +${cup.reward} STYLE` : ''}`;
      noteVisible = true;
    } else {
      kicker = `DUEL · ${r.field}-CAR RACE`;
      title = r.won ? 'VICTORY' : `${ordinal(r.pos)} PLACE`;
      note = r.won ? `YOU BEAT ${r.field - 1} RIVAL${r.field > 2 ? 'S' : ''}` : `P${r.pos} OF ${r.field} · RIVAL WON`;
      if (!r.won && r.rivalTime != null) note = `P${r.pos} OF ${r.field} · WINNING TIME ${formatTime(r.rivalTime)}`;
      noteVisible = true;
    }
  }
  if (weeklyNote) {
    note = weeklyNote;
    noteVisible = true;
  }
  setText(ui.resultsKicker, kicker);
  setText(ui.resultsTitle, title);
  setText(ui.resultsTime, formatTime(r.time));
  ui.resultsNewBest.classList.toggle('is-hidden', !noteVisible);
  if (noteVisible) setText(ui.resultsNewBest, note);
  setText(ui.resultsBest, formatTime(r.best));
  ui.resultsSpeed.innerHTML = `${Math.round(r.topSpeed)} <small>KM/H</small>`;
  setText(ui.resultsStyle, r.style.toLocaleString('en-US'));
  setText(ui.resultsCar, spec.name);
  const showBestLap = r.laps > 1 && Number.isFinite(r.bestLap);
  if (ui.rowBestLap) ui.rowBestLap.classList.toggle('is-hidden', !showBestLap);
  if (showBestLap) setText(ui.resultsBestLap, formatTime(r.bestLap));
  if (ui.resultsSectors) {
    if (!grid && Array.isArray(r.sectors) && r.sectors.length === 3) {
      const best = Array.isArray(r.sectorBest) ? r.sectorBest : [null, null, null];
      ui.resultsSectors.innerHTML = r.sectors
        .map((v, i) => {
          const isBest = best[i] != null && Number.isFinite(v) && v <= best[i] + 0.0005;
          return `<span${isBest ? ' class="is-best"' : ''}>S${i + 1} ${v.toFixed(2)}</span>`;
        })
        .join('');
      ui.resultsSectors.classList.remove('is-hidden');
    } else {
      ui.resultsSectors.classList.add('is-hidden');
      ui.resultsSectors.innerHTML = '';
    }
  }
  if (ui.resultsLaps) {
    const laps = Array.isArray(r.lapTimes) ? r.lapTimes : [];
    const showLaps = grid && r.laps > 1 && laps.length > 1;
    ui.resultsLaps.classList.toggle('is-hidden', !showLaps);
    if (showLaps) {
      const best = Number.isFinite(r.bestLap) ? r.bestLap : Infinity;
      ui.resultsLaps.innerHTML = laps
        .map((t, i) => `<span${Math.abs(t - best) < 0.0005 ? ' class="is-best"' : ''}>L${i + 1} ${t.toFixed(2)}</span>`)
        .join('');
    } else {
      ui.resultsLaps.innerHTML = '';
    }
  }
  const targets = targetsFor(spec, circuitId);
  setText(ui.resultsGold, targets.gold.toFixed(2));
  setText(ui.resultsSilver, targets.silver.toFixed(2));
  setText(ui.resultsBronze, targets.bronze.toFixed(2));
  if (ui.resultsTargets) ui.resultsTargets.classList.toggle('is-hidden', grid);
  const medalClass = r.medal === 'gold' ? 'medal' : `medal ${r.medal}`;
  ui.resultsMedal.className = grid ? 'medal is-hidden' : medalClass;
  if (!grid) setText(ui.medalLabel, r.medal === 'finisher' ? 'FINISHER' : r.medal.toUpperCase());
  if (ui.resultsStandings) {
    const showStandings = !!(grid && cup);
    ui.resultsStandings.classList.toggle('is-hidden', !showStandings);
    if (showStandings) {
      const cupDef = getCup(cup.cupId);
      const rows = cup.standings
        .map((s, i) => `<span class="results-standing${s.player ? ' is-you' : ''}"><em>${i + 1}</em><b>${s.name}</b><i>${s.points} PTS</i></span>`)
        .join('');
      let nextLine = '';
      if (cup.complete) {
        nextLine = `<p class="results-next">CUP COMPLETE · ${cup.champion ? 'CHAMPION' : `${ordinal(cup.rank)} OVERALL`}${cup.reward > 0 ? ` · +${cup.reward} STYLE` : ''}</p>`;
      } else {
        const idx = cup.nextRound >= 0 ? cup.nextRound : 0;
        const rd = cupDef.rounds[idx];
        const nextCircuit = getCircuit(rd.circuit);
        const nextType = ROUND_TYPES[roundTypeOf(rd)] || 'RACE';
        const nextCond = CONDITION_LABELS[roundConditionOf(rd)] || 'SUNSET';
        nextLine = `<p class="results-next">NEXT · R${idx + 1}/${cup.rounds} ${nextCircuit.name} · ${nextType} · ${nextCond} · ${rd.laps} LAP${rd.laps > 1 ? 'S' : ''}</p>`;
      }
      ui.resultsStandings.innerHTML = `<div class="results-standing-rows">${rows}</div>${nextLine}`;
    } else {
      ui.resultsStandings.innerHTML = '';
    }
  }
  if (ui.btnResultsRetry) ui.btnResultsRetry.classList.toggle('is-hidden', !(grid && cup && !cup.complete));
  if (ui.btnResultsFree) ui.btnResultsFree.classList.toggle('is-hidden', !!(grid && cup && !cup.complete));
  if (grid && cup) {
    if (cup.complete) {
      resultsPrimary = 'cupStandings';
      setText(ui.btnAgainLabel, 'CUP STANDINGS');
    } else if (cup.nextRound >= 0) {
      resultsPrimary = 'nextRound';
      setText(ui.btnAgainLabel, 'NEXT ROUND');
    } else {
      resultsPrimary = 'again';
      setText(ui.btnAgainLabel, 'RACE AGAIN');
    }
  } else {
    resultsPrimary = 'again';
    setText(ui.btnAgainLabel, 'RACE AGAIN');
  }
  if (!grid && r.weekly) {
    resultsPrimary = 'again';
    setText(ui.btnAgainLabel, 'WEEKLY AGAIN');
  }
  hide(ui.pause);
  show(ui.results);
  hide(ui.touchUi);
}

function showSplitDelta(gateIndex) {
  if (!ui.splitDelta) return;
  const delta = ghostSplitDelta(ghostData, gateIndex, raceTime - lapStartTime);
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
    car.update(dt, ZERO_CONTROLS, { onRoad: true, tc: true, grip: surfaceGrip() });
    physics.step();
    return;
  }

  if (state === 'countdown') {
    car.update(dt, ZERO_CONTROLS, { onRoad: true, tc: true, grip: surfaceGrip() });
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

  car.update(dt, ctrl, { onRoad, tc: settings.tc, grip: surfaceGrip() });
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
    updateGripHaptics(dt, near);
  }
}

function handleEliminationCheckpoint() {
  if (!lapTracker || mode !== 'cup' || raceType !== 'elimination') return false;
  const count = activeRivalCount();
  if (!count) return false;
  const pm = lapTracker.meters;
  let live = 0;
  let worstRival = -1;
  let worstS = Infinity;
  for (let i = 0; i < count; i++) {
    const r = rivals[i];
    if (!r || r.eliminated) continue;
    live += 1;
    if (!r.finished && r.s < worstS) {
      worstS = r.s;
      worstRival = i;
    }
  }
  if (live === 0) return false;
  const playerLast = worstRival >= 0 && pm < worstS;
  if (playerLast) {
    toast('ELIMINATED · YOU ARE OUT', 'red', 2.0);
    finishGridRace(false);
    return true;
  }
  if (worstRival >= 0) {
    const out = rivals[worstRival];
    out.eliminated = true;
    rivalEliminated[worstRival] = true;
    out.setVisible(false);
    const name = (RIVAL_ROSTER[worstRival] && RIVAL_ROSTER[worstRival].name) || 'RIVAL';
    toast(`ELIMINATED · ${name} OUT`, 'gold', 1.7);
    if (audio) audio.checkpoint(0.8);
    haptic(24);
  }
  let remaining = 0;
  for (let i = 0; i < count; i++) if (rivals[i] && !rivals[i].eliminated) remaining += 1;
  if (remaining === 0) {
    finishGridRace(true);
    return true;
  }
  return false;
}

function updateRaceStep(dt, near, postVel) {
  if (!car || state !== 'playing') return;
  const v = car.vehicle;
  const pos = car.body.translation();
  raceTime += dt;
  if (v.speedKmh > topSpeed) topSpeed = v.speedKmh;
  if (lapTracker && mode !== 'free') lapTracker.update(pos.x, pos.z);

  // Ghost recording (time attack only): sample the car pose about 20 times a second.
  // Time is relative to the current lap so a multi-lap run records every lap.
  if (ghostRecorder && mode === 'timeAttack') {
    ghostRecorder.addSample(raceTime - lapStartTime, pos.x, pos.y, pos.z, v.getYaw());
  }

  // Gate progression (time attack, duel and cup)
  if (mode === 'timeAttack' || mode === 'duel' || mode === 'cup') {
    const gate = gateObjects[nextGate % GATE_COUNT];
    const dx = pos.x - gate.x;
    const dz = pos.z - gate.z;
    const d2 = dx * dx + dz * dz;
    if (d2 < 11.5 * 11.5) {
      if (nextGate === 0) {
        if (mode === 'timeAttack') completeLap();
        else completeGridLap();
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
        lapSplits[passed - 1] = raceTime - lapStartTime;
        showSplitDelta(passed);
      }
      if (mode === 'cup' && raceType === 'elimination' && ELIMINATION_GATES.includes(passed)) {
        if (handleEliminationCheckpoint()) return;
      }
      nextGate = (passed + 1) % GATE_COUNT;
      if (nextGate === 0) toast('FINAL SECTOR · TAKE THE CHEQUERED FLAG', 'gold', 1.8);
      else toast(`CHECKPOINT ${passed} / 9`, '', 0.85);
    }
  }

  // Grid rivals: follow the circuit, record when each one finishes, resolve
  // contacts with the player and give a slipstream behind a rival.
  slipstreamActive = false;
  slipstreamStrength = 0;
  if ((mode === 'duel' || mode === 'cup') && lapTracker) {
    const count = activeRivalCount();
    const playerMeters = lapTracker.meters;
    const pv = car.vehicle;
    const pYaw = pv.getYaw();
    const fwdX = Math.sin(pYaw);
    const fwdZ = Math.cos(pYaw);
    const pVel = car.body.linvel();
    const mass = car.spec.mass || 1200;
    let slip = 0;
    for (let i = 0; i < count; i++) {
      const r = rivals[i];
      if (!r) continue;
      if (r.eliminated) {
        r.setVisible(false);
        continue;
      }
      r.update(dt, time, { meters: playerMeters, lateral: near.lateral });
      if (r.finished && !rivalFinishedFlags[i]) {
        rivalFinishedFlags[i] = true;
        rivalFinishOrder.push(i);
      }
      if (rivalContactCooldown[i] > 0) rivalContactCooldown[i] -= dt;
      const rp = r.position;
      const dx = pos.x - rp.x;
      const dz = pos.z - rp.z;
      const dist = Math.hypot(dx, dz);
      if (dist < RIVAL_CONTACT_RADIUS && rivalContactCooldown[i] <= 0) {
        // Contact: bounce the player away and slow the rival briefly.
        const nx = dist > 0.01 ? dx / dist : -fwdX;
        const nz = dist > 0.01 ? dz / dist : -fwdZ;
        const closing = Math.max(0, -(pVel.x * nx + pVel.z * nz));
        const strength = clamp(0.35 + closing / 14, 0.35, 1);
        const push = mass * (1.7 + closing * 0.3);
        try {
          car.body.applyImpulse({ x: nx * push, y: 0, z: nz * push }, true);
        } catch (err) {
          /* Physics body may be busy. */
        }
        r.motion.bump(strength);
        rivalContactCooldown[i] = RIVAL_CONTACT_COOLDOWN;
        fx.sparkBurst((pos.x + rp.x) * 0.5, 0.55, (pos.z + rp.z) * 0.5, 6 + Math.round(strength * 8), 0.5 + strength * 0.5);
        shakeImpulse = Math.min(1.2, shakeImpulse + 0.25 + strength * 0.45);
        if (audio) audio.collision(strength * 0.75);
        if (padInput) padInput.rumble(0.25 + strength * 0.4, 70);
        haptic(16 + strength * 24);
        if (closing > 6) cancelDrift();
      } else if (!r.finished && dist > 0.1 && pv.planarSpeed > 15) {
        // Slipstream: close behind a rival, in line and fast enough.
        const gapM = r.s - playerMeters;
        if (gapM > 1.5 && gapM < SLIPSTREAM_RANGE_M && dist < SLIPSTREAM_LANE_M) {
          const toward = (rp.x - pos.x) * fwdX + (rp.z - pos.z) * fwdZ;
          if (toward > 0.5) {
            const kGap = 1 - gapM / SLIPSTREAM_RANGE_M;
            const kLane = 1 - clamp((dist - 2.2) / (SLIPSTREAM_LANE_M - 2.2), 0, 1);
            slip = Math.max(slip, clamp(kGap, 0, 1) * kLane);
          }
        }
      }
    }
    if (slip > 0.08) {
      slipstreamActive = true;
      slipstreamStrength = slip;
      const boost = mass * SLIPSTREAM_ACCEL * slip * dt;
      try {
        car.body.applyImpulse({ x: fwdX * boost, y: 0, z: fwdZ * boost }, true);
      } catch (err) {
        /* Physics body may be busy. */
      }
    }
    // When every remaining rival has crossed the line, the player is last.
    const liveRivals = [];
    for (let i = 0; i < count; i++) if (rivals[i] && !rivals[i].eliminated) liveRivals.push(rivals[i]);
    if (liveRivals.length > 0 && liveRivals.every((r) => r.finished)) {
      finishGridRace(false);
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
      styleTotal += 150;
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
        styleTotal += 250;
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
        const trapPts = e.grade === 'gold' ? 300 : e.grade === 'silver' ? 180 : 90;
        awardStyle(trapPts, 'trap');
        styleTotal += trapPts;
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

function updateTasksStep(dt) {
  if (!tasks || !car || state !== 'playing' || mode !== 'free') return;
  const pos = car.body.translation();
  const v = car.vehicle;
  const near = track.nearest(pos.x, pos.z);
  const events = tasks.update(dt, time, {
    x: pos.x,
    y: pos.y,
    z: pos.z,
    yaw: v.getYaw(),
    speedKmh: v.speedKmh,
    near,
  });
  if (events && events.length) handleTaskEvents(events);
}

function handleTaskEvents(events) {
  let changed = false;
  for (const e of events) {
    if (!e || !e.type) continue;
    if (e.type === 'deliveryPickup') {
      if (audio) audio.checkpoint(0.3);
      haptic(20);
      toast(`DELIVERY PICKED UP · ${e.name} · ${Math.ceil(e.limit)} S`, 'gold', 1.7);
    } else if (e.type === 'deliveryDone') {
      changed = true;
      awardStyle(e.reward, 'delivery');
      styleTotal += e.reward;
      if (audio) audio.checkpoint(1);
      haptic(30);
      toast(`${e.name} DELIVERED · ${e.time.toFixed(1)} S · +${e.reward}`, 'green', 2.0);
      if (e.allDone) toast('ALL DELIVERIES COMPLETE', 'gold', 2.0);
      if (progress) {
        const r = progress.record('delivery', {});
        if (r && r.unlocked && r.unlocked.length) announceUnlocked(r.unlocked);
      }
    } else if (e.type === 'deliveryFail') {
      toast(`DELIVERY MISSED · ${e.name}`, '', 1.4);
    } else if (e.type === 'photoDone') {
      changed = true;
      awardStyle(e.reward, 'photo');
      styleTotal += e.reward;
      if (audio) audio.checkpoint(0.9);
      haptic(24);
      toast(`PHOTO TAKEN · ${e.name} · +${e.reward}`, 'green', 2.0);
      if (e.allDone) toast('ALL PHOTOS TAKEN', 'gold', 2.0);
      if (progress) {
        const r = progress.record('photo', {});
        if (r && r.unlocked && r.unlocked.length) announceUnlocked(r.unlocked);
      }
    }
  }
  if (changed && tasks) saveJSON(tasksStorageKey(), tasks.getSave());
}

function updateTrafficStep(dt) {
  if (!traffic || !car || state !== 'playing' || mode !== 'free') return;
  const pos = car.body.translation();
  const v = car.vehicle;
  const events = traffic.update(dt, time, { x: pos.x, z: pos.z, speed: v.planarSpeed });
  if (!events || !events.length) return;
  for (const e of events) {
    if (!e || e.type !== 'hit') continue;
    const imp = clamp(e.strength, 0.25, 1) * car.spec.mass * 2.4;
    try {
      car.body.applyImpulse({ x: e.nx * imp, y: 0, z: e.nz * imp }, true);
    } catch (err) {
      /* Physics body may be busy. */
    }
    fx.sparkBurst(e.x + (Math.random() - 0.5), 0.55, e.z + (Math.random() - 0.5), 8, 0.6 + e.strength * 0.4);
    shakeImpulse = Math.min(1.2, shakeImpulse + e.strength * 0.8);
    if (audio) audio.collision(e.strength);
    if (padInput) padInput.rumble(Math.min(0.85, 0.3 + e.strength * 0.5), 90);
    haptic(25 + e.strength * 35);
    if (e.strength > 0.6) cancelDrift();
  }
}

function updateFreeStep(dt) {
  if (state !== 'playing' || mode !== 'free') return;
  if (lapTracker && car) {
    const p = car.body.translation();
    lapTracker.update(p.x, p.z);
  }
  updateGoalsStep(dt);
  updateTasksStep(dt);
  updateTrafficStep(dt);
}

// Live cues for the audio engine: nearest rival engine (level + pan) and draft.
function raceAudioCues() {
  if (state !== 'playing' || !car || (mode !== 'duel' && mode !== 'cup')) return null;
  const count = activeRivalCount();
  if (!count) return null;
  const pos = car.body.translation();
  const yaw = car.vehicle.getYaw();
  const rightX = Math.cos(yaw);
  const rightZ = -Math.sin(yaw);
  let best = 0;
  let pan = 0;
  for (let i = 0; i < count; i++) {
    const r = rivals[i];
    if (!r || r.finished || r.eliminated) continue;
    const rp = r.position;
    const dx = rp.x - pos.x;
    const dz = rp.z - pos.z;
    const dist = Math.hypot(dx, dz);
    const level = clamp(1 - dist / 20, 0, 1);
    if (level > best) {
      best = level;
      pan = dist > 0.5 ? clamp((dx * rightX + dz * rightZ) / dist, -1, 1) : 0;
    }
  }
  const speedFactor = 0.55 + 0.45 * clamp(car.vehicle.planarSpeed / 40, 0, 1);
  return { rivalLevel: best * best * speedFactor, rivalPan: pan, slipLevel: slipstreamStrength };
}

/* --------------------------------------------------------------------------
   Frame update: camera, effects, HUD
   -------------------------------------------------------------------------- */

function frame(now) {
  requestAnimationFrame(frame);
  if (!renderer) return;
  let rawDt = (now - lastFrame) / 1000;
  lastFrame = now;
  if (!Number.isFinite(rawDt) || rawDt < 0) rawDt = 0;
  // Optional frame rate cap (60 or 30 fps): skip frames until enough time
  // has built up, then run one frame with the full elapsed delta.
  const cap = FPS_CAPS[settings.fpsCap] || 0;
  if (cap > 0) {
    frameCarry += rawDt;
    if (frameCarry < (1 / cap) * 0.82) return;
    rawDt = frameCarry;
    frameCarry = 0;
  } else {
    frameCarry = 0;
  }
  let dt = Math.min(rawDt, 0.05);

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
      const gp = ghostPoseAt(ghostData, raceTime - lapStartTime);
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

  if (racingLine) {
    const showLine = settings.racingLine && !!lapTracker && state !== 'menu' && state !== 'loading';
    racingLine.update(lapTracker ? lapTracker.meters : 0, showLine);
  }
  if (weather) weather.update(dt, time, camera);

  const gateMode = state === 'menu' ? 'free' : mode === 'cup' ? 'timeAttack' : mode;
  track.updateGates(dt, time, gateMode, nextGate);

  if (car) {
    const t = car.body.translation();
    env.update(dt, time, camera, { x: t.x, y: t.y, z: t.z });
  } else {
    env.update(dt, time, camera, { x: 0, y: 0, z: 0 });
  }

  if (audio) {
    audio.setRaceCues(raceAudioCues());
    audio.update(dt, car, state, settings);
  }
  if (music) {
    music.setPaused(state === 'paused' || state === 'loading');
    if (car) music.setIntensity(clamp(car.vehicle.planarSpeed / 60, 0, 1));
  }

  if (state === 'playing' && mode === 'free') updateFreeStep(dt);

  if (mode !== 'free' && (state === 'playing' || state === 'countdown')) {
    resumeSaveTimer += dt;
    if (resumeSaveTimer >= 1) {
      resumeSaveTimer = 0;
      saveRaceResume();
    }
  }

  // Auto quality: drop to low graphics once if the high preset runs too slowly.
  const racingNow = state === 'playing' && !document.hidden;
  if (perfMonitor && !autoPerfDone) {
    const verdict = perfMonitor.sample(dt, racingNow && settings.quality === 'high');
    if (verdict === 'downgrade') {
      autoPerfDone = true;
      setQuality('low');
      toast('AUTO GRAPHICS · LOW', '', 1.9);
    }
  }

  // Dynamic resolution: on phones and on LOW, step the render scale down when
  // the frame time stays too high, so the game keeps a playable frame rate.
  if (adaptive && (settings.quality === 'low' || isHandheld)) {
    const verdict = adaptive.sample(dt, racingNow);
    if (verdict === 'downscale') applyRenderScale(adaptive.scale);
  }

  if (state === 'countdown' || state === 'playing' || state === 'finished') {
    updateHUD(dt);
    // The minimap does not need 60 Hz: redraw it at ~24 Hz on handhelds.
    if (isHandheld) {
      minimapTimer -= dt;
      if (minimapTimer <= 0) {
        minimapTimer = 1 / 24;
        drawMinimap();
      }
    } else {
      drawMinimap();
    }
  }

  prepareShadows();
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
  const lookHeld = keys.has(settings.keys.lookBack) || !!touchInput.look;

  if (cfg.hood) {
    tmpV1.set(0, 0.54, 0.38);
    car.group.localToWorld(tmpV1);
    tmpV2.set(0, 0.48, lookHeld ? -14 : 14);
    car.group.localToWorld(tmpV2);
    camPos.copy(tmpV1);
    camLook.copy(tmpV2);
    camera.position.copy(tmpV1);
    camera.up.set(0, 1, 0).applyQuaternion(car.group.quaternion);
    camera.lookAt(tmpV2);
    camInit = true;
  } else {
    const yaw = v.getYaw();
    const dir = lookHeld ? -1 : 1;
    const fxDir = Math.sin(yaw) * dir;
    const fzDir = Math.cos(yaw) * dir;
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
      const kp = 1 - Math.exp(-(lookHeld ? 12 : cfg.lambda) * dt);
      const kl = 1 - Math.exp(-(lookHeld ? 12 : 9.5) * dt);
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
  let label = 'TIME ATTACK';
  if (free) label = 'FREE ROAM';
  else if (mode === 'duel') label = `DUEL · ${activeRivalCount() + 1}-CAR RACE`;
  else if (mode === 'cup' && cupSession) {
    const info = cupRoundOf(cupSession.cupId, cupSession.roundIndex);
    label = `CUP · R${info.roundIndex + 1}/${info.cup.rounds.length} · ${ROUND_TYPES[raceType] || 'RACE'}`;
  }
  if (!free && lapsTotal > 1) label += ` · LAP ${lapIndex + 1}/${lapsTotal}`;
  setText(ui.hudMode, label);
  setText(ui.hudCpLabel, free ? 'TIMER' : 'CHECKPOINT');
  setText(ui.hudCp, free ? 'OFF' : `${nextGate % GATE_COUNT || GATE_COUNT} / 10`);
  ui.racePanel.classList.toggle('is-free', free);
  ui.racePanel.classList.toggle('is-duel', mode === 'duel' || mode === 'cup');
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
    const lapProgress = atFinish ? 90 : (nextGate - 1) * 10;
    const overall = lapsTotal > 1 ? (lapIndex * 100 + lapProgress) / lapsTotal : lapProgress;
    const w = `${clamp(overall, 0, 100).toFixed(1)}%`;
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

  // Grid position chip (Duel and Cup)
  if (ui.duelChip) {
    if ((mode === 'duel' || mode === 'cup') && lapTracker && state !== 'finished' && activeRivalCount() > 0) {
      if (ui.duelChip.classList.contains('is-hidden')) show(ui.duelChip);
      const count = activeRivalCount();
      const active = rivals.slice(0, count);
      const pm = lapTracker.meters;
      let pos = 1;
      let aheadGap = Infinity;
      let behindGap = Infinity;
      for (const r of active) {
        if (r.eliminated) continue;
        if (r.finished) pos += 1;
        else if (r.s > pm) {
          pos += 1;
          aheadGap = Math.min(aheadGap, r.s - pm);
        } else {
          behindGap = Math.min(behindGap, pm - r.s);
        }
      }
      const liveCount = active.filter((r) => !r.eliminated).length;
      const field = liveCount + 1;
      setText(ui.duelPos, `P${pos}/${field}`);
      ui.duelPos.classList.toggle('is-lead', pos === 1);
      if (state === 'playing' && lastGridPos > 0 && pos !== lastGridPos) {
        const gained = pos < lastGridPos;
        toast(gained ? `POSITION GAINED · P${pos}/${field}` : `POSITION LOST · P${pos}/${field}`, gained ? 'green' : '', 1.2);
        haptic(gained ? 18 : 10);
        if (audio) audio.checkpoint(gained ? 0.45 : 0.25);
      }
      lastGridPos = pos;
      if (pos > 1) {
        duelGapMeters = Number.isFinite(aheadGap) ? aheadGap : 0;
        setText(ui.duelCopyLabel, 'GAP AHEAD');
        setText(ui.duelGap, Number.isFinite(aheadGap) ? `−${Math.max(0, Math.round(aheadGap))} m` : '—');
      } else {
        duelGapMeters = Number.isFinite(behindGap) ? -behindGap : 0;
        setText(ui.duelCopyLabel, 'LEAD');
        setText(ui.duelGap, `+${Number.isFinite(behindGap) ? Math.max(0, Math.round(behindGap)) : 0} m`);
      }
    } else if (!ui.duelChip.classList.contains('is-hidden')) {
      hide(ui.duelChip);
    }
  }

  // Rear proximity radar (compact mirror dots for rivals right behind).
  if (ui.rearRadar) {
    const showRadar = (mode === 'duel' || mode === 'cup') && !!lapTracker && state === 'playing' && activeRivalCount() > 0;
    if (showRadar) {
      const count = activeRivalCount();
      const pm = lapTracker.meters;
      const pp = car.body.translation();
      const nearP = track.nearest(pp.x, pp.z);
      const dots = [];
      for (let i = 0; i < count; i++) {
        const r = rivals[i];
        if (!r || r.eliminated || r.finished) continue;
        const gap = pm - r.s;
        if (gap > 0.4 && gap < 18) dots.push({ gap, lateral: r.lateral });
      }
      dots.sort((a, b) => a.gap - b.gap);
      const shown = dots.slice(0, 3);
      for (let i = 0; i < ui.rearDots.length; i++) {
        const dot = ui.rearDots[i];
        const d = shown[i];
        if (!d) {
          dot.classList.add('is-hidden');
          continue;
        }
        dot.classList.remove('is-hidden');
        const left = clamp(50 - (d.lateral - nearP.lateral) * 10, 8, 92);
        dot.style.left = `${left.toFixed(1)}%`;
        const op = clamp(1 - d.gap / 18, 0.25, 1);
        dot.style.opacity = op.toFixed(2);
        dot.classList.toggle('is-close', d.gap < 5);
        const scale = clamp(1 - d.gap / 24, 0.65, 1);
        dot.style.transform = `translate(-50%, -50%) scale(${scale.toFixed(2)})`;
      }
      ui.rearRadar.classList.remove('is-hidden');
    } else if (!ui.rearRadar.classList.contains('is-hidden')) {
      hide(ui.rearRadar);
    }
  }

  // Slipstream indicator (Duel and Cup)
  if (ui.slipChip) ui.slipChip.classList.toggle('is-hidden', !(slipstreamActive && state === 'playing'));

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
      const ts = tasks ? tasks.state : null;
      if (ui.fgDeliv) {
        setText(ui.fgDeliv, ts ? `${ts.deliveriesDone}/${ts.deliveryTotal}` : '0/3');
        setText(ui.fgPhotos, ts ? `${ts.photosDone}/${ts.photoTotal}` : '0/3');
      }
      const liveZone = gs.zones.find((z) => z.active);
      let liveText = '';
      if (liveZone) liveText = `${liveZone.name} · ${Math.floor(liveZone.score)} / ${liveZone.target}`;
      else if (ts && ts.carrying) liveText = `${ts.activeJob} · ${Math.ceil(ts.remaining)} S LEFT`;
      else if (ts && ts.photoName) liveText = `${ts.photoName} · HOLD STILL ${Math.round(ts.photoHold * 100)}%`;
      else if (ts && ts.activeJob) liveText = `${ts.activeJob} · PICK UP`;
      if (liveText) {
        setText(ui.fgLive, liveText);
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

  // Rival markers (Duel and Cup)
  if (mode === 'duel' || mode === 'cup') {
    const count = activeRivalCount();
    const colors = ['#67d8ff', '#ff8fb3', '#c7a2ff'];
    for (let i = 0; i < count; i++) {
      const r = rivals[i];
      if (!r || !r.group || !r.group.visible) continue;
      const rp = r.position;
      const rx0 = rp.x * s + ox;
      const ry0 = rp.z * s + oy;
      ctx.beginPath();
      ctx.arc(rx0, ry0, 6, 0, Math.PI * 2);
      ctx.fillStyle = colors[i % colors.length];
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#06131f';
      ctx.stroke();
    }
  }

  // Slow traffic dots (Free Roam)
  if (mode === 'free' && traffic && traffic.group && traffic.group.visible) {
    for (const c of traffic.cars) {
      ctx.beginPath();
      ctx.arc(c.x * s + ox, c.z * s + oy, 3.4, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(170,225,255,0.85)';
      ctx.fill();
    }
  }

  // Free Roam objectives (coins, drift zones, speed traps, jobs, photos)
  if (mode === 'free' && state !== 'finished') {
    const mapPoint = (x, z) => ({ x: x * s + ox, y: z * s + oy });
    if (goals && typeof goals.mapMarkers === 'function') {
      for (const m of goals.mapMarkers()) {
        const p = mapPoint(m.x, m.z);
        if (m.kind === 'coin') {
          ctx.beginPath();
          ctx.arc(p.x, p.y, 3, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(255, 201, 74, 0.95)';
          ctx.fill();
        } else if (m.kind === 'zone') {
          ctx.beginPath();
          ctx.arc(p.x, p.y, 5, 0, Math.PI * 2);
          ctx.lineWidth = 2;
          ctx.strokeStyle = 'rgba(87, 227, 210, 0.9)';
          ctx.stroke();
        } else if (m.kind === 'trap') {
          ctx.save();
          ctx.translate(p.x, p.y);
          ctx.rotate(Math.PI / 4);
          ctx.fillStyle = 'rgba(255, 179, 71, 0.95)';
          ctx.fillRect(-3.2, -3.2, 6.4, 6.4);
          ctx.restore();
        }
      }
    }
    if (tasks && typeof tasks.mapMarkers === 'function') {
      for (const m of tasks.mapMarkers()) {
        const p = mapPoint(m.x, m.z);
        ctx.beginPath();
        ctx.arc(p.x, p.y, 4.4, 0, Math.PI * 2);
        ctx.fillStyle = m.kind === 'pickup' ? '#ffd27a' : m.kind === 'drop' ? '#6dffb0' : '#7fd8ff';
        ctx.fill();
        ctx.lineWidth = 1.6;
        ctx.strokeStyle = '#06131f';
        ctx.stroke();
      }
    }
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
      `Race through all 10 gates on the ${pretty} and cross the finish gantry. Pick 1, 3 or 5 laps for Time Attack. Duel and Cup races start on a grid with up to three rivals. Free Roam has no timer: collect Sun Coins, clear drift zones, run deliveries, stop at photo spots and watch for slow traffic.`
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
   Cup select and championship
   -------------------------------------------------------------------------- */

function nextOpenCupIndex() {
  for (let i = 0; i < CUPS.length; i++) {
    if (!isCupUnlocked(cupSave, i)) return Math.max(0, i - 1);
    const entry = getCupEntry(cupSave, CUPS[i].id);
    if (!cupProgress(CUPS[i], entry).complete) return i;
  }
  return CUPS.length - 1;
}

function updateCupUI() {
  if (!ui.cupCurrentName) return;
  const idx = clamp(nextOpenCupIndex(), 0, CUPS.length - 1);
  const cup = CUPS[idx];
  const prog = cupProgress(cup, getCupEntry(cupSave, cup.id));
  let label = cup.name;
  if (cupResume && cupResume.cupId === cup.id && !prog.complete) label = `${cup.name} · RESUME R${cupResume.roundIndex + 1}`;
  else if (prog.complete) label = `${cup.name} · ${prog.champion ? 'CHAMPION' : 'DONE'}`;
  setText(ui.cupCurrentName, label);
}

function buildCupCards() {
  if (!ui.cupGrid) return;
  ui.cupGrid.innerHTML = '';
  for (const cup of CUPS) {
    const card = document.createElement('div');
    card.className = 'cup-card';
    card.dataset.cup = cup.id;
    card.style.setProperty('--accent', cup.accent || '#ffb347');
    ui.cupGrid.appendChild(card);
  }
  refreshCupCards();
}

function refreshCupCards() {
  if (!ui.cupGrid) return;
  let prevName = '';
  CUPS.forEach((cup, index) => {
    const card = ui.cupGrid.querySelector(`.cup-card[data-cup="${cup.id}"]`);
    if (!card) return;
    const unlocked = index === 0 || isCupUnlocked(cupSave, index);
    const entry = getCupEntry(cupSave, cup.id);
    const prog = cupProgress(cup, entry);
    const resumable = unlocked && cupResume && cupResume.cupId === cup.id ? cupResume.roundIndex : -1;
    card.classList.toggle('is-locked', !unlocked);
    card.classList.toggle('is-complete', prog.complete);
    card.classList.toggle('is-champion', prog.champion);
    const status = !unlocked ? 'LOCKED' : prog.champion ? 'CHAMPION' : prog.complete ? 'COMPLETE' : `${prog.done}/${prog.total} ROUNDS`;
    const standings = prog.standings
      .map((s) => `<span class="cup-standing${s.player ? ' is-you' : ''}"><b>${s.name}</b><i>${s.points}</i></span>`)
      .join('');
    const rounds = cup.rounds
      .map((round, ri) => {
        const c = getCircuit(round.circuit);
        const r = entry.rounds[ri];
        const rt = getCircuitRuntime(round.circuit);
        const isResume = ri === resumable;
        const result = r ? `P${r.pos} · +${r.points}` : isResume ? 'RESUME' : unlocked ? 'RACE' : '—';
        return (
          `<button type="button" class="cup-round${r ? ' is-done' : ''}${isResume ? ' is-resume' : ''}" data-round="${ri}"${unlocked ? '' : ' disabled'}>` +
          `<span class="cup-round-no">R${ri + 1}</span>` +
          `<span class="cup-round-name">${c.name}<small>${Math.round(rt.length)} M · ${round.laps} LAP${round.laps > 1 ? 'S' : ''}</small></span>` +
          `<span class="cup-round-result">${result}</span>` +
          `</button>`
        );
      })
      .join('');
    const lockNote = !unlocked ? `<p class="cup-lock">FINISH THE ${prevName} TO UNLOCK</p>` : '';
    const resumeNote = resumable >= 0
      ? `<button type="button" class="btn btn-ghost btn-sm cup-resume"><span class="btn-copy"><strong>RESUME R${resumable + 1} · ${getCircuit(cup.rounds[resumable].circuit).name}</strong></span></button>`
      : '';
    const nextIdx = nextRoundIndex(entry);
    const actionLabel = !unlocked ? 'LOCKED' : prog.complete ? 'REPLAY CUP' : prog.done > 0 ? 'CONTINUE CUP' : 'START CUP';
    const nextRound = !unlocked ? 0 : nextIdx >= 0 ? nextIdx : 0;
    card.innerHTML =
      `<div class="cup-head">` +
        `<div><span class="cup-tag">${cup.tag} · SKILL ${cupSkill(cup).toUpperCase()}</span><h3>${cup.name}</h3></div>` +
        `<span class="cup-status">${status}</span>` +
      `</div>` +
      `<p class="cup-blurb">${cup.blurb}</p>` +
      `<div class="cup-standings">${standings}</div>` +
      `<div class="cup-rounds">${rounds}</div>` +
      lockNote +
      resumeNote +
      `<div class="cup-foot">` +
        `<span class="cup-reward">WINNER +${cup.reward.champion} STYLE</span>` +
        `<button type="button" class="btn btn-ghost btn-sm cup-start"${unlocked ? '' : ' disabled'}><span class="btn-copy"><strong>${actionLabel}</strong></span></button>` +
      `</div>`;
    if (unlocked) {
      card.querySelectorAll('.cup-round').forEach((b) => {
        b.addEventListener('click', () => {
          unlockAudio();
          if (audio) audio.click();
          startCupRound(cup.id, Number(b.dataset.round));
        });
      });
      const startBtn = card.querySelector('.cup-start');
      if (startBtn) {
        startBtn.addEventListener('click', () => {
          unlockAudio();
          if (audio) audio.click();
          startCupRound(cup.id, nextRound);
        });
      }
      const resumeBtn = card.querySelector('.cup-resume');
      if (resumeBtn) {
        resumeBtn.addEventListener('click', () => {
          unlockAudio();
          if (audio) audio.click();
          startCupRound(cup.id, resumable);
        });
      }
    }
    prevName = cup.name;
  });
}

function openCupSelect() {
  if (!ui.cupSelect) return;
  refreshCupCards();
  show(ui.cupSelect);
}

function closeCupSelect() {
  if (ui.cupSelect) hide(ui.cupSelect);
}

function loadPendingWeekly() {
  try {
    const raw = localStorage.getItem(STORAGE_WEEKLY_PENDING);
    if (!raw) return null;
    const v = JSON.parse(raw);
    return v && typeof v === 'object' ? v : null;
  } catch (err) {
    return null;
  }
}

function savePendingWeekly(key) {
  try {
    localStorage.setItem(STORAGE_WEEKLY_PENDING, JSON.stringify({ key, savedAt: Date.now() }));
  } catch (err) {
    /* Storage is optional. */
  }
}

function clearPendingWeekly() {
  try {
    localStorage.removeItem(STORAGE_WEEKLY_PENDING);
  } catch (err) {
    /* Storage is optional. */
  }
}

function formatWeekStamp(at) {
  try {
    return new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }).toUpperCase();
  } catch (err) {
    return '';
  }
}

function updateWeeklyUI() {
  const c = getWeeklyChallenge(new Date());
  weeklyChallenge = c;
  if (ui.weeklyCurrentName && c) {
    setText(ui.weeklyCurrentName, `${c.circuitName} · ${c.carName} · ${c.conditionLabel}`);
  }
}

function renderWeeklyUI() {
  const c = getWeeklyChallenge(new Date());
  weeklyChallenge = c;
  if (ui.weeklyTitle) setText(ui.weeklyTitle, `WEEKLY CHALLENGE · ${c.weekLabel}`);
  if (!ui.weeklyBody) return;
  const rows = (weeklyStore.attempts || [])
    .slice()
    .sort((a, b) => a.time - b.time)
    .slice(0, 5);
  const board = rows.length
    ? rows
        .map((a, i) => `<span class="weekly-row${i === 0 ? ' is-best' : ''}"><em>#${i + 1}</em><b>${formatTime(a.time)}</b><i>${formatWeekStamp(a.when)}</i></span>`)
        .join('')
    : '<p class="weekly-empty">NO TIME YET · SET THE FIRST ONE</p>';
  ui.weeklyBody.innerHTML =
    `<p class="weekly-desc">${c.circuitName} · ${c.carName} · ${c.conditionLabel} · ${c.laps} LAP${c.laps > 1 ? 'S' : ''}</p>` +
    `<p class="weekly-target">GOLD TARGET <b>${formatTime(c.target)}</b></p>` +
    `<p class="weekly-days">${c.daysLeft} DAY${c.daysLeft > 1 ? 'S' : ''} LEFT THIS WEEK</p>` +
    `<div class="weekly-board">${board}</div>`;
}

function openWeekly() {
  releaseTouchInputs();
  renderWeeklyUI();
  show(ui.weekly);
}

function closeWeekly() {
  hide(ui.weekly);
}

function startWeeklyChallenge() {
  const c = getWeeklyChallenge(new Date());
  weeklyChallenge = c;
  if (!car) return;
  if (c.circuitId !== circuitId) {
    savePendingWeekly(c.key);
    settings.circuit = c.circuitId;
    saveSettings();
    closeWeekly();
    toast(`LOADING ${c.circuitName}`, 'gold', 1.6);
    window.location.reload();
    return;
  }
  if (ui.weekly) hide(ui.weekly);
  if (settings.car !== c.carIndex) {
    settings.car = c.carIndex;
    saveSettings();
    createSelectedCar();
    updateGarageUI();
  }
  startRace('timeAttack', { weekly: c, condition: c.condition, laps: c.laps || 1 });
}

function bindTouchDraggable(el, key) {
  if (!el) return;
  el.addEventListener('pointerdown', (e) => {
    if (!touchEdit) return;
    e.preventDefault();
    e.stopPropagation();
    const off = settings.touchOffsets[key] || [0, 0];
    touchDrag = { key, id: e.pointerId, startX: e.clientX, startY: e.clientY, ox: off[0], oy: off[1] };
    try {
      el.setPointerCapture(e.pointerId);
    } catch (err) {
      /* Capture is optional. */
    }
  });
  el.addEventListener('pointermove', (e) => {
    if (!touchDrag || touchDrag.key !== key || touchDrag.id !== e.pointerId) return;
    e.preventDefault();
    const dx = e.clientX - touchDrag.startX;
    const dy = e.clientY - touchDrag.startY;
    settings.touchOffsets[key] = [
      clamp(Math.round(touchDrag.ox + dx), -TOUCH_LAYOUT_LIMIT, TOUCH_LAYOUT_LIMIT),
      clamp(Math.round(touchDrag.oy + dy), -TOUCH_LAYOUT_LIMIT, TOUCH_LAYOUT_LIMIT),
    ];
    applyTouchLayout();
  });
  const end = (e) => {
    if (!touchDrag || touchDrag.key !== key || touchDrag.id !== e.pointerId) return;
    touchDrag = null;
    saveSettings();
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
}

function startCupRound(cupId, roundIndex) {
  if (!car) return;
  const info = cupRoundOf(cupId, roundIndex);
  const cupIndex = getCupIndex(info.cup.id);
  if (!isCupUnlocked(cupSave, cupIndex)) {
    toast(`FINISH THE ${CUPS[Math.max(0, cupIndex - 1)].name} FIRST`, '', 1.6);
    return;
  }
  const roundCircuit = getCircuit(info.round.circuit);
  if (roundCircuit.id !== circuitId) {
    // Each round runs on its own circuit. Save the round, load its circuit,
    // then boot resumes the round on the new circuit.
    clearRaceResume();
    savePendingCupRound({ cupId: info.cup.id, roundIndex: info.roundIndex });
    settings.circuit = roundCircuit.id;
    saveSettings();
    closeCupSelect();
    toast(`LOADING ${roundCircuit.name}`, 'gold', 1.6);
    window.location.reload();
    return;
  }
  cupSession = { cupId: info.cup.id, roundIndex: info.roundIndex };
  closeCupSelect();
  startRace('cup');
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
  bindClick(ui.btnCup, openCupSelect);
  bindClick(ui.btnCupClose, closeCupSelect);
  bindClick(ui.btnWeekly, openWeekly);
  bindClick(ui.btnWeeklyClose, closeWeekly);
  bindClick(ui.btnWeeklyStart, startWeeklyChallenge);
  if (ui.weekly) {
    ui.weekly.addEventListener('click', (e) => {
      if (e.target === ui.weekly) closeWeekly();
    });
  }
  if (ui.cupSelect) {
    ui.cupSelect.addEventListener('click', (e) => {
      if (e.target === ui.cupSelect) closeCupSelect();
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
  bindClick(ui.btnRestart, () => {
    if (weeklyActive) startWeeklyChallenge();
    else startRace(mode);
  });
  bindClick(ui.btnQuit, enterMenu);
  bindClick(ui.btnFullscreen, toggleFullscreen);
  bindClick(ui.btnFullscreenMenu, toggleFullscreen);
  bindClick(ui.btnFullscreenHud, toggleFullscreen);
  document.addEventListener('fullscreenchange', syncFullscreenUI);
  document.addEventListener('webkitfullscreenchange', syncFullscreenUI);
  syncFullscreenUI();

  bindClick(ui.btnAgain, () => {
    if (weeklyActive) {
      startWeeklyChallenge();
    } else if (resultsPrimary === 'nextRound' && cupSession) {
      const info = cupRoundOf(cupSession.cupId, cupSession.roundIndex);
      const next = nextRoundIndex(getCupEntry(cupSave, info.cup.id));
      startCupRound(info.cup.id, next >= 0 ? next : info.roundIndex);
    } else if (resultsPrimary === 'cupStandings' && cupSession) {
      enterMenu();
      openCupSelect();
    } else if (mode === 'duel') {
      startRace('duel');
    } else if (mode === 'cup') {
      startRace(cupSession ? 'cup' : 'timeAttack');
    } else {
      startRace('timeAttack');
    }
  });
  bindClick(ui.btnResultsRetry, () => {
    if (mode === 'cup' && cupSession) startRace('cup');
  });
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
  bindClick(ui.setAmbient, toggleAmbient);
  bindClick(ui.setRadioNext, cycleRadio);
  bindClick(ui.setAutoGas, toggleAutoGas);
  bindClick(ui.setTouchLeft, () => {
    settings.touchLeft = !settings.touchLeft;
    saveSettings();
    syncSettingsUI();
    applyTouchMode();
    toast(settings.touchLeft ? 'LEFT-HANDED CONTROLS' : 'RIGHT-HANDED CONTROLS', '', 1.1);
  });
  bindClick(ui.setVibrate, () => {
    settings.vibrate = !settings.vibrate;
    saveSettings();
    syncSettingsUI();
    toast(settings.vibrate ? 'VIBRATIONS ON' : 'VIBRATIONS OFF', '', 1.0);
  });
  for (const [el, level] of [[ui.setSteerLow, 'low'], [ui.setSteerNormal, 'normal'], [ui.setSteerHigh, 'high']]) {
    bindClick(el, () => {
      settings.steerSensitivity = level;
      saveSettings();
      syncSettingsUI();
      toast(`STEERING · ${level.toUpperCase()}`, '', 1.0);
    });
  }
  bindClick(ui.setRacingLine, () => {
    settings.racingLine = !settings.racingLine;
    saveSettings();
    syncSettingsUI();
    toast(settings.racingLine ? 'RACING LINE ON' : 'RACING LINE OFF', '', 1.0);
  });
  bindClick(ui.setBrakeAssist, () => {
    settings.brakeAssist = !settings.brakeAssist;
    saveSettings();
    syncSettingsUI();
    toast(settings.brakeAssist ? 'BRAKE ASSIST ON' : 'BRAKE ASSIST OFF', '', 1.0);
  });
  bindClick(ui.setGripHaptics, () => {
    settings.gripHaptics = !settings.gripHaptics;
    saveSettings();
    syncSettingsUI();
    toast(settings.gripHaptics ? 'GRIP VIBRATIONS ON' : 'GRIP VIBRATIONS OFF', '', 1.0);
  });
  for (const [el, level] of [[ui.setVibLow, 'low'], [ui.setVibNormal, 'normal'], [ui.setVibHigh, 'high']]) {
    bindClick(el, () => {
      settings.hapticStrength = level;
      saveSettings();
      syncSettingsUI();
      toast(`VIBRATION · ${level.toUpperCase()}`, '', 1.0);
    });
  }
  for (const [el, cap] of [[ui.setFpsAuto, 'auto'], [ui.setFps60, '60'], [ui.setFps30, '30']]) {
    bindClick(el, () => {
      settings.fpsCap = cap;
      saveSettings();
      syncSettingsUI();
      frameCarry = 0;
      toast(cap === 'auto' ? 'FRAME RATE · AUTO' : `FRAME RATE · ${cap} FPS`, '', 1.0);
    });
  }
  bindClick(ui.setEco, () => {
    settings.eco = !settings.eco;
    saveSettings();
    syncSettingsUI();
    onResize();
    toast(settings.eco ? 'ECO MODE ON' : 'ECO MODE OFF', '', 1.0);
  });
  if (ui.setConditions) {
    ui.setConditions.querySelectorAll('button').forEach((b) =>
      bindClick(b, () => {
        const v = b.dataset.cond;
        settings.conditions = ['auto', 'sunset', 'night', 'rain'].includes(v) ? v : 'auto';
        saveSettings();
        syncMenuSetupUI();
        if (state === 'menu') applyCondition(settings.conditions !== 'auto' ? settings.conditions : 'sunset');
        const label = settings.conditions === 'auto' ? 'AUTO' : CONDITION_LABELS[settings.conditions] || settings.conditions.toUpperCase();
        toast(`CONDITIONS · ${label}`, '', 1.1);
      })
    );
  }
  bindClick(ui.btnTouchLayout, openTouchLayout);
  bindClick(ui.btnTouchLayoutDone, closeTouchLayout);
  bindClick(ui.btnTouchLayoutReset, () => {
    settings.touchScale = 1;
    settings.touchOffsets = { pedals: [0, 0], steer: [0, 0], reset: [0, 0] };
    saveSettings();
    updateTouchSizeButtons();
    applyTouchLayout();
  });
  for (const b of ui.touchSizeButtons || []) {
    bindClick(b, () => {
      const preset = TOUCH_SCALE_PRESETS[b.dataset.touchSize];
      if (preset === undefined) return;
      settings.touchScale = preset;
      saveSettings();
      updateTouchSizeButtons();
      applyTouchLayout();
    });
  }
  bindClick(ui.setHudSmall, () => setHudSize('small'));
  bindClick(ui.setHudNormal, () => setHudSize('normal'));
  bindClick(ui.setHudLarge, () => setHudSize('large'));
  bindClick(ui.btnControls, openControls);
  bindClick(ui.btnControlsClose, closeControls);
  bindClick(ui.btnControlsDone, closeControls);
  bindClick(ui.btnKeysReset, resetKeys);
  bindClick(ui.btnResetProgress, clickResetProgress);

  // Volume sliders (live preview while dragging).
  if (ui.setSfxVol) {
    ui.setSfxVol.addEventListener('input', () => setSfxVolume(Number(ui.setSfxVol.value) / 100));
    ui.setSfxVol.addEventListener('change', () => {
      unlockAudio();
      if (audio) audio.click();
    });
  }
  if (ui.setMusicVol) {
    ui.setMusicVol.addEventListener('input', () => setMusicVolume(Number(ui.setMusicVol.value) / 100));
  }

  // Menu quick setup: Time Attack laps, Duel rivals and rival skill.
  if (ui.setLaps) {
    ui.setLaps.querySelectorAll('button').forEach((b) =>
      bindClick(b, () => {
        const v = Number(b.dataset.laps);
        settings.laps = [1, 3, 5].includes(v) ? v : 1;
        saveSettings();
        syncMenuSetupUI();
        toast(`TIME ATTACK · ${settings.laps} LAP${settings.laps > 1 ? 'S' : ''}`, '', 1.1);
      })
    );
  }
  if (ui.setRivals) {
    ui.setRivals.querySelectorAll('button').forEach((b) =>
      bindClick(b, () => {
        const v = Number(b.dataset.rivals);
        settings.rivals = [1, 2, 3].includes(v) ? v : 2;
        saveSettings();
        syncMenuSetupUI();
        toast(`DUEL · ${settings.rivals} RIVAL${settings.rivals > 1 ? 'S' : ''}`, '', 1.1);
      })
    );
  }
  if (ui.setSkill) {
    ui.setSkill.querySelectorAll('button').forEach((b) =>
      bindClick(b, () => {
        const v = b.dataset.skill;
        settings.rivalDifficulty = ['easy', 'normal', 'hard'].includes(v) ? v : 'normal';
        saveSettings();
        syncMenuSetupUI();
        toast(`RIVAL SKILL · ${settings.rivalDifficulty.toUpperCase()}`, '', 1.1);
      })
    );
  }

  // Overlay backdrop clicks (clicking outside the modal closes it).
  ui.help.addEventListener('click', (e) => {
    if (e.target === ui.help) hide(ui.help);
  });
  if (ui.controls) {
    ui.controls.addEventListener('click', (e) => {
      if (e.target === ui.controls) closeControls();
    });
  }

  // Touch driving buttons
  bindHoldButton(ui.touchLeft, 'left');
  bindHoldButton(ui.touchRight, 'right');
  bindHoldButton(ui.touchGas, 'gas');
  bindHoldButton(ui.touchBrake, 'brake');
  bindHoldButton(ui.touchHandbrake, 'handbrake');
  bindHoldButton(ui.btnLook, 'look', false);
  bindClick(ui.touchReset, resetCarToTrack);
  bindSteerStrip();
  bindTouchDraggable(ui.touchSteerArea, 'steer');
  bindTouchDraggable(ui.touchPedals, 'pedals');
  bindTouchDraggable(ui.touchReset, 'reset');

  // First interaction anywhere wakes the audio context.
  window.addEventListener('pointerdown', unlockAudio, { capture: true, passive: true });
  window.addEventListener('keydown', unlockAudio, { capture: true });

  // Keyboard. Driving keys come from settings.keys, so the controls overlay
  // can remap them. The arrow keys always drive and Esc always pauses.
  const isDriveKey = (code) => code.startsWith('Arrow') || Object.values(settings.keys).includes(code);
  window.addEventListener('keydown', (e) => {
    if (remapAction) {
      if (MODIFIER_CODES.has(e.code)) return;
      e.preventDefault();
      if (e.code === 'Escape') {
        remapAction = null;
        renderKeyList();
        return;
      }
      assignKey(remapAction, e.code);
      return;
    }
    const racing = state === 'playing' || state === 'countdown';
    const driveKey = isDriveKey(e.code);
    if (e.repeat) {
      if (racing && driveKey) e.preventDefault();
      return;
    }
    if (racing && driveKey) e.preventDefault();

    if (e.code === 'KeyF') {
      toggleFullscreen();
      return;
    }
    if (e.code === 'KeyM') {
      toggleMute();
      return;
    }
    if (e.code === 'Escape') {
      if (touchEdit) {
        closeTouchLayout();
      } else if (ui.weekly && !ui.weekly.classList.contains('is-hidden')) {
        closeWeekly();
      } else if (ui.controls && !ui.controls.classList.contains('is-hidden')) {
        closeControls();
      } else if (ui.cupSelect && !ui.cupSelect.classList.contains('is-hidden')) {
        closeCupSelect();
      } else if (ui.circuitSelect && !ui.circuitSelect.classList.contains('is-hidden')) {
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
    if (e.code === settings.keys.pause) {
      if (racing) pauseGame();
      else if (state === 'paused') resumeGame();
      return;
    }
    if (e.code === settings.keys.camera) {
      if (racing || state === 'finished') cycleCamera();
      return;
    }
    if (e.code === settings.keys.reset) {
      if (state === 'playing') resetCarToTrack();
      return;
    }
    if (e.code === 'Enter') {
      const overlaysOpen =
        !ui.help.classList.contains('is-hidden') ||
        (ui.circuitSelect && !ui.circuitSelect.classList.contains('is-hidden')) ||
        (ui.cupSelect && !ui.cupSelect.classList.contains('is-hidden')) ||
        (ui.weekly && !ui.weekly.classList.contains('is-hidden')) ||
        (ui.controls && !ui.controls.classList.contains('is-hidden'));
      if (state === 'menu' && !overlaysOpen) {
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
  get tasks() { return tasks; },
  get traffic() { return traffic; },
  get rival() { return rival; },
  get rivals() { return rivals; },
  get lapTracker() { return lapTracker; },
  get ghostData() { return ghostData; },
  get ghostView() { return ghostView; },
  get padFrame() { return padFrame; },
  get perfMonitor() { return perfMonitor; },
  get adaptive() { return adaptive; },
  get renderScale() { return renderScale; },
  get isHandheld() { return isHandheld; },
  get audio() { return audio; },
  get weather() { return weather; },
  get racingLine() { return racingLine; },
  get raceType() { return raceType; },
  get raceCondition() { return raceCondition; },
  get weeklyActive() { return weeklyActive; },
  get weeklyStore() { return weeklyStore; },
  get weeklyChallenge() { return weeklyChallenge; },
  get touchEdit() { return touchEdit; },
  get assistBrakeDemand() { return assistBrakeDemand; },
  get surfaceGrip() { return surfaceGrip(); },
  get raceResume() { return loadRaceResume(); },
  get cupSave() { return cupSave; },
  get cupSession() { return cupSession; },
  get cupResume() { return cupResume; },
  get slipstreamStrength() { return slipstreamStrength; },
  get cups() { return CUPS; },
  get lapsTotal() { return lapsTotal; },
  get lapIndex() { return lapIndex; },
  get lapTimes() { return lapTimes; },
  get bestLapRun() { return bestLapRun; },
  get resultsPrimary() { return resultsPrimary; },
  get touchInput() { return { ...touchInput }; },
  get remapAction() { return remapAction; },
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
  startCupRound,
  openCupSelect,
  closeCupSelect,
  refreshCupCards,
  openControls,
  closeControls,
  assignKey,
  resetKeys,
  clickUpgrade,
  setHudSize,
  applyAudioSettings,
  equip: createSelectedCar,
  setQuality,
  applyRenderScale,
  saveRaceResume,
  applyRaceResume(snap) { return resumeRaceFromSnapshot(snap); },
  clearRaceResume,
  maybeAutoResumeRace,
  openWeekly,
  closeWeekly,
  startWeeklyChallenge,
  renderWeeklyUI,
  updateWeeklyUI,
  openTouchLayout,
  closeTouchLayout,
  applyTouchLayout,
  applyCondition,
  setCondition(name) { applyCondition(name); },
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
      if (state === 'playing' && mode === 'free') updateFreeStep(FIXED_STEP);
    }
    if (car) {
      car.syncVisuals(0);
      car.group.updateMatrixWorld(true);
    }
  },
};

boot();
