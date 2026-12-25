// Baseline 1: ask random words, fit P = sigmoid(a - c*b) (intercept and slope) at the end.
import { asCandidate, gridLogistic, restorer } from './grid_logistic.js';
const cs = [0.3, 0.45, 0.65, 0.9, 1.2, 1.6, 2.2], cW = cs.map((c) => Math.exp(-0.5 * (Math.log(c / 0.9) / 0.6) ** 2));
export const createTest = asCandidate({
  model: (words) => gridLogistic(words, 'random', (w) => w.b, { aSd: 4, cs, cW }),
  choose({ words, rng, asked }) { let i; do { i = Math.floor(rng.next() * words.length); } while (asked.has(i)); return i; },
  stop: () => false,
});
export const restore = restorer(createTest);
