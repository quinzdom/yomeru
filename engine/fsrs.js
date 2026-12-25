// Spaced repetition: turns a memory model into a schedule. With 34 parameters the model is FSRS-7 (engine/fsrs7.js), which
// the app uses: every gap, also within a day, is the moment recall falls to `retention`. With 21 parameters it is FSRS-6 (Ye
// et al., open-spaced-repetition) with fixed first steps, kept for the simulations, with its parameter fitting and the pace
// of new words. What follows is about FSRS-6 unless it says otherwise.
//
// Plain ES module. No clock, network, DOM or global randomness: the caller
// passes `now` in milliseconds, and randomness comes from a seed.
//
// Memory model. S = stability, days until recall falls to 90%. D = difficulty,
// 1..10. Time is counted in whole STUDY DAYS that turn over at 4 a.m. local
// time, because that is the unit the published parameters were trained on.
//
//   const srs = createScheduler({ tzOffsetMinutes: 540, seed: 7 });
//   let card = newCard("1234|猫", now);
//   const choices = srs.preview(card, now);          // what each grade would do
//   const { card: next, log } = srs.review(card, GOOD, now);
//
// Cards are frozen plain objects and nothing here changes its input, so undo is
// simply going back to the previous card, or replaying the log without its last
// entry. Fuzz depends only on (seed, card id, review number), so the interval
// shown by preview() is the one review() gives, and a replay gives it again.

import { createRng } from "./rng.js";
import * as F7 from "./fsrs7.js";

export const AGAIN = 1, HARD = 2, GOOD = 3, EASY = 4; // もう一度 難しい 普通 簡単

export const DAY_MS = 86400000;
export const S_MIN = 0.001, S_MAX = 36500, D_MIN = 1, D_MAX = 10;

/** The 21 published FSRS-6 defaults. */
export const DEFAULT_PARAMS = Object.freeze([
  0.212, 1.2931, 2.3065, 8.2956, // w0-w3   first stability for each grade
  6.4133, 0.8334, 3.0194, 0.001, // w4-w7   difficulty
  1.8722, 0.1666, 0.796, //         w8-w10  stability after recall
  1.4835, 0.0614, 0.2629, 1.6483, // w11-w14 stability after a lapse
  0.6014, 1.8729, //                w15-w16 hard penalty, easy bonus
  0.5425, 0.0912, 0.0658, //        w17-w19 reviews on the same day
  0.1542, //                        w20     decay of the forgetting curve
]);

/** Allowed range of each parameter, as in fsrs-rs 5.1.0. */
export const PARAM_BOUNDS = Object.freeze([
  [0.001, 100], [0.001, 100], [0.001, 100], [0.001, 100],
  [1, 10], [0.001, 4], [0.001, 4], [0.001, 0.75],
  [0, 4.5], [0, 0.8], [0.001, 3.5],
  [0.001, 5], [0.001, 0.25], [0.001, 0.9], [0, 4],
  [0, 1], [1, 6],
  [0, 2], [0, 2], [0.01, 0.8],
  [0.1, 0.8],
].map(Object.freeze));

const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);

export function checkParams(params) {
  if (!params || params.length !== 21) throw new RangeError("FSRS-6 needs 21 parameters");
  const w = Array.from(params, Number);
  for (let i = 0; i < 21; i++) {
    const [lo, hi] = PARAM_BOUNDS[i];
    if (!(w[i] >= lo && w[i] <= hi)) throw new RangeError(`FSRS parameter w${i} = ${params[i]} is outside ${lo}..${hi}`);
  }
  return Object.freeze(w);
}

// ---------------------------------------------------------------- memory model

/** Curve scale that makes recall exactly 90% when elapsed days = stability. */
const curveFactor = (w) => Math.pow(0.9, -1 / w[20]) - 1;

/** Probability of recall after `days`. */
export function recallProbability(days, s, w = DEFAULT_PARAMS) {
  return Math.pow(1 + (curveFactor(w) * Math.max(0, days)) / s, -w[20]);
}

/** Days until recall falls to `retention`; not rounded. */
export function idealInterval(s, retention, w = DEFAULT_PARAMS) {
  return (s / curveFactor(w)) * (Math.pow(retention, -1 / w[20]) - 1);
}

const rawInitialDifficulty = (g, w) => w[4] - Math.exp(w[5] * (g - 1)) + 1;

/** Memory after the very first answer. */
export function initialMemory(grade, w = DEFAULT_PARAMS) {
  return { s: clamp(w[grade - 1], S_MIN, S_MAX), d: clamp(rawInitialDifficulty(grade, w), D_MIN, D_MAX) };
}

/** Memory after one more answer, `days` whole study days since the last one. */
export function nextMemory(memory, grade, days, w = DEFAULT_PARAMS) {
  const s = clamp(memory.s, S_MIN, S_MAX), d = clamp(memory.d, D_MIN, D_MAX);
  let next;
  if (days <= 0) {
    // Same day. A successful answer never lowers stability.
    let factor = Math.exp(w[17] * (grade - 3 + w[18])) * Math.pow(s, -w[19]);
    if (grade >= HARD) factor = Math.max(factor, 1);
    next = s * factor;
  } else {
    const r = recallProbability(days, s, w);
    if (grade === AGAIN) {
      const lapse = w[11] * Math.pow(d, -w[12]) * (Math.pow(s + 1, w[13]) - 1) * Math.exp((1 - r) * w[14]);
      next = Math.min(lapse, s / Math.exp(w[17] * w[18])); // forgetting never helps
    } else {
      const bonus = grade === HARD ? w[15] : grade === EASY ? w[16] : 1;
      next = s * (1 + Math.exp(w[8]) * (11 - d) * Math.pow(s, -w[9]) * (Math.exp((1 - r) * w[10]) - 1) * bonus);
    }
  }
  // Linear damping: the closer D is to 10, the less it rises. Then a small pull
  // toward the first difficulty of an "easy" card (not clamped, as published).
  const moved = d - (w[6] * (grade - 3) * (10 - d)) / 9;
  const reverted = w[7] * rawInitialDifficulty(EASY, w) + (1 - w[7]) * moved;
  return { s: clamp(next, S_MIN, S_MAX), d: clamp(reverted, D_MIN, D_MAX) };
}

