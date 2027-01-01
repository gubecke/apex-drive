// Championship cups for APEX DRIVE.
//
// Each cup is a short series of rounds on different circuits: grid races,
// elimination races, pursuits (rivals start ahead) and one-lap time attacks,
// each with its own light/weather condition. Points go to the first three
// finishers (10 / 6 / 3); a time attack scores by its target time.
// After the last round the driver with the most points wins the cup and takes
// the style reward. Cups unlock in order: finish a cup to open the next one.
//
// Pure data + helpers (no DOM, no Three.js), so it can be tested in Node.

export const CUP_POINTS = [10, 6, 3];
export const AI_NAMES = ['BANDIT', 'VORTEX'];
export const ROUND_TYPES = { race: 'RACE', timeAttack: 'TIME ATTACK', pursuit: 'PURSUIT', elimination: 'ELIMINATION' };
export const CONDITION_LABELS = { sunset: 'SUNSET', night: 'NIGHT', rain: 'RAIN' };

export function roundTypeOf(round) {
  const t = round && round.type;
  return t && ROUND_TYPES[t] ? t : 'race';
}

export function roundConditionOf(round) {
  const c = round && round.condition;
  return c && CONDITION_LABELS[c] ? c : 'sunset';
}

export const CUPS = [
  {
    id: 'riviera',
    name: 'RIVIERA CUP',
    tag: 'STARTER TOUR',
    blurb: 'Four short, friendly races around the coast. The best place to learn the island.',
    accent: '#3fc8e0',
    skill: 'easy',
    reward: { champion: 2500, podium: 1200, finish: 500 },
    rounds: [
      { circuit: 'corsa', laps: 1, type: 'race', condition: 'sunset' },
      { circuit: 'eastcape', laps: 1, type: 'timeAttack', condition: 'sunset' },
      { circuit: 'borgo', laps: 1, type: 'race', condition: 'rain' },
      { circuit: 'marina', laps: 2, type: 'pursuit', condition: 'night' },
    ],
  },
  {
    id: 'coast',
    name: 'COAST CUP',
    tag: 'PRO TOUR',
    blurb: 'Long sweepers, hairpins and cliff roads. Brake early and keep the car clean.',
    accent: '#f0b13a',
    skill: 'normal',
    reward: { champion: 4000, podium: 2000, finish: 800 },
    rounds: [
      { circuit: 'sunset', laps: 1, type: 'race', condition: 'sunset' },
      { circuit: 'beacon', laps: 1, type: 'timeAttack', condition: 'rain' },
      { circuit: 'harbor', laps: 2, type: 'elimination', condition: 'night' },
      { circuit: 'cliffs', laps: 2, type: 'pursuit', condition: 'sunset' },
    ],
  },
  {
    id: 'grand',
    name: 'GRAND CUP',
    tag: 'CHAMPION TOUR',
    blurb: 'The hardest layouts on the island, back to back. Only the champion takes the trophy.',
    accent: '#ff7a3d',
    skill: 'hard',
    reward: { champion: 6000, podium: 3000, finish: 1200 },
    rounds: [
      { circuit: 'oldtown', laps: 1, type: 'elimination', condition: 'sunset' },
      { circuit: 'reverse', laps: 2, type: 'pursuit', condition: 'night' },
      { circuit: 'quattro', laps: 2, type: 'timeAttack', condition: 'rain' },
      { circuit: 'gp', laps: 2, type: 'race', condition: 'sunset' },
    ],
  },
];

export function getCup(id) {
  return CUPS.find((c) => c.id === id) || CUPS[0];
}

export function getCupIndex(id) {
  const i = CUPS.findIndex((c) => c.id === id);
  return i < 0 ? 0 : i;
}

/** Rival skill of a cup: 'easy', 'normal' or 'hard'. */
export function cupSkill(cupOrId) {
  const cup = typeof cupOrId === 'string' ? getCup(cupOrId) : cupOrId;
  return cup && ['easy', 'normal', 'hard'].includes(cup.skill) ? cup.skill : 'normal';
}

/** Points for a finishing position (1-based). Positions past third score nothing. */
export function pointsForPos(pos) {
  const i = Math.floor(Number(pos)) - 1;
  if (!Number.isFinite(i) || i < 0 || i >= CUP_POINTS.length) return 0;
  return CUP_POINTS[i];
}

export function emptyCupSave() {
  return { v: 1, cups: {} };
}

function cleanRound(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const pos = Math.floor(Number(raw.pos));
  if (!Number.isFinite(pos) || pos < 1 || pos > 3) return null;
  const time = Number(raw.time);
  const aiRaw = Array.isArray(raw.ai) ? raw.ai : [0, 0];
  const ai = [0, 1].map((i) => {
    const n = Math.floor(Number(aiRaw[i]));
    return Number.isFinite(n) && n >= 0 && n <= 10 ? n : 0;
  });
  return {
    pos,
    points: Number.isFinite(Number(raw.points)) ? Math.max(0, Math.min(10, Math.floor(Number(raw.points)))) : pointsForPos(pos),
    time: Number.isFinite(time) && time > 0 ? Math.round(time * 1000) / 1000 : 0,
    ai,
  };
}

