// Gamepad input helper for APEX DRIVE.
//
// Maps a standard-mapping gamepad to the same control shape as the keyboard
// and touch paths. The mapping logic lives in the pure readPad() function so
// it can be tested without a browser. GamepadInput.poll() reads the browser's
// navigator.getGamepads() list and keeps the previous frame for edge presses.
//
// Steering sign follows readControls() in main.js: positive steer = LEFT.

import { clamp } from './utils.js';

export const GAMEPAD_DEADZONE = 0.14;
// Mild response curve: more precision near the centre of the stick.
export const GAMEPAD_STEER_EXPO = 1.35;

const MAX_NAME_LENGTH = 48;

function rawButton(pad, index) {
  if (!pad || !pad.buttons || index < 0 || index >= pad.buttons.length) return null;
  const b = pad.buttons[index];
  if (!b) return null;
  if (typeof b === 'number') return { pressed: b > 0.5, value: clamp(b, 0, 1) };
  const value = Number.isFinite(b.value) ? clamp(b.value, 0, 1) : b.pressed ? 1 : 0;
  return { pressed: !!b.pressed || value > 0.5, value };
}

function pressed(pad, index) {
  const b = rawButton(pad, index);
  return !!(b && b.pressed);
}

function analog(pad, index) {
  const b = rawButton(pad, index);
  return b ? b.value : 0;
}

function rawAxis(pad, index) {
  if (!pad || !pad.axes || index < 0 || index >= pad.axes.length) return 0;
  const v = Number(pad.axes[index]);
  return Number.isFinite(v) ? clamp(v, -1, 1) : 0;
}

// Rescale [-1, 1] after a deadzone and apply a gentle curve.
function shapeStick(value, deadzone, expo) {
  const a = Math.abs(value);
  if (a <= deadzone) return 0;
  const n = clamp((a - deadzone) / (1 - deadzone), 0, 1);
  return Math.sign(value) * Math.pow(n, expo);
}

function shortName(id) {
  if (typeof id !== 'string' || !id) return '';
  // "Xbox Wireless Controller (STANDARD GAMEPAD Vendor: 045e Product: 0b13)"
  const cut = id.split('(')[0].trim() || id.trim();
  return cut.length > MAX_NAME_LENGTH ? `${cut.slice(0, MAX_NAME_LENGTH - 1)}…` : cut;
}

function prevButtons(prev) {
  if (!prev) return null;
  if (Array.isArray(prev)) return prev;
  if (Array.isArray(prev.buttons)) return prev.buttons;
  return null;
}

function wasPressed(prevArr, index) {
  return !!(prevArr && prevArr[index]);
}

/** Frame returned when no gamepad is connected. */
export function disconnectedFrame(prev = null) {
  const wasConnected = !!(prev && prev.connected);
  return {
    connected: false,
    id: '',
    name: '',
    steer: 0,
    throttle: 0,
    brake: 0,
    handbrake: false,
    cameraPressed: false,
    pausePressed: false,
    resetPressed: false,
    confirmPressed: false,
    connectedChanged: wasConnected,
    justConnected: false,
    justDisconnected: wasConnected,
    buttons: [],
  };
}

/**
 * Read one gamepad snapshot into an input frame.
 *
 * @param {object|null} pad  Web Gamepad-like object (axes, buttons, id…).
 * @param {object|boolean[]|null} prev  Previous frame from readPad() or the raw
 *   pressed-buttons array. Used to detect button edges and connections.
 * @param {{ deadzone?: number, expo?: number }} [options]
 */
