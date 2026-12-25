// The estimator: which words does this person know, how many, and how sure is that?   Interface: tools/bench/README.md
//
//   P(known) = sigmoid( s * r * ( c - b/2 + kinds + traits ) )          everything inside ( ) in units of 2 logits of b
//
// c level; s personal steepness (grid); r flattens the curve for words whose difficulty is doubtful (bs). kinds: loanwords
// and other kana words are easier or harder for this person than b says. traits: rare words and hard kanji weigh more or
// less than b says. All of it has a bell-shaped prior; where real answers gave a number, the prior follows it.
//   P(passed) = known: 1 - slip;  unknown: guess rate of the sentence x personal factor (grid). A lucky guess is not known.
// For every grid point a bell curve is fitted (Laplace, Fisher scoring, warm start), and the grid points are weighted by
// how well they explain the answers. Totals come from draws of that mixture over cells of similar words, predictions from
// its moments, and the next question from the draws: how much would a yes or no narrow down count and coverage?
// All answers count for ever; the level itself may drift with the days. Evidence: research/estimator_entry.md

export const DEFAULTS = {
  steep: [0.35, 0.6, 0.9, 1.3, 1.9, 2.8], steepMid: 1.33, steepSd: 0.53,   // 105 real learners: 0.67 logits per unit of b, sd 40%
  guess: [0.15, 0.8, 2.2], guessW: [0.35, 0.4, 0.25], slip: [0.015], slipW: [1],
  classGuess: [0.02, 0.05, 0.15], anyGuess: 0.05,                          // sentence class 0, 1, 2; class not told
  levelMid: -0.3, levelSd: 2.2,
  kinds: { loan: [1.2, 1.2], kana: [0.3, 0.7] },                           // easier by: mean, sd between people
  traits: { z: 0.3, kg: 0.15 },                                            // sd between people of the weight beyond b
  bs: 1.6,                                                                 // real words miss b by more than bs says
  doubt: 0.3,                                                              // sd of the level that no answer removes; sized on 93 real learners
  drift: 0.03,                                                             // sd of the level's change per square root of a day
  draws: 120, tries: 100, covShare: 0.5, aim: 0.6, aimWidth: 0.25, easy: 0.5,
};
const KNOTS = 4; // of the level's path over the days
const hasKanji = /[㐀-鿿豈-﫿々]|[\ud840-\ud87f]/;
const sig = (f) => 1 / (1 + Math.exp(-f));
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);

// ---- small dense algebra, row-major D x D ----
function cholesky(A, D) { // lower factor in place; returns log determinant of A
  let ld = 0;
  for (let i = 0; i < D; i++) for (let j = 0; j <= i; j++) {
    let s = A[i * D + j];
    for (let k = 0; k < j; k++) s -= A[i * D + k] * A[j * D + k];
    if (i === j) { const d = Math.sqrt(Math.max(s, 1e-12)); A[i * D + i] = d; ld += 2 * Math.log(d); } else A[i * D + j] = s / A[j * D + j];
  }
  return ld;
}
function forward(L, x, D) { for (let i = 0; i < D; i++) { let s = x[i]; for (let k = 0; k < i; k++) s -= L[i * D + k] * x[k]; x[i] = s / L[i * D + i]; } return x; }
function backward(L, x, D) { for (let i = D - 1; i >= 0; i--) { let s = x[i]; for (let k = i + 1; k < D; k++) s -= L[k * D + i] * x[k]; x[i] = s / L[i * D + i]; } return x; }

