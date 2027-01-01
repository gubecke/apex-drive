import { clamp, damp, smoothstep } from './utils.js';

// Per-car engine characters. Each profile shapes the same three oscillators
// and noise layer (waves, harmonic ratios, detune, gain mix, filter and
// exhaust noise) so every car in the garage and every rival has its own voice.
const ENGINE_TONES = {
  // FALCON GT: smooth flat-six tourer, balanced mix with a soft top end.
  falcon: {
    fireMult: 3,
    waves: ['sawtooth', 'square', 'sawtooth'],
    ratios: [1, 0.5, 2.005],
    detune: [0, 0, 7],
    sawGain: [0.42, 0.2],
    subGain: [0.25, -0.08],
    highGain: [0.075, 0.15],
    noise: [0.045, 0.08, 0.04],
    noiseFreq: [95, 1.9],
    cutoff: [270, 1450, 1650, 280, 0],
    q: 1.05,
  },
  // VORTEX RX: rally turbo four, buzzy and bright with strong intake noise.
  vortex: {
    fireMult: 2,
    waves: ['sawtooth', 'triangle', 'square'],
    ratios: [1, 0.5, 2.5],
    detune: [0, 4, -5],
    sawGain: [0.34, 0.16],
    subGain: [0.3, -0.06],
    highGain: [0.11, 0.17],
    noise: [0.065, 0.11, 0.055],
    noiseFreq: [120, 2.4],
    cutoff: [330, 1550, 1500, 340, 140],
    q: 1.35,
  },
  // BANDIT V8: heavy burble, dark filter, loud low exhaust rasp.
  bandit: {
    fireMult: 4,
    waves: ['sawtooth', 'square', 'sawtooth'],
    ratios: [1, 0.5, 2.005],
    detune: [0, 0, 5],
    sawGain: [0.4, 0.18],
    subGain: [0.42, -0.12],
    highGain: [0.035, 0.07],
    noise: [0.075, 0.09, 0.035],
    noiseFreq: [70, 1.45],
    cutoff: [215, 1080, 1180, 220, -60],
    q: 1.5,
  },
  // VIPERA SV: V10 wail, high harmonics forward with a little sub.
  vipera: {
    fireMult: 5,
    waves: ['sawtooth', 'square', 'sawtooth'],
    ratios: [1, 0.5, 2.005],
    detune: [0, 0, 9],
    sawGain: [0.46, 0.2],
    subGain: [0.2, -0.06],
    highGain: [0.14, 0.24],
    noise: [0.03, 0.06, 0.03],
    noiseFreq: [105, 2.1],
    cutoff: [360, 1850, 2000, 360, 420],
    q: 1.25,
  },
  // CALLA 500: classic twin, light rasp and a round, quiet top end.
  calla: {
    fireMult: 2,
    waves: ['sawtooth', 'square', 'triangle'],
    ratios: [1, 0.5, 2.0],
    detune: [0, 0, 11],
    sawGain: [0.38, 0.16],
    subGain: [0.26, -0.05],
    highGain: [0.06, 0.09],
    noise: [0.062, 0.095, 0.05],
    noiseFreq: [85, 1.65],
    cutoff: [240, 1180, 1260, 250, -20],
    q: 1.15,
  },
};
const DEFAULT_TONE = ENGINE_TONES.falcon;

function toneForSpec(spec) {
  if (!spec) return DEFAULT_TONE;
  return ENGINE_TONES[spec.id] || ENGINE_TONES[spec.kind] || DEFAULT_TONE;
}

// Echo room shapes: delay time, feedback, cutoff and wet trim per place.
const ECHO_SHAPES = {
  coast: { delay: 0.085, feedback: 0.16, cutoff: 1450, wet: 0.85 },
  open: { delay: 0.09, feedback: 0.16, cutoff: 1400, wet: 0.8 },
  town: { delay: 0.125, feedback: 0.32, cutoff: 1750, wet: 1.0 },
  harbor: { delay: 0.19, feedback: 0.34, cutoff: 1300, wet: 1.0 },
  tunnel: { delay: 0.16, feedback: 0.42, cutoff: 1900, wet: 1.15 },
};

/**
 * Fully synthesised car audio. No audio files: a handful of oscillators and
 * filtered noise channels cover engine, tyres, wind, off-road rumble and
 * UI / race chimes.
 */
