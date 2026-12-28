/* --------------------------------------------------------------------------
   Sunset radio — a small procedural synthwave engine.

   Everything is synthesised with WebAudio, no files: a warm detuned pad,
   a round rolling bass, a gentle plucked arpeggio, light drums and a simple
   lead motif that enters every second loop. A feedback delay glues the
   parts together. The loop is four bars at 100 BPM and repeats seamlessly.

   The engine owns its own AudioContext so it can be started, muted, ducked
   while paused or stopped independently from the car engine sound.
   -------------------------------------------------------------------------- */

const BPM = 100;
const BEAT = 60 / BPM; // 0.6 s
const STEP = BEAT / 2; // eighth note, 0.3 s
const BAR_STEPS = 8;
const LOOP_BARS = 4;
const LOOP_STEPS = BAR_STEPS * LOOP_BARS; // 32 steps = 9.6 s

// Base output level: low enough that the engine and tyres stay in front.
const BASE_GAIN = 0.21;
const DUCK_GAIN = 0.25; // about -12 dB while paused

// A minor: Am7 | Fmaj7 | C(add9)/G | G — one chord per bar.
// `pad` holds MIDI notes, `bass` is the bass root, `arp` the plucked notes.
const BARS = [
  { bass: 45, pad: [57, 60, 64, 69], arp: [69, 72, 76, 79] }, // Am7
  { bass: 41, pad: [53, 57, 60, 65], arp: [65, 69, 72, 77] }, // Fmaj7
  { bass: 48, pad: [55, 60, 64, 67], arp: [67, 72, 76, 79] }, // C/G
  { bass: 43, pad: [55, 59, 62, 67], arp: [67, 71, 74, 79] }, // G
];

// Arpeggio pattern: indexes into the bar's `arp` notes, one per eighth.
const ARP_PATTERN = [0, 1, 2, 3, 2, 1, 2, 3];

// Lead motif: { bar, sub (eighth step in the bar), midi, beats (length) }.
// It plays every second loop so the loop does not feel repetitive.
const LEAD = [
  { bar: 1, sub: 0, midi: 76, dur: 0.9 }, // E5 over F
  { bar: 1, sub: 3, midi: 72, dur: 0.45 }, // C5
  { bar: 1, sub: 5, midi: 74, dur: 0.45 }, // D5
  { bar: 1, sub: 6, midi: 76, dur: 0.85 }, // E5
  { bar: 2, sub: 0, midi: 79, dur: 0.7 }, // G5 over C
  { bar: 2, sub: 2, midi: 76, dur: 0.45 }, // E5
  { bar: 2, sub: 4, midi: 74, dur: 0.7 }, // D5
  { bar: 2, sub: 6, midi: 72, dur: 0.85 }, // C5
  { bar: 3, sub: 0, midi: 74, dur: 0.7 }, // D5 over G
  { bar: 3, sub: 2, midi: 71, dur: 0.45 }, // B4
  { bar: 3, sub: 4, midi: 69, dur: 0.7 }, // A4
  { bar: 3, sub: 6, midi: 67, dur: 0.85 }, // G4
];

const LEAD_BY_KEY = new Map();
for (const ev of LEAD) LEAD_BY_KEY.set(`${ev.bar}:${ev.sub}`, ev);

