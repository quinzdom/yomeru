// Scoring. Everything here is a plain function of (truth, estimate, predictions); no simulator knowledge.
export const Z90 = 1.6448536269514722;
export const CLIP = 1e-3; // predictions are clipped to [CLIP, 1-CLIP] before the log loss

/** Winkler score of a 90% interval: width plus 20 x the distance by which it misses. Proper; lower is better. */
export function intervalScore(lo, hi, x, alpha = 0.1) {
  return (hi - lo) + (2 / alpha) * Math.max(0, lo - x) + (2 / alpha) * Math.max(0, x - hi);
}

export function logLoss(p, y) {
  let s = 0;
  for (let i = 0; i < p.length; i++) {
    const q = Math.min(1 - CLIP, Math.max(CLIP, p[i]));
    s -= y[i] ? Math.log(q) : Math.log(1 - q);
  }
  return s / p.length;
}

export function brier(p, y) {
  let s = 0;
  for (let i = 0; i < p.length; i++) s += (p[i] - y[i]) ** 2;
  return s / p.length;
}

export const BINS = 10;
/** Reliability bins: [count, sum of predictions, sum of outcomes] for ten equal-width bins. */
export function reliability(p, y) {
  const r = Array.from({ length: BINS }, () => [0, 0, 0]);
  for (let i = 0; i < p.length; i++) {
    const c = r[Math.min(BINS - 1, Math.floor(p[i] * BINS))];
    c[0]++; c[1] += p[i]; c[2] += y[i];
  }
  return r;
}
export function ece(bins) {
  let n = 0, s = 0;
  for (const [c, a, b] of bins) { n += c; s += Math.abs(a - b); }
  return n ? s / n : NaN;
}

/** Ascending sort of finite numbers: spread over equal buckets, then each small bucket by insertion. Several times faster than sort(). */
export function sortNumbers(x) {
  const n = x.length;
  if (n < 200) return x.sort();
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < n; i++) { if (x[i] < lo) lo = x[i]; if (x[i] > hi) hi = x[i]; }
  const f = (n - 1) / (hi - lo);
  if (!Number.isFinite(f)) return x.sort();
  const at = new Int32Array(n + 1), out = new Float64Array(n), b = new Int32Array(n);
  for (let i = 0; i < n; i++) { b[i] = (x[i] - lo) * f; at[b[i] + 1]++; }
  for (let k = 1; k <= n; k++) at[k] += at[k - 1];
  for (let i = 0; i < n; i++) out[at[b[i]]++] = x[i]; // afterwards at[k] is the end of bucket k
  for (let k = 0, a = 0; k < n; a = at[k++]) {
    if (at[k] - a > 24) { out.subarray(a, at[k]).sort(); continue; }
    for (let i = a + 1; i < at[k]; i++) { const v = out[i]; let j = i - 1; while (j >= a && out[j] > v) { out[j + 1] = out[j]; j--; } out[j + 1] = v; }
  }
  return out;
}

/** Area under the ROC curve, ties counted half. Exact: rank sums are multiples of one half. */
export function auc(p, y) {
  const n = p.length;
  let pos = 0;
  for (let i = 0; i < n; i++) if (y[i]) pos++;
  const neg = n - pos;
  let P = new Float64Array(pos), Q = new Float64Array(neg);
  if (!pos || !neg) return NaN;
  for (let i = 0, a = 0, b = 0; i < n; i++) if (y[i]) P[a++] = p[i]; else Q[b++] = p[i];
  P = sortNumbers(P); Q = sortNumbers(Q);
  let rankSum = 0;
  for (let a = 0, b = 0; a < pos;) { // groups of equal values, from the lowest that holds a positive
    const v = P[a];
    while (b < neg && Q[b] < v) b++;
    let a2 = a, b2 = b;
    while (a2 < pos && P[a2] === v) a2++;
    while (b2 < neg && Q[b2] === v) b2++;
    rankSum += (a2 - a) * ((a + b + a2 + b2 + 1) / 2);
    a = a2; b = b2;
  }
  return (rankSum - (pos * (pos + 1)) / 2) / (pos * neg);
}

