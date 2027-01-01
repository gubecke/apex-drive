// Local weekly challenge for APEX DRIVE.
//
// Pure data + helpers (no DOM, no localStorage), so it can be tested in Node.
// A challenge is deterministic for one ISO week: one circuit, one car and one
// condition (sunset, night or rain), on a single timed lap. The player's best
// attempts of the week are kept as a small local leaderboard (top 5).

import { CIRCUITS, targetsFor } from './circuits.js';
import { CAR_SPECS } from './carSpecs.js';

export const WEEKLY_CONDITIONS = ['sunset', 'night', 'rain'];
export const WEEKLY_MAX_ATTEMPTS = 5;

const CONDITION_LABELS = {
  sunset: 'SUNSET',
  night: 'NIGHT',
  rain: 'RAIN',
};

/** Human label for a weekly condition. */
export function conditionLabel(cond) {
  return CONDITION_LABELS[cond] || 'SUNSET';
}

function validDate(date) {
  const d = date instanceof Date ? date : new Date(date);
  return Number.isFinite(d.getTime()) ? d : new Date();
}

/** ISO week key in the local calendar, e.g. `2027-W01`. */
export function weeklyKey(date = new Date()) {
  const src = validDate(date);
  // Use the local calendar date, then run the ISO week calculation in UTC so
  // daylight-saving shifts cannot move the result.
  const d = new Date(Date.UTC(src.getFullYear(), src.getMonth(), src.getDate()));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const isoYear = d.getUTCFullYear();
  const yearStart = new Date(Date.UTC(isoYear, 0, 1));
  const week = Math.ceil(((d.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${isoYear}-W${String(week).padStart(2, '0')}`;
}

/** Days left in the current week, counting today (Monday 7 … Sunday 1). */
export function weekDaysLeft(date = new Date()) {
  const d = validDate(date);
  const day = d.getDay(); // 0 = Sunday
  const isoDay = day === 0 ? 7 : day;
  return 8 - isoDay;
}

// Small deterministic hash + PRNG seeded by the weekly key.
function hashString(text) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick(list, rand) {
  return list[Math.min(list.length - 1, Math.floor(rand() * list.length))];
}

/** Deterministic challenge for the ISO week of `date`. */
export function getWeeklyChallenge(date = new Date()) {
  const d = validDate(date);
  const key = weeklyKey(d);
  const rand = mulberry32(hashString(key) || 1);
  const circuit = pick(CIRCUITS, rand);
  const carIndex = Math.min(CAR_SPECS.length - 1, Math.floor(rand() * CAR_SPECS.length));
  const car = CAR_SPECS[carIndex];
  const condition = pick(WEEKLY_CONDITIONS, rand);
  const targets = targetsFor(car, circuit.id);
  const weekNumber = Number(key.slice(-2));
  const isoYear = key.slice(0, 4);
  return {
    key,
    weekLabel: `WEEK ${String(weekNumber).padStart(2, '0')} · ${isoYear}`,
    circuitId: circuit.id,
    circuitName: circuit.name,
    carId: car.id,
    carName: car.name,
    carIndex,
    condition,
    conditionLabel: conditionLabel(condition),
    laps: 1,
    target: Number.isFinite(targets.gold) ? targets.gold : 0,
    daysLeft: weekDaysLeft(d),
  };
}

/** Validate a stored weekly block into the current shape. Never throws. */
export function normalizeWeeklyStore(raw) {
  const base = { v: 1, weekKey: '', bestTime: null, attempts: [] };
  if (!raw || typeof raw !== 'object') return base;
  if (typeof raw.weekKey === 'string' && raw.weekKey.length > 0 && raw.weekKey.length <= 32) {
    base.weekKey = raw.weekKey;
  }
  const seen = [];
  if (Array.isArray(raw.attempts)) {
    for (const item of raw.attempts) {
      if (!item || typeof item !== 'object') continue;
      const time = Number(item.time);
      if (!Number.isFinite(time) || time <= 0) continue;
      const whenRaw = Number(item.when);
      const when = Number.isFinite(whenRaw) && whenRaw > 0 ? Math.floor(whenRaw) : 0;
      seen.push({ time: Math.round(time * 1000) / 1000, when });
    }
  }
  seen.sort((a, b) => a.time - b.time || a.when - b.when);
  base.attempts = seen.slice(0, WEEKLY_MAX_ATTEMPTS);
  base.bestTime = base.attempts.length ? base.attempts[0].time : null;
  return base;
}

/**
 * Add one finished weekly lap time and return what changed.
 * Keeps only the 5 fastest attempts of the week; `rank` is the 1-based place
 * of this attempt among every attempt of the week (it may fall outside the
 * kept top 5).
 */
export function recordWeeklyTime(store, weekKey, time, when = Date.now()) {
  const key = typeof weekKey === 'string' && weekKey.length > 0 && weekKey.length <= 32 ? weekKey : '';
  const current = normalizeWeeklyStore(store);
  const base = { v: 1, weekKey: key, bestTime: null, attempts: [] };
  const sameWeek = !!key && current.weekKey === key;
  const previousBest = sameWeek ? current.bestTime : null;
  const existing = sameWeek ? current.attempts : [];

  const t = Number(time);
  if (!key || !Number.isFinite(t) || t <= 0) {
    const normalized = normalizeWeeklyStore(sameWeek ? current : base);
    return {
      store: normalized,
      rank: 0,
      newBest: false,
      improved: false,
      bestTime: normalized.bestTime,
    };
  }

  const cleanTime = Math.round(t * 1000) / 1000;
  const whenRaw = Number(when);
  const stamp = Number.isFinite(whenRaw) && whenRaw > 0 ? Math.floor(whenRaw) : Date.now();
  const attempt = { time: cleanTime, when: stamp };
  const all = existing.concat([attempt]);
  all.sort((a, b) => a.time - b.time || a.when - b.when);
  const rank = all.indexOf(attempt) + 1;
  const kept = all.slice(0, WEEKLY_MAX_ATTEMPTS);
  const bestTime = kept.length ? kept[0].time : null;
  const newBest = previousBest === null || previousBest === undefined || cleanTime < previousBest;
  const improved = previousBest !== null && previousBest !== undefined && cleanTime < previousBest;
  const next = normalizeWeeklyStore({ v: 1, weekKey: key, attempts: kept });
  return { store: next, rank, newBest, improved, bestTime };
}