/** Validate a saved cup object into the current shape. Never throws. */
export function normalizeCupSave(raw) {
  const base = emptyCupSave();
  if (!raw || typeof raw !== 'object' || !raw.cups || typeof raw.cups !== 'object') return base;
  for (const cup of CUPS) {
    const src = raw.cups[cup.id];
    if (!src || typeof src !== 'object') continue;
    const rounds = new Array(cup.rounds.length).fill(null);
    if (Array.isArray(src.rounds)) {
      for (let i = 0; i < cup.rounds.length; i++) rounds[i] = cleanRound(src.rounds[i]);
    }
    if (rounds.some(Boolean) || src.rewarded) {
      base.cups[cup.id] = { rounds, rewarded: !!src.rewarded };
    }
  }
  return base;
}

export function getCupEntry(save, cupId) {
  const cup = getCup(cupId);
  const src = save && save.cups ? save.cups[cupId] : null;
  const rounds = new Array(cup.rounds.length).fill(null);
  if (src && Array.isArray(src.rounds)) {
    for (let i = 0; i < cup.rounds.length; i++) rounds[i] = cleanRound(src.rounds[i]);
  }
  return { rounds, rewarded: !!(src && src.rewarded) };
}

/** Next round still without a result, or -1 when every round is done. */
export function nextRoundIndex(entry) {
  if (!entry || !Array.isArray(entry.rounds)) return 0;
  const i = entry.rounds.findIndex((r) => !r);
  return i;
}

/** Standings, completion and reward state for one cup. */
export function cupProgress(cupOrId, entryIn) {
  const cup = typeof cupOrId === 'string' ? getCup(cupOrId) : cupOrId;
  const entry = entryIn || { rounds: new Array(cup.rounds.length).fill(null), rewarded: false };
  let you = 0;
  const ai = [0, 0];
  let done = 0;
  let bestPos = 4;
  for (const r of entry.rounds) {
    if (!r) continue;
    done += 1;
    you += r.points;
    ai[0] += r.ai[0] || 0;
    ai[1] += r.ai[1] || 0;
    if (r.pos < bestPos) bestPos = r.pos;
  }
  const total = cup.rounds.length;
  const complete = done >= total;
  const standings = [
    { id: 'you', name: 'YOU', points: you, player: true },
    { id: 'ai0', name: AI_NAMES[0], points: ai[0], player: false },
    { id: 'ai1', name: AI_NAMES[1], points: ai[1], player: false },
  ].sort((a, b) => b.points - a.points || (a.player ? -1 : b.player ? 1 : 0));
  const rank = 1 + ai.filter((p) => p > you).length;
  const champion = complete && rank === 1;
  const rewardForRank = rank === 1 ? cup.reward.champion : rank === 2 ? cup.reward.podium : cup.reward.finish;
  return {
    cup,
    entry,
    done,
    total,
    complete,
    points: you,
    aiPoints: ai,
    standings,
    rank,
    champion,
    bestPos,
    rewardForRank,
  };
}

/** A cup is open when it is the first one or the cup before it is complete. */
export function isCupUnlocked(save, cupIndex) {
  if (cupIndex <= 0) return true;
  const prev = CUPS[cupIndex - 1];
  if (!prev) return true;
  const entry = getCupEntry(save, prev.id);
  return cupProgress(prev, entry).complete;
}

/**
 * Store one round result and return what changed.
 * Keeps the best result for the round (more points, then faster time).
 */
export function recordCupRound(save, cupId, roundIndex, { pos, time = 0, aiPositions = [2, 3] } = {}) {
  const cup = getCup(cupId);
  const idx = Math.max(0, Math.min(cup.rounds.length - 1, Math.floor(roundIndex)));
  if (!save.cups) save.cups = {};
  const before = getCupEntry(save, cupId);
  const beforeProgress = cupProgress(cup, before);
  const entry = { rounds: before.rounds.slice(), rewarded: before.rewarded };

  const candidate = cleanRound({
    pos,
    points: pointsForPos(pos),
    time,
    ai: [pointsForPos(aiPositions[0] ?? 2), pointsForPos(aiPositions[1] ?? 3)],
  });
  const existing = entry.rounds[idx];
  let improved = false;
  if (candidate) {
    if (!existing || candidate.points > existing.points || (candidate.points === existing.points && candidate.time > 0 && (existing.time <= 0 || candidate.time < existing.time))) {
      entry.rounds[idx] = candidate;
      improved = true;
    }
  }
  const afterProgress = cupProgress(cup, entry);
  let reward = 0;
  if (afterProgress.complete && !beforeProgress.complete && !entry.rewarded) {
    reward = afterProgress.rewardForRank;
    entry.rewarded = true;
  }
  save.cups[cupId] = entry;
  return {
    entry,
    candidate,
    improved,
    progress: afterProgress,
    completedNow: afterProgress.complete && !beforeProgress.complete,
    reward,
  };
}