export class RaceAudio {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.muted = false;
    this.volume = 1; // effects + engine + ambience master volume (0..1)
    this.started = false;
    this.engineNodes = null;
    this.tireNodes = null;
    this.windNodes = null;
    this.rivalNodes = null;
    this.slipNodes = null;
    this._cues = null;
    this.rumbleNodes = null;
    this.rumbleNoise = null;
    this.rumbleGain = null;
    this.echoNodes = null;
    this._environment = { echo: 0, kind: 'coast' };
    this._toneId = null;
    // Ambient coast soundscape (sea, wind, gulls)
    this.ambientNodes = null;
    this.ambientVolume = 1;
    this.ambientEnabled = true;
    this._ambientDuck = 1;
    this._nextGull = 0;
    this._gullCooldownUntil = 0;
    this.state = { smoothedGear: 1, tireLevel: 0 };
    this._lastGear = 1;
    this._gears = 1;
    this._lastThrottle = 0;
    this._popCooldown = 0;
  }

  get supported() {
    return typeof window !== 'undefined' && !!(window.AudioContext || window.webkitAudioContext);
  }

  async init() {
    if (this.ctx || !this.supported) return;
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      const ctx = new Ctx({ latencyHint: 'interactive' });
      this.ctx = ctx;

      const compressor = ctx.createDynamicsCompressor();
      compressor.threshold.value = -16;
      compressor.knee.value = 20;
      compressor.ratio.value = 5;
      compressor.attack.value = 0.004;
      compressor.release.value = 0.18;
      compressor.connect(ctx.destination);

      this.master = ctx.createGain();
      this.master.gain.value = this.muted ? 0 : 0.8 * clamp(this.volume, 0, 1);
      this.master.connect(compressor);

      // Shared noise buffer (2 seconds of white noise).
      const len = ctx.sampleRate * 2;
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
      this.noiseBuffer = buf;

      this._buildEngine();
      this._buildTires();
      this._buildWind();
      this._buildRival();
      this._buildSlipstream();
      this._buildRumble();
      this._buildEcho();
      this._buildAmbience();
      this.started = true;
    } catch (err) {
      console.warn('Audio unavailable:', err);
      this.ctx = null;
    }
  }

  async resume() {
    if (!this.ctx) await this.init();
    if (this.ctx && this.ctx.state === 'suspended') {
      try {
        await this.ctx.resume();
      } catch (err) {
        // Requires a user gesture; next click will retry.
      }
    }
  }

  _masterTarget() {
    if (this.muted) return 0;
    return 0.8 * clamp(Number(this.volume), 0, 1);
  }

  _applyMasterGain(smooth = 0.04) {
    if (!this.master || !this.ctx) return;
    const t = this.ctx.currentTime;
    this.master.gain.cancelScheduledValues(t);
    this.master.gain.setTargetAtTime(this._masterTarget(), t, smooth);
  }

  setMuted(muted) {
    this.muted = !!muted;
    this._applyMasterGain(0.04);
  }

  /** Master volume for the engine, tyres and effects (0..1). Music has its own volume. */
  setVolume(v) {
    const n = Number(v);
    this.volume = Number.isFinite(n) ? clamp(n, 0, 1) : 1;
    this._applyMasterGain(0.04);
  }

  /** Ambient coast soundscape volume (0..1). Wave, wind and gull layers. */
  setAmbientVolume(v) {
    const n = Number(v);
    this.ambientVolume = Number.isFinite(n) ? clamp(n, 0, 1) : 1;
    this._applyAmbientGain(0.15);
  }

  _applyAmbientGain(smooth = 0.2) {
    if (!this.ctx || !this.ambientNodes) return;
    const base = this.ambientEnabled ? clamp(Number(this.ambientVolume), 0, 1) * 0.9 : 0;
    const target = base * clamp(this._ambientDuck, 0, 1);
    const now = this.ctx.currentTime;
    const g = this.ambientNodes.out.gain;
    g.cancelScheduledValues(now);
    g.setTargetAtTime(target, now, Math.max(0.02, smooth));
  }

  /*
   * Ambient coast soundscape: slow sea swell (filtered noise with an LFO on
   * gain and cutoff), a soft foam hiss, gusty wind and sparse distant gulls.
   * It has its own bus under the master gain so it plays in every game state
   * and ducks while paused.
   */
  _buildAmbience() {
    const ctx = this.ctx;
    const out = ctx.createGain();
    out.gain.value = 0;
    out.connect(this.master);

    const mkNoise = (loopOffset) => {
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      src.loop = true;
      src.start(0, loopOffset);
      return src;
    };

    // Sea swell: lowpassed noise whose level and cutoff breathe slowly.
    const seaSrc = mkNoise(0);
    const seaLp = ctx.createBiquadFilter();
    seaLp.type = 'lowpass';
    seaLp.frequency.value = 470;
    seaLp.Q.value = 0.35;
    const seaGain = ctx.createGain();
    seaGain.gain.value = 0.06;
    seaSrc.connect(seaLp);
    seaLp.connect(seaGain);
    seaGain.connect(out);
    const swell = ctx.createOscillator();
    swell.type = 'sine';
    swell.frequency.value = 0.115; // one wave about every 8.7 s
    const swellDepth = ctx.createGain();
    swellDepth.gain.value = 0.042;
    swell.connect(swellDepth);
    swellDepth.connect(seaGain.gain);
    const sweep = ctx.createOscillator();
    sweep.type = 'sine';
    sweep.frequency.value = 0.115;
    const sweepDepth = ctx.createGain();
    sweepDepth.gain.value = 180;
    sweep.connect(sweepDepth);
    sweepDepth.connect(seaLp.frequency);
    swell.start(0);
    sweep.start(0);

    // Surf foam: a brighter hiss that swells a little later than the wave.
    const foamSrc = mkNoise(0.4);
    const foamBp = ctx.createBiquadFilter();
    foamBp.type = 'bandpass';
    foamBp.frequency.value = 1500;
    foamBp.Q.value = 0.45;
    const foamGain = ctx.createGain();
    foamGain.gain.value = 0.011;
    foamSrc.connect(foamBp);
    foamBp.connect(foamGain);
    foamGain.connect(out);
    const foamLfo = ctx.createOscillator();
    foamLfo.type = 'sine';
    foamLfo.frequency.value = 0.115;
    foamLfo.start(0);
    // Shift the foam LFO phase by starting it through a delay of a quarter wave.
    const foamDelay = ctx.createDelay(1);
    foamDelay.delayTime.value = 1.8;
    const foamDepth = ctx.createGain();
    foamDepth.gain.value = 0.008;
    foamLfo.connect(foamDelay);
    foamDelay.connect(foamDepth);
    foamDepth.connect(foamGain.gain);

    // Wind: band-passed noise with two slow, uneven gusts.
    const windSrc = mkNoise(0.9);
    const windBp = ctx.createBiquadFilter();
    windBp.type = 'bandpass';
    windBp.frequency.value = 520;
    windBp.Q.value = 0.55;
    const windGain = ctx.createGain();
    windGain.gain.value = 0.03;
    windSrc.connect(windBp);
    windBp.connect(windGain);
    windGain.connect(out);
    const gustA = ctx.createOscillator();
    gustA.type = 'sine';
    gustA.frequency.value = 0.07;
    const gustADepth = ctx.createGain();
    gustADepth.gain.value = 0.016;
    gustA.connect(gustADepth);
    gustADepth.connect(windGain.gain);
    const gustB = ctx.createOscillator();
    gustB.type = 'sine';
    gustB.frequency.value = 0.19;
    const gustBDepth = ctx.createGain();
    gustBDepth.gain.value = 0.006;
    gustB.connect(gustBDepth);
    gustBDepth.connect(windGain.gain);
    const windSweep = ctx.createOscillator();
    windSweep.type = 'sine';
    windSweep.frequency.value = 0.07;
    const windSweepDepth = ctx.createGain();
    windSweepDepth.gain.value = 170;
    windSweep.connect(windSweepDepth);
    windSweepDepth.connect(windBp.frequency);
    gustA.start(0);
    gustB.start(0);
    windSweep.start(0);

    this.ambientNodes = { out, seaGain, seaLp, foamGain, windGain, windBp };
    this._applyAmbientGain(0.05);
  }

  /* Sparse distant seagull calls: two or three short descending cries. */
  _gullCall(start) {
    if (!this.ctx || !this.ambientNodes) return;
    const ctx = this.ctx;
    const calls = 2 + Math.floor(Math.random() * 2);
    const base = 1250 + Math.random() * 380;
    const gap = 0.22 + Math.random() * 0.09;
    for (let i = 0; i < calls; i++) {
      const t = start + i * gap;
      const f = base * (1 - i * 0.045);
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(f, t);
      osc.frequency.exponentialRampToValueAtTime(f * 0.6, t + 0.2);
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = f * 1.12;
      bp.Q.value = 3.4;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(0.02, t + 0.035);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.24);
      osc.connect(bp);
      bp.connect(g);
      g.connect(this.ambientNodes.out);
      osc.start(t);
      osc.stop(t + 0.27);
    }
  }

  _makeDistortionCurve(amount = 8) {
    const n = 1024;
    const curve = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const x = (i / (n - 1)) * 2 - 1;
      curve[i] = Math.tanh(x * amount) / Math.tanh(amount);
    }
    return curve;
  }

  _buildEngine() {
    const ctx = this.ctx;
    const out = ctx.createGain();
    out.gain.value = 0.0;
    out.connect(this.master);

    const shaper = ctx.createWaveShaper();
    shaper.curve = this._makeDistortionCurve(3.2);
    shaper.oversample = '2x';

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 500;
    filter.Q.value = 1.1;

    const preGain = ctx.createGain();
    preGain.gain.value = 0.45;
    preGain.connect(shaper);
    shaper.connect(filter);
    filter.connect(out);

    const mkOsc = (type, freq, gainVal, detune = 0) => {
      const osc = ctx.createOscillator();
      osc.type = type;
      osc.frequency.value = freq;
      osc.detune.value = detune;
      const g = ctx.createGain();
      g.gain.value = gainVal;
      osc.connect(g);
      g.connect(preGain);
      osc.start();
      return { osc, gain: g };
    };

    const saw = mkOsc('sawtooth', 45, 0.5);
    const sub = mkOsc('square', 22.5, 0.24);
    const high = mkOsc('sawtooth', 90, 0.15, 7);

    // Exhaust noise layer, band-passed and modulated with the engine speed.
    const noise = ctx.createBufferSource();
    noise.buffer = this.noiseBuffer;
    noise.loop = true;
    const noiseBand = ctx.createBiquadFilter();
    noiseBand.type = 'bandpass';
    noiseBand.frequency.value = 160;
    noiseBand.Q.value = 0.9;
    const noiseGain = ctx.createGain();
    noiseGain.gain.value = 0.06;
    noise.connect(noiseBand);
    noiseBand.connect(noiseGain);
    noiseGain.connect(preGain);
    noise.start();

    this.engineNodes = { out, filter, preGain, saw, sub, high, noiseBand, noiseGain };
  }

  _buildTires() {
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 1150;
    bp.Q.value = 3.2;
    const bp2 = ctx.createBiquadFilter();
    bp2.type = 'bandpass';
    bp2.frequency.value = 1750;
    bp2.Q.value = 5;
    const g = ctx.createGain();
    g.gain.value = 0;
    const g2 = ctx.createGain();
    g2.gain.value = 0.45;
    src.connect(bp);
    bp.connect(g);
    src.connect(bp2);
    bp2.connect(g2);
    g2.connect(g);
    g.connect(this.master);
    // Slow wobble for a squealing character.
    const lfo = ctx.createOscillator();
    lfo.type = 'sine';
    lfo.frequency.value = 7.5;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = 70;
    lfo.connect(lfoGain);
    lfoGain.connect(bp.frequency);
    lfo.start();
    src.start();
    this.tireNodes = { src, bp, bp2, gain: g };
  }

  _buildWind() {
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 300;
    lp.Q.value = 0.6;
    const g = ctx.createGain();
    g.gain.value = 0;
    src.connect(lp);
    lp.connect(g);
    g.connect(this.master);
    src.start();
    this.windNodes = { lp, gain: g };
  }

  // Nearby rival engine: a low saw/square hum with a noise layer, panned to
  // the side where the rival sits. The main loop sets its level each frame.
  _buildRival() {
    const ctx = this.ctx;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    let pan = null;
    if (typeof ctx.createStereoPanner === 'function') {
      pan = ctx.createStereoPanner();
      gain.connect(pan);
      pan.connect(this.master);
    } else {
      gain.connect(this.master);
    }
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 420;
    filter.Q.value = 0.7;
    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.value = 80;
    const oscGain = ctx.createGain();
    oscGain.gain.value = 0.5;
    osc.connect(oscGain);
    oscGain.connect(filter);
    const sub = ctx.createOscillator();
    sub.type = 'square';
    sub.frequency.value = 40;
    const subGain = ctx.createGain();
    subGain.gain.value = 0.32;
    sub.connect(subGain);
    subGain.connect(filter);
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 620;
    bp.Q.value = 0.8;
    const noiseGain = ctx.createGain();
    noiseGain.gain.value = 0.3;
    src.connect(bp);
    bp.connect(noiseGain);
    noiseGain.connect(filter);
    filter.connect(gain);
    osc.start();
    sub.start();
    src.start();
    this.rivalNodes = { gain, filter, osc, sub, pan, bp };
  }

  // Air rush that rises while the car drafts behind a rival.
  _buildSlipstream() {
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 900;
    bp.Q.value = 0.7;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    src.connect(bp);
    bp.connect(gain);
    gain.connect(this.master);
    src.start();
    this.slipNodes = { bp, gain };
  }

  /** Live race cues from main.js: nearest rival level + side, slipstream level. */
  setRaceCues(cues) {
    this._cues = cues || null;
  }

  /**
   * Location echo for the engine and nearby rivals. Accepts { echo: 0..1, kind }
   * or a bare number. `kind` picks the room shape (coast, open, town, harbor,
   * tunnel). Safe to call before init: the values are stored and applied when
   * the audio graph is built.
   */
  setEnvironment(env) {
    if (typeof env === 'number') {
      this._environment = { echo: clamp(Number(env) || 0, 0, 1), kind: this._environment.kind };
    } else if (env && typeof env === 'object') {
      const echo = clamp(Number(env.echo) || 0, 0, 1);
      const kind = typeof env.kind === 'string' && env.kind ? env.kind : this._environment.kind;
      this._environment = { echo, kind };
    } else {
      this._environment = { echo: 0, kind: this._environment.kind };
    }
    this._applyEchoShape(0.25);
  }

  // Echo network: the dry engine and rival signals already go to master; this
  // mono send adds a filtered feedback delay under them.
  _buildEcho() {
    const ctx = this.ctx;
    const input = ctx.createGain();
    input.gain.value = 1;
    const delay = ctx.createDelay(1);
    delay.delayTime.value = 0.12;
    const damp = ctx.createBiquadFilter();
    damp.type = 'lowpass';
    damp.frequency.value = 1500;
    damp.Q.value = 0.5;
    const feedback = ctx.createGain();
    feedback.gain.value = 0.28;
    const wet = ctx.createGain();
    wet.gain.value = 0;
    input.connect(delay);
    delay.connect(damp);
    damp.connect(feedback);
    feedback.connect(delay);
    damp.connect(wet);
    wet.connect(this.master);
    if (this.engineNodes) this.engineNodes.out.connect(input);
    if (this.rivalNodes) this.rivalNodes.gain.connect(input);
    this.echoNodes = { input, delay, damp, feedback, wet };
    this._applyEchoShape(0.05);
  }

  _applyEchoShape(smooth = 0.2) {
    if (!this.echoNodes || !this.ctx) return;
    const shape = ECHO_SHAPES[this._environment.kind] || ECHO_SHAPES.coast;
    const now = this.ctx.currentTime;
    const e = this.echoNodes;
    e.delay.delayTime.setTargetAtTime(shape.delay, now, smooth);
    e.feedback.gain.setTargetAtTime(shape.feedback, now, smooth);
    e.damp.frequency.setTargetAtTime(shape.cutoff, now, smooth);
  }

  _echoWetTarget(active) {
    if (!active) return 0;
    const shape = ECHO_SHAPES[this._environment.kind] || ECHO_SHAPES.coast;
    return clamp(Number(this._environment.echo) || 0, 0, 1) * shape.wet * 0.38;
  }

  _buildRumble() {
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 140;
    const g = ctx.createGain();
    g.gain.value = 0;
    src.connect(lp);
    lp.connect(g);
    g.connect(this.master);
    src.start();
    this.rumbleNodes = { gain: g, lp };
  }

  update(dt, car, state, settings = {}) {
    if (!this.ctx || !this.engineNodes) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const eng = this.engineNodes;
    if (this._popCooldown > 0) this._popCooldown = Math.max(0, this._popCooldown - (dt || 0));
    const active = state === 'playing' || state === 'countdown' || state === 'finished' || state === 'menu';
    const paused = state === 'paused' || state === 'loading';
    const idleOnly = state === 'menu' || state === 'countdown';
    const v = car ? car.vehicle : null;

    // Optional live settings from main.js (all safe when missing).
    if (settings && Number.isFinite(Number(settings.sfxVolume))) {
      const nv = clamp(Number(settings.sfxVolume), 0, 1);
      if (nv !== this.volume) {
        this.volume = nv;
        this._applyMasterGain(0.04);
      }
    }

    // Ambient coast soundscape: plays in every state, ducks while paused.
    const hidden = typeof document !== 'undefined' && document.hidden === true;
    this.ambientEnabled = !(settings && settings.ambient === false);
    if (settings && Number.isFinite(Number(settings.ambientVolume))) {
      this.ambientVolume = clamp(Number(settings.ambientVolume), 0, 1);
    }
    this._ambientDuck = hidden ? 0 : paused ? 0.12 : 1;
    this._applyAmbientGain(paused ? 0.25 : 0.18);
    if (!paused && !hidden && this.ambientEnabled && this.ambientVolume > 0.02) {
      if (this._nextGull <= 0) this._nextGull = now + 5 + Math.random() * 7;
      if (now >= this._nextGull) {
        this._gullCall(now + 0.05);
        this._nextGull = now + 11 + Math.random() * 15;
      }
    } else if (this._nextGull > 0 && this._nextGull < now) {
      this._nextGull = now + 6 + Math.random() * 8;
    }

    if (!v || paused) {
      eng.out.gain.setTargetAtTime(0, now, 0.12);
      this.tireNodes.gain.gain.setTargetAtTime(0, now, 0.08);
      this.windNodes.gain.gain.setTargetAtTime(0, now, 0.1);
      this.rumbleNodes.gain.gain.setTargetAtTime(0, now, 0.08);
      if (this.rivalNodes) this.rivalNodes.gain.gain.setTargetAtTime(0, now, 0.1);
      if (this.slipNodes) this.slipNodes.gain.gain.setTargetAtTime(0, now, 0.1);
      if (this.echoNodes) this.echoNodes.wet.gain.setTargetAtTime(0, now, 0.15);
      return;
    }

    // Echo: lively in races, silent in the menu and when the page is hidden.
    if (this.echoNodes) {
      const echoOn = !hidden && state !== 'menu' && state !== 'paused' && state !== 'loading';
      this.echoNodes.wet.gain.setTargetAtTime(this._echoWetTarget(echoOn), now, 0.25);
    }

    const spec = v.spec;
    const tone = toneForSpec(spec);
    // Switch oscillator waves and detune only when the car changes.
    if (this._toneId !== spec.id) {
      this._toneId = spec.id;
      eng.saw.osc.type = tone.waves[0];
      eng.sub.osc.type = tone.waves[1];
      eng.high.osc.type = tone.waves[2];
      eng.saw.osc.detune.value = tone.detune[0];
      eng.sub.osc.detune.value = tone.detune[1];
      eng.high.osc.detune.value = tone.detune[2];
      eng.filter.Q.setTargetAtTime(tone.q, now, 0.08);
    }
    const rpm = Math.max(spec.idle, v.rpm);
    const firing = (rpm / 60) * tone.fireMult;
    const rpmNorm = clamp((rpm - spec.idle) / (spec.redline - spec.idle), 0, 1);
    const throttle = v.throttle;
    const speedNorm = clamp(v.planarSpeed / 68, 0, 1);

    // Engine pitch + timbre (per-car harmonic ratios, filter and gain mix).
    eng.saw.osc.frequency.setTargetAtTime(firing * tone.ratios[0], now, 0.025);
    eng.sub.osc.frequency.setTargetAtTime(firing * tone.ratios[1], now, 0.025);
    eng.high.osc.frequency.setTargetAtTime(firing * tone.ratios[2], now, 0.025);
    eng.noiseBand.frequency.setTargetAtTime(tone.noiseFreq[0] + firing * tone.noiseFreq[1], now, 0.04);
    const cutoff = tone.cutoff[0] + throttle * tone.cutoff[1] + rpmNorm * tone.cutoff[2] + speedNorm * tone.cutoff[3] + tone.cutoff[4];
    eng.filter.frequency.setTargetAtTime(cutoff, now, 0.03);
    const load = state === 'menu' ? 0.32 : 1;
    const shiftCut = v.shiftTimer > 0 ? 0.55 : 1;
    const engineVol = (0.11 + throttle * 0.2 + rpmNorm * 0.13) * load * shiftCut;
    eng.out.gain.setTargetAtTime(state === 'finished' ? engineVol * 0.6 : engineVol, now, 0.04);
    eng.saw.gain.gain.setTargetAtTime(tone.sawGain[0] + throttle * tone.sawGain[1], now, 0.05);
    eng.sub.gain.gain.setTargetAtTime(Math.max(0.04, tone.subGain[0] + rpmNorm * tone.subGain[1]), now, 0.05);
    eng.high.gain.gain.setTargetAtTime(tone.highGain[0] + rpmNorm * tone.highGain[1], now, 0.05);
    eng.noiseGain.gain.setTargetAtTime(tone.noise[0] + throttle * tone.noise[1] + rpmNorm * tone.noise[2], now, 0.04);

    // Tyres: squeal on lateral slides, handbrake and burnouts.
    const lat = Math.abs(v.lateralSpeed);
    let tireTarget = 0;
    if (v.grounded && state === 'playing') {
      const slide = smoothstep(2.0, 6.2, lat) + (v.handbrake && v.planarSpeed > 4 ? 0.45 : 0);
      const burnout = v.spec.drive === 'rwd' && v.throttle > 0.6 && v.planarSpeed < 7 && v.forwardSpeed < 12 ? 0.35 : 0;
      tireTarget = clamp((slide + burnout) * (v.offRoad ? 0.35 : 1), 0, 1) * 0.17;
    }
    this.tireNodes.gain.gain.setTargetAtTime(tireTarget, now, 0.05);
    if (tireTarget > 0.005) {
      this.tireNodes.bp.frequency.setTargetAtTime(980 + Math.min(600, lat * 55), now, 0.1);
    }

    // Wind
    const windTarget = state === 'playing' ? Math.pow(speedNorm, 2) * 0.17 : 0;
    this.windNodes.gain.gain.setTargetAtTime(windTarget, now, 0.12);
    this.windNodes.lp.frequency.setTargetAtTime(260 + speedNorm * 750, now, 0.12);

    // Off-road rumble
    const rumbleTarget = state === 'playing' && !car.vehicle.onRoad ? clamp(v.planarSpeed / 26, 0, 1) * 0.2 : 0;
    this.rumbleNodes.gain.gain.setTargetAtTime(rumbleTarget, now, 0.08);
    this.rumbleNodes.lp.frequency.setTargetAtTime(110 + speedNorm * 160, now, 0.1);

    // Nearby rival engine (Duel and Cup) and slipstream rush.
    const cues = this._cues;
    const cueOn = state === 'playing' && cues;
    const rivalLevel = cueOn ? clamp(Number(cues.rivalLevel) || 0, 0, 1) : 0;
    const rivalPan = cueOn ? clamp(Number(cues.rivalPan) || 0, -1, 1) : 0;
    const slipLevel = cueOn ? clamp(Number(cues.slipLevel) || 0, 0, 1) : 0;
    if (this.rivalNodes) {
      const rn = this.rivalNodes;
      rn.gain.gain.setTargetAtTime(rivalLevel * 0.2, now, 0.09);
      if (rn.pan && rn.pan.pan) rn.pan.pan.setTargetAtTime(rivalPan, now, 0.12);
      if (rivalLevel > 0.01) {
        const pitch = 68 + rivalLevel * 70 + speedNorm * 45;
        rn.osc.frequency.setTargetAtTime(pitch, now, 0.09);
        rn.sub.frequency.setTargetAtTime(pitch * 0.5, now, 0.09);
        rn.filter.frequency.setTargetAtTime(360 + rivalLevel * 1200, now, 0.1);
        rn.bp.frequency.setTargetAtTime(520 + rivalLevel * 900, now, 0.1);
      }
    }
    if (this.slipNodes) {
      const sn = this.slipNodes;
      sn.gain.gain.setTargetAtTime(slipLevel * 0.16, now, 0.12);
      if (slipLevel > 0.01) sn.bp.frequency.setTargetAtTime(700 + slipLevel * 900 + speedNorm * 250, now, 0.12);
    }

    // Exhaust pop / blip on upshifts for a bit of drama.
    if (v.gear !== this._lastGear && !v.reversing && this._lastGear >= 1) {
      if (v.gear > this._lastGear) this._shiftBlip(v.gear, v.spec.id === 'bandit');
    }
    this._lastGear = v.gear;

    // Muscle car backfire: a soft crackle when lifting off at high revs.
    if (
      v.spec.id === 'bandit' &&
      state === 'playing' &&
      !v.offRoad &&
      this._lastThrottle > 0.7 &&
      throttle < 0.15 &&
      rpmNorm > 0.55 &&
      v.forwardSpeed > 8 &&
      this._popCooldown <= 0
    ) {
      this._popCooldown = 1.6;
      this._backfire();
    }
    this._lastThrottle = throttle;
  }

  _shiftBlip(gear, deep = false) {
    if (!this.ctx || this.muted) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'square';
    osc.frequency.setValueAtTime((deep ? 86 : 105) + gear * 8, now);
    osc.frequency.exponentialRampToValueAtTime(deep ? 42 : 55, now + (deep ? 0.1 : 0.08));
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0, now);
    g.gain.linearRampToValueAtTime(deep ? 0.11 : 0.08, now + 0.008);
    g.gain.exponentialRampToValueAtTime(0.001, now + (deep ? 0.15 : 0.11));
    osc.connect(g);
    g.connect(this.master);
    osc.start(now);
    osc.stop(now + (deep ? 0.18 : 0.13));
    // A short exhaust crackle layered under the muscle car's upshift.
    if (deep) this._crackle(now, 0.09, 0.05);
  }

  _backfire() {
    if (!this.ctx || this.muted) return;
    const now = this.ctx.currentTime;
    this._crackle(now, 0.16, 0.075);
    const osc = this.ctx.createOscillator();
    osc.type = 'square';
    osc.frequency.setValueAtTime(72, now);
    osc.frequency.exponentialRampToValueAtTime(38, now + 0.09);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(0.09, now + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.13);
    osc.connect(g);
    g.connect(this.master);
    osc.start(now);
    osc.stop(now + 0.15);
  }

  _crackle(start, gainVal, dur) {
    if (!this.ctx || this.muted || !this.noiseBuffer) return;
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(1100, start);
    lp.frequency.exponentialRampToValueAtTime(380, start + dur);
    lp.Q.value = 0.9;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, start);
    g.gain.linearRampToValueAtTime(gainVal, start + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
    src.connect(lp);
    lp.connect(g);
    g.connect(this.master);
    src.start(start, Math.random() * 0.6);
    src.stop(start + dur + 0.03);
  }

  /* Airy whoosh when the car sweeps through a checkpoint gate. */
  gateWhoosh(final = false) {
    if (!this.ctx || this.muted || !this.noiseBuffer) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const dur = final ? 0.52 : 0.36;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = 1.25;
    const f0 = final ? 520 : 420;
    const f1 = final ? 3000 : 2000;
    bp.frequency.setValueAtTime(f0, now);
    bp.frequency.exponentialRampToValueAtTime(f1, now + dur * 0.55);
    bp.frequency.exponentialRampToValueAtTime(f0 * 0.8, now + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(final ? 0.2 : 0.13, now + dur * 0.42);
    g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
    src.connect(bp);
    bp.connect(g);
    g.connect(this.master);
    src.start(now, Math.random() * 0.5);
    src.stop(now + dur + 0.04);
    // Soft rising tone under the air sweep for a sensation of speed.
    const base = final ? 520 : 620;
    this._tone(base, 0, dur * 0.7, 'triangle', final ? 0.09 : 0.055, base * 1.6);
    if (final) this._tone(base * 1.5, 0.08, dur * 0.7, 'sine', 0.05, base * 2.1);
  }

  /* Light sparkle when the drift multiplier steps up. */
  driftTick(level = 1) {
    if (!this.ctx || this.muted) return;
    const step = clamp(level, 1, 6);
    const base = 720 + step * 95;
    this._tone(base, 0, 0.09, 'triangle', 0.06, base * 1.18);
    this._tone(base * 1.5, 0.045, 0.12, 'sine', 0.035);
  }

  _tone(freq, start, duration, type = 'sine', volume = 0.16, slideTo = null) {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const now = ctx.currentTime + start;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, now + duration);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(volume, now + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    osc.connect(g);
    g.connect(this.master);
    osc.start(now);
    osc.stop(now + duration + 0.04);
  }

  countdownBeep(kind) {
    if (!this.ctx) return;
    if (kind === 'go') {
      this._tone(880, 0, 0.5, 'triangle', 0.22, 1320);
      this._tone(440, 0, 0.45, 'sine', 0.14);
    } else {
      this._tone(520, 0, 0.16, 'triangle', 0.18);
    }
  }

  checkpoint(progress = 0) {
    if (!this.ctx) return;
    const base = 660 + progress * 180;
    this._tone(base, 0, 0.14, 'triangle', 0.14);
    this._tone(base * 1.5, 0.07, 0.2, 'triangle', 0.13);
  }

  finish() {
    if (!this.ctx) return;
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((n, i) => {
      this._tone(n, i * 0.11, 0.36, 'triangle', 0.16);
      this._tone(n * 0.5, i * 0.11, 0.4, 'sine', 0.09);
    });
  }

  click() {
    if (!this.ctx) return;
    this._tone(420, 0, 0.06, 'triangle', 0.07, 520);
  }

  collision(strength = 0.5) {
    if (!this.ctx || this.muted) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const s = clamp(strength, 0.08, 1);
    // Low thump
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(110 + s * 50, now);
    osc.frequency.exponentialRampToValueAtTime(38, now + 0.22);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(0.3 * s, now + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.3);
    osc.connect(g);
    g.connect(this.master);
    osc.start(now);
    osc.stop(now + 0.32);
    // Metal / debris crunch
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(1700 + Math.random() * 900, now);
    bp.Q.value = 0.8;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.2 * s, now);
    ng.gain.exponentialRampToValueAtTime(0.0001, now + 0.16 + s * 0.12);
    src.connect(bp);
    bp.connect(ng);
    ng.connect(this.master);
    src.start(now, Math.random());
    src.stop(now + 0.35);
  }
}
