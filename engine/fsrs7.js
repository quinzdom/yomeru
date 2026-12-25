// FSRS-7 (open-spaced-repetition): the memory model alone. engine/fsrs.js turns it into a schedule.
// Ported from fsrs-rs 7.0.0 (model_v7.rs, parameter_clipper_v7.rs); tests/fsrs7.test.js compares both.
//
// A memory is { s, ss, d }: slow strength, fast strength, difficulty 1..10. Time is in days and fractions of a day, so
// minutes after a miss count. s is NOT "days until recall falls to 90%"; ask interval(memory, 0.9) for that.
export const S_MIN = 0.0001, S_MAX = 36500;
const AGAIN = 1, HARD = 2, EASY = 4;
const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);

/** The 34 published defaults. */
export const PARAMS = Object.freeze([
  0.1104, 2.2395, 3.9221, 11.7841, //                              w0-w3   first strength for each grade
  6.1686, 0.6457, 3.6807, //                                       w4-w6   difficulty
  1.9795, 0, 1.3826, 0.7024, 0.5999, 0.8146, 0.6398, 1, //         w7-w14  slow strength: three for a pass, three for a miss, hard, easy
  1.3207, 0.6707, 3.8668, 0.4416, 0.0934, 1.8631, 0.6162, 1.0869, // w15-w22 the same for the fast strength
  0.1567, 0.0801, 0.2421, 0.9464, 0.1433, 0.7145, 0, 0.5667, 0.3734, 0.5333, 0.3048, // w23-w33 forgetting curve
]);

/** Fitted to real learners' missed Japanese words by tools/learners/fit7.mjs. */
export const LEARNERS = Object.freeze([0.0357, 2.2395, 3.9221, 11.7841, 6.1602, 0.5995, 3.7105, 1.9404, 0, 1.433, 0.6262, 0.6663, 0.8028, 0.6398, 1, 1.2458, 0.5958, 3.8504, 0.5448, 0.3025, 2.0513, 0.6162, 1.0869, 0.2179, 0.2198, 0.2, 0.9504, 0.1048, 0.726, 0, 0.5136, 0.3379, 0.448, 0.2403]);

export const BOUNDS = Object.freeze([
  [S_MIN, 50], [S_MIN, 100], [S_MIN, 100], [S_MIN, 100], [1, 10], [0.001, 4], [0.1, 4],
  [0, 4], [0, 1.2], [0.3, 3], [0.01, 1.5], [0.1, 1], [0, 3.5], [0, 1], [1, 7],
  [0, 4], [0, 2], [0.5, 6], [0.001, 1.5], [0.001, 1], [0, 5], [0, 1], [1, 7],
  [0.01, 0.25], [0.01, 0.95], [0.2, 0.85], [0.5, 0.99], [0.01, 1], [0.1, 1], [0, 0.9], [0.1, 1.1], [0, 1], [0, 0.6], [0, 0.6],
].map(Object.freeze));

/** How much each number differs between people (srs-benchmark). The first four are free there. */
export const SIGMA = Object.freeze([9999.0, 9999.0, 9999.0, 9999.0, 0.523, 0.2528, 0.4329, 0.2966, 0.2139, 0.2889, 0.1862, 0.175, 0.3812, 0.3013, 0.9104, 0.3234, 0.2448, 0.3273, 0.1842, 0.1735, 0.4608, 0.311, 0.864, 0.0418, 0.2596, 0.0798, 0.0682, 0.1282, 0.1397, 0.1407, 0.1489, 0.2, 0.15, 0.15]);

export function check(params) {
  if (params?.length !== 34) throw new RangeError('FSRS-7 needs 34 parameters');
  const w = Array.from(params, Number);
  w.forEach((x, i) => { if (!(x >= BOUNDS[i][0] && x <= BOUNDS[i][1])) throw new RangeError(`FSRS-7 parameter w${i} = ${params[i]} is outside ${BOUNDS[i].join('..')}`); });
  if (w[1] < w[0] || w[2] < w[1] || w[3] < w[2] || w[26] < w[25]) throw new RangeError('FSRS-7 parameters are out of order');
  return Object.freeze(w);
}