// ------------------------------------------------------------------- intervals

const FUZZ_RANGES = [[2.5, 7, 0.15], [7, 20, 0.1], [20, Infinity, 0.05]];

/** Lowest and highest whole-day interval that fuzz may pick, both inclusive. */
export function fuzzBounds(interval, minimum, maximum) {
  const min = Math.min(minimum, maximum);
  const x = clamp(interval, min, maximum);
  let delta = 0;
  if (x >= 2.5) {
    delta = 1;
    for (const [start, end, factor] of FUZZ_RANGES) delta += factor * Math.max(0, Math.min(x, end) - start);
  }
  const lower = clamp(Math.round(x - delta), min, maximum);
  let upper = clamp(Math.round(x + delta), min, maximum);
  if (upper === lower && upper > 2 && upper < maximum) upper = lower + 1;
  return [lower, upper];
}

/** `fuzz` is a number in [0, 1), or null for plain rounding. */
function wholeInterval(interval, minimum, maximum, fuzz) {
  if (fuzz === null) return clamp(Math.round(interval), Math.min(minimum, maximum), maximum);
  const [lower, upper] = fuzzBounds(interval, minimum, maximum);
  return Math.floor(lower + fuzz * (1 + upper - lower));
}

/**
 * Lowest interval a recalled card may get, so that luck alone never moves it
 * backwards: longer than the last interval if the model says longer, and not
 * shorter if the last interval is within the range of the fuzz. A clearly
 * shorter interval is allowed, e.g. after the learner raises the retention.
 */
export function passFloor(interval, lastInterval, maximum, fuzz = 0) {
  if (Math.round(interval) > lastInterval) return lastInterval + 1;
  return fuzz !== null && fuzzBounds(interval, 1, maximum)[1] >= lastInterval ? lastInterval : 0;
}

// ------------------------------------------------------------------- scheduler

export const DEFAULT_OPTIONS = Object.freeze({
  params: DEFAULT_PARAMS,
  retention: 0.9, //            wanted chance of recall when a card comes due
  maxInterval: 36500, //        days
  learningSteps: Object.freeze([1, 10]), // minutes
  relearningSteps: Object.freeze([10]), //  minutes; FSRS-7 has no steps
  soonest: 1, //                minutes; FSRS-7 only: a word never comes back sooner than this
  today: null, //               FSRS-7 only: recall at which a word comes back within the same day; null: as `retention`
  fuzz: true,
  seed: 0,
  rolloverHour: 4, //           local hour when a new study day begins
  // tzOffsetMinutes: minutes east of UTC (Japan 540). Required: the engine
  // cannot know it, and a wrong day boundary would quietly spoil the schedule.
});

function checkSteps(steps, name) {
  if (!Array.isArray(steps) || !steps.every((m) => Number.isFinite(m) && m > 0 && m < 1440)) {
    throw new RangeError(`${name} must be minutes between 0 and 1440`);
  }
  return Object.freeze(steps.slice());
}

const STATES = ["new", "learning", "review", "relearning"];

/** A card that has never been answered. JSON-safe. */
export function newCard(id, now) {
  if (typeof id !== "string" || id === "") throw new TypeError("card id must be a non-empty string");
  if (!Number.isFinite(now)) throw new TypeError("now must be milliseconds");
  return Object.freeze({
    id, state: "new", step: 0, s: null, ss: null, d: null, reps: 0, lapses: 0, // ss: the fast strength of FSRS-7
    ivl: 0, //        scheduled days, 0 while in learning steps
    due: now, //      ms; for a review card, the start of its due day
    dueDay: null, //  study day number, null while in learning steps
    last: null, //    ms of the last answer
    lastDay: null, // study day number of the last answer
  });
}