// ---- what is fixed for a word list ----
const tablesOf = new WeakMap();
function tables(words, o) {
  const key = JSON.stringify([o.traits, o.kinds, o.levelMid, o.levelSd, o.bs]);
  let per = tablesOf.get(words);
  if (!per) tablesOf.set(words, (per = new Map()));
  if (!per.has(key)) per.set(key, build(words, o));
  return per.get(key);
}
function build(words, o) {
  const N = words.length, u = Float64Array.from(words, (w) => w.b / 2);
  let kgMean = 0, nk = 0;
  for (const w of words) if (hasKanji.test(w.w)) { nk++; kgMean += w.x?.kg ?? 0; }
  kgMean /= Math.max(1, nk);
  const cols = { // raw ratings; higher = harder or "is one"
    z: (w) => (3.6 - w.z) / 0.62, kg: (w) => (hasKanji.test(w.w) ? (w.x?.kg ?? 0) - kgMean : 0),
    kana: (w) => (hasKanji.test(w.w) || w.origin === 'gairaigo' ? 0 : 1), loan: (w) => (w.origin === 'gairaigo' ? 1 : 0), kango: (w) => (w.origin === 'kango' ? 1 : 0),
  };
  const names = Object.keys(o.traits).filter((k) => o.traits[k] > 0), feats = [];
  for (const k of names) { const v = beyond(Float64Array.from(words, cols[k]), u); if (v) feats.push(v.map((x) => -x * o.traits[k])); }
  const easier = new Float64Array(N);
  for (const [k, [mid, sd]] of Object.entries(o.kinds)) { const v = Float64Array.from(words, cols[k]); feats.push(v.map((x) => x * sd)); v.forEach((x, i) => { easier[i] += x * mid; }); }
  const D = 1 + feats.length, X = new Float32Array(N * D), off = new Float32Array(N), h = 0.2 * o.bs * o.bs;
  for (let i = 0; i < N; i++) {
    const r = Math.sqrt((1 + 1.17 * h) / (1 + h * words[i].bs ** 2));
    off[i] = r * (o.levelMid - u[i] + easier[i]);
    X[i * D] = r * o.levelSd;
    for (let d = 1; d < D; d++) X[i * D + d] = r * feats[d - 1][i];
  }
  // cells of similar words, for totals
  let sp = 0;
  for (const w of words) sp += w.p;
  const at = new Map(), cn = [], cp = [];
  const cellOf = Int32Array.from(words, (w, i) => {
    if (w.far) return -1; // obscure: hardly anyone knows it, so it counts only once it has been answered
    const kind = cols.kana(w) + 2 * cols.loan(w) + 4 * cols.kango(w), kg = cols.kg(w) > 0.5 ? 1 : 0;
    const key = `${kind} ${kg} ${Math.round(u[i] * 4)} ${Math.round(Math.min(w.z, 6) * 2.5)}`;
    if (!at.has(key)) { at.set(key, at.size); cn.push(0); cp.push(0); }
    const c = at.get(key);
    cn[c]++; cp[c] += w.p / sp;
    return c;
  });
  const M = at.size, cX = new Float64Array(M * D), cO = new Float64Array(M);
  for (let i = 0; i < N; i++) { const c = cellOf[i]; if (c < 0) continue; cO[c] += off[i] / cn[c]; for (let d = 0; d < D; d++) cX[c * D + d] += X[i * D + d] / cn[c]; }
  const share = Float64Array.from(words, (w) => w.p / sp);
  const bands = [0, 0, 0, 0, 0, 0];
  for (const w of words) if (!w.far) bands[clamp((w.lv ?? 1) - 1, 0, 5)]++;
  for (let k = 1; k < 6; k++) bands[k] += bands[k - 1];
  return { N, D, X, off, M, cX, cO, cn: Float64Array.from(cn), cp: Float64Array.from(cp), share, bands, names, far: Uint8Array.from(words, (w) => (w.far ? 1 : 0)), all: words.map((_, i) => i).filter((i) => !words[i].far) };
}
/** What a rating says beyond b: residual of a regression on b and b^2, scaled to sd 1. null if nothing is left. */
function beyond(v, u) {
  const N = v.length, q = [u.map(() => 1), u, u.map((x) => x * x)];
  for (let a = 0; a < 3; a++) {
    for (let c = 0; c < a; c++) { let s = 0; for (let i = 0; i < N; i++) s += q[a][i] * q[c][i]; q[a] = q[a].map((x, i) => x - s * q[c][i]); }
    let n = 0; for (const x of q[a]) n += x * x;
    n = Math.sqrt(n); q[a] = q[a].map((x) => (n > 1e-9 ? x / n : 0));
    let s = 0; for (let i = 0; i < N; i++) s += v[i] * q[a][i];
    v = v.map((x, i) => x - s * q[a][i]);
  }
  let n = 0; for (const x of v) n += x * x;
  n = Math.sqrt(n / N);
  return n > 1e-3 ? v.map((x) => clamp(x / n, -4, 4)) : null;
}

