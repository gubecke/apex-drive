/**
 * APEX DRIVE — progression store.
 *
 * Self-contained, DOM-free state for style points, unlockable premium paint
 * finishes and achievements. main.js owns all UI; this module only keeps the
 * numbers and tells main what changed.
 *
 * Style points flow:
 *   - main calls `progress.addStyle(points, reason)` whenever drift points are
 *     banked (and can add finish bonuses). That both accumulates the spendable
 *     `styleBank` and feeds the lifetime total used by achievements.
 *   - The garage shows `progress.getPaintCatalog()` after the stock swatches.
 *     A locked swatch calls `progress.buyPaint(id)`; on `{ ok: true }` main
 *     selects the paint (index = stockCount + catalogIndex).
 *   - `progress.record(event, payload)` reports gameplay events and returns
 *     `{ unlocked, bank }`; main toasts each unlocked achievement.
 *
 * Supported `record()` events:
 *   'race'     { mode: 'timeAttack' | 'duel', time, medal: 'gold' | 'silver'
 *                | 'bronze' | 'finisher', newBest, style, won }
 *   'cup'      { won, champion }          // cup round finished / cup won
 *   'free'     { }                        // free roam session started
 *   'drift'    { points }                 // one banked drift combo
 *   'coin'     { collected, total }       // sun coin picked up (counts are totals so far)
 *   'zone'     { id, score, total }       // drift zone cleared, total = number of zones
 *   'trap'     { id, speedKmh, grade }    // grade: 'gold' | 'silver' | 'bronze' | 'run'
 *   'delivery' { }                        // free roam delivery run completed
 *   'photo'    { }                        // free roam photo taken
 *   'gamepad'  { }                        // first gamepad input seen
 *   Purchases are reported internally by `buyPaint(id)` and `buyUpgrade(carId, id)`.
 */

export const PROGRESS_STORAGE_KEY = 'apexdrive.progress.v1';
export const PROGRESS_VERSION = 1;

/**
 * Car upgrades bought with style points. Each car has its own levels.
 * Levels change the physics spec through applyUpgrades(spec, levels).
 */
export const UPGRADE_MAX_LEVEL = 3;
export const UPGRADES = [
  { id: 'engine', name: 'ENGINE', desc: 'More torque', costs: [450, 900, 1600] },
  { id: 'tyres', name: 'TYRES', desc: 'More grip', costs: [400, 800, 1400] },
  { id: 'brakes', name: 'BRAKES', desc: 'Stronger brakes', costs: [350, 700, 1200] },
];

const UPGRADE_BY_ID = new Map(UPGRADES.map((u) => [u.id, u]));

export function emptyUpgrades() {
  return { engine: 0, tyres: 0, brakes: 0 };
}

/**
 * Effective physics spec for a car with its upgrade levels. Returns the same
 * object when nothing is installed. Never changes the base CAR_SPECS entry.
 */
export function applyUpgrades(spec, levels) {
  const lv = levels || {};
  const engine = Math.max(0, Math.min(UPGRADE_MAX_LEVEL, Math.floor(Number(lv.engine) || 0)));
  const tyres = Math.max(0, Math.min(UPGRADE_MAX_LEVEL, Math.floor(Number(lv.tyres) || 0)));
  const brakes = Math.max(0, Math.min(UPGRADE_MAX_LEVEL, Math.floor(Number(lv.brakes) || 0)));
  if (!engine && !tyres && !brakes) return spec;
  const out = { ...spec, stats: { ...spec.stats }, upgradeLevels: { engine, tyres, brakes } };
  if (engine) {
    out.maxTorque = Math.round(spec.maxTorque * (1 + 0.06 * engine));
    out.stats.power = Math.min(100, Math.round(spec.stats.power + engine * 4));
  }
  if (tyres) {
    out.gripFront = spec.gripFront * (1 + 0.05 * tyres);
    out.gripRear = spec.gripRear * (1 + 0.05 * tyres);
    out.stats.grip = Math.min(100, Math.round(spec.stats.grip + tyres * 4));
  }
  if (brakes) {
    out.brakeForce = spec.brakeForce * (1 + 0.07 * brakes);
    out.stats.drift = Math.min(100, Math.round(spec.stats.drift + brakes * 2));
  }
  return out;
}