export function createScheduler(options = {}) {
  const o = { ...DEFAULT_OPTIONS, ...options };
  const seven = o.params?.length === 34, w = seven ? F7.check(o.params) : checkParams(o.params);
  const { retention, maxInterval, seed, rolloverHour, tzOffsetMinutes } = o;
  if (!(retention >= 0.7 && retention <= 0.99)) throw new RangeError("retention must be 0.70 to 0.99");
  if (!Number.isInteger(maxInterval) || maxInterval < 1 || maxInterval > S_MAX) throw new RangeError("maxInterval must be 1 to 36500 days");
  if (!Number.isFinite(tzOffsetMinutes) || Math.abs(tzOffsetMinutes) > 14 * 60) {
    throw new RangeError("tzOffsetMinutes is required: minutes east of UTC, e.g. 540 for Japan");
  }
  if (!(rolloverHour >= 0 && rolloverHour < 24)) throw new RangeError("rolloverHour must be 0 to 23");
  const today = o.today ?? retention;
  if (!(today >= 0.3 && today <= retention)) throw new RangeError("today must be 0.3 to retention");
  const learningSteps = checkSteps(o.learningSteps, "learningSteps");
  const relearningSteps = checkSteps(o.relearningSteps, "relearningSteps");
  const dayShift = tzOffsetMinutes * 60000 - rolloverHour * 3600000;

  /** Number of the study day that contains this moment. */
  const dayOf = (ms) => Math.floor((ms + dayShift) / DAY_MS);
  const dayStart = (day) => day * DAY_MS - dayShift;

  function checkCard(card) {
    if (!card || !STATES.includes(card.state)) throw new TypeError("not a card");
    if (card.state !== "new" && !(card.s > 0 && (!seven || card.ss > 0) && card.d >= D_MIN && card.d <= D_MAX && Number.isFinite(card.last) && Number.isInteger(card.lastDay))) {
      throw new TypeError(`card ${card.id} has a damaged memory state`);
    }
  }

  /** Whole study days since the last answer. A clock set backwards counts as 0. */
  const daysSince = (card, day) => (card.lastDay === null ? 0 : Math.max(0, day - card.lastDay));

  /** Days since the last answer, with their fraction: FSRS-7 counts minutes too. */
  const timeSince = (card, now) => (card.last === null ? 0 : Math.max(0, now - card.last) / DAY_MS);
  const recallAt = (card, now, day) => (seven ? F7.recall(timeSince(card, now), card, w) : recallProbability(daysSince(card, day), card.s, w));

  /** Chance of recalling the card now; null for a new card. */
  function retrievability(card, now) {
    checkCard(card);
    return card.state === "new" ? null : recallAt(card, now, dayOf(now));
  }

  function isDue(card, now) {
    return card.dueDay === null ? card.due <= now : card.dueDay <= dayOf(now);
  }

  /**
   * FSRS-7. If recall falls to `today` before the study day ends, the word is due at that moment. If not, it is due on the
   * day recall falls to `retention`, tomorrow at the earliest.
   */
  function outcome7(card, g, now, day) {
    const reps = card.reps + 1, lapse = card.state === "review" && g === AGAIN;
    const m = card.state === "new" ? F7.first(g, w) : F7.next(card, g, timeSince(card, now), w);
    const base = { id: card.id, step: 0, s: m.s, ss: m.ss, d: m.d, reps, lapses: card.lapses + (lapse ? 1 : 0), last: now, lastDay: day };
    const due = now + Math.max(F7.interval(m, today, w) * DAY_MS, o.soonest * 60000);
    if (due < dayStart(day + 1) && !(card.state === "review" && g > AGAIN)) {
      return Object.freeze({ ...base, state: lapse || card.state === "relearning" ? "relearning" : "learning", ivl: 0, due, dueDay: null });
    }
    const fuzz = o.fuzz ? createRng([seed, "fuzz", card.id, reps]).next() : null;
    const ideal = F7.interval(m, retention, w);
    const floor = card.state === "review" && g > AGAIN ? passFloor(ideal, card.ivl, maxInterval, fuzz) : 0;
    const ivl = wholeInterval(ideal, Math.max(1, floor), maxInterval, fuzz);
    return Object.freeze({ ...base, state: "review", ivl, due: dayStart(day + ivl), dueDay: day + ivl });
  }

  function outcomes(card, now, day) {
    checkCard(card);
    if (!Number.isFinite(now)) throw new TypeError("now must be milliseconds");
    if (seven) return { 1: outcome7(card, 1, now, day), 2: outcome7(card, 2, now, day), 3: outcome7(card, 3, now, day), 4: outcome7(card, 4, now, day) };
    const days = daysSince(card, day);
    const reps = card.reps + 1;
    const fuzz = o.fuzz ? createRng([seed, "fuzz", card.id, reps]).next() : null;
    const memory = {}, ideal = {};
    for (let g = AGAIN; g <= EASY; g++) {
      memory[g] = card.state === "new" ? initialMemory(g, w) : nextMemory(card, g, days, w);
      ideal[g] = idealInterval(memory[g].s, retention, w);
    }

    const base = { id: card.id, ss: null, reps, last: now, lastDay: day };
    const inDays = (g, ivl, lapses = card.lapses) =>
      Object.freeze({ ...base, state: "review", step: 0, ...memory[g], lapses, ivl, due: dayStart(day + ivl), dueDay: day + ivl });
    const inMinutes = (g, state, step, minutes, lapses = card.lapses) =>
      Object.freeze({ ...base, state, step, ...memory[g], lapses, ivl: 0, due: now + minutes * 60000, dueDay: null });

    const out = {};
    if (card.state === "review") {
      if (relearningSteps.length) out[AGAIN] = inMinutes(AGAIN, "relearning", 0, relearningSteps[0], card.lapses + 1);
      else out[AGAIN] = inDays(AGAIN, wholeInterval(ideal[AGAIN], 1, maxInterval, fuzz), card.lapses + 1);
      const floor = (g) => passFloor(ideal[g], card.ivl, maxInterval, fuzz);
      const hard = wholeInterval(ideal[HARD], Math.max(1, floor(HARD)), maxInterval, fuzz);
      const good = wholeInterval(ideal[GOOD], Math.max(hard + 1, floor(GOOD)), maxInterval, fuzz);
      const easy = wholeInterval(ideal[EASY], Math.max(good + 1, floor(EASY)), maxInterval, fuzz);
      out[HARD] = inDays(HARD, hard); // each better grade waits at least a day longer
      out[GOOD] = inDays(GOOD, good);
      out[EASY] = inDays(EASY, easy);
      return out;
    }

    // New, learning, relearning: walk through the short steps, then graduate.
    const relearning = card.state === "relearning";
    const state = relearning ? "relearning" : "learning";
    const steps = relearning ? relearningSteps : learningSteps;
    const step = Math.min(card.step, Math.max(0, steps.length - 1));
    if (steps.length === 0) {
      let minimum = 1;
      for (let g = AGAIN; g <= EASY; g++) {
        const ivl = wholeInterval(ideal[g], minimum, maxInterval, fuzz);
        out[g] = inDays(g, ivl);
        if (g >= HARD) minimum = ivl + 1;
      }
      return out;
    }
    out[AGAIN] = inMinutes(AGAIN, state, 0, steps[0]);
    // Hard repeats the step. On the first one it waits between step 1 and 2.
    const hardMinutes = step > 0 ? steps[step] : steps.length > 1 ? (steps[0] + steps[1]) / 2 : steps[0] * 1.5;
    out[HARD] = inMinutes(HARD, state, step, hardMinutes);
    const goodDays = wholeInterval(ideal[GOOD], 1, maxInterval, fuzz);
    out[GOOD] = step + 1 < steps.length ? inMinutes(GOOD, state, step + 1, steps[step + 1]) : inDays(GOOD, goodDays);
    out[EASY] = inDays(EASY, wholeInterval(ideal[EASY], goodDays + 1, maxInterval, fuzz));
    return out;
  }

  /** The card after each grade: { 1: card, 2: card, 3: card, 4: card }. */
  function preview(card, now) {
    return Object.freeze(outcomes(card, now, dayOf(now)));
  }

  function answer(card, grade, now, day) {
    if (!Number.isInteger(grade) || grade < AGAIN || grade > EASY) throw new RangeError("grade must be 1, 2, 3 or 4");
    checkCard(card);
    if (seven && !Number.isFinite(now)) throw new TypeError("now must be milliseconds");
    const next = seven ? outcome7(card, grade, now, day) : outcomes(card, now, day)[grade];
    const elapsed = daysSince(card, day);
    const log = {
      id: card.id, ts: now, day, grade,
      state: card.state, //  before the answer
      elapsed, //            whole study days since the last answer
      r: card.state === "new" ? null : recallAt(card, now, day), // predicted recall
      s: next.s, d: next.d, ivl: next.ivl, due: next.due, dueDay: next.dueDay, // after it
    };
    if (card.last !== null && now < card.last) log.clockBack = true;
    return { card: next, log: Object.freeze(log) };
  }

  /** Grade a card. Returns the new card and an entry for the review log. */
  function review(card, grade, now) {
    return answer(card, grade, now, dayOf(now));
  }

  /**
   * Rebuild one card from its log, oldest first in the order it was written.
   * Uses the day numbers stored in the log, so travel or a changed time zone
   * does not alter history. With `keepDue`, memory is recomputed (for example
   * with new parameters) but the due date the learner already has is kept.
   */
  function replay(log, { id = log[0]?.id, created = log[0]?.ts ?? 0, keepDue = false } = {}) {
    let card = newCard(id, created);
    for (const e of log) {
      if (e.id !== undefined && e.id !== id) throw new RangeError(`log of ${id} contains an entry of ${e.id}`);
      card = answer(card, e.grade, e.ts, Number.isInteger(e.day) ? e.day : dayOf(e.ts)).card;
    }
    const last = log[log.length - 1];
    if (keepDue && last && Number.isFinite(last.due) && Number.isInteger(last.ivl)) {
      card = Object.freeze({ ...card, ivl: last.ivl, due: last.due, dueDay: last.dueDay ?? null });
    }
    return card;
  }

  return Object.freeze({
    options: Object.freeze({ ...o, params: w, learningSteps, relearningSteps }),
    preview, review, replay, retrievability, isDue, dayOf, dayStart,
  });
}