/**
 * The frontier, defined without looking at any algorithm: sort the pool by prior difficulty b, take the share
 * the learner knows in a moving window (5% of the pool), and keep the 10% of words whose window is closest to one half.
 */
export function frontier(world, y) {
  const { N, byB } = world, h = Math.max(10, Math.round(N * 0.025));
  const c = new Float64Array(N + 1);
  for (let i = 0; i < N; i++) c[i + 1] = c[i] + y[byB[i]];
  const d = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    const a = Math.max(0, i - h), e = Math.min(N, i + h + 1);
    d[i] = Math.abs((c[e] - c[a]) / (e - a) - 0.5);
  }
  const m = Math.round(N * 0.1), limit = d.slice().sort()[Math.max(0, m - 1)], pos = [];
  for (let i = 0; i < N; i++) if (d[i] <= limit) pos.push(i);
  pos.sort((i, j) => d[i] - d[j] || i - j);
  return Int32Array.from(pos.slice(0, m), (i) => byB[i]);
}

/** Best possible log loss for any predictor that is a monotone function of b alone (isotonic fit to the full truth). */
export function isotonicFloor(world, y) {
  const { N, byB } = world, v = [], w = [];
  for (let i = 0; i < N; i++) { // non-increasing in b
    let a = y[byB[i]], n = 1;
    while (v.length && v[v.length - 1] <= a) { const m = w.pop(); a = (a * n + v.pop() * m) / (n + m); n += m; }
    v.push(a); w.push(n);
  }
  const q = new Float64Array(N);
  let i = 0;
  for (let k = 0; k < v.length; k++) for (let j = 0; j < w[k]; j++) q[byB[i++]] = v[k];
  return q;
}

export function quantile(x, q) {
  const s = Array.from(x).filter(Number.isFinite).sort((a, b) => a - b);
  if (!s.length) return NaN;
  const h = (s.length - 1) * q, l = Math.floor(h);
  return s[l] + (h - l) * ((s[l + 1] ?? s[l]) - s[l]);
}
export function mean(x) { let s = 0, n = 0; for (const v of x) if (Number.isFinite(v)) { s += v; n++; } return n ? s / n : NaN; }

export function longestRun(answers, value) {
  let best = 0, cur = 0;
  for (const a of answers) { cur = a === value ? cur + 1 : 0; if (cur > best) best = cur; }
  return best;
}

/**
 * How alike words that share a part are, beyond what difficulty explains: the correlation of (known - expected)
 * over pairs of words sharing an id in `partsOf` (kanji, or kanji readings). `use` lists the words to look at;
 * `ok(i, j)` can exclude pairs. Each part counts in proportion to its number of words, not of pairs; parts with
 * more than 60 words use a random 60. `se` treats parts as independent.
 */
export function kinCorrelation(partsOf, use, y, expected, rng, ok = () => true) {
  const by = new Map();
  for (const i of use) for (const k of partsOf[i]) { if (!by.has(k)) by.set(k, []); by.get(k).push(i); }
  const S = [], V = [];
  let n = 0;
  for (let g of by.values()) {
    if (g.length < 2) continue;
    if (g.length > 60) { g = g.slice(); for (let i = 0; i < 60; i++) { const j = i + Math.floor(rng() * (g.length - i)); [g[i], g[j]] = [g[j], g[i]]; } g.length = 60; }
    let s = 0, v = 0, m = 0;
    for (let a = 0; a < g.length; a++) for (let b = 0; b < a; b++) {
      if (!ok(g[a], g[b])) continue;
      const p = y[g[a]] - expected[g[a]], q = y[g[b]] - expected[g[b]];
      s += p * q; v += (p * p + q * q) / 2; m++;
    }
    if (!m) continue;
    n += m; S.push((s / m) * g.length); V.push((v / m) * g.length);
  }
  const v = V.reduce((a, b) => a + b, 0), r = S.reduce((a, b) => a + b, 0) / v;
  return { r, se: Math.sqrt(S.reduce((a, x, k) => a + (x - r * V[k]) ** 2, 0)) / v, n };
}