const midiToFreq = (m) => 440 * Math.pow(2, (m - 69) / 12);

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export class MusicEngine {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.preTone = null;
    this.tone = null;
    this.noiseBuffer = null;
    this._nodes = null;
    this._timer = null;
    this._scheduled = false;
    this._nextStep = 0;
    this._nextTime = 0;
    this._loopCount = 0;
    this._failed = false;

    this.volume = 1;
    this.muted = false;
    this.paused = false;
    this.intensity = 0;
    this.running = false;
  }

  get supported() {
    return typeof window !== 'undefined' && !!(window.AudioContext || window.webkitAudioContext);
  }

  async init() {
    if (this.ctx || this._failed) return;
    if (!this.supported) return;
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      const ctx = new Ctx({ latencyHint: 'playback' });
      this.ctx = ctx;

      const compressor = ctx.createDynamicsCompressor();
      compressor.threshold.value = -18;
      compressor.knee.value = 18;
      compressor.ratio.value = 3;
      compressor.attack.value = 0.01;
      compressor.release.value = 0.25;
      compressor.connect(ctx.destination);

      const master = ctx.createGain();
      master.gain.value = 0;
      master.connect(compressor);
      this.master = master;

      // Tone bus: everything passes a gentle lowpass so nothing is harsh.
      const tone = ctx.createBiquadFilter();
      tone.type = 'lowpass';
      tone.frequency.value = 3200;
      tone.Q.value = 0.4;
      tone.connect(master);
      this.tone = tone;

      // Instruments (except drums) enter here; this also feeds the echo send.
      const preTone = ctx.createGain();
      preTone.gain.value = 1;
      preTone.connect(tone);
      this.preTone = preTone;

      // Feedback delay (dotted eighth = 0.45 s) for pad, arp, bass and lead.
      const echoSend = ctx.createGain();
      echoSend.gain.value = 0.38;
      const delay = ctx.createDelay(1.2);
      delay.delayTime.value = STEP * 1.5;
      const echoFilter = ctx.createBiquadFilter();
      echoFilter.type = 'lowpass';
      echoFilter.frequency.value = 2100;
      const echoWet = ctx.createGain();
      echoWet.gain.value = 0.32;
      const feedback = ctx.createGain();
      feedback.gain.value = 0.3;
      preTone.connect(echoSend);
      echoSend.connect(delay);
      delay.connect(echoFilter);
      echoFilter.connect(echoWet);
      echoWet.connect(master);
      echoFilter.connect(feedback);
      feedback.connect(delay);

      // 1 second of white noise for hats and snare.
      const len = Math.floor(ctx.sampleRate * 1);
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
      this.noiseBuffer = buf;

      this._nodes = { compressor, echoSend, delay, echoFilter, echoWet, feedback };
      this._applyGain(0.05);
    } catch (err) {
      this._failed = true;
      this.ctx = null;
      this.master = null;
      console.warn('Music unavailable:', err);
    }
  }

  _targetGain() {
    if (!this.running || this.muted) return 0;
    const duck = this.paused ? DUCK_GAIN : 1;
    return BASE_GAIN * clamp(this.volume, 0, 1) * duck;
  }

  _applyGain(smooth = 0.08) {
    if (!this.ctx || !this.master) return;
    const now = this.ctx.currentTime;
    const target = this._targetGain();
    const g = this.master.gain;
    g.cancelScheduledValues(now);
    if (smooth > 0) g.setTargetAtTime(target, now, smooth);
    else g.setValueAtTime(target, now);
  }

  async start() {
    if (!this.ctx) await this.init();
    if (!this.ctx) return;
    try {
      if (this.ctx.state === 'suspended') await this.ctx.resume();
    } catch (err) {
      // Needs a user gesture; start() can be called again later.
    }
    this.running = true;
    this._applyGain(0.12);
    if (!this._timer) {
      // Restart cleanly on the next bar when coming back from a long stop.
      const now = this.ctx.currentTime;
      if (this._nextTime < now - 0.2 || this._nextTime > now + 0.5 || this._nextStep === 0) {
        this._nextStep = 0;
        this._nextTime = now + 0.08;
      }
      this._loopCount = Math.floor(this._nextStep / LOOP_STEPS);
      this._timer = setInterval(() => this._tick(), 25);
    }
  }

  stop() {
    this.running = false;
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
    this._nextStep = 0;
    this._applyGain(0.15);
  }

  setMuted(muted) {
    this.muted = !!muted;
    this._applyGain(0.06);
  }

  setVolume(v) {
    this.volume = clamp(Number(v) || 0, 0, 1);
    this._applyGain(0.08);
  }

  setPaused(paused) {
    this.paused = !!paused;
    this._applyGain(0.1);
  }

  setIntensity(intensity) {
    this.intensity = clamp(Number(intensity) || 0, 0, 1);
    if (this.ctx && this.tone) {
      const freq = 2500 + this.intensity * 1700;
      this.tone.frequency.setTargetAtTime(freq, this.ctx.currentTime, 0.25);
    }
  }

  dispose() {
    this.running = false;
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
    const ctx = this.ctx;
    this.ctx = null;
    this.master = null;
    this.preTone = null;
    this.tone = null;
    this._nodes = null;
    this.noiseBuffer = null;
    if (ctx && ctx.close) {
      try {
        ctx.close();
      } catch (err) {
        /* already closed */
      }
    }
  }

  /* ------------------------------------------------------------------------
     Scheduler
     ------------------------------------------------------------------------ */

  _tick() {
    const ctx = this.ctx;
    if (!this.running || !ctx) return;
    if (ctx.state !== 'running') return; // tab hidden or context suspended
    const now = ctx.currentTime;
    // If the timer was throttled (background tab) skip ahead to the next bar.
    if (this._nextTime < now - 0.25) {
      const bar = BAR_STEPS * LOOP_BARS;
      this._nextStep = Math.ceil((this._nextStep + 0.001) / bar) * bar;
      this._nextTime = now + 0.07;
    }
    let guard = 0;
    while (this._nextTime < now + 0.16 && guard < 12) {
      this._scheduleStep(this._nextStep, this._nextTime);
      this._nextStep += 1;
      this._nextTime += STEP;
      guard += 1;
    }
  }

  _scheduleStep(step, t) {
    const bar = Math.floor(step / BAR_STEPS) % LOOP_BARS;
    const sub = step % BAR_STEPS;
    const loop = Math.floor(step / LOOP_STEPS);
    const chord = BARS[bar];

    // Pad: one chord per bar, slow attack and release so it washes over.
    if (sub === 0) this._pad(chord.pad, t, BEAT * 4 + 0.5);
    // Bass: rolling eighth notes, accent on beats 1 and 3.
    this._bass(chord.bass, sub, t);
    // Arp: gentle pluck pattern an octave above the pad.
    this._arp(chord.arp[ARP_PATTERN[sub]], sub, t);
    // Drums.
    if (sub === 0 || sub === 4) this._kick(t, sub === 0 ? 1 : 0.86);
    if (sub === 2 || sub === 6) this._snare(t, sub === 6 ? 0.85 : 0.7);
    if (sub % 2 === 1) this._hat(t, 0.9);
    else if (sub === 4) this._hat(t, 0.35);
    // Lead motif every second loop.
    if (loop % 2 === 1) {
      const ev = LEAD_BY_KEY.get(`${bar}:${sub}`);
      if (ev) this._lead(ev.midi, ev.dur * BEAT, t);
    }
  }

  /* ------------------------------------------------------------------------
     Instruments — target buses: this.preTone (with echo) or this.tone (drums)
     ------------------------------------------------------------------------ */

  _pad(notes, t, dur) {
    const ctx = this.ctx;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.085, t + 0.75);
    g.gain.setValueAtTime(0.085, t + dur - 0.9);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 950;
    lp.Q.value = 0.5;
    g.connect(lp);
    lp.connect(this.preTone);
    for (const m of notes) {
      const f = midiToFreq(m);
      for (const det of [-7, 7]) {
        const osc = ctx.createOscillator();
        osc.type = det < 0 ? 'sawtooth' : 'triangle';
        osc.frequency.value = f;
        osc.detune.value = det;
        const og = ctx.createGain();
        og.gain.value = det < 0 ? 0.32 : 0.55;
        osc.connect(og);
        og.connect(g);
        osc.start(t);
        osc.stop(t + dur + 0.05);
      }
    }
  }

  _bass(root, sub, t) {
    const ctx = this.ctx;
    const accent = sub % 4 === 0;
    // Small note movement: fifth on steps 3 and 7, octave pickup on step 6.
    let midi = root;
    if (sub === 3 || sub === 7) midi = root + 7;
    if (sub === 6) midi = root + 12;
    const f = midiToFreq(midi);
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.value = f;
    const sub_osc = ctx.createOscillator();
    sub_osc.type = 'sine';
    sub_osc.frequency.value = f;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 360 + (accent ? 160 : 0);
    lp.Q.value = 0.7;
    const g = ctx.createGain();
    const peak = accent ? 0.5 : 0.34;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(peak, t + 0.012);
    g.gain.exponentialRampToValueAtTime(peak * 0.62, t + 0.1);
    g.gain.exponentialRampToValueAtTime(0.0001, t + STEP * 0.95);
    const sg = ctx.createGain();
    sg.gain.value = 0.6;
    osc.connect(lp);
    sub_osc.connect(sg);
    sg.connect(lp);
    lp.connect(g);
    g.connect(this.preTone);
    osc.start(t);
    sub_osc.start(t);
    osc.stop(t + STEP);
    sub_osc.stop(t + STEP);
  }

  _arp(midi, sub, t) {
    const ctx = this.ctx;
    const f = midiToFreq(midi);
    const accent = sub === 0 || sub === 4;
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.value = f;
    const o2 = ctx.createOscillator();
    o2.type = 'sine';
    o2.frequency.value = f * 2;
    const g = ctx.createGain();
    const peak = accent ? 0.2 : 0.13;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(peak, t + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.3);
    const g2 = ctx.createGain();
    g2.gain.value = 0.18;
    osc.connect(g);
    o2.connect(g2);
    g2.connect(g);
    g.connect(this.preTone);
    osc.start(t);
    o2.start(t);
    osc.stop(t + 0.34);
    o2.stop(t + 0.34);
  }

  _lead(midi, dur, t) {
    const ctx = this.ctx;
    const f = midiToFreq(midi);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.15, t + 0.035);
    g.gain.setValueAtTime(0.15, t + Math.max(0.04, dur - 0.12));
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur + 0.16);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 1900;
    lp.Q.value = 0.8;
    g.connect(lp);
    lp.connect(this.preTone);
    const a = ctx.createOscillator();
    a.type = 'triangle';
    a.frequency.value = f;
    const b = ctx.createOscillator();
    b.type = 'sawtooth';
    b.frequency.value = f;
    b.detune.value = 6;
    const bg = ctx.createGain();
    bg.gain.value = 0.28;
    a.connect(g);
    b.connect(bg);
    bg.connect(g);
    a.start(t);
    b.start(t);
    a.stop(t + dur + 0.2);
    b.stop(t + dur + 0.2);
  }

  _kick(t, amp = 1) {
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(132, t);
    osc.frequency.exponentialRampToValueAtTime(44, t + 0.11);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.62 * amp, t + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.24);
    osc.connect(g);
    g.connect(this.tone);
    osc.start(t);
    osc.stop(t + 0.26);
  }

  _snare(t, amp = 1) {
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 1700;
    bp.Q.value = 0.7;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.23 * amp, t + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
    src.connect(bp);
    bp.connect(g);
    g.connect(this.tone);
    src.start(t, Math.random() * 0.5);
    src.stop(t + 0.18);

    const thud = ctx.createOscillator();
    thud.type = 'triangle';
    thud.frequency.setValueAtTime(190, t);
    thud.frequency.exponentialRampToValueAtTime(140, t + 0.07);
    const tg = ctx.createGain();
    tg.gain.setValueAtTime(0.0001, t);
    tg.gain.linearRampToValueAtTime(0.16 * amp, t + 0.004);
    tg.gain.exponentialRampToValueAtTime(0.0001, t + 0.1);
    thud.connect(tg);
    tg.connect(this.tone);
    thud.start(t);
    thud.stop(t + 0.12);
  }

  _hat(t, amp = 1) {
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 7200;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.085 * amp, t + 0.003);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.045);
    src.connect(hp);
    hp.connect(g);
    g.connect(this.tone);
    src.start(t, Math.random() * 0.7);
    src.stop(t + 0.06);
  }
}