/** Shorthand for createScheduler(options).replay(log). */
export function replay(log, { id, created, keepDue, ...options } = {}) {
  return createScheduler(options).replay(log, { id, created, keepDue });
}

// ------------------------------------------------------------ simulated learner

// How simulated people press the buttons. Averages over many Anki users, taken
// from the default simulator settings of fsrs-rs 5.1.0.
const FIRST_GRADES = [0.24, 0.094, 0.495, 0.171];
const PASS_GRADES = [0.224, 0.631, 0.145]; // hard, good, easy when recalled
const STEP_GRADES = { // next grade within the same day, by the previous grade
  learning: [[0.3686, 0.0628, 0.5108, 0.0577], [0.0442, 0.4553, 0.4457, 0.0549], [0.0519, 0.047, 0.8462, 0.055]],
  relearning: [[0.2157, 0.0643, 0.6595, 0.0604], [0.05, 0.4638, 0.4475, 0.0387], [0.1057, 0.1434, 0.7266, 0.0244]],
};

/**
 * Simulate a learner whose memory follows FSRS-6 with `trueParams` while the
 * app schedules with `params`. For tests and planning, not for real cards.
 * `recall(days, memory, cardId)` may replace the true chance of recall, to model
 * people who do not follow FSRS.
 * Returns retention on reviews at least one day apart, what the scheduler
 * predicted for them, the learner's true mean recall, reviews per day, a
 * calibration table and, if asked, the full log.
 */
export function simulateRetention({
  params = DEFAULT_PARAMS, trueParams = params, retention = 0.9, days = 365, newPerDay = 10,
  studyChance = 1, seed = 1, fuzz = true, maxInterval = 36500, keepLog = false, recall = null,
} = {}) {
  const srs = createScheduler({ params, retention, fuzz, maxInterval, seed, tzOffsetMinutes: 0, rolloverHour: 0 });
  const truth = checkParams(trueParams);
  const rng = createRng([seed, "simulate"]);
  const queue = new Map(); // day -> cards due
  const put = (day, item) => (queue.has(day) ? queue.get(day).push(item) : queue.set(day, [item]));
  const perDay = [], log = [], bins = new Map();
  let waiting = [], made = 0, n = 0, recalled = 0, predictedSum = 0, trueSum = 0, workload = 0;

  for (let day = 0; day < days; day++) {
    for (const item of queue.get(day) ?? []) waiting.push(item);
    queue.delete(day);
    let count = 0;
    if (studyChance >= 1 || rng.next() < studyChance) {
      let now = day * DAY_MS + 9 * 3600000;
      const today = waiting;
      waiting = [];
      for (let i = 0; i < newPerDay; i++) today.push({ card: newCard("c" + made++, now), mem: null, lastDay: 0 });
      for (const item of today) {
        let previous = 0;
        do {
          const { card } = item;
          const gap = day - item.lastDay;
          let grade;
          if (card.state === "new") {
            grade = 1 + rng.weighted(FIRST_GRADES);
          } else if (gap === 0) {
            const row = STEP_GRADES[card.state === "relearning" ? "relearning" : "learning"][Math.min(previous, 3) - 1];
            grade = 1 + rng.weighted(row);
          } else {
            const p = recall ? recall(gap, item.mem, card.id) : recallProbability(gap, item.mem.s, truth);
            const guess = srs.retrievability(card, now);
            const pass = rng.next() < p;
            grade = pass ? HARD + rng.weighted(PASS_GRADES) : AGAIN;
            n++; count++; trueSum += p; predictedSum += guess;
            if (pass) recalled++;
            const key = Math.min(19, Math.floor(guess * 20));
            const bin = bins.get(key) ?? { n: 0, predicted: 0, recalled: 0 };
            bin.n++; bin.predicted += guess; bin.recalled += pass ? 1 : 0;
            bins.set(key, bin);
          }
          item.mem = item.mem ? nextMemory(item.mem, grade, gap, truth) : initialMemory(grade, truth);
          const result = srs.review(card, grade, now);
          item.card = result.card;
          item.lastDay = day;
          if (keepLog) log.push(result.log);
          previous = grade;
          workload++;
          now += 5000;
        } while (item.card.dueDay === null); // steps are finished the same day
        put(item.card.dueDay, item);
      }
    }
    perDay.push(count);
  }
  return {
    reviews: n, answers: workload, cards: made,
    retention: n ? recalled / n : null,
    predicted: n ? predictedSum / n : null,
    trueRecall: n ? trueSum / n : null,
    perDay,
    calibration: [...bins.entries()].sort((a, b) => a[0] - b[0])
      .map(([, b]) => ({ n: b.n, predicted: b.predicted / b.n, recalled: b.recalled / b.n })),
    ...(keepLog ? { log } : {}),
  };
}