/**
 * Premium finishes. The car paint system renders a single flat colour per
 * paint, so each entry is a striking hex that reads differently from the five
 * stock colours of every car. Costs are in style points: one good drift lap
 * banks several hundred, so the first finish is a couple of laps away.
 */
export const PREMIUM_PAINTS = [
  { id: 'oro', name: 'Tramonto Oro', hex: 0xf0b13a, cost: 1200 },
  { id: 'cromo', name: 'Cromo Argento', hex: 0xb8c4d4, cost: 2200 },
  { id: 'notte', name: 'Inchiostro Notte', hex: 0x14161e, cost: 3000 },
  { id: 'perla', name: 'Perla Rosata', hex: 0xf2c8cf, cost: 4200 },
];

/**
 * Achievements. `styleReward` is added to the style bank (and lifetime total)
 * the moment the achievement unlocks. `test(state)` runs after each event or
 * `addStyle()` call. Order here is also the order used for toasts/reporting.
 */
export const ACHIEVEMENTS = [
  {
    id: 'first_finish',
    name: 'FIRST LIGHT',
    desc: 'Finish a Time Attack run.',
    styleReward: 200,
    test: (s) => s.stats.timeAttackFinishes >= 1,
  },
  {
    id: 'gold_medal',
    name: 'GOLDEN HOUR',
    desc: 'Earn a gold medal on any circuit.',
    styleReward: 500,
    test: (s) => s.stats.medals.gold >= 1,
  },
  {
    id: 'new_best',
    name: 'RECORD BREAKER',
    desc: 'Set a new personal best time.',
    styleReward: 150,
    test: (s) => s.stats.newBests >= 1,
  },
  {
    id: 'drift_500',
    name: 'SIDEWAYS',
    desc: 'Bank 500 drift style points in total.',
    styleReward: 100,
    test: (s) => s.stats.driftTotal >= 500,
  },
  {
    id: 'drift_2000',
    name: 'DRIFT KING',
    desc: 'Bank 2,000 drift style points in total.',
    styleReward: 250,
    test: (s) => s.stats.driftTotal >= 2000,
  },
  {
    id: 'style_5000',
    name: 'STYLE ICON',
    desc: 'Earn 5,000 style points in total.',
    styleReward: 400,
    test: (s) => s.styleLifetime >= 5000,
  },
  {
    id: 'first_buy',
    name: 'FRESH PAINT',
    desc: 'Buy a premium paint finish in the garage.',
    styleReward: 100,
    test: (s) => s.ownedPaints.length >= 1,
  },
  {
    id: 'big_spender',
    name: 'BIG SPENDER',
    desc: 'Spend 2,000 style points in the paint shop.',
    styleReward: 200,
    test: (s) => s.stats.spent >= 2000,
  },
  {
    id: 'first_coin',
    name: 'BEACHCOMBER',
    desc: 'Collect your first sun coin in Free Roam.',
    styleReward: 50,
    test: (s) => s.stats.coins >= 1,
  },
  {
    id: 'all_coins',
    name: 'SUNSET COLLECTOR',
    desc: 'Collect every sun coin on the island.',
    styleReward: 500,
    test: (s) => s.stats.coinsTotal > 0 && s.stats.coins >= s.stats.coinsTotal,
  },
  {
    id: 'zone_clear',
    name: 'ZONE MASTER',
    desc: 'Clear every drift zone in Free Roam.',
    styleReward: 300,
    test: (s) => s.stats.zonesTotal > 0 && Object.keys(s.stats.zones).length >= s.stats.zonesTotal,
  },
  {
    id: 'trap_gold',
    name: 'FLAT OUT',
    desc: 'Set a gold result in a speed trap.',
    styleReward: 100,
    test: (s) => s.stats.trapGolds >= 1,
  },
  {
    id: 'duel_win',
    name: 'RIVAL BREAKER',
    desc: 'Beat the rival in a duel.',
    styleReward: 300,
    test: (s) => s.stats.wins >= 1,
  },
  {
    id: 'gamepad',
    name: 'FULL ANALOG',
    desc: 'Drive with a gamepad.',
    styleReward: 50,
    test: (s) => s.stats.gamepad === true,
  },
  {
    id: 'cup_champion',
    name: 'CUP CHAMPION',
    desc: 'Win a championship cup.',
    styleReward: 800,
    test: (s) => s.stats.cupsWon >= 1,
  },
  {
    id: 'courier',
    name: 'COURIER',
    desc: 'Complete a delivery run in Free Roam.',
    styleReward: 150,
    test: (s) => s.stats.deliveries >= 1,
  },
  {
    id: 'postcard',
    name: 'POSTCARD',
    desc: 'Take a photo at a photo spot.',
    styleReward: 150,
    test: (s) => s.stats.photos >= 1,
  },
  {
    id: 'tuner',
    name: 'TUNER',
    desc: 'Buy a car upgrade in the garage.',
    styleReward: 100,
    test: (s) => s.stats.upgradesBought >= 1,
  },
];