// Fixed bell-shaped draws in +/- pairs: the same for everybody, so the numbers shown do not jitter by themselves.
const drawsOf = new Map();
function fixedDraws(n, D) {
  const key = `${n} ${D}`;
  if (!drawsOf.has(key)) {
    const primes = [2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37, 41, 43, 47, 53], Z = new Float64Array(n * D);
    for (let d = 0; d < D; d++) { const a = Math.sqrt(primes[d % 16] + (d >> 4)) % 1; for (let i = 0; i < n; i += 2) { const v = probit(((i / 2 + 1) * a + 0.5 * a) % 1); Z[i * D + d] = v; if (i + 1 < n) Z[(i + 1) * D + d] = -v; } }
    drawsOf.set(key, Z);
  }
  return drawsOf.get(key);
}
function probit(p) { // Acklam's inverse normal, good to 1e-9 relative in the middle, 1e-4 far out
  p = clamp(p, 1e-6, 1 - 1e-6);
  if (p > 0.5) return -probit(1 - p);
  if (p < 0.02425) { const q = Math.sqrt(-2 * Math.log(p)); return (((((-7.784894002430293e-3 * q - 0.3223964580411365) * q - 2.400758277161838) * q - 2.549732539343734) * q + 4.374664141464968) * q + 2.938163982698783) / ((((7.784695709041462e-3 * q + 0.3224671290700398) * q + 2.445134137142996) * q + 3.754408661907416) * q + 1); }
  const q = p - 0.5, r = q * q;
  return ((((((-39.69683028665376 * r + 220.9460984245205) * r - 275.9285104469687) * r + 138.357751867269) * r - 30.66479806614716) * r + 2.506628277459239) * q) / (((((-54.47609879822406 * r + 161.5858368580409) * r - 155.6989798598866) * r + 66.80131188771972) * r - 13.28068155288572) * r + 1);
}

