// Baseline 3: one-parameter Rasch model with b taken as exact, maximum-information questions
// (b closest to the ability estimate, random among the ten closest). The textbook adaptive test.
import { asCandidate, gridLogistic, restorer } from './grid_logistic.js';
const orders = new WeakMap();
export const createTest = asCandidate({
  model: (words) => gridLogistic(words, 'rasch', (w) => w.b, { aSd: 3 }),
  choose({ m, words, rng, asked }) {
    let ord = orders.get(words);
    if (!ord) orders.set(words, (ord = Int32Array.from(words, (_, i) => i).sort((i, j) => m.x[i] - m.x[j] || i - j)));
    const th = m.theta().mean;
    let lo = 0, hi = ord.length;
    while (lo < hi) { const k = (lo + hi) >> 1; if (m.x[ord[k]] < th) lo = k + 1; else hi = k; }
    const near = [];
    let l = lo - 1, r = lo;
    while (near.length < 10 && (l >= 0 || r < ord.length)) {
      const left = l >= 0 && (r >= ord.length || th - m.x[ord[l]] <= m.x[ord[r]] - th);
      const i = left ? ord[l--] : ord[r++];
      if (!asked.has(i)) near.push(i);
    }
    return near[Math.floor(rng.next() * near.length)];
  },
  stop: ({ m }) => m.theta().sd < 0.35,
});
export const restore = restorer(createTest);