const ACHIEVEMENT_BY_ID = new Map(ACHIEVEMENTS.map((a) => [a.id, a]));
const PAINT_BY_ID = new Map(PREMIUM_PAINTS.map((p) => [p.id, p]));

/** Returns localStorage when available, else null. Never throws. */
export function defaultStorage() {
  try {
    if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
  } catch (err) {
    // Private mode or blocked storage.
  }
  return null;
}

function toInt(value, fallback = 0) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.floor(n);
}

function toTime(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.round(n * 1000) / 1000;
}

function clampMedalCounts(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    gold: toInt(src.gold),
    silver: toInt(src.silver),
    bronze: toInt(src.bronze),
    finisher: toInt(src.finisher),
  };
}

function clampNumberMap(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const key of Object.keys(raw).slice(0, 64)) {
    const n = Number(raw[key]);
    if (Number.isFinite(n) && n > 0) out[String(key).slice(0, 40)] = Math.round(n * 100) / 100;
  }
  return out;
}

function defaultStats() {
  return {
    races: 0,
    timeAttackFinishes: 0,
    duels: 0,
    wins: 0,
    cups: 0,
    cupsWon: 0,
    newBests: 0,
    freeRuns: 0,
    bestTime: null,
    medals: { gold: 0, silver: 0, bronze: 0, finisher: 0 },
    driftBest: 0,
    driftTotal: 0,
    coins: 0,
    coinsTotal: 0,
    zones: {},
    zonesTotal: 0,
    traps: {},
    trapGolds: 0,
    deliveries: 0,
    photos: 0,
    spent: 0,
    upgradesBought: 0,
    gamepad: false,
  };
}

function defaultState() {
  return {
    v: PROGRESS_VERSION,
    styleBank: 0,
    styleLifetime: 0,
    ownedPaints: [],
    upgrades: {},
    achievements: {},
    stats: defaultStats(),
  };
}

function cleanUpgradeLevels(raw) {
  const out = emptyUpgrades();
  if (!raw || typeof raw !== 'object') return out;
  for (const id of Object.keys(out)) {
    out[id] = Math.max(0, Math.min(UPGRADE_MAX_LEVEL, toInt(raw[id])));
  }
  return out;
}