// ----------------------------------------------------------- fitting parameters
//
// optimise() is a maximum-a-posteriori fit. It minimises
//     sum of log loss over reviews at least one day after the previous one
//   + 1/2 * sum(((parameter - default) / spread)^2)
// so with little data it stays at the defaults, and it moves only as far as the
// reviews justify. `spread` is how much parameters differ between people.
// Method: Fisher scoring (Gauss-Newton for log loss) with Levenberg damping and
// a projected active set for the bounds; derivatives are exact, carried forward
// through each card's history.

/**
 * Standard deviation of each parameter between Anki users (fsrs-rs 5.1.0,
 * PARAMS_STDDEV). The first four are very skewed, so they are handled as logs;
 * their log spread is the one a log-normal with the default as its median must
 * have to give the published 6.43, 9.66, 17.58 and 27.85.
 */
const RAW_SPREAD = [6.43, 9.66, 17.58, 27.85, 0.57, 0.28, 0.6, 0.12, 0.39, 0.18, 0.33, 0.3, 0.09, 0.16, 0.57, 0.25, 1.03, 0.31, 0.32, 0.14, 0.27];
export const PARAM_SPREAD = Object.freeze(RAW_SPREAD.map((sd, i) => {
  if (i > 3) return sd;
  const v = (sd / DEFAULT_PARAMS[i]) ** 2;
  return Math.sqrt(Math.log((1 + Math.sqrt(1 + 4 * v)) / 2));
}));

const N = 21;
const LN09 = Math.log(0.9);
const P_MIN = 1e-6;

// The fit works on u, not w: u0 = ln w0 and u1..u3 = ln of the ratio to the
// grade before (kept >= 0, so a better first grade never starts less stable).
function toParams(u) {
  const w = new Float64Array(N);
  let x = 0;
  for (let i = 0; i < 4; i++) { x += u[i]; w[i] = clamp(Math.exp(x), PARAM_BOUNDS[i][0], PARAM_BOUNDS[i][1]); }
  for (let i = 4; i < N; i++) w[i] = u[i];
  return w;
}
function fromParams(w) {
  const u = Float64Array.from(w);
  for (let i = 3; i >= 0; i--) u[i] = Math.max(i ? 0 : -Infinity, Math.log(w[i]) - (i ? Math.log(w[i - 1]) : 0));
  return u;
}
const U_LO = PARAM_BOUNDS.map(([lo], i) => (i === 0 ? Math.log(lo) : i < 4 ? 0 : lo));
const U_HI = PARAM_BOUNDS.map(([, hi], i) => (i === 0 ? Math.log(hi) : i < 4 ? Math.log(1e5) : hi));

/**
 * Walk one card's reviews, calling visit(index, p, dp) for each review at least
 * a day after the previous one. p = predicted recall. dp = its derivatives with
 * respect to w, or null when `derivs` is false. dp is reused between calls.
 */
function walk(grades, gaps, w, derivs, visit, buf) {
  const { dS, dD, dp } = buf;
  const f = curveFactor(w), decay = w[20];
  const dfDecay = (f + 1) * LN09 / (decay * decay);
  const pullTo = rawInitialDifficulty(EASY, w), pullE = Math.exp(3 * w[5]);

  let g = grades[0];
  let s = clamp(w[g - 1], S_MIN, S_MAX);
  const d0 = rawInitialDifficulty(g, w);
  let d = clamp(d0, D_MIN, D_MAX);
  if (derivs) {
    dS.fill(0); dD.fill(0);
    dS[g - 1] = 1;
    if (d0 > D_MIN && d0 < D_MAX) { dD[4] = 1; dD[5] = -(g - 1) * Math.exp(w[5] * (g - 1)); }
  }

  for (let k = 1; k < grades.length; k++) {
    const t = gaps[k];
    g = grades[k];
    let next, fS = 0, fD = 0; // next stability and its partial derivatives
    const own = buf.own; // partials with respect to w itself
    if (derivs) own.fill(0);

    if (t <= 0) {
      const factor = Math.exp(w[17] * (g - 3 + w[18])) * Math.pow(s, -w[19]);
      if (g >= HARD && factor <= 1) { next = s; fS = 1; }
      else {
        next = s * factor;
        if (derivs) {
          fS = factor * (1 - w[19]);
          own[17] = next * (g - 3 + w[18]);
          own[18] = next * w[17];
          own[19] = -next * Math.log(s);
        }
      }
    } else {
      const base = 1 + (f * t) / s;
      const r = Math.pow(base, -decay);
      const rS = derivs ? (decay * r * f * t) / (s * s * base) : 0;
      const rDecay = derivs ? r * (-Math.log(base) - (decay * (t / s) * dfDecay) / base) : 0;
      if (derivs) {
        for (let j = 0; j < N; j++) dp[j] = rS * dS[j];
        dp[20] += rDecay;
      }
      visit(k, r, derivs ? dp : null);

      let fR;
      if (g === AGAIN) {
        const p13 = Math.pow(s + 1, w[13]), e14 = Math.exp((1 - r) * w[14]), dPow = Math.pow(d, -w[12]);
        const lapse = w[11] * dPow * (p13 - 1) * e14;
        const cap = s / Math.exp(w[17] * w[18]);
        if (cap < lapse) {
          next = cap; fS = cap / s; fR = 0;
          own[17] = -cap * w[18]; own[18] = -cap * w[17];
        } else {
          next = lapse;
          fS = w[11] * dPow * e14 * w[13] * (p13 / (s + 1));
          fD = (-w[12] * lapse) / d;
          fR = -w[14] * lapse;
          own[11] = lapse / w[11];
          own[12] = -lapse * Math.log(d);
          own[13] = w[11] * dPow * e14 * p13 * Math.log(s + 1);
          own[14] = (1 - r) * lapse;
        }
      } else {
        const bonus = g === HARD ? w[15] : g === EASY ? w[16] : 1;
        const e10 = Math.exp((1 - r) * w[10]);
        const plain = Math.exp(w[8]) * (11 - d) * Math.pow(s, -w[9]); // before (e10 - 1) and bonus
        const gain = plain * (e10 - 1) * bonus;
        next = s * (1 + gain);
        fS = 1 + gain * (1 - w[9]);
        fD = (-s * gain) / (11 - d);
        fR = -s * plain * bonus * w[10] * e10;
        own[8] = s * gain;
        own[9] = -s * gain * Math.log(s);
        own[10] = s * plain * bonus * (1 - r) * e10;
        if (g === HARD) own[15] = s * plain * (e10 - 1);
        if (g === EASY) own[16] = s * plain * (e10 - 1);
      }
      if (derivs) { fS += fR * rS; own[20] += fR * rDecay; }
    }

    const moved = d - (w[6] * (g - 3) * (10 - d)) / 9;
    const reverted = w[7] * pullTo + (1 - w[7]) * moved;
    if (derivs) {
      const sFree = next > S_MIN && next < S_MAX, dFree = reverted > D_MIN && reverted < D_MAX;
      const dd = (1 - w[7]) * (1 + (w[6] * (g - 3)) / 9);
      for (let j = 0; j < N; j++) {
        dS[j] = sFree ? fS * dS[j] + fD * dD[j] + own[j] : 0;
        dD[j] = dFree ? dd * dD[j] : 0;
      }
      if (dFree) {
        dD[4] += w[7];
        dD[5] -= w[7] * 3 * pullE;
        dD[6] -= ((1 - w[7]) * (g - 3) * (10 - d)) / 9;
        dD[7] += pullTo - moved;
      }
    }
    s = clamp(next, S_MIN, S_MAX);
    d = clamp(reverted, D_MIN, D_MAX);
  }
}

