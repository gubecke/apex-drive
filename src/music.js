/* --------------------------------------------------------------------------
   Sunset radio — a small procedural synthwave engine with three stations.

   Everything is synthesised with WebAudio, no files. One generic step
   sequencer plays three different seamless loops:
     0  SUNSET FM   (100 BPM)  warm Am7 | Fmaj7 | C/G | G shuffle
     1  NIGHT DRIVE (112 BPM)  darker Am | F | Dm | E with a four-on-floor kick
     2  COAST RADIO (94 BPM)   bright C | G | Am | F with a relaxed groove

   Each station defines its own chords, bass pattern, arp pattern, drum
   pattern, lead motif and tone filter. setTrack() switches live at the next
   bar so the music never clicks or gets stuck.

   The engine owns its own AudioContext so it can be started, muted, ducked
   while paused or stopped independently from the car engine sound.
   -------------------------------------------------------------------------- */

const BAR_STEPS = 8;
const TRACK_BARS = 4;
const LOOP_STEPS = BAR_STEPS * TRACK_BARS; // 32 eighth-note steps per loop

// Base output level: low enough that the engine and tyres stay in front.
const BASE_GAIN = 0.21;
const DUCK_GAIN = 0.25; // about -12 dB while paused

const midiToFreq = (m) => 440 * Math.pow(2, (m - 69) / 12);

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function leadMap(events) {
  const map = new Map();
  if (!events) return map;
  for (const ev of events) map.set(`${ev.bar}:${ev.sub}`, ev);
  return map;
}

function makeTrack(def) {
  const bpm = Number(def.bpm) || 100;
  const beat = 60 / bpm;
  return Object.freeze({
    ...def,
    bpm,
    beat,
    step: beat / 2, // eighth note
    leadMap: leadMap(def.lead),
  });
}

/* --------------------------------------------------------------------------
   Station 0 — SUNSET FM (the original loop)
   A minor: Am7 | Fmaj7 | C(add9)/G | G — one chord per bar.
   `pad` holds MIDI notes, `bass` is the bass root, `arp` the plucked notes.
   -------------------------------------------------------------------------- */

const SUNSET = makeTrack({
  name: 'SUNSET FM',
  bpm: 100,
  bars: [
    { bass: 45, pad: [57, 60, 64, 69], arp: [69, 72, 76, 79] }, // Am7
    { bass: 41, pad: [53, 57, 60, 65], arp: [65, 69, 72, 77] }, // Fmaj7
    { bass: 48, pad: [55, 60, 64, 67], arp: [67, 72, 76, 79] }, // C/G
    { bass: 43, pad: [55, 59, 62, 67], arp: [67, 71, 74, 79] }, // G
  ],
  arpPattern: [0, 1, 2, 3, 2, 1, 2, 3],
  bassOffsets: [0, 0, 0, 7, 0, 0, 12, 7],
  bassAccent: 0.5,
  bassLevel: 0.34,
  kick: [1, 0, 0, 0, 0.86, 0, 0, 0],
  snare: [0, 0, 0.7, 0, 0, 0, 0.85, 0],
  hat: [0, 0.9, 0, 0.9, 0.35, 0.9, 0, 0.9],
  leadEvery: 2,
  leadFirstLoop: 1,
  lead: [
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
  ],
  padCutoff: 950,
  toneBase: 2500,
  toneSweep: 1700,
});

/* --------------------------------------------------------------------------
   Station 1 — NIGHT DRIVE
   A minor drive: Am | F | Dm | E — faster, stronger bass and a steady kick.
   -------------------------------------------------------------------------- */