function make({ words, rng, options = {} }, saved) {
  const o = { ...DEFAULTS, ...options }, T = tables(words, o), { N, D: D0, X, off } = T;
  let D = D0, days = null;                 // D grows by the knots of the level's path once answers span several days
  const log = [];                          // [index, known, class or -1, day]
  const last = new Map();                  // word -> its latest answer
  let O = new Float64Array(256), Y = new Uint8Array(256), G = new Float64Array(256), R = new Float64Array(256 * D);
  let today = 0, n = 0;
  const H = [];                            // the grid
  { const pr = o.steep.map((s) => s * Math.exp(-0.5 * ((s - o.steepMid) / o.steepSd) ** 2));
    o.steep.forEach((s, a) => o.guess.forEach((g, b) => o.slip.forEach((e, c) => H.push({ s, a, g, e, lp: Math.log(pr[a] * o.guessW[b] * o.slipW[c]), m: new Float64Array(D), m0: new Float64Array(D), n0: 0, L: null, lz: 0, w: 0, at: -1 })))); }

  // ---- fitting ----
  function row(k, i, day) { // features of answer k
    O[k] = off[i];
    for (let d = 0; d < D0; d++) R[k * D + d] = X[i * D0 + d];
    if (days) { const v = path(today - day); for (let d = 0; d < KNOTS; d++) R[k * D + D0 + d] = (X[i * D0] / o.levelSd) * v[d]; }
  }
  function path(age) { // level `age` days ago minus level now: random walk, linear between the knots
    const v = new Float64Array(KNOTS);
    for (let d = 0, from = 0; d < KNOTS; d++) { const to = days[d]; if (to > from) v[d] = (o.drift * Math.sqrt(to - from) * clamp(age - from, 0, to - from)) / (to - from); from = to; }
    return v;
  }
  function relayout() { // new day: ages change, and with them all rows
    const ages = [...new Set(log.map((l) => today - l[3]).filter((a) => a > 0))].sort((a, b) => a - b), had = D;
    days = ages.length ? Array.from({ length: KNOTS }, (_, k) => ages[Math.min(ages.length - 1, Math.floor(((k + 1) * ages.length) / KNOTS - 1e-9))]) : null;
    D = D0 + (days ? KNOTS : 0);
    R = new Float64Array(Math.max(256, 2 * log.length) * D);
    if (R.length / D > O.length) { const g = (A, B) => { B.set(A); return B; }, c = R.length / D; O = g(O, new Float64Array(c)); Y = g(Y, new Uint8Array(c)); G = g(G, new Float64Array(c)); }
    log.forEach((l, k) => row(k, l[0], l[3]));
    if (D !== had) { for (const h of H) { const m = new Float64Array(D); m.set(h.m.subarray(0, Math.min(D, had))); h.m = m; h.m0 = new Float64Array(D); } gb = new Float64Array(D); mb = new Float64Array(D); sb = new Float64Array(D); }
  }
  let gb = new Float64Array(D), mb = new Float64Array(D), sb = new Float64Array(D); // scratch: gradient, trial centre, one row
  function objective(h, m) {
    let s = 0;
    for (let d = 0; d < D; d++) s -= 0.5 * m[d] * m[d];
    for (let k = 0, r = 0; k < n; k++) {
      let f = O[k];
      for (let d = 0; d < D; d++) f += R[r++] * m[d];
      const g = Math.min(0.6, h.g * G[k]), q = g + (1 - h.e - g) * sig(h.s * f);
      s += Math.log(Y[k] ? q : 1 - q);
    }
    return s;
  }
  /** Slope and curvature of h at its centre, from the first `upto` answers. Leaves the factored curvature in h.L. */
  function shape(h, upto) {
    const A = h.L?.length === D * D ? h.L.fill(0) : new Float64Array(D * D), g = gb, { s, e, m } = h;
    let val = 0;
    for (let d = 0; d < D; d++) { A[d * D + d] = 1; g[d] = -m[d]; val -= 0.5 * m[d] * m[d]; }
    for (let k = 0; k < upto; k++) {
      const r = k * D;
      let f = O[k];
      for (let d = 0; d < D; d++) f += R[r + d] * m[d];
      const gu = Math.min(0.6, h.g * G[k]), p = sig(s * f), q = gu + (1 - e - gu) * p, dq = (1 - e - gu) * p * (1 - p) * s, v = Math.max(1e-9, q * (1 - q));
      const a = (dq * (Y[k] - q)) / v, w = (dq * dq) / v;
      val += Math.log(Y[k] ? q : 1 - q);
      for (let d = 0; d < D; d++) { const x = R[r + d], wx = w * x; g[d] += a * x; for (let c = 0; c <= d; c++) A[d * D + c] += wx * R[r + c]; }
    }
    h.lz = val - 0.5 * cholesky(A, D); h.L = A; h.at = upto;
    return val;
  }
  function fit(h, steps) { // Fisher scoring with step halving, from the last centre; ends with the shape at the point reached
    let val = shape(h, n);
    for (let it = 0; it < steps; it++) {
      const g = gb;
      forward(h.L, g, D);
      let gain = 0, big = 0, t = 1, found = false;
      for (const x of g) gain += x * x;
      if (gain < 1e-5) break;              // what a full step could still add to the log posterior, times two
      backward(h.L, g, D);
      for (const x of g) big = Math.max(big, Math.abs(x));
      if (big > 3) t = 3 / big;
      for (let c = 0; c < 8 && !found; c++, t /= 2) { for (let d = 0; d < D; d++) mb[d] = h.m[d] + t * g[d]; found = objective(h, mb) > val; }
      if (!found) break;
      h.m.set(mb);
      val = shape(h, n);
    }
    h.m0.set(h.m); h.n0 = n;
  }
  /** One more answer without refitting: a single step from the current centre. Used between refits of a long history. */
  function step(h, k) {
    const { s, e, L } = h, r = k * D, x = R.subarray(r, r + D), z = gb;
    let f = O[k], c = 0;
    for (let d = 0; d < D; d++) f += x[d] * h.m[d];
    const gu = Math.min(0.6, h.g * G[k]), p = sig(s * f), q = gu + (1 - e - gu) * p, dq = (1 - e - gu) * p * (1 - p) * s, v = Math.max(1e-9, q * (1 - q)), w = (dq * dq) / v;
    z.set(x); forward(L, z, D);
    for (let d = 0; d < D; d++) c += z[d] * z[d];
    h.lz += Math.log(Y[k] ? q : 1 - q) - 0.5 * Math.log(1 + w * c);
    const a = (dq * (Y[k] - q)) / v / (1 + w * c), y = sb, sw = Math.sqrt(w);
    backward(L, z, D);
    for (let d = 0; d < D; d++) { h.m[d] += a * z[d]; y[d] = x[d] * sw; }
    for (let i = 0; i < D; i++) { // rank-one update of the factor
      const l = L[i * D + i], t = Math.hypot(l, y[i]), cs = t / l, sn = y[i] / l;
      L[i * D + i] = t;
      for (let j = i + 1; j < D; j++) { L[j * D + i] = (L[j * D + i] + sn * y[j]) / cs; y[j] = cs * y[j] - sn * L[j * D + i]; }
    }
    h.at = k + 1;
  }
  let mix = null, drawn = null;            // caches, cleared by every answer
  /** Grid points that matter are fitted again after every answer (later: after every 4% more answers); the others are
   *  carried along by single steps and fitted again every tenth answer, so that none is lost for good. */
  function refit(force) {
    mix = drawn = null;
    for (const h of H) {
      const wait = h.w > 1e-5 ? n / 25 - 8 : Math.max(10, n / 12);
      if (force || n - h.n0 >= wait) fit(h, 12); else while (h.at < n) step(h, h.at);
    }
    weigh();
  }
  function weigh() {
    let top = -Infinity, sum = 0;
    for (const h of H) top = Math.max(top, h.lp + h.lz);
    for (const h of H) sum += (h.w = Math.exp(h.lp + h.lz - top));
    for (const h of H) h.w /= sum;
  }

  // ---- using the fit ----
  /** One bell curve per steepness (moments of its grid points), as { s, w, m, C } with C C' = covariance. */
  function moments() {
    if (mix) return mix;
    mix = [];
    for (let a = 0; a < o.steep.length; a++) {
      const hs = H.filter((h) => h.a === a && h.w > 1e-5);
      let w = 0; for (const h of hs) w += h.w;
      if (w < 0.004) continue;
      const m = new Float64Array(D0), S = new Float64Array(D0 * D0);
      for (const h of hs) for (let d = 0; d < D0; d++) m[d] += (h.w / w) * h.m[d];
      for (const h of hs) {
        for (let d = 0; d < D0; d++) { const v = new Float64Array(D); v[d] = 1; backward(h.L, forward(h.L, v, D), D); for (let c = 0; c < D0; c++) S[d * D0 + c] += (h.w / w) * (v[c] + (h.m[d] - m[d]) * (h.m[c] - m[c])); }
      }
      S[0] += (o.doubt / o.levelSd) ** 2;
      cholesky(S, D0);
      mix.push({ s: o.steep[a], w, m, C: S });
    }
    return mix;
  }
  function prob(i) {
    let p = 0, tot = 0;
    for (const { s, w, m, C } of moments()) {
      const r = i * D0;
      let f = off[i], v = 0;
      for (let d = 0; d < D0; d++) { f += X[r + d] * m[d]; let t = 0; for (let c = d; c < D0; c++) t += C[c * D0 + d] * X[r + c]; v += t * t; }
      p += w / (1 + Math.exp((-s * f) / Math.sqrt(1 + 0.3927 * s * s * v))); tot += w;
    }
    return p / tot;
  }
  /** P(known) of a word after its own answer (rates: the average over the grid). */
  function rates() { let e = 0, g = 0; for (const h of H) { e += h.w * h.e; g += h.w * h.g; } return { e, g }; }
  function after(p, l, { e, g }) { const gu = Math.min(0.6, g * (l[2] < 0 ? o.anyGuess : o.classGuess[l[2]])); return l[1] ? (p * (1 - e)) / (p * (1 - e) + (1 - p) * gu) : (p * e) / (p * e + (1 - p) * (1 - gu)); }

  /** Draws of (steepness, rates, curve) from the mixture, with count and coverage for each. */
  function draws() {
    if (drawn) return drawn;
    const hs = H.filter((h) => h.w > 0.003), out = [];
    let tot = 0; for (const h of hs) tot += h.w;
    const Z = fixedDraws(o.draws + 2 * H.length, D + 1);
    let z = 0;
    for (const h of hs) {
      const k = 2 * Math.max(1, Math.round((o.draws * h.w) / tot / 2));
      for (let j = 0; j < k; j++, z++) {
        const v = backward(h.L, Z.slice(z * (D + 1), z * (D + 1) + D), D);
        for (let d = 0; d < D; d++) v[d] += h.m[d];
        out.push({ s: h.s, e: h.e, g: h.g, w: h.w / tot / k, v, x: (Z[z * (D + 1) + D] * o.doubt) / o.levelSd, K: 0, C: 0 });
      }
    }
    const { M, cX, cO, cn, cp } = T;
    for (const q of out) {
      const v = q.v, v0 = v[0];
      v[0] += q.x;
      for (let c = 0, r = 0; c < M; c++) { let f = cO[c]; for (let d = 0; d < D0; d++) f += cX[r++] * v[d]; const p = sig(q.s * f); q.K += cn[c] * p; q.C += cp[c] * p; }
      v[0] = v0;
    }
    return (drawn = out);
  }
  function quantiles(key, extra) { // of the draws, linear between their weighted middles
    const d = [...draws()].sort((a, b) => a[key] - b[key]);
    return [0.05, 0.5, 0.95].map((q) => {
      let c = 0, px = d[0][key], pc = 0;
      for (const x of d) { const mid = c + x.w / 2; if (mid >= q) return px + (mid > pc ? ((q - pc) / (mid - pc)) * (x[key] - px) : 0); px = x[key]; pc = mid; c += x.w; }
      return px;
    }).map((x) => x + extra);
  }
  function estimate() {
    let dk = 0, dc = 0;
    const r = rates();
    for (const [i, l] of last) { const p = T.far[i] ? 0 : prob(i), t = after(prob(i), l, r) - p; dk += t; dc += t * T.share[i]; }
    const k = quantiles('K', dk).map((x) => clamp(x, 0, N)), c = quantiles('C', dc).map((x) => clamp(x, 0, 1));
    let band = 1;
    while (band < 6 && k[1] >= T.bands[band - 1]) band++;
    return { known: k[1], lo: k[0], hi: k[2], coverage: c[1], covLo: c[0], covHi: c[2], level: clamp((9.9 * k[1]) / Math.max(1, T.all.length), 0, 9.9), band };
  }

  // ---- the next question ----
  const untested = () => { const out = T.all.filter((i) => !last.has(i)); return out.length ? out : words.map((_, i) => i).filter((i) => !last.has(i)); }; // obscure ones only when nothing else is left
  /** A mix of easy, middling and hard words: up to tries/10 untested words from each tenth of the P(known) scale. */
  function candidates(free) {
    if (free <= o.tries) return untested();
    const v = new Float64Array(D0), B = 10, per = Math.ceil(o.tries / B), lo = new Float64Array(B - 1), out = [];
    let s = 0;
    for (const q of moments()) { s += q.w * q.s; for (let d = 0; d < D0; d++) v[d] += q.w * q.s * q.m[d]; }
    for (let k = 1; k < B; k++) lo[k - 1] = Math.log(k / (B - k));
    const bin = Array.from({ length: B }, () => []);
    for (let i = 0, r = 0; i < N; i++) {
      let f = s * off[i];
      for (let d = 0; d < D0; d++) f += X[r++] * v[d];
      let k = 0;
      while (k < B - 1 && f > lo[k]) k++;
      if (!T.far[i]) bin[k].push(i);
    }
    let want = 0;
    for (let k = B - 1; k >= 0; k--) { // easiest first; what a tenth cannot give is taken from the next one
      const b = bin[k];
      want += per;
      for (let t = 0; want > 0 && t < 4 * per && b.length; t++) { const j = rng.int(b.length), i = b[j]; b[j] = b[b.length - 1]; b.pop(); if (!last.has(i)) { out.push(i); want--; } }
    }
    return out.length ? out : untested();
  }
  function next() {
    const free = N - last.size;
    if (free <= 0) return 0;
    let misses = 0;
    for (let k = log.length - 1; k >= 0 && !log[k][1]; k--) misses++;
    const seen = candidates(free);
    const Q = draws();
    let mK = 0, mC = 0, vK = 0, vC = 0;
    for (const q of Q) { mK += q.w * q.K; mC += q.w * q.C; }
    for (const q of Q) { vK += q.w * (q.K - mK) ** 2; vC += q.w * (q.C - mC) ** 2; }
    const floor = misses ? Math.min(0.9, o.easy + 0.15 * (misses - 1)) : 0; // after misses, something they probably know
    let best = -1, bestU = -Infinity;
    for (const i of seen) {
      let y = 0, p = 0, cK = 0, cC = 0;
      const r = i * D0;
      for (const q of Q) {
        let f = off[i];
        for (let d = 0; d < D0; d++) f += X[r + d] * q.v[d];
        const k = sig(q.s * f), g = Math.min(0.6, q.g * o.anyGuess), a = g + (1 - q.e - g) * k;
        y += q.w * a; p += q.w * k; cK += q.w * a * (q.K - mK); cC += q.w * a * (q.C - mC);
      }
      const vy = Math.max(1e-6, y * (1 - y));
      let U = (1 - o.covShare) * (cK * cK) / (vy * vK + 1e-12) + o.covShare * (cC * cC) / (vy * vC + 1e-15);
      U *= Math.exp(-0.5 * ((p - o.aim) / o.aimWidth) ** 2);
      if (p < floor) U = p - 10;           // too hard right now: of those, the easiest
      if (U > bestU) { bestU = U; best = i; }
    }
    return best;
  }

  function answer(i, known, info) {
    const day = Number.isFinite(info?.day) ? info.day : today, cls = [0, 1, 2].includes(info?.sentenceClass) ? info.sentenceClass : -1;
    const l = [i, known ? 1 : 0, cls, day], again = last.has(i);
    last.set(i, l);
    if (again) { drawn = null; return; } // a second answer is about memory, not about the level
    log.push(l);
    refit(add(l));
  }
  function add(l) { // true if the days changed, so that everything must be fitted again
    const moved = l[3] !== today && (l[3] > today || !days);
    if (moved) { today = Math.max(today, l[3]); relayout(); }
    n = log.length;
    if (n > O.length || n * D > R.length) { const c = Math.max(2 * n, 256), g = (A, B) => { B.set(A.subarray(0, B.length)); return B; }; O = g(O, new Float64Array(c)); Y = g(Y, new Uint8Array(c)); G = g(G, new Float64Array(c)); R = g(R, new Float64Array(c * D)); }
    row(n - 1, l[0], l[3]); Y[n - 1] = l[1]; G[n - 1] = l[2] < 0 ? o.anyGuess : o.classGuess[l[2]];
    return moved;
  }

  if (saved) {
    for (const l of saved.log) { log.push(l); }
    today = saved.today;
    n = log.length;
    if (n) { relayout(); log.forEach((l, k) => { Y[k] = l[1]; G[k] = l[2] < 0 ? o.anyGuess : o.classGuess[l[2]]; }); }
    for (const l of saved.last) last.set(l[0], l);
  }
  if (saved?.fit.length) { H.forEach((h, k) => { const [n0, m] = saved.fit[k]; h.m0.set(m); h.m.set(m); h.n0 = n0; shape(h, n0); while (h.at < n) step(h, h.at); }); weigh(); } else refit(true);
  return {
    next, answer, estimate,
    /** The chance from the level alone, without the word's own answer. */
    prior(ix) { return Float64Array.from(ix, (i) => clamp(prob(i), 0, 1)); },
    predict(ix) { const out = new Float64Array(ix.length), r = rates(); for (let k = 0; k < ix.length; k++) { const l = last.get(ix[k]), p = prob(ix[k]); out[k] = clamp(l ? after(p, l, r) : p, 0, 1); } return out; },
    done() { const m = log.length; if (m >= (o.maxItems ?? 60)) return true; if (m < (o.minItems ?? 20)) return false; const e = estimate(); return (e.hi - e.lo) / N < 0.08 && e.covHi - e.covLo < 0.08; },
    state: () => ({ v: 1, today, log: log.map((l) => [...l]), last: [...last.values()].map((l) => [...l]), fit: H.map((h) => [h.n0, Array.from(h.m0)]) }),
  };
}
export const createTest = (a) => make(a);
export const restore = (state, a) => make(a, state);
