// Shared by the baselines: P(know) = sigmoid(s * (a - c * x)) with a grid posterior over a (and c).
// Deliberately simple: one ability, no traits, no kanji. s < 1 stands for doubt about the word's difficulty and
// e0, e1 are fixed rates of wrong misses and wrong passes; only the "ability" baseline uses them.
const cache = new WeakMap();

export function gridLogistic(words, name, xOf, { aSd = 3, cs = [1], cW = [1], sOf = null, e0 = 0, e1 = 0 }) {
  let per = cache.get(words);
  if (!per) cache.set(words, (per = new Map()));
  let M = per.get(name);
  if (!M) per.set(name, (M = tables(words, xOf, cs, sOf)));
  const { N, x, sc, A, sumK, sumC, varK, varC, lo: xLo, hi: xHi, kinds, kindOf } = M;
  const G = A.length * cs.length;
  const lp = new Float64Array(G);
  const reset = () => { for (let j = 0; j < cs.length; j++) for (let k = 0; k < A.length; k++) lp[j * A.length + k] = Math.log(cW[j]) - 0.5 * (A[k] / aSd) ** 2; };
  reset();
  const weights = () => {
    let m = -Infinity;
    for (const v of lp) if (v > m) m = v;
    const w = lp.map((v) => Math.exp(v - m));
    let s = 0;
    for (const v of w) s += v;
    return w.map((v) => v / s);
  };
  const quant = (w, mu, va, q, lo, hi) => { // quantile of a mixture of normals
    for (let it = 0; it < 50; it++) {
      const m = (lo + hi) / 2;
      let s = 0;
      for (let g = 0; g < G; g++) if (w[g] > 1e-9) s += w[g] * Phi((m - mu[g]) / Math.sqrt(va[g] + 1e-12));
      if (s < q) lo = m; else hi = m;
    }
    return (lo + hi) / 2;
  };
  return {
    N, x,
    add(i, known) {
      for (let j = 0; j < cs.length; j++) for (let k = 0; k < A.length; k++) {
        const f = sc[i] * (A[k] - cs[j] * x[i]);
        if (e0 + e1 > 0) {
          const q = e1 + (1 - e0 - e1) / (1 + Math.exp(-f));
          lp[j * A.length + k] += Math.log(known ? q : 1 - q);
        } else lp[j * A.length + k] -= Math.log1p(Math.exp(known ? -f : f));
      }
    },
    theta() { // posterior mean and sd of a, in units of x (a / c)
      const w = weights();
      let m = 0, v = 0;
      for (let j = 0; j < cs.length; j++) for (let k = 0; k < A.length; k++) m += w[j * A.length + k] * (A[k] / cs[j]);
      for (let j = 0; j < cs.length; j++) for (let k = 0; k < A.length; k++) v += w[j * A.length + k] * (A[k] / cs[j] - m) ** 2;
      return { mean: m, sd: Math.sqrt(v) };
    },
    predict(indices) {
      const w = weights(), out = new Float64Array(indices.length);
      const aw = new Float64Array(G), aa = new Float64Array(G), ac = new Float64Array(G);
      let na = 0;
      for (let j = 0; j < cs.length; j++) for (let k = 0; k < A.length; k++) { const g = j * A.length + k; if (w[g] > 1e-5) { aw[na] = w[g]; aa[na] = A[k]; ac[na++] = cs[j]; } }
      let tot = 0;
      for (let h = 0; h < na; h++) tot += aw[h];
      // the curve is smooth in x: tabulate it once per value of s, where needed, and interpolate
      const n = 256, step = (xHi - xLo) / n, tab = kinds.map(() => null);
      for (let m = 0; m < out.length; m++) {
        const i = indices[m], kd = kindOf[i];
        const T = (tab[kd] ??= new Float64Array(n + 2).fill(-1)), u = (x[i] - xLo) / step, t = Math.min(n, Math.floor(u));
        for (let v = t; v <= t + 1; v++) if (T[v] < 0) {
          let q = 0;
          for (let h = 0; h < na; h++) q += aw[h] / (1 + Math.exp(-kinds[kd] * (aa[h] - ac[h] * (xLo + v * step))));
          T[v] = Math.min(1, q / tot);
        }
        out[m] = T[t] + (u - t) * (T[t + 1] - T[t]);
      }
      return out;
    },
    estimate() {
      const w = weights();
      let k = 0, c = 0;
      for (let g = 0; g < G; g++) { k += w[g] * sumK[g]; c += w[g] * sumC[g]; }
      const lo = Math.min(k, quant(w, sumK, varK, 0.05, 0, N)), hi = Math.max(k, quant(w, sumK, varK, 0.95, 0, N));
      const covLo = Math.min(c, quant(w, sumC, varC, 0.05, 0, 1)), covHi = Math.max(c, quant(w, sumC, varC, 0.95, 0, 1));
      return { known: k, lo, hi, coverage: c, covLo, covHi, level: Math.min(9.9, (9.9 * k) / N), band: Math.min(6, 1 + Math.floor((6 * k) / N)) };
    },
  };
}

