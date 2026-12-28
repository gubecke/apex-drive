// Automatic performance monitor.
//
// Feed it the rendered frame time each frame. During gameplay (active = true)
// it waits for a short warm-up, then looks at the average frame time over a
// rolling window. If the average stays slower than downgradeMs, sample()
// returns 'downgrade' once, so main.js can drop from high to low graphics.
// After firing it rests for cooldownSec before it may report again.
//
// Pure logic with no DOM access so it can be tested in Node.

export const AUTO_PERF_DEFAULTS = {
  warmupSec: 2.0, // ignore the first seconds after reset (shader compile, loading hitches)
  windowSec: 2.2, // rolling window length for the average
  downgradeMs: 38, // slower than ~26 fps triggers a downgrade
  minSamples: 30, // need enough frames before judging (30 x 50 ms = 1.5 s, so the 20 fps clamp case still triggers)
  cooldownSec: 8, // quiet time after a 'downgrade' report
};

// Frames longer than this are treated as stalls (tab switch, debugger pause)
// and never counted.
const STALL_DT_SEC = 0.25;

export class AutoPerfMonitor {
  constructor(options = {}) {
    this.options = { ...AUTO_PERF_DEFAULTS, ...(options || {}) };
    this._samples = [];
    this._sum = 0;
    this._elapsed = 0;
    this._cooldown = 0;
    this._triggerCount = 0;
    this.reset();
  }

  reset() {
    this._samples.length = 0;
    this._sum = 0;
    this._elapsed = 0;
    this._cooldown = 0;
  }

  /** Average frame time in milliseconds over the current window (0 when empty). */
  get averageMs() {
    if (!this._samples.length) return 0;
    return (this._sum / this._samples.length) * 1000;
  }

  /** Current frames per second implied by the window average. */
  get fps() {
    const ms = this.averageMs;
    return ms > 0 ? 1000 / ms : 0;
  }

  get samples() {
    return this._samples.length;
  }

  get triggerCount() {
    return this._triggerCount;
  }

  get cooldownRemaining() {
    return this._cooldown;
  }

  /**
   * Record one rendered frame.
   * @param {number} dtSeconds Frame time in seconds.
   * @param {boolean} active Only frames during active gameplay count.
   * @returns {'downgrade'|null}
   */
  sample(dtSeconds, active = true) {
    const dt = Number(dtSeconds);
    if (!Number.isFinite(dt) || dt <= 0 || dt > STALL_DT_SEC) return null;
    if (!active) {
      // Paused, menu, loading: forget the window so old samples do not count.
      this._samples.length = 0;
      this._sum = 0;
      return null;
    }
    if (this._cooldown > 0) {
      this._cooldown -= dt;
      if (this._cooldown <= 0) this._cooldown = 0;
      return null;
    }
    this._elapsed += dt;
    if (this._elapsed < this.options.warmupSec) return null;

    this._samples.push(dt);
    this._sum += dt;
    // Keep only the newest frames that fit inside the window.
    while (this._samples.length > 1 && this._sum > this.options.windowSec) {
      this._sum -= this._samples.shift();
      if (this._sum < 0) this._sum = 0;
    }
    if (this._samples.length < this.options.minSamples) return null;
    if (this.averageMs <= this.options.downgradeMs) return null;

    // Too slow: report once, then rest for a while.
    this._samples.length = 0;
    this._sum = 0;
    this._cooldown = this.options.cooldownSec;
    this._triggerCount += 1;
    return 'downgrade';
  }
}