const buffers = () => ({ dS: new Float64Array(N), dD: new Float64Array(N), dp: new Float64Array(N), own: new Float64Array(N) });

const logLoss = (p, recalled) => {
  const q = clamp(p, P_MIN, 1 - P_MIN);
  return recalled ? -Math.log(q) : -Math.log(1 - q);
};

/** Group a flat review log by card, keeping the order in which it was written. */
export function groupReviews(logs, tzOffsetMinutes = null, rolloverHour = 4) {
  const cards = new Map();
  for (const e of logs.flat()) {
    if (!(e.grade >= AGAIN && e.grade <= EASY)) throw new RangeError("log entry without a grade 1..4");
    let { day } = e;
    if (!Number.isInteger(day)) {
      if (!Number.isFinite(tzOffsetMinutes) || !Number.isFinite(e.ts)) throw new RangeError("log entries need `day`, or `ts` with tzOffsetMinutes");
      day = Math.floor((e.ts + tzOffsetMinutes * 60000 - rolloverHour * 3600000) / DAY_MS);
    }
    let c = cards.get(e.id);
    if (!c) cards.set(e.id, (c = { id: e.id, grades: [], gaps: [], days: [] }));
    c.gaps.push(c.days.length ? Math.max(0, day - c.days[c.days.length - 1]) : 0);
    c.days.push(day);
    c.grades.push(e.grade);
  }
  return [...cards.values()];
}

/** Predicted recall for every review at least a day after the previous one. */
export function predictRecall(logs, params, options = {}) {
  const w = checkParams(params), buf = buffers(), out = [];
  for (const c of groupReviews(logs, options.tzOffsetMinutes, options.rolloverHour)) {
    walk(c.grades, c.gaps, w, false, (k, p) => out.push({ id: c.id, day: c.days[k], gap: c.gaps[k], recalled: c.grades[k] > AGAIN, p }), buf);
  }
  return out;
}

/** Mean log loss of the predictions, and calibration error in 20 bins. */
export function evaluateParams(logs, params, options = {}) {
  const bins = Array.from({ length: 20 }, () => [0, 0, 0]), rows = predictRecall(logs, params, options);
  let sum = 0;
  for (const { p, recalled } of rows) {
    sum += logLoss(p, recalled);
    const b = bins[Math.min(19, Math.floor(p * 20))];
    b[0]++; b[1] += p; b[2] += recalled ? 1 : 0;
  }
  const n = rows.length;
  const square = bins.reduce((a, [m, p, y]) => a + (m ? (p - y) ** 2 / m : 0), 0);
  return { reviews: n, logLoss: n ? sum / n : null, calibrationError: n ? Math.sqrt(square / n) : null };
}

/** Penalised loss, gradient and Fisher matrix in u, over reviews before `endDay`. */
function objective(cards, u, endDay, derivs, buf) {
  const w = toParams(u);
  let loss = 0;
  const gw = derivs ? new Float64Array(N) : null, hw = derivs ? new Float64Array(N * N) : null;
  for (const c of cards) {
    walk(c.grades, c.gaps, w, derivs, (k, p, dp) => {
      if (c.days[k] >= endDay) return;
      const y = c.grades[k] > AGAIN ? 1 : 0;
      loss += logLoss(p, y);
      if (!derivs) return;
      const q = clamp(p, P_MIN, 1 - P_MIN), info = 1 / (q * (1 - q)), a = (q - y) * info;
      for (let i = 0; i < N; i++) {
        const di = dp[i];
        if (di === 0) continue;
        gw[i] += a * di;
        const x = info * di;
        for (let j = 0; j <= i; j++) hw[i * N + j] += x * dp[j];
      }
    }, buf);
  }
  // Prior, in x = (ln w0..ln w3, w4..w20).
  let cum = 0;
  const px = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    const x = i < 4 ? (cum += u[i]) : u[i];
    const z = (x - (i < 4 ? Math.log(DEFAULT_PARAMS[i]) : DEFAULT_PARAMS[i])) / PARAM_SPREAD[i];
    loss += 0.5 * z * z;
    px[i] = z / PARAM_SPREAD[i];
  }
  if (!derivs) return { loss };

  // Chain rule: dw_i/dx_i = w_i for i < 4, then x_i = u_0 + .. + u_i.
  const scale = (i) => (i < 4 ? w[i] : 1);
  const gx = new Float64Array(N), hx = new Float64Array(N * N);
  for (let i = 0; i < N; i++) {
    gx[i] = gw[i] * scale(i) + px[i];
    for (let j = 0; j <= i; j++) hx[i * N + j] = hx[j * N + i] = hw[i * N + j] * scale(i) * scale(j);
    hx[i * N + i] += 1 / PARAM_SPREAD[i] ** 2;
  }
  for (let i = 2; i >= 0; i--) {
    gx[i] += gx[i + 1];
    for (let j = 0; j < N; j++) hx[i * N + j] += hx[(i + 1) * N + j];
  }
  for (let j = 2; j >= 0; j--) for (let i = 0; i < N; i++) hx[i * N + j] += hx[i * N + j + 1];
  return { loss, gradient: gx, fisher: hx };
}