const NIGHT = makeTrack({
  name: 'NIGHT DRIVE',
  bpm: 112,
  bars: [
    { bass: 45, pad: [57, 60, 64, 69], arp: [69, 72, 76, 81] }, // Am
    { bass: 41, pad: [53, 57, 60, 65], arp: [65, 69, 72, 77] }, // F
    { bass: 50, pad: [57, 62, 65, 69], arp: [62, 65, 69, 74] }, // Dm
    { bass: 40, pad: [52, 56, 59, 64], arp: [64, 68, 71, 76] }, // E
  ],
  arpPattern: [0, 2, 1, 3, 2, 0, 3, 1],
  bassOffsets: [0, 0, 12, 0, 0, 12, 0, 7],
  bassAccent: 0.56,
  bassLevel: 0.38,
  kick: [1, 0, 0.82, 0, 0.95, 0, 0.82, 0],
  snare: [0, 0, 0.78, 0, 0, 0, 0.92, 0],
  hat: [0.32, 0.78, 0.32, 0.82, 0.32, 0.78, 0.32, 0.9],
  leadEvery: 2,
  leadFirstLoop: 0,
  lead: [
    { bar: 0, sub: 0, midi: 76, dur: 0.9 }, // E5 over Am
    { bar: 0, sub: 3, midi: 72, dur: 0.45 }, // C5
    { bar: 0, sub: 5, midi: 74, dur: 0.45 }, // D5
    { bar: 0, sub: 6, midi: 76, dur: 0.85 }, // E5
    { bar: 1, sub: 0, midi: 72, dur: 0.8 }, // C5 over F
    { bar: 1, sub: 2, midi: 69, dur: 0.45 }, // A4
    { bar: 1, sub: 4, midi: 72, dur: 0.45 }, // C5
    { bar: 1, sub: 6, midi: 74, dur: 0.85 }, // D5
    { bar: 2, sub: 0, midi: 77, dur: 0.8 }, // F5 over Dm
    { bar: 2, sub: 2, midi: 74, dur: 0.45 }, // D5
    { bar: 2, sub: 4, midi: 69, dur: 0.6 }, // A4
    { bar: 2, sub: 6, midi: 72, dur: 0.8 }, // C5
    { bar: 3, sub: 0, midi: 71, dur: 0.9 }, // B4 over E
    { bar: 3, sub: 3, midi: 68, dur: 0.45 }, // G#4
    { bar: 3, sub: 5, midi: 64, dur: 0.45 }, // E4
    { bar: 3, sub: 6, midi: 68, dur: 0.85 }, // G#4
  ],
  padCutoff: 820,
  toneBase: 2850,
  toneSweep: 1900,
});

/* --------------------------------------------------------------------------
   Station 2 — COAST RADIO
   Bright major loop: C | G | Am | F — slower and easy-going.
   -------------------------------------------------------------------------- */

const COAST = makeTrack({
  name: 'COAST RADIO',
  bpm: 94,
  bars: [
    { bass: 48, pad: [60, 64, 67, 72], arp: [72, 76, 79, 84] }, // C
    { bass: 43, pad: [55, 59, 62, 67], arp: [67, 71, 74, 79] }, // G
    { bass: 45, pad: [57, 60, 64, 69], arp: [69, 72, 76, 81] }, // Am
    { bass: 41, pad: [53, 57, 60, 65], arp: [65, 69, 72, 77] }, // F
  ],
  arpPattern: [0, 1, 2, 3, 2, 3, 1, 2],
  bassOffsets: [0, 0, 0, 7, 0, 0, 12, 0],
  bassAccent: 0.42,
  bassLevel: 0.3,
  kick: [0.95, 0, 0, 0, 0.78, 0, 0, 0],
  snare: [0, 0, 0.55, 0, 0, 0, 0.72, 0],
  hat: [0.2, 0.72, 0.2, 0.62, 0.2, 0.72, 0.2, 0.62],
  leadEvery: 2,
  leadFirstLoop: 1,
  lead: [
    { bar: 1, sub: 0, midi: 79, dur: 0.9 }, // G5 over G
    { bar: 1, sub: 3, midi: 74, dur: 0.45 }, // D5
    { bar: 1, sub: 5, midi: 76, dur: 0.45 }, // E5
    { bar: 1, sub: 6, midi: 74, dur: 0.85 }, // D5
    { bar: 2, sub: 0, midi: 76, dur: 0.7 }, // E5 over Am
    { bar: 2, sub: 2, midi: 72, dur: 0.45 }, // C5
    { bar: 2, sub: 4, midi: 74, dur: 0.7 }, // D5
    { bar: 2, sub: 6, midi: 72, dur: 0.85 }, // C5
    { bar: 3, sub: 0, midi: 72, dur: 0.7 }, // C5 over F
    { bar: 3, sub: 2, midi: 69, dur: 0.45 }, // A4
    { bar: 3, sub: 4, midi: 72, dur: 0.7 }, // C5
    { bar: 3, sub: 6, midi: 76, dur: 0.85 }, // E5
  ],
  padCutoff: 1250,
  toneBase: 3050,
  toneSweep: 1500,
});