/** Recall of the fast part alone after `t` days. */
function fastRecall(t, ss, w) {
  const decay = clamp(w[23] * Math.pow(ss, w[33] - 0.3), 0.01, 0.95);
  return Math.pow(1 + (Math.exp(Math.min(60, -Math.log(w[25]) / decay)) - 1) * (t / ss), -decay);
}

/** Chance of recall `t` days after the last answer: a weighted mean of a fast and a slow forgetting curve. */
export function recall(t, m, w = PARAMS) {
  t = Math.max(0, t);
  const s = Math.max(m.s, S_MIN), ss = Math.max(m.ss, S_MIN), hard = clamp(m.d, 1, 10) - 5;
  const slow = Math.pow(1 + (Math.pow(w[26], -1 / w[24]) - 1) * Math.exp(hard * (w[32] - 0.3)) * (t / s), -w[24]);
  const a = w[27] * Math.pow(ss, -w[29]), b = w[28] * Math.pow(s, w[30]) * Math.exp(hard * (w[31] - 0.5));
  return ((a * fastRecall(t, ss, w) + b * slow) / (a + b)) * (1 - 2e-5) + 1e-5;
}

const firstDifficulty = (g, w) => w[4] - Math.exp(w[5] * (g - 1)) + 1;

/** Memory after the very first answer. */
export function first(grade, w = PARAMS) {
  const s = clamp(w[grade - 1], S_MIN, S_MAX);
  return { s, ss: clamp(0.8 * s, S_MIN, S_MAX), d: clamp(firstDifficulty(grade, w), 1, 10) };
}

/** One strength after an answer; `at` is where its eight parameters begin. */
function strength(s, d, r, grade, w, at) {
  const missed = Math.min(s, w[at + 3] * (Math.pow(s + 1, w[at + 4]) - 1) * Math.exp((1 - r) * w[at + 5]));
  if (grade === AGAIN) return clamp(missed, S_MIN, S_MAX);
  const bonus = grade === HARD ? w[at + 6] : grade === EASY ? w[at + 7] : 1;
  return clamp(Math.max(missed, s * (1 + Math.exp(w[at] - 1.5) * (11 - d) * Math.pow(s, -w[at + 1]) * (Math.exp((1 - r) * w[at + 2]) - 1) * bonus)), S_MIN, S_MAX);
}

/** Memory after one more answer, `t` days since the last one. */
export function next(m, grade, t, w = PARAMS) {
  t = Math.max(0, t);
  const s = clamp(m.s, S_MIN, S_MAX), ss = clamp(m.ss, S_MIN, S_MAX), d = clamp(m.d, 1, 10), r = recall(t, { s, ss, d }, w);
  const slow = strength(s, d, r, grade, w, 7), fast = strength(ss, d, fastRecall(t, ss, w), grade, w, 15);
  const moved = d - ((w[6] * (grade - 3) * (10 - d)) / 9) * (grade === AGAIN ? r + 0.1 : 1);
  return { s: slow, ss: clamp(grade === AGAIN ? Math.min(fast, 0.8 * slow) : fast, S_MIN, S_MAX), d: clamp(0.01 * firstDifficulty(EASY, w) + 0.99 * moved, 1, 10) };
}

/** Days until recall falls to `retention`; not rounded. The curve only falls, so halving finds it. */
export function interval(m, retention, w = PARAMS) {
  let lo = 0, hi = Math.max(m.s, m.ss, 1);
  while (hi < S_MAX && recall(hi, m, w) > retention) hi = Math.min(S_MAX, hi * 2);
  for (let k = 0; k < 50; k++) { const mid = (lo + hi) / 2; if (recall(mid, m, w) > retention) lo = mid; else hi = mid; }
  return (lo + hi) / 2;
}