export function readPad(pad, prev = null, options = {}) {
  const deadzone = Number.isFinite(options.deadzone) ? clamp(options.deadzone, 0, 0.9) : GAMEPAD_DEADZONE;
  const expo = Number.isFinite(options.expo) ? clamp(options.expo, 0.5, 3) : GAMEPAD_STEER_EXPO;

  if (!pad || !pad.connected) return disconnectedFrame(prev);

  const prevArr = prevButtons(prev);
  const wasConnected = !!(prev && !Array.isArray(prev) && prev.connected);

  // Collect raw pressed booleans for the buttons that matter for edges.
  const btnCount = pad.buttons && pad.buttons.length ? Math.min(pad.buttons.length, 32) : 0;
  const buttons = new Array(btnCount);
  for (let i = 0; i < btnCount; i++) buttons[i] = pressed(pad, i);

  // --- Steering -----------------------------------------------------------
  // Stick left (axis 0 negative) must give a positive steer (left).
  const stick = shapeStick(rawAxis(pad, 0), deadzone, expo);
  let steer = -stick;
  // D-pad left / right work as digital steering helpers.
  if (buttons[14]) steer += 1;
  if (buttons[15]) steer -= 1;
  steer = clamp(steer, -1, 1);
  if (steer === 0) steer = 0; // normalise -0 to 0

  // --- Pedals -------------------------------------------------------------
  // Standard mapping: RT = button 7, LT = button 6 (analog values 0..1).
  // Some pads expose digital shoulder buttons only; pressed gives value 1.
  let throttle = analog(pad, 7);
  let brake = analog(pad, 6);
  throttle = clamp(throttle, 0, 1);
  brake = clamp(brake, 0, 1);

  // --- Handbrake / confirm ------------------------------------------------
  // A/Cross (0) and B/Circle (1) both work as handbrake. A/Cross also acts as
  // the menu / dialog confirm button.
  const handbrake = !!(buttons[0] || buttons[1]);
  const confirmPressed = !!buttons[0] && !wasPressed(prevArr, 0);

  // --- Edge actions -------------------------------------------------------
  const cameraPressed = !!buttons[3] && !wasPressed(prevArr, 3); // Y / Triangle
  const pausePressed = !!buttons[9] && !wasPressed(prevArr, 9); // Start / Menu
  const resetPressed = !!buttons[2] && !wasPressed(prevArr, 2); // X / Square

  const id = typeof pad.id === 'string' ? pad.id : '';
  return {
    connected: true,
    id,
    name: shortName(id),
    steer,
    throttle,
    brake,
    handbrake,
    cameraPressed,
    pausePressed,
    resetPressed,
    confirmPressed,
    connectedChanged: !wasConnected,
    justConnected: !wasConnected,
    justDisconnected: false,
    buttons,
  };
}

/**
 * Polling wrapper around navigator.getGamepads().
 * Safe to call in Node or browsers without the Gamepad API: it just reports
 * a disconnected frame.
 */
export class GamepadInput {
  constructor(options = {}) {
    this.deadzone = Number.isFinite(options.deadzone) ? options.deadzone : GAMEPAD_DEADZONE;
    this.expo = Number.isFinite(options.expo) ? options.expo : GAMEPAD_STEER_EXPO;
    this.enabled = true;
    this._prev = null;
    this._pad = null;
    this._frame = disconnectedFrame(null);
    this._lastRumble = -Infinity;
  }

  poll() {
    if (!this.enabled) {
      const frame = disconnectedFrame(this._prev);
      this._prev = frame;
      this._pad = null;
      this._frame = frame;
      return frame;
    }
    let pad = null;
    try {
      const pads = typeof navigator !== 'undefined' && navigator.getGamepads ? navigator.getGamepads() : null;
      if (pads) {
        for (let i = 0; i < pads.length; i++) {
          const p = pads[i];
          if (p && p.connected) {
            pad = p;
            break;
          }
        }
      }
    } catch (err) {
      pad = null;
    }
    const frame = readPad(pad, this._prev, { deadzone: this.deadzone, expo: this.expo });
    this._prev = frame;
    this._pad = pad;
    this._frame = frame;
    return frame;
  }

  get connected() {
    return !!this._frame.connected;
  }

  get name() {
    return this._frame.name || '';
  }

  get frame() {
    return this._frame;
  }

  /** Rumble the connected pad. Silently does nothing when unsupported. */
  rumble(strength = 0.5, durationMs = 120) {
    if (!this.enabled || !this._pad) return false;
    const actuator = this._pad.vibrationActuator;
    if (!actuator || typeof actuator.playEffect !== 'function') return false;
    const now = typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
    if (now - this._lastRumble < 45) return false; // avoid spamming effects
    this._lastRumble = now;
    const s = clamp(Number.isFinite(strength) ? strength : 0.5, 0, 1);
    const duration = clamp(Number.isFinite(durationMs) ? durationMs : 120, 20, 600);
    try {
      const result = actuator.playEffect('dual-rumble', {
        startDelay: 0,
        duration,
        weakMagnitude: s * 0.8,
        strongMagnitude: s,
      });
      if (result && typeof result.catch === 'function') result.catch(() => {});
      return true;
    } catch (err) {
      return false;
    }
  }

  setEnabled(on) {
    this.enabled = !!on;
  }

  dispose() {
    this.enabled = false;
    this._pad = null;
    this._prev = null;
    this._frame = disconnectedFrame(null);
  }
}
