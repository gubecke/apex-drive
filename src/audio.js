import { clamp, damp, smoothstep } from './utils.js';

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
    this.started = false;
    this.engineNodes = null;
    this.tireNodes = null;
    this.windNodes = null;
    this.rumbleNodes = null;
    this.rumbleNoise = null;
    this.rumbleGain = null;
    this.state = { smoothedGear: 1, tireLevel: 0 };
    this._lastGear = 1;
    this._gears = 1;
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
      this.master.gain.value = this.muted ? 0 : 0.8;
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
      this._buildRumble();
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

  setMuted(muted) {
    this.muted = muted;
    if (this.master && this.ctx) {
      const t = this.ctx.currentTime;
      this.master.gain.cancelScheduledValues(t);
      this.master.gain.setTargetAtTime(muted ? 0 : 0.8, t, 0.04);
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
    const active = state === 'playing' || state === 'countdown' || state === 'finished' || state === 'menu';
    const paused = state === 'paused' || state === 'loading';
    const idleOnly = state === 'menu' || state === 'countdown';
    const v = car ? car.vehicle : null;

    if (!v || paused) {
      eng.out.gain.setTargetAtTime(0, now, 0.12);
      this.tireNodes.gain.gain.setTargetAtTime(0, now, 0.08);
      this.windNodes.gain.gain.setTargetAtTime(0, now, 0.1);
      this.rumbleNodes.gain.gain.setTargetAtTime(0, now, 0.08);
      return;
    }

    const spec = v.spec;
    const fireMult = spec.id === 'bandit' ? 4 : spec.id === 'falcon' ? 3 : 2;
    const rpm = Math.max(spec.idle, v.rpm);
    const firing = (rpm / 60) * fireMult;
    const rpmNorm = clamp((rpm - spec.idle) / (spec.redline - spec.idle), 0, 1);
    const throttle = v.throttle;
    const speedNorm = clamp(v.planarSpeed / 68, 0, 1);

    // Engine pitch + timbre
    eng.saw.osc.frequency.setTargetAtTime(firing, now, 0.025);
    eng.sub.osc.frequency.setTargetAtTime(firing * 0.5, now, 0.025);
    eng.high.osc.frequency.setTargetAtTime(firing * 2.005, now, 0.025);
    eng.noiseBand.frequency.setTargetAtTime(90 + firing * 1.8, now, 0.04);
    const cutoff = 280 + throttle * 1500 + rpmNorm * 1700 + speedNorm * 300;
    eng.filter.frequency.setTargetAtTime(cutoff, now, 0.03);
    const load = state === 'menu' ? 0.32 : 1;
    const shiftCut = v.shiftTimer > 0 ? 0.55 : 1;
    const engineVol = (0.11 + throttle * 0.2 + rpmNorm * 0.13) * load * shiftCut;
    eng.out.gain.setTargetAtTime(state === 'finished' ? engineVol * 0.6 : engineVol, now, 0.04);
    eng.saw.gain.gain.setTargetAtTime(0.45 + throttle * 0.2, now, 0.05);
    eng.sub.gain.gain.setTargetAtTime(0.28 - rpmNorm * 0.1, now, 0.05);
    eng.high.gain.gain.setTargetAtTime(0.08 + rpmNorm * 0.14, now, 0.05);
    eng.noiseGain.gain.setTargetAtTime(0.04 + throttle * 0.08 + rpmNorm * 0.04, now, 0.04);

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

    // Exhaust pop / blip on upshifts for a bit of drama.
    if (v.gear !== this._lastGear && !v.reversing && this._lastGear >= 1) {
      if (v.gear > this._lastGear) this._shiftBlip(v.gear);
    }
    this._lastGear = v.gear;
  }

  _shiftBlip(gear) {
    if (!this.ctx || this.muted) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'square';
    osc.frequency.setValueAtTime(105 + gear * 8, now);
    osc.frequency.exponentialRampToValueAtTime(55, now + 0.08);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0, now);
    g.gain.linearRampToValueAtTime(0.08, now + 0.008);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
    osc.connect(g);
    g.connect(this.master);
    osc.start(now);
    osc.stop(now + 0.13);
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