/* --------------------------------------------------------------------------
   Station list
   -------------------------------------------------------------------------- */

export const MUSIC_TRACKS = Object.freeze([SUNSET, NIGHT, COAST]);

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

    // Radio station state. `_trackIdx` is the requested station and
    // `_activeTrackIdx` is the one the sequencer is playing right now; a live
    // switch takes effect on the next bar boundary.
    this._trackIdx = 0;
    this._activeTrackIdx = 0;
    this._stepOffset = 0;

    this.volume = 1;
    this.muted = false;
    this.paused = false;
    this.intensity = 0;
    this.running = false;
  }

  get supported() {
    return typeof window !== 'undefined' && !!(window.AudioContext || window.webkitAudioContext);
  }

  /* ------------------------------------------------------------ station API */

  get trackCount() {
    return MUSIC_TRACKS.length;
  }

  /** Requested station index (applied at the next bar while playing). */
  get trackIndex() {
    return this._trackIdx;
  }

  get trackName() {
    return MUSIC_TRACKS[this._trackIdx].name;
  }

  get trackNames() {
    return MUSIC_TRACKS.map((t) => t.name);
  }

  _track() {
    return MUSIC_TRACKS[this._activeTrackIdx] || MUSIC_TRACKS[0];
  }

  /**
   * Choose a radio station (wraps around). Safe before init, before start or
   * while stopped. While playing, the switch lands cleanly on the next bar.
   * Returns the new station index.
   */
  setTrack(index) {
    const n = MUSIC_TRACKS.length;
    let i = Math.floor(Number(index) || 0);
    i = ((i % n) + n) % n;
    this._trackIdx = i;
    if (!this.running || !this.ctx) {
      this._activeTrackIdx = i;
      this._stepOffset = 0;
      this._syncTrackSound();
      return i;
    }
    // If the next unscheduled step is already a bar start, switch right away.
    if (this._nextStep % BAR_STEPS === 0) this._applyPendingTrack();
    return i;
  }

  nextTrack() {
    return this.setTrack(this._trackIdx + 1);
  }

  _applyPendingTrack() {
    const n = MUSIC_TRACKS.length;
    const next = ((this._trackIdx % n) + n) % n;
    if (next === this._activeTrackIdx) return;
    this._activeTrackIdx = next;
    // Make the upcoming bar the first bar (loop 0) of the new station.
    const len = BAR_STEPS * (MUSIC_TRACKS[next].bars.length || TRACK_BARS);
    this._stepOffset = (((-this._nextStep) % len) + len) % len;
    this._syncTrackSound();
  }

  _syncTrackSound() {
    if (!this.ctx) return;
    const tr = this._track();
    if (this._nodes && this._nodes.delay) {
      try {
        this._nodes.delay.delayTime.setTargetAtTime(tr.step * 1.5, this.ctx.currentTime, 0.05);
      } catch (err) {
        // Older engines without AudioParam methods: ignore.
      }
    }
    if (this.tone) {
      const freq = tr.toneBase + this.intensity * tr.toneSweep;
      this.tone.frequency.setTargetAtTime(freq, this.ctx.currentTime, 0.2);
    }
  }

  /* ------------------------------------------------------------------ setup */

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

      // Feedback delay (dotted eighth) for pad, arp, bass and lead.
      const echoSend = ctx.createGain();
      echoSend.gain.value = 0.38;
      const delay = ctx.createDelay(1.2);
      delay.delayTime.value = this._track().step * 1.5;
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
      this._syncTrackSound();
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
        this._activeTrackIdx = this._trackIdx;
        this._stepOffset = 0;
        this._syncTrackSound();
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
    this._activeTrackIdx = this._trackIdx;
    this._stepOffset = 0;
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
      const tr = this._track();
      const freq = tr.toneBase + this.intensity * tr.toneSweep;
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
      const bar = BAR_STEPS * TRACK_BARS;
      this._nextStep = Math.ceil((this._nextStep + 0.001) / bar) * bar;
      this._nextTime = now + 0.07;
    }
    let guard = 0;
    while (this._nextTime < now + 0.16 && guard < 12) {
      // A requested station change lands on the next bar boundary.
      if (this._nextStep % BAR_STEPS === 0 && this._activeTrackIdx !== this._trackIdx) {
        this._applyPendingTrack();
      }
      this._scheduleStep(this._nextStep, this._nextTime);
      this._nextStep += 1;
      this._nextTime += this._track().step;
      guard += 1;
    }
  }

  _scheduleStep(step, t) {
    const tr = this._track();
    const eff = step + this._stepOffset;
    const barCount = tr.bars.length || TRACK_BARS;
    const bar = Math.floor(eff / BAR_STEPS) % barCount;
    const sub = ((eff % BAR_STEPS) + BAR_STEPS) % BAR_STEPS;
    const loop = Math.floor(eff / (BAR_STEPS * barCount));
    const chord = tr.bars[bar];

    // Pad: one chord per bar, slow attack and release so it washes over.
    if (sub === 0) this._pad(chord.pad, t, tr.beat * 4 + 0.5, tr);
    // Bass: rolling eighth notes, accent on beats 1 and 3.
    this._bass(chord.bass, sub, t, tr);
    // Arp: gentle pluck pattern from the station's arpeggio.
    this._arp(chord.arp[tr.arpPattern[sub]], sub, t);
    // Drums from the station's 8-step patterns.
    if (tr.kick[sub] > 0) this._kick(t, tr.kick[sub]);
    if (tr.snare[sub] > 0) this._snare(t, tr.snare[sub]);
    if (tr.hat[sub] > 0) this._hat(t, tr.hat[sub]);
    // Lead motif: every N loops, starting on the station's first lead loop.
    if (loop % tr.leadEvery === tr.leadFirstLoop) {
      const ev = tr.leadMap.get(`${bar}:${sub}`);
      if (ev) this._lead(ev.midi, ev.dur * tr.beat, t);
    }
  }

  /* ------------------------------------------------------------------------
     Instruments — target buses: this.preTone (with echo) or this.tone (drums)
     ------------------------------------------------------------------------ */

  _pad(notes, t, dur, tr = null) {
    const ctx = this.ctx;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.085, t + 0.75);
    g.gain.setValueAtTime(0.085, t + Math.max(0.1, dur - 0.9));
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = (tr && tr.padCutoff) || 950;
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

  _bass(root, sub, t, tr = null) {
    const ctx = this.ctx;
    const accent = sub % 4 === 0;
    const offsets = (tr && tr.bassOffsets) || [0, 0, 0, 7, 0, 0, 12, 7];
    const stepDur = (tr && tr.step) || 0.3;
    const midi = root + (offsets[sub] || 0);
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
    const accentPeak = (tr && tr.bassAccent) || 0.5;
    const normalPeak = (tr && tr.bassLevel) || 0.34;
    const peak = accent ? accentPeak : normalPeak;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(peak, t + 0.012);
    g.gain.exponentialRampToValueAtTime(peak * 0.62, t + 0.1);
    g.gain.exponentialRampToValueAtTime(0.0001, t + stepDur * 0.95);
    const sg = ctx.createGain();
    sg.gain.value = 0.6;
    osc.connect(lp);
    sub_osc.connect(sg);
    sg.connect(lp);
    lp.connect(g);
    g.connect(this.preTone);
    osc.start(t);
    sub_osc.start(t);
    osc.stop(t + stepDur);
    sub_osc.stop(t + stepDur);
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