/** Solve A x = b for a positive definite A restricted to `free` indices. */
function solve(A, b, free, damping) {
  const m = free.length, L = new Float64Array(m * m), x = new Float64Array(m);
  for (let i = 0; i < m; i++) {
    for (let j = 0; j <= i; j++) {
      let v = A[free[i] * N + free[j]];
      if (i === j) v *= 1 + damping;
      for (let k = 0; k < j; k++) v -= L[i * m + k] * L[j * m + k];
      if (i === j) { if (!(v > 0)) return null; L[i * m + i] = Math.sqrt(v); }
      else L[i * m + j] = v / L[j * m + j];
    }
  }
  for (let i = 0; i < m; i++) { let v = b[free[i]]; for (let k = 0; k < i; k++) v -= L[i * m + k] * x[k]; x[i] = v / L[i * m + i]; }
  for (let i = m - 1; i >= 0; i--) { let v = x[i]; for (let k = i + 1; k < m; k++) v -= L[k * m + i] * x[k]; x[i] = v / L[i * m + i]; }
  return x;
}

/** Best parameters for the reviews before `endDay`. */
function fit(cards, endDay = Infinity, start = DEFAULT_PARAMS, maxSteps = 60) {
  const buf = buffers();
  let u = fromParams(start), damping = 1e-3, steps = 0, converged = false;
  let now = objective(cards, u, endDay, true, buf);
  while (steps < maxSteps) {
    steps++;
    const free = [];
    for (let i = 0; i < N; i++) {
      const stuck = (u[i] <= U_LO[i] && now.gradient[i] > 0) || (u[i] >= U_HI[i] && now.gradient[i] < 0);
      if (!stuck) free.push(i);
    }
    let accepted = null;
    while (!accepted && damping < 1e8) {
      const step = solve(now.fisher, now.gradient, free, damping);
      if (step) {
        const trial = Float64Array.from(u);
        free.forEach((i, k) => { trial[i] = clamp(u[i] - step[k], U_LO[i], U_HI[i]); });
        const { loss } = objective(cards, trial, endDay, false, buf);
        if (loss < now.loss) { accepted = trial; damping = Math.max(1e-9, damping / 5); break; }
      }
      damping *= 6;
    }
    if (!accepted) { converged = true; break; }
    const before = now.loss;
    u = accepted;
    now = objective(cards, u, endDay, true, buf);
    if (before - now.loss < 1e-7 * (1 + Math.abs(now.loss))) { converged = true; break; }
  }
  return { params: Array.from(toParams(u)), objective: now.loss, steps, converged };
}

export const OPTIMISE_DEFAULTS = Object.freeze({
  minReviews: 400, //  reviews at least a day after the previous one
  minLapses: 20, //    of which forgotten, and as many remembered
  folds: 3, //         periods held out, together the later half of the reviews
  minZ: 1.645, //      improvement must be this many standard errors above zero
});

/**
 * Fit parameters to a learner's review log (entries from review(); a flat array
 * or an array per card; undone reviews must be left out).
 *
 * The reviews are ordered by day. Three times, parameters fitted only to the
 * past are tested on the period that follows, against the defaults. The new
 * parameters are accepted only if they predicted those unseen reviews better by
 * a margin that is unlikely to be luck; then they are refitted to all reviews.
 * Otherwise `params` is the defaults.
 *
 * reason: "improved" | "not_enough_reviews" | "not_enough_lapses" |
 *         "not_enough_days" | "not_better"
 */
export function optimise(logs, options = {}) {
  const o = { ...OPTIMISE_DEFAULTS, ...options };
  const cards = groupReviews(logs, o.tzOffsetMinutes, o.rolloverHour);
  const days = [];
  let lapses = 0;
  for (const c of cards) {
    for (let k = 1; k < c.days.length; k++) {
      if (c.gaps[k] <= 0) continue;
      days.push(c.days[k]);
      if (c.grades[k] === AGAIN) lapses++;
    }
  }
  const info = { reviews: days.length, lapses, cards: cards.length };
  const refuse = (reason, extra = {}) => ({ accepted: false, reason, params: DEFAULT_PARAMS, ...info, ...extra });
  if (days.length < o.minReviews) return refuse("not_enough_reviews");
  if (Math.min(lapses, days.length - lapses) < o.minLapses) return refuse("not_enough_lapses");

  days.sort((a, b) => a - b);
  const cuts = [];
  for (let i = 0; i < o.folds; i++) {
    const day = days[Math.floor(days.length * (0.5 + (0.5 * i) / o.folds))];
    if (day > days[0] && day !== cuts[cuts.length - 1]) cuts.push(day);
  }
  if (cuts.length < o.folds) return refuse("not_enough_days"); // e.g. everything crammed into a few days

  // Held-out comparison. Reviews of one card are not independent, so the
  // standard error is taken over cards.
  const buf = buffers(), byCard = new Float64Array(cards.length);
  let n = 0, lossDefault = 0, lossFitted = 0;
  for (let i = 0; i < cuts.length; i++) {
    const from = cuts[i], to = cuts[i + 1] ?? Infinity;
    const trial = fit(cards, from).params;
    cards.forEach((c, ci) => {
      const add = (w, sign) => walk(c.grades, c.gaps, w, false, (k, p) => {
        if (c.days[k] < from || c.days[k] >= to) return;
        const loss = logLoss(p, c.grades[k] > AGAIN);
        byCard[ci] += sign * loss;
        if (sign > 0) { lossDefault += loss; n++; } else lossFitted += loss;
      }, buf);
      add(DEFAULT_PARAMS, 1);
      add(trial, -1);
    });
  }
  const gain = (lossDefault - lossFitted) / n;
  let ss = 0;
  for (const x of byCard) ss += x * x;
  const se = Math.sqrt(ss) / n, z = se > 0 ? gain / se : 0;
  const heldOut = { reviews: n, logLossDefault: lossDefault / n, logLossFitted: lossFitted / n, gain, se, z };
  if (!(gain > 0 && z >= o.minZ)) return refuse("not_better", { heldOut });

  const final = fit(cards);
  return {
    accepted: true, reason: "improved", params: checkParams(final.params), ...info, heldOut,
    fit: { steps: final.steps, converged: final.converged },
  };
}