function sanitizeState(raw) {
  const base = defaultState();
  if (!raw || typeof raw !== 'object') return base;

  base.styleBank = toInt(raw.styleBank ?? raw.style);
  base.styleLifetime = Math.max(base.styleBank, toInt(raw.styleLifetime ?? raw.styleTotal));

  if (Array.isArray(raw.ownedPaints)) {
    base.ownedPaints = [...new Set(raw.ownedPaints.filter((id) => PAINT_BY_ID.has(id)))];
  }

  if (raw.achievements && typeof raw.achievements === 'object') {
    for (const id of Object.keys(raw.achievements)) {
      if (ACHIEVEMENT_BY_ID.has(id) && raw.achievements[id]) {
        base.achievements[id] = typeof raw.achievements[id] === 'number' ? raw.achievements[id] : Date.now();
      }
    }
  }

  if (raw.upgrades && typeof raw.upgrades === 'object') {
    for (const carId of Object.keys(raw.upgrades).slice(0, 16)) {
      const lv = cleanUpgradeLevels(raw.upgrades[carId]);
      if (lv.engine || lv.tyres || lv.brakes) base.upgrades[String(carId).slice(0, 24)] = lv;
    }
  }

  const rs = raw.stats && typeof raw.stats === 'object' ? raw.stats : {};
  const st = base.stats;
  st.races = toInt(rs.races);
  st.timeAttackFinishes = toInt(rs.timeAttackFinishes);
  st.duels = toInt(rs.duels);
  st.wins = toInt(rs.wins);
  st.cups = toInt(rs.cups);
  st.cupsWon = toInt(rs.cupsWon);
  st.newBests = toInt(rs.newBests);
  st.freeRuns = toInt(rs.freeRuns);
  st.bestTime = toTime(rs.bestTime);
  st.medals = clampMedalCounts(rs.medals);
  st.driftBest = toInt(rs.driftBest);
  st.driftTotal = toInt(rs.driftTotal);
  st.coins = toInt(rs.coins);
  st.coinsTotal = toInt(rs.coinsTotal);
  st.zones = clampNumberMap(rs.zones);
  st.zonesTotal = toInt(rs.zonesTotal);
  st.traps = clampNumberMap(rs.traps);
  st.trapGolds = toInt(rs.trapGolds);
  st.deliveries = toInt(rs.deliveries);
  st.photos = toInt(rs.photos);
  st.spent = toInt(rs.spent);
  st.upgradesBought = toInt(rs.upgradesBought);
  st.gamepad = rs.gamepad === true;
  return base;
}

/**
 * Persistent progression: spendable style bank, owned premium paints,
 * achievement unlocks and lifetime stats.
 */
export class ProgressStore {
  constructor({ storage = defaultStorage() } = {}) {
    this.storage = storage || null;
    this.state = defaultState();
    this.load();
  }

  /* ---------------------------------------------------------------- getters */

  get styleBank() {
    return this.state.styleBank;
  }

  get styleLifetime() {
    return this.state.styleLifetime;
  }

  get ownedPaints() {
    return [...this.state.ownedPaints];
  }

  get achievementsUnlocked() {
    return { ...this.state.achievements };
  }

  get stats() {
    return this.getState().stats;
  }

  getState() {
    return JSON.parse(JSON.stringify(this.state));
  }

  /* ------------------------------------------------------------ persistence */

  load() {
    const base = defaultState();
    if (!this.storage) {
      this.state = base;
      return this.state;
    }
    try {
      const raw = this.storage.getItem(PROGRESS_STORAGE_KEY);
      if (!raw) {
        this.state = base;
        return this.state;
      }
      this.state = sanitizeState(JSON.parse(raw));
    } catch (err) {
      this.state = base;
    }
    return this.state;
  }

  save() {
    if (!this.storage) return false;
    try {
      this.storage.setItem(PROGRESS_STORAGE_KEY, JSON.stringify(this.state));
      return true;
    } catch (err) {
      // Private mode or full storage: keep the in-memory state.
      return false;
    }
  }

  reset() {
    this.state = defaultState();
    this.save();
    return this.getState();
  }

  /* ------------------------------------------------------- achievements */

  /**
   * Checks every locked achievement and grants rewards for new unlocks.
   * Returns the list of newly unlocked entries (with `styleReward`).
   */
  _checkAchievements() {
    const unlocked = [];
    const now = Date.now();
    for (const def of ACHIEVEMENTS) {
      if (this.state.achievements[def.id]) continue;
      let passed = false;
      try {
        passed = !!def.test(this.state);
      } catch (err) {
        passed = false;
      }
      if (!passed) continue;
      this.state.achievements[def.id] = now;
      const reward = toInt(def.styleReward);
      if (reward > 0) {
        this.state.styleBank += reward;
        this.state.styleLifetime += reward;
      }
      unlocked.push({ id: def.id, name: def.name, desc: def.desc, styleReward: reward });
    }
    // Rewards might satisfy another reward-based achievement in the same pass
    // (for example spending on a paint can unlock two at once). The loop above
    // already tests against live state, so a second pass is only needed when
    // an earlier reward changes a later condition; keep it simple and safe.
    if (unlocked.length > 0) this.save();
    return unlocked;
  }

