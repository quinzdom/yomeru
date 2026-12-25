// The same estimator as tools/bench/baselines/ability.js (one ability on a grid, doubt about each word, 2% wrong misses,
// 5% wrong passes, asks the word nearest 50/50), computed without tables that are rebuilt for every question. Up to 50
// times faster, so that long simulations take minutes. selftest.test.js checks that both give the same numbers.
import { gridLogistic } from '../bench/baselines/grid_logistic.js';

const E0 = 0.02, E1 = 0.05, SD = 3, cache = new WeakMap();
const scale = (bs) => 1 / Math.sqrt(1 + (Math.PI * bs * bs) / 8);

function prepare(words) {
  let c = cache.get(words);
  if (c) return c;
  // the baseline supplies the totals per ability; its x is b minus the mean
  const m = gridLogistic(words, 'ability', (w) => w.b, { aSd: SD, sOf: (w) => scale(w.bs), e0: E0, e1: E1 });
  let ext = 0;
  for (const v of m.x) ext = Math.max(ext, Math.abs(v));
  const top = Math.max(8, Math.min(20, ext + 4)), G = 161;
  c = { x: m.x, sc: Float64Array.from(words, (w) => scale(w.bs)), A: Float64Array.from({ length: G }, (_, k) => -top + (2 * top * k) / (G - 1)), G };
  cache.set(words, c);
  return c;
}

export function createTest({ words, rng, options = {} }) {
  const { x, sc, A, G } = prepare(words), N = words.length;
  const full = gridLogistic(words, 'ability', (w) => w.b, { aSd: SD, sOf: (w) => scale(w.bs), e0: E0, e1: E1 });
  const lp = A.map((a) => -0.5 * (a / SD) ** 2), asked = new Uint8Array(N), log = [];
  let count = 0, act = null;
  const active = () => {
    if (act) return act;
    let m = -Infinity, s = 0;
    for (const v of lp) if (v > m) m = v;
    const w = [], a = [];
    for (let k = 0; k < G; k++) { const v = Math.exp(lp[k] - m); if (v > 1e-5) { w.push(v); a.push(A[k]); s += v; } }
    return (act = { w: w.map((v) => v / s), a });
  };
  const predict = (ix) => {
    const { w, a } = active(), out = new Float64Array(ix.length), n = w.length;
    for (let m = 0; m < ix.length; m++) {
      const i = ix[m], xi = x[i], s = sc[i];
      let q = 0;
      for (let k = 0; k < n; k++) q += w[k] / (1 + Math.exp(-s * (a[k] - xi)));
      out[m] = q < 1 ? q : 1;
    }
    return out;
  };
  return {
    next() {
      const seen = new Set(), want = Math.min(400, N - count);
      while (seen.size < want) { const i = rng.int(N); if (!asked[i]) seen.add(i); }
      const ix = Int32Array.from(seen), p = predict(ix);
      let best = 0;
      for (let k = 1; k < ix.length; k++) if (Math.abs(p[k] - 0.5) < Math.abs(p[best] - 0.5)) best = k;
      return ix[best];
    },
    answer(i, known) {
      if (!asked[i]) { asked[i] = 1; count++; }
      log.push([i, known ? 1 : 0]);
      full.add(i, !!known);
      for (let k = 0; k < G; k++) {
        const q = E1 + (1 - E0 - E1) / (1 + Math.exp(-sc[i] * (A[k] - x[i])));
        lp[k] += Math.log(known ? q : 1 - q);
      }
      act = null;
    },
    done: () => log.length >= (options.maxItems ?? 60),
    estimate: () => full.estimate(),
    predict,
    state: () => ({ log }),
  };
}

export function restore(state, { words, rng, options }) {
  const t = createTest({ words, rng, options });
  for (const [i, k] of state.log) t.answer(i, k === 1);
  return t;
}