/** For tests: value and exact gradient of the fitted objective at `params`. */
export function fitObjective(logs, params, derivs = true) {
  const { loss, gradient } = objective(groupReviews(logs), fromParams(params), Infinity, derivs, buffers());
  return { loss, gradient, toParams, u: fromParams(params) };
}

/** For tests and tools: the penalised fit alone, without the held-out check. */
export function fitParams(logs, { start = DEFAULT_PARAMS } = {}) {
  return fit(groupReviews(logs), Infinity, start);
}

// ----------------------------------------------------------- pace of new words

const PACE_WINDOW = 300; //      latest reviews used to measure retention
const PACE_WINDOW_DAYS = 30; //  and none older than this
const CAPACITY_DAYS = 14; //     latest study days used to measure capacity
const RETENTION_HOLD = 7; //     days before the retention brake may be eased
const BACKLOG_ON = [2, 3, 4.5]; // days of work waiting that apply level 1, 2, 3
const BACKLOG_OFF = [1.25, 2, 3]; // and below which level 1, 2, 3 is eased

/**
 * How many new words to introduce today.
 *
 *   recentReviews  log entries from review(), oldest first
 *   backlog        cards in state "review" or "relearning" that are due now,
 *                  counted before today's first answer
 *   base           the learner's setting, new words per day
 *   prev           `state` returned last time (null the first time)
 *   day            today's study day number, scheduler.dayOf(now)
 *   retention      the scheduler's desired retention
 *
 * Two brakes:
 *   retention  recall in recent reviews under 80% halves new words, under 70%
 *              leaves a quarter (10 and 20 points below the desired retention).
 *              It must be under by more than one standard error, so a normal
 *              unlucky week does not count, and over by two (at most 5 points)
 *              before the brake is eased.
 *   backlog    2, 3 or 4.5 days of work waiting leaves a half, a quarter, or
 *              none until it shrinks.
 * To avoid flapping, a brake is eased one level at a time and only at a clearly
 * better value than the one that applied it; the retention brake is eased no
 * sooner than a week after it last changed; and a day keeps its first decision.
 *
 * Returns { count, reason, retention, capacity, state }.
 * reason: "normal" | "retention" | "backlog" | "retention_and_backlog"
 */
export function paceNewCards({ recentReviews = [], backlog = 0, base = 10, prev = null, day = null, retention = 0.9 }) {
  if (!Number.isInteger(base) || base < 0) throw new RangeError("base must be a whole number of words");
  if (!Number.isInteger(backlog) || backlog < 0) throw new RangeError("backlog must be a whole number of cards");

  // Same-day steps say nothing about memory, so only spaced reviews count.
  let spaced = recentReviews.filter((e) => e.elapsed >= 1);
  if (day !== null) spaced = spaced.filter((e) => e.day <= day && e.day > day - PACE_WINDOW_DAYS);
  const recent = spaced.slice(-PACE_WINDOW);
  // Start from the target with the weight of 20 reviews, so that a few unlucky
  // answers by a beginner do not slow them down.
  const passed = recent.filter((e) => e.grade > AGAIN).length;
  const weight = recent.length + 20;
  const recalled = (passed + 20 * retention) / weight;
  const error = Math.sqrt((recalled * (1 - recalled)) / weight);

  // Capacity: the most reviews the learner has done in a day at least twice in
  // the last 14 study days. At least 2 per new word, so that a beginner's few
  // cards, a matter of minutes, never count as a backlog.
  const perDay = new Map();
  for (const e of spaced) if (day === null || e.day < day) perDay.set(e.day, (perDay.get(e.day) ?? 0) + 1);
  const counts = [...perDay.entries()].sort((a, b) => b[0] - a[0]).slice(0, CAPACITY_DAYS).map(([, n]) => n).sort((a, b) => b - a);
  const capacity = Math.max(counts[1] ?? counts[0] ?? 0, 2 * Math.max(base, 5));

  let state;
  if (prev && day !== null && prev.day === day) {
    state = prev;
  } else {
    const was = prev?.retention ?? 0;
    const limits = [retention - 0.1, retention - 0.2];
    let level = recalled + error < limits[1] ? 2 : recalled + error < limits[0] ? 1 : 0;
    if (level < was) {
      const held = day !== null && Number.isInteger(prev.since) && day >= prev.since && day - prev.since < RETENTION_HOLD;
      level = !held && recalled > limits[was - 1] + Math.min(0.05, 2 * error) ? was - 1 : was;
    }
    const load = backlog / capacity, before = prev?.backlog ?? 0;
    let waiting = BACKLOG_ON.filter((x) => load > x).length;
    if (waiting < before) waiting = load < BACKLOG_OFF[before - 1] ? before - 1 : before;
    state = { day, retention: level, since: level === was ? prev?.since ?? null : day, backlog: waiting };
  }
  const share = Math.min([1, 0.5, 0.25][state.retention], [1, 0.5, 0.25, 0][state.backlog]);
  const reason = state.retention && state.backlog ? "retention_and_backlog" : state.retention ? "retention" : state.backlog ? "backlog" : "normal";
  return Object.freeze({
    count: Math.ceil(base * share), reason,
    retention: recent.length ? passed / recent.length : null, capacity, state: Object.freeze({ ...state }),
  });
}