  /**
   * Adds earned style points to the spendable bank and the lifetime total.
   * Non-positive / invalid values are ignored. Returns
   * `{ added, bank, lifetime, unlocked }`.
   */
  addStyle(points, reason = '') {
    const added = toInt(points);
    if (added <= 0) {
      return { added: 0, bank: this.state.styleBank, lifetime: this.state.styleLifetime, unlocked: [], reason };
    }
    this.state.styleBank += added;
    this.state.styleLifetime += added;
    const unlocked = this._checkAchievements();
    this.save();
    return { added, bank: this.state.styleBank, lifetime: this.state.styleLifetime, unlocked, reason };
  }

  /* ---------------------------------------------------------------- paints */

  ownsPaint(id) {
    return this.state.ownedPaints.includes(id);
  }

  canBuyPaint(id) {
    const paint = PAINT_BY_ID.get(id);
    if (!paint) return false;
    return !this.ownsPaint(id) && this.state.styleBank >= paint.cost;
  }

  /** Premium paints with ownership and affordability flags for the garage UI. */
  getPaintCatalog() {
    return PREMIUM_PAINTS.map((paint) => ({
      ...paint,
      owned: this.ownsPaint(paint.id),
      affordable: this.state.styleBank >= paint.cost,
    }));
  }

  /**
   * Buys a premium paint with style points.
   * Returns `{ ok, reason?, bank, paint?, unlocked? }` where reason is one of
   * 'unknown' | 'owned' | 'poor'. `missing` gives the points still needed.
   */
  buyPaint(id) {
    const paint = PAINT_BY_ID.get(id);
    if (!paint) {
      return { ok: false, reason: 'unknown', bank: this.state.styleBank };
    }
    if (this.ownsPaint(id)) {
      return { ok: false, reason: 'owned', bank: this.state.styleBank, paint };
    }
    if (this.state.styleBank < paint.cost) {
      return {
        ok: false,
        reason: 'poor',
        bank: this.state.styleBank,
        missing: paint.cost - this.state.styleBank,
        paint,
      };
    }
    this.state.styleBank -= paint.cost;
    this.state.stats.spent += paint.cost;
    this.state.ownedPaints.push(id);
    const unlocked = this._checkAchievements();
    this.save();
    return { ok: true, bank: this.state.styleBank, paint, unlocked };
  }

  /* -------------------------------------------------------------- upgrades */

  /** Upgrade levels for one car: { engine, tyres, brakes } each 0..3. */
  getUpgrades(carId) {
    const src = this.state.upgrades[String(carId)];
    return cleanUpgradeLevels(src);
  }

  /** All upgrade options for one car with level, next cost and affordability. */
  getUpgradeCatalog(carId) {
    const lv = this.getUpgrades(carId);
    return UPGRADES.map((u) => {
      const level = lv[u.id] || 0;
      const maxed = level >= UPGRADE_MAX_LEVEL;
      const cost = maxed ? null : u.costs[Math.min(level, u.costs.length - 1)];
      return {
        ...u,
        level,
        maxed,
        cost,
        maxLevel: UPGRADE_MAX_LEVEL,
        affordable: !maxed && this.state.styleBank >= cost,
      };
    });
  }

  /**
   * Buys the next level of one upgrade for a car.
   * Returns `{ ok, reason?, bank, upgrade?, level?, missing?, unlocked? }` with
   * reason 'unknown' | 'max' | 'poor'.
   */
  buyUpgrade(carId, upgradeId) {
    const def = UPGRADE_BY_ID.get(upgradeId);
    const key = String(carId || '').slice(0, 24);
    if (!def || !key) return { ok: false, reason: 'unknown', bank: this.state.styleBank };
    const lv = this.getUpgrades(key);
    const level = lv[upgradeId] || 0;
    if (level >= UPGRADE_MAX_LEVEL) return { ok: false, reason: 'max', bank: this.state.styleBank, upgrade: def, level };
    const cost = def.costs[Math.min(level, def.costs.length - 1)];
    if (this.state.styleBank < cost) {
      return { ok: false, reason: 'poor', bank: this.state.styleBank, missing: cost - this.state.styleBank, upgrade: def, level };
    }
    this.state.styleBank -= cost;
    this.state.stats.spent += cost;
    this.state.stats.upgradesBought += 1;
    lv[upgradeId] = level + 1;
    this.state.upgrades[key] = lv;
    const unlocked = this._checkAchievements();
    this.save();
    return { ok: true, bank: this.state.styleBank, upgrade: def, level: level + 1, unlocked };
  }

