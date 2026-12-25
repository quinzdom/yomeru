// Baseline 4: one ability done properly. Like rasch, but doubt about each word's difficulty (bs) is integrated into
// its curve, wrong taps (2%) and lucky passes (5%) are allowed for, and the question is the word nearest 50/50.
// This is the simple model a candidate has to beat to justify anything cleverer.
import { asCandidate, gridLogistic, restorer } from './grid_logistic.js';
const s = (bs) => 1 / Math.sqrt(1 + (Math.PI * bs * bs) / 8);
export const createTest = asCandidate({
  model: (words) => gridLogistic(words, 'ability', (w) => w.b, { aSd: 3, sOf: (w) => s(w.bs), e0: 0.02, e1: 0.05 }),
  choose({ m, words, rng, asked }) {
    const seen = new Set();
    while (seen.size < Math.min(400, words.length - asked.size)) { const i = rng.int(words.length); if (!asked.has(i)) seen.add(i); }
    const ix = Int32Array.from(seen), p = m.predict(ix);
    let best = 0;
    for (let k = 1; k < ix.length; k++) if (Math.abs(p[k] - 0.5) < Math.abs(p[best] - 0.5)) best = k;
    return ix[best];
  },
  stop: ({ m }) => m.theta().sd < 0.35,
});
export const restore = restorer(createTest);
