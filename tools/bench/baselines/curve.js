// Baseline 5: the single-ranking logistic curve that DESIGN.md requires ("Reference point: JiKen"). Written from the
// description in DESIGN.md only; no code or ranking was taken from that project.
//   P(know) = 1 / (1 + exp(t * (x - a))), x = position of the word in the ranking by b, 0 easiest to 1 hardest.
//   a and t are refitted after every answer by least squares (here a grid search, with a weak pull towards a
//   middling slope instead of the original's hand-tuned penalties; answers are not re-weighted by where they fell).
//   Next word: after a pass aim at p = U^1.2 / 2, after a miss at 1 - U^1.2 / 2; the first word is random.
//   Total = area under the curve, with the real answer for words already asked. Range: +-80 / sqrt(n + 5) percent.
const cache = new WeakMap(), nA = 101, nT = 24;
const A = Float64Array.from({ length: nA }, (_, k) => -0.1 + (1.2 * k) / (nA - 1)), T = Float64Array.from({ length: nT }, (_, k) => 2 * 40 ** (k / (nT - 1)));

function prepare(words) {
  let c = cache.get(words);
  if (c) return c;
  const N = words.length, order = Int32Array.from(words, (_, i) => i).sort((i, j) => words[i].b - words[j].b || i - j), x = new Float64Array(N), p = new Float64Array(N);
  order.forEach((i, k) => { x[i] = (k + 0.5) / N; });
  let s = 0;
  for (const w of words) s += w.p;
  words.forEach((w, i) => { p[i] = w.p / s; });
  cache.set(words, (c = { N, order, x, p }));
  return c;
}

export function createTest({ words, rng, options = {} }) {
  const { N, order, x, p } = prepare(words), sse = new Float64Array(nA * nT), log = [], asked = new Map();
  for (let j = 0; j < nT; j++) for (let k = 0; k < nA; k++) sse[j * nA + k] = 0.05 * Math.log(T[j] / 10) ** 2 + 0.02 * (A[k] - 0.4) ** 2;
  let a = 0.4, t = 10;
  const at = (v) => 1 / (1 + Math.exp(t * (v - a)));
  const free = (k) => { for (let d = 0; d < N; d++) for (const m of [k + d, k - d]) if (m >= 0 && m < N && !asked.has(order[m])) return order[m]; throw new Error('pool exhausted'); };
  return {
    next() {
      if (!log.length) return free(rng.int(N));
      const u = rng.next() ** 1.2 / 2, q = Math.min(0.999, Math.max(0.001, log.at(-1)[1] ? u : 1 - u));
      return free(Math.min(N - 1, Math.max(0, Math.round((a + Math.log(1 / q - 1) / t) * N))));
    },
    answer(i, known) {
      const y = known ? 1 : 0;
      log.push([i, y]); asked.set(i, y);
      let best = Infinity;
      for (let j = 0; j < nT; j++) for (let k = 0; k < nA; k++) {
        const g = j * nA + k;
        sse[g] += (y - 1 / (1 + Math.exp(T[j] * (x[i] - A[k])))) ** 2;
        if (sse[g] < best) { best = sse[g]; a = A[k]; t = T[j]; }
      }
    },
    done: () => log.length >= (options.maxItems ?? 60),
    estimate() {
      let k = 0, c = 0;
      for (let i = 0; i < N; i++) { const q = asked.get(i) ?? at(x[i]); k += q; c += q * p[i]; }
      c = Math.min(1, c);
      const r = Math.min(1, 0.8 / Math.sqrt(log.length + 5));
      return {
        known: k, lo: k * (1 - r), hi: Math.min(N, k * (1 + r)), coverage: c, covLo: c * (1 - r), covHi: Math.min(1, c * (1 + r)),
        level: Math.min(9.9, (9.9 * k) / N), band: Math.min(6, 1 + Math.floor((6 * k) / N)),
      };
    },
    predict: (ix) => Float64Array.from(ix, (i) => at(x[i])),
    state: () => ({ log }),
  };
}
export function restore(state, { words, rng, options }) {
  const c = createTest({ words, rng, options });
  for (const [i, k] of state.log) c.answer(i, k === 1);
  return c;
}