  /* ---------------------------------------------------------------- events */

  /** Convenience wrapper: reports a finished Time Attack race or Duel. */
  recordRace({ mode = 'timeAttack', time, medal, newBest = false, style = 0, won = false } = {}) {
    return this.record('race', { mode, time, medal, newBest, style, won });
  }

  /** Convenience wrapper: reports a banked drift combo. */
  recordDrift(points) {
    return this.record('drift', { points });
  }

  /** Convenience wrapper: reports a free roam goal (coin, zone or trap). */
  recordGoal(type, payload = {}) {
    return this.record(type, payload);
  }

  /**
   * Records a gameplay event, updates lifetime stats, checks achievements and
   * persists. Returns `{ unlocked: [{ id, name, desc, styleReward }], bank }`.
   */
  record(event, payload = {}) {
    const p = payload && typeof payload === 'object' ? payload : {};
    const st = this.state.stats;
    let dirty = false;

    switch (event) {
      case 'race': {
        const mode = p.mode === 'duel' ? 'duel' : 'timeAttack';
        st.races += 1;
        if (mode === 'duel') {
          st.duels += 1;
          if (p.won) st.wins += 1;
        } else {
          st.timeAttackFinishes += 1;
        }
        if (p.medal && st.medals[p.medal] !== undefined) st.medals[p.medal] += 1;
        if (p.newBest) st.newBests += 1;
        const t = toTime(p.time);
        if (t !== null && (st.bestTime === null || t < st.bestTime)) st.bestTime = t;
        dirty = true;
        break;
      }
      case 'free': {
        st.freeRuns += 1;
        dirty = true;
        break;
      }
      case 'cup': {
        st.cups += 1;
        if (p.won) st.cupsWon += 1;
        dirty = true;
        break;
      }
      case 'delivery': {
        st.deliveries += 1;
        dirty = true;
        break;
      }
      case 'photo': {
        st.photos += 1;
        dirty = true;
        break;
      }
      case 'drift': {
        const pts = toInt(p.points);
        if (pts > 0) {
          st.driftTotal += pts;
          if (pts > st.driftBest) st.driftBest = pts;
          dirty = true;
        }
        break;
      }
      case 'coin': {
        const collected = toInt(p.collected);
        const total = toInt(p.total);
        st.coins = Math.max(st.coins, collected);
        if (total > st.coinsTotal) st.coinsTotal = total;
        dirty = true;
        break;
      }
      case 'zone': {
        const id = p.id !== undefined && p.id !== null ? String(p.id).slice(0, 40) : '';
        const score = toInt(p.score);
        const total = toInt(p.total);
        if (id) {
          st.zones[id] = Math.max(st.zones[id] || 0, score);
          dirty = true;
        }
        if (total > st.zonesTotal) {
          st.zonesTotal = total;
          dirty = true;
        }
        break;
      }
      case 'trap': {
        const id = p.id !== undefined && p.id !== null ? String(p.id).slice(0, 40) : '';
        const speed = Number(p.speedKmh);
        if (id && Number.isFinite(speed) && speed > 0) {
          st.traps[id] = Math.max(st.traps[id] || 0, Math.round(speed * 10) / 10);
          dirty = true;
        }
        if (p.grade === 'gold') {
          st.trapGolds += 1;
          dirty = true;
        }
        break;
      }
      case 'gamepad': {
        if (!st.gamepad) {
          st.gamepad = true;
          dirty = true;
        }
        break;
      }
      default:
        // Unknown events are ignored so older callers never break.
        break;
    }

    const unlocked = dirty ? this._checkAchievements() : [];
    if (dirty) this.save();
    return { unlocked, bank: this.state.styleBank };
  }
}