function tables(words, xOf, cs, sOf) {
  const sc = Float64Array.from(words, (w) => (sOf ? sOf(w) : 1)), kinds = [...new Set(sc)], at = new Map(kinds.map((v, i) => [v, i]));
  const N = words.length, raw = Float64Array.from(words, xOf);
  let m = 0;
  for (const v of raw) m += v / N;
  const x = raw.map((v) => v - m);
  let sp = 0;
  for (const w of words) sp += w.p;
  let ext = 0;
  for (const v of x) ext = Math.max(ext, Math.abs(v));
  const top = Math.max(8, Math.min(20, ext * Math.max(...cs) + 4)), nA = 161;
  const A = Float64Array.from({ length: nA }, (_, k) => -top + (2 * top * k) / (nA - 1));
  const G = nA * cs.length;
  const sumK = new Float64Array(G), sumC = new Float64Array(G), varK = new Float64Array(G), varC = new Float64Array(G);
  for (let j = 0; j < cs.length; j++) for (let k = 0; k < nA; k++) {
    const g = j * nA + k;
    for (let i = 0; i < N; i++) {
      const q = 1 / (1 + Math.exp(-sc[i] * (A[k] - cs[j] * x[i]))), pi = words[i].p / sp;
      sumK[g] += q; varK[g] += q * (1 - q); sumC[g] += q * pi; varC[g] += q * (1 - q) * pi * pi;
    }
  }
  let lo = Infinity, hi = -Infinity;
  for (const v of x) { if (v < lo) lo = v; if (v > hi) hi = v; }
  return { N, x, sc, A, sumK, sumC, varK, varC, lo, hi: hi > lo ? hi : lo + 1, kinds, kindOf: Int32Array.from(sc, (v) => at.get(v)) };
}

export function Phi(t) { // normal cdf, |error| < 7.5e-8 (Abramowitz & Stegun 26.2.17)
  const u = 1 / (1 + 0.2316419 * Math.abs(t));
  const d = 0.3989422804014327 * Math.exp(-0.5 * t * t) * u *
    (0.31938153 + u * (-0.356563782 + u * (1.781477937 + u * (-1.821255978 + u * 1.330274429))));
  return t > 0 ? 1 - d : d;
}

/** Turns a model plus a question rule into the candidate interface. */
export function asCandidate({ model, choose, stop }) {
  return ({ words, rng, options = {} }) => {
    const m = model(words), asked = new Set(), log = [];
    const t = {
      next: () => choose({ m, words, rng, asked, log }),
      answer(i, known) { asked.add(i); log.push([i, known ? 1 : 0]); m.add(i, !!known); },
      done: () => log.length >= (options.maxItems ?? 60) || (log.length >= (options.minItems ?? 20) && stop({ m, log })),
      estimate: () => m.estimate(),
      predict: (ix) => m.predict(ix),
      state: () => ({ log }),
    };
    return t;
  };
}
export function restorer(createTest) {
  return (state, { words, rng, options }) => {
    const t = createTest({ words, rng, options });
    for (const [i, k] of state.log) t.answer(i, k === 1);
    return t;
  };
}
