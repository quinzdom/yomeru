// engine/candidates/neon.js
// Hierarchical Bayesian mixture estimator: exact 1D quadrature + Laplace multi-trait Bayes factors.

const PI_OVER_8 = Math.PI / 8;
const SQRT1_2 = 0.7071067811865475;
const INV_SQRT_2PI = 0.3989422804014327;
const D_TRAITS = 6;
const DIM = 1 + D_TRAITS;

// 5-point Gauss-Hermite nodes and weights for Z ~ N(0, 1)
const GH5_Z = [-2.8569700138728056, -1.3556261799742659, 0, 1.3556261799742659, 2.8569700138728056];
const GH5_W = [0.011257411327720689, 0.22207592200561264, 0.5333333333333333, 0.22207592200561264, 0.011257411327720689];

// 3-point Gauss-Hermite nodes and weights for Z ~ N(0, 1)
const GH3_Z = [-1.7320508075688772, 0, 1.7320508075688772];
const GH3_W = [1 / 6, 2 / 3, 1 / 6];

// Hyperparameter grid: slopes, monotonic skews, error regimes
const SLOPES = [0.40, 0.72, 1.15, 1.80, 2.85];
const SLOPE_PRIORS = [0.14, 0.26, 0.30, 0.20, 0.10];

const SKEW_NUS = [0.42, 1.0, 2.4];
const SKEW_PRIORS = [0.20, 0.60, 0.20];

// Skew parameters normalized so q(0) = 0.5 and q'(0) = 0.25 for every nu
const SKEWS = SKEW_NUS.map((nu, idx) => {
  const p0 = Math.pow(2, -1 / nu);
  const c = nu === 1 ? 0 : Math.log(p0 / (1 - p0));
  const s = nu === 1 ? 1 : 1 / (2 * nu * (1 - p0));
  return { nu, c, s, prior: SKEW_PRIORS[idx] };
});

// Error regimes: [slip e0, [guess class 0, class 1, class 2], prior]
const ERRS = [
  { e0: 0.018, g: [0.02, 0.05, 0.15], prior: 0.58 },  // normal
  { e0: 0.018, g: [0.09, 0.15, 0.28], prior: 0.18 },  // moderate guesser
  { e0: 0.020, g: [0.16, 0.24, 0.38], prior: 0.09 },  // heavy guesser
  { e0: 0.090, g: [0.10, 0.13, 0.22], prior: 0.15 },  // sloppy motor taps
];

// Prior mass across trait-shrinkage levels: pure 1D, moderate traits, strong traits
const TAU_PRIOR_1D = 0.45;
const TAU_PRIOR_MED = 0.33;
const TAU_PRIOR_HI = 0.22;
const TAU_MED = 0.38;
const TAU_HI = 0.82;

// Irreducible model-misspecification SD on the logit-proportion scale
const SYS_SD_KNOWN = 0.18;
const SYS_SD_COV = 0.20;

// Build static grid specs once
const GRID_1D = [];
for (let si = 0; si < SLOPES.length; si++) {
  for (let ki = 0; ki < SKEWS.length; ki++) {
    for (let ei = 0; ei < ERRS.length; ei++) {
      const prior = TAU_PRIOR_1D * SLOPE_PRIORS[si] * SKEWS[ki].prior * ERRS[ei].prior;
      GRID_1D.push({
        id: GRID_1D.length,
        si, ki, ei,
        a: SLOPES[si],
        skew: SKEWS[ki],
        err: ERRS[ei],
        logPrior: Math.log(prior),
      });
    }
  }
}

function find1DIndex(si, ki, ei) {
  return (si * SKEWS.length + ki) * ERRS.length + ei;
}

const GRID_MT = [];
function addMtGroup(tau, totalMass, slopeIndicesSym, slopeIndicesSkew) {
  const raw = [];
  let sumW = 0;
  for (let i = 0; i < slopeIndicesSym.length; i++) {
    const si = slopeIndicesSym[i];
    for (let ei = 0; ei < ERRS.length; ei++) {
      const w = SLOPE_PRIORS[si] * SKEWS[1].prior * ERRS[ei].prior;
      raw.push({ si, ki: 1, ei, w });
      sumW += w;
    }
  }
  for (let i = 0; i < slopeIndicesSkew.length; i++) {
    const si = slopeIndicesSkew[i];
    for (const ki of [0, 2]) {
      const w = SLOPE_PRIORS[si] * SKEWS[ki].prior * ERRS[0].prior;
      raw.push({ si, ki, ei: 0, w });
      sumW += w;
    }
  }
  for (let i = 0; i < raw.length; i++) {
    const r = raw[i];
    GRID_MT.push({
      id: GRID_MT.length,
      parent1D: find1DIndex(r.si, r.ki, r.ei),
      si: r.si,
      ki: r.ki,
      ei: r.ei,
      a: SLOPES[r.si],
      skew: SKEWS[r.ki],
      err: ERRS[r.ei],
      tau,
      invTau2: 1 / (tau * tau),
      logPrior: Math.log(totalMass * (r.w / sumW)),
    });
  }
}
addMtGroup(TAU_MED, TAU_PRIOR_MED, [0, 1, 2, 3, 4], [1, 2, 3]);
addMtGroup(TAU_HI, TAU_PRIOR_HI, [1, 2, 3, 4], [2, 3]);

const N_1D = GRID_1D.length;
const N_MT = GRID_MT.length;
const WORD_CACHE = new WeakMap();

// ---------- Math & Linear Algebra Helpers ----------

function sigmoid(x) {
  if (x >= 0) {
    const e = Math.exp(-x);
    return 1 / (1 + e);
  }
  const e = Math.exp(x);
  return e / (1 + e);
}

function logSigmoid(x) {
  if (x >= 0) return -Math.log1p(Math.exp(-x));
  return x - Math.log1p(Math.exp(x));
}

function logitClamped(p) {
  const c = p < 1e-7 ? 1e-7 : (p > 1 - 1e-7 ? 1 - 1e-7 : p);
  return Math.log(c / (1 - c));
}

function evalSkewQ(eta, skew) {
  if (skew.nu === 1) return sigmoid(eta);
  const z = skew.s * eta + skew.c;
  const lp = logSigmoid(z);
  const v = skew.nu * lp;
  return v < -700 ? 0 : Math.exp(v);
}

// Evaluates q, q', q'' with respect to eta
function evalSkewDeriv(eta, skew, out) {
  if (skew.nu === 1) {
    const p = sigmoid(eta);
    const r = 1 - p;
    const qp = p * r;
    out[0] = p;
    out[1] = qp;
    out[2] = qp * (r - p);
    return;
  }
  const z = skew.s * eta + skew.c;
  const p = sigmoid(z);
  const r = 1 - p;
  const v = skew.nu * logSigmoid(z);
  const q = v < -700 ? 0 : Math.exp(v);
  const ns = skew.nu * skew.s;
  const qp = ns * q * r;
  out[0] = q;
  out[1] = qp;
  out[2] = qp * skew.s * (skew.nu * r - p);
}

function normCdf(x) {
  if (x <= -8) return 0;
  if (x >= 8) return 1;
  const sign = x < 0 ? -1 : 1;
  const z = Math.abs(x) * SQRT1_2;
  const t = 1 / (1 + 0.3275911 * z);
  const poly = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
  const erf = 1 - poly * Math.exp(-z * z);
  return 0.5 * (1 + sign * erf);
}

function logSumExp(arr, len) {
  let mx = -Infinity;
  for (let i = 0; i < len; i++) {
    if (arr[i] > mx) mx = arr[i];
  }
  if (!Number.isFinite(mx)) return -Infinity;
  let sum = 0;
  for (let i = 0; i < len; i++) {
    const d = arr[i] - mx;
    if (d > -700) sum += Math.exp(d);
  }
  return mx + Math.log(sum);
}

function cholesky(H, L, n, minDiag) {
  L.fill(0);
  for (let i = 0; i < n; i++) {
    const rowI = i * n;
    for (let j = 0; j <= i; j++) {
      const rowJ = j * n;
      let sum = H[rowI + j];
      for (let k = 0; k < j; k++) sum -= L[rowI + k] * L[rowJ + k];
      if (i === j) {
        if (!(sum > minDiag)) return false;
        L[rowI + j] = Math.sqrt(sum);
      } else {
        L[rowI + j] = sum / L[rowJ + j];
      }
    }
  }
  return true;
}

function logDetChol(L, n) {
  let s = 0;
  for (let i = 0; i < n; i++) s += Math.log(L[i * n + i]);
  return 2 * s;
}

function solveChol(L, rhs, out, n) {
  for (let i = 0; i < n; i++) {
    let s = rhs[i];
    const row = i * n;
    for (let k = 0; k < i; k++) s -= L[row + k] * out[k];
    out[i] = s / L[row + i];
  }
  for (let i = n - 1; i >= 0; i--) {
    let s = out[i];
    for (let k = i + 1; k < n; k++) s -= L[k * n + i] * out[k];
    out[i] = s / L[i * n + i];
  }
}

// Computes R = L^{-1} (lower triangular) and Sigma = R^T R = (L L^T)^{-1}
function invertFromChol(L, R, Sigma, n) {
  R.fill(0);
  for (let j = 0; j < n; j++) {
    R[j * n + j] = 1 / L[j * n + j];
    for (let i = j + 1; i < n; i++) {
      let s = 0;
      const row = i * n;
      for (let k = j; k < i; k++) s -= L[row + k] * R[k * n + j];
      R[row + j] = s / L[row + i];
    }
  }
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      let s = 0;
      for (let k = i; k < n; k++) s += R[k * n + i] * R[k * n + j];
      Sigma[i * n + j] = s;
      Sigma[j * n + i] = s;
    }
  }
}

function isKanjiCode(code) {
  return (code >= 0x4E00 && code <= 0x9FFF) ||
         (code >= 0x3400 && code <= 0x4DBF) ||
         (code >= 0xF900 && code <= 0xFAFF);
}

function isKatakanaOnly(str) {
  if (!str || str.length === 0) return false;
  let hasKata = false;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c >= 0x30A1 && c <= 0x30FA) hasKata = true;
    else if (c === 0x30FC || c === 0x30FB) continue;
    else return false;
  }
  return hasKata;
}

// Residualizes raw against [1, b0] and scales to traitScale (with minimum SD guard for binary traits)
function makeOrthogonalTrait(raw, b0, sumB2, traitScale, minSd) {
  const N = raw.length;
  let meanR = 0;
  for (let i = 0; i < N; i++) meanR += raw[i];
  meanR /= N;
  let covRB = 0;
  for (let i = 0; i < N; i++) covRB += (raw[i] - meanR) * b0[i];
  const slope = sumB2 > 1e-9 ? covRB / sumB2 : 0;

  const out = new Float64Array(N);
  let sumSq = 0;
  for (let i = 0; i < N; i++) {
    const r = (raw[i] - meanR) - slope * b0[i];
    out[i] = r;
    sumSq += r * r;
  }
  const sd = Math.sqrt(sumSq / N);
  if (sd < 1e-6) {
    out.fill(0);
    return out;
  }
  const denom = sd > minSd ? sd : minSd;
  const mult = traitScale / denom;
  for (let i = 0; i < N; i++) out[i] *= mult;
  return out;
}

// ---------- Per-Word-Pool Precomputation (WeakMap Cached) ----------

function getPoolData(words) {
  let cached = WORD_CACHE.get(words);
  if (cached) return cached;

  const N = words.length;
  const bRaw = new Float64Array(N);
  const bsRaw = new Float64Array(N);
  const negZRaw = new Float64Array(N);
  const pNorm = new Float64Array(N);
  const lv = new Uint8Array(N);
  const lvCounts = new Float64Array(6);

  let meanB = 0;
  let sumP = 0;
  let hasOrigin = false;
  let hasLv = false;
  let validZCount = 0;
  let sumNegZ = 0;

  for (let i = 0; i < N; i++) {
    const w = words[i];
    const b = (w && Number.isFinite(w.b)) ? w.b : 0;
    bRaw[i] = b;
    meanB += b;
    const p = (w && Number.isFinite(w.p) && w.p > 0) ? w.p : 0;
    pNorm[i] = p;
    sumP += p;
    if (w && Number.isFinite(w.z)) {
      negZRaw[i] = -w.z;
      sumNegZ += -w.z;
      validZCount++;
    } else {
      negZRaw[i] = NaN;
    }
    if (w && w.origin) hasOrigin = true;
    if (w && Number.isInteger(w.lv) && w.lv >= 1 && w.lv <= 6) {
      lv[i] = w.lv;
      lvCounts[w.lv - 1] += 1;
      hasLv = true;
    }
  }
  meanB /= Math.max(1, N);

  const b0 = new Float64Array(N);
  let sumB2 = 0;
  let bMin0 = Infinity;
  let bMax0 = -Infinity;
  for (let i = 0; i < N; i++) {
    const v = bRaw[i] - meanB;
    b0[i] = v;
    sumB2 += v * v;
    if (v < bMin0) bMin0 = v;
    if (v > bMax0) bMax0 = v;
  }
  const sdB = Math.max(0.25, Math.sqrt(sumB2 / Math.max(1, N)));
  const defaultBs = 0.45 * sdB;

  const d = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    const w = words[i];
    const bs = (w && Number.isFinite(w.bs) && w.bs > 0) ? w.bs : defaultBs;
    bsRaw[i] = bs;
    d[i] = 1 / Math.sqrt(1 + PI_OVER_8 * bs * bs);
  }

  // Normalize text share p
  if (sumP > 0) {
    const invP = 1 / sumP;
    for (let i = 0; i < N; i++) pNorm[i] *= invP;
  } else {
    const u = 1 / Math.max(1, N);
    pNorm.fill(u);
  }

  // Fill any missing z from rank or mean
  const meanNegZValid = validZCount > 0 ? sumNegZ / validZCount : 0;
  for (let i = 0; i < N; i++) {
    if (!Number.isFinite(negZRaw[i])) {
      const w = words[i];
      negZRaw[i] = (w && Number.isFinite(w.rank) && w.rank > 0)
        ? Math.log(w.rank + 1)
        : meanNegZValid;
    }
  }

  // Standardized -z (for easy-tiebreaking and ordering)
  let meanNZ = 0;
  for (let i = 0; i < N; i++) meanNZ += negZRaw[i];
  meanNZ /= Math.max(1, N);
  let varNZ = 0;
  for (let i = 0; i < N; i++) {
    const diff = negZRaw[i] - meanNZ;
    varNZ += diff * diff;
  }
  const sdNZ = Math.sqrt(varNZ / Math.max(1, N)) || 1;
  const negZNorm = new Float64Array(N);
  for (let i = 0; i < N; i++) negZNorm[i] = (negZRaw[i] - meanNZ) / sdNZ;

  // Count kanji frequencies across pool (without relying on field x)
  const kanjiCounts = new Map();
  const nKanjiArr = new Float64Array(N);
  const isKanaArr = new Float64Array(N);
  const isLoanArr = new Float64Array(N);
  const isKangoArr = new Float64Array(N);

  for (let i = 0; i < N; i++) {
    const w = words[i];
    const surface = (w && typeof w.w === 'string') ? w.w : '';
    let nk = 0;
    let prevKanji = false;
    for (let j = 0; j < surface.length; j++) {
      const code = surface.charCodeAt(j);
      if (isKanjiCode(code)) {
        nk++;
        prevKanji = true;
        kanjiCounts.set(code, (kanjiCounts.get(code) || 0) + 1);
      } else if (code === 0x3005 && prevKanji) {
        nk++;
      } else {
        prevKanji = false;
      }
    }
    nKanjiArr[i] = nk > 5 ? 5 : nk;
    isKanaArr[i] = nk === 0 ? 1 : 0;
    if (hasOrigin) {
      isLoanArr[i] = (w && w.origin === 'gairaigo') ? 1 : 0;
      isKangoArr[i] = (w && w.origin === 'kango') ? 1 : 0;
    } else {
      isLoanArr[i] = isKatakanaOnly(surface) ? 1 : 0;
      isKangoArr[i] = (nk >= 2 && nk === surface.length) ? 1 : 0;
    }
  }

  // Rarest kanji in each word (for kana words, assign mean of kanji words so isKana carries the kana shift)
  const kanjiRarityArr = new Float64Array(N);
  let sumKR = 0;
  let cntKR = 0;
  const logN1 = Math.log(N + 1);
  for (let i = 0; i < N; i++) {
    if (nKanjiArr[i] > 0) {
      const surface = words[i].w;
      let maxR = -Infinity;
      for (let j = 0; j < surface.length; j++) {
        const code = surface.charCodeAt(j);
        if (isKanjiCode(code)) {
          const c = kanjiCounts.get(code) || 1;
          const r = logN1 - Math.log(c + 0.5);
          if (r > maxR) maxR = r;
        }
      }
      if (!Number.isFinite(maxR)) maxR = 0;
      kanjiRarityArr[i] = maxR;
      sumKR += maxR;
      cntKR++;
    } else {
      kanjiRarityArr[i] = NaN;
    }
  }
  const meanKR = cntKR > 0 ? sumKR / cntKR : 0;
  for (let i = 0; i < N; i++) {
    if (!Number.isFinite(kanjiRarityArr[i])) kanjiRarityArr[i] = meanKR;
  }

  // Build 6 orthogonalized traits in native b-logit units
  const traitScale = Math.min(3.0, Math.max(0.8, sdB));
  const t0 = makeOrthogonalTrait(negZRaw, b0, sumB2, traitScale, 1e-6);        // word rarity residual
  const t1 = makeOrthogonalTrait(kanjiRarityArr, b0, sumB2, traitScale, 1e-6); // hardest kanji rarity
  const t2 = makeOrthogonalTrait(nKanjiArr, b0, sumB2, traitScale, 1e-6);      // kanji count
  const t3 = makeOrthogonalTrait(isKanaArr, b0, sumB2, traitScale, 0.35);      // kana-only
  const t4 = makeOrthogonalTrait(isLoanArr, b0, sumB2, traitScale, 0.35);      // loanword
  const t5 = makeOrthogonalTrait(isKangoArr, b0, sumB2, traitScale, 0.35);     // Sino-Japanese
  const traits = [t0, t1, t2, t3, t4, t5];

  // Sorted index arrays
  const orderByB = new Int32Array(N);
  const orderByZ = new Int32Array(N);
  const orderByP = new Int32Array(N);
  for (let i = 0; i < N; i++) {
    orderByB[i] = i;
    orderByZ[i] = i;
    orderByP[i] = i;
  }
  orderByB.sort((a, b) => b0[a] - b0[b]);
  orderByZ.sort((a, b) => negZRaw[a] - negZRaw[b]);
  orderByP.sort((a, b) => pNorm[b] - pNorm[a]);

  // Non-uniform 49-point theta0 grid with dense core and wide tails for 0% / 99.5% extremes
  const thetaPriorSd = Math.max(3.5, 1.8 * sdB);
  const invThetaPriorVar = 1 / (thetaPriorSd * thetaPriorSd);
  const N_THETA = 49;
  const N_TAIL = 6;
  const N_CORE = N_THETA - 2 * N_TAIL; // 37
  const loCore = bMin0 - 2.0;
  const hiCore = bMax0 + 2.0;
  const loFar = Math.min(-10.5, bMin0 - 9.5);
  const hiFar = Math.max(10.5, bMax0 + 9.5);
  const thetaGrid = new Float64Array(N_THETA);
  for (let j = 0; j < N_CORE; j++) {
    thetaGrid[N_TAIL + j] = loCore + (hiCore - loCore) * (j / (N_CORE - 1));
  }
  for (let j = 0; j < N_TAIL; j++) {
    const frac = Math.pow((N_TAIL - j) / N_TAIL, 1.8);
    thetaGrid[j] = loCore - (loCore - loFar) * frac;
    const fracR = Math.pow((j + 1) / N_TAIL, 1.8);
    thetaGrid[N_TAIL + N_CORE + j] = hiCore + (hiFar - hiCore) * fracR;
  }
  const thetaLogPrior = new Float64Array(N_THETA);
  for (let j = 0; j < N_THETA; j++) {
    const dt = j === 0
      ? 0.5 * (thetaGrid[1] - thetaGrid[0])
      : (j === N_THETA - 1
        ? 0.5 * (thetaGrid[N_THETA - 1] - thetaGrid[N_THETA - 2])
        : 0.5 * (thetaGrid[j + 1] - thetaGrid[j - 1]));
    const th = thetaGrid[j];
    thetaLogPrior[j] = -0.5 * th * th * invThetaPriorVar + Math.log(Math.max(1e-6, dt));
  }
  const lsePrior = logSumExp(thetaLogPrior, N_THETA);
  for (let j = 0; j < N_THETA; j++) thetaLogPrior[j] -= lsePrior;

  // Build 2D (b, bs) histogram bins for ultra-fast exact 1D integration
  const nBBins = Math.min(50, Math.max(10, Math.floor(N / 20)));
  const nDBins = 4;
  const binCountTmp = [];
  const binPTmp = [];
  const binP2Tmp = [];
  const binB0Tmp = [];
  const binDTmp = [];
  const scratchD = new Int32Array(Math.ceil(N / nBBins) + 2);

  for (let bi = 0; bi < nBBins; bi++) {
    const s = Math.floor((bi * N) / nBBins);
    const e = Math.floor(((bi + 1) * N) / nBBins);
    const len = e - s;
    if (len <= 0) continue;
    for (let k = 0; k < len; k++) scratchD[k] = orderByB[s + k];
    const sub = scratchD.subarray(0, len);
    sub.sort((a, b) => d[a] - d[b]);
    const subBins = len < 8 ? 1 : nDBins;
    for (let di = 0; di < subBins; di++) {
      const ds = Math.floor((di * len) / subBins);
      const de = Math.floor(((di + 1) * len) / subBins);
      const dlen = de - ds;
      if (dlen <= 0) continue;
      let sp = 0, sp2 = 0, sb = 0, sdVal = 0;
      for (let k = ds; k < de; k++) {
        const idx = sub[k];
        const pk = pNorm[idx];
        sp += pk;
        sp2 += pk * pk;
        sb += b0[idx];
        sdVal += d[idx];
      }
      binCountTmp.push(dlen);
      binPTmp.push(sp);
      binP2Tmp.push(sp2);
      binB0Tmp.push(sb / dlen);
      binDTmp.push(sdVal / dlen);
    }
  }
  const nBins1D = binCountTmp.length;
  const bins1D = {
    n: nBins1D,
    count: Float64Array.from(binCountTmp),
    p: Float64Array.from(binPTmp),
    p2: Float64Array.from(binP2Tmp),
    b0: Float64Array.from(binB0Tmp),
    d: Float64Array.from(binDTmp),
  };

  // Build stratified coreset for fast multi-trait integration (exact when N <= 2450)
  let coreIdx, coreWCount, coreWP, coreWP2;
  if (N <= 2450) {
    coreIdx = new Int32Array(N);
    coreWCount = new Float64Array(N);
    coreWP = new Float64Array(N);
    coreWP2 = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      coreIdx[i] = i;
      coreWCount[i] = 1;
      coreWP[i] = pNorm[i];
      coreWP2[i] = pNorm[i] * pNorm[i];
    }
  } else {
    const topP = 250;
    const inTop = new Uint8Array(N);
    const cIdx = [];
    const cWC = [];
    const cWP = [];
    const cWP2 = [];
    for (let k = 0; k < topP; k++) {
      const idx = orderByP[k];
      inTop[idx] = 1;
      cIdx.push(idx);
      cWC.push(1);
      cWP.push(pNorm[idx]);
      cWP2.push(pNorm[idx] * pNorm[idx]);
    }
    const rem = new Int32Array(N - topP);
    let rc = 0;
    for (let k = 0; k < N; k++) {
      const idx = orderByB[k];
      if (!inTop[idx]) rem[rc++] = idx;
    }
    const nStrata = 220;
    const perStratum = 10;
    for (let st = 0; st < nStrata; st++) {
      const s = Math.floor((st * rc) / nStrata);
      const e = Math.floor(((st + 1) * rc) / nStrata);
      const len = e - s;
      if (len <= 0) continue;
      const slice = rem.subarray(s, e);
      slice.sort((a, b) => negZRaw[a] - negZRaw[b]);
      let sp = 0, sp2 = 0;
      for (let k = 0; k < len; k++) {
        const pk = pNorm[slice[k]];
        sp += pk;
        sp2 += pk * pk;
      }
      const m = len < perStratum ? len : perStratum;
      const wc = len / m;
      const wp = sp / m;
      const wp2 = sp2 / m;
      for (let k = 0; k < m; k++) {
        const pos = Math.floor(((k + 0.5) * len) / m);
        cIdx.push(slice[pos]);
        cWC.push(wc);
        cWP.push(wp);
        cWP2.push(wp2);
      }
    }
    coreIdx = Int32Array.from(cIdx);
    coreWCount = Float64Array.from(cWC);
    coreWP = Float64Array.from(cWP);
    coreWP2 = Float64Array.from(cWP2);
  }

  cached = {
    N, b0, d, pNorm, negZNorm, traits,
    meanB, sdB, bMin0, bMax0,
    thetaPriorSd, invThetaPriorVar,
    thetaGrid, thetaLogPrior, nTheta: N_THETA,
    orderByB, orderByZ, orderByP,
    bins1D,
    coreset: { n: coreIdx.length, idx: coreIdx, wCount: coreWCount, wP: coreWP, wP2: coreWP2 },
    lv, lvCounts, hasLv,
  };
  WORD_CACHE.set(words, cached);
  return cached;
}

// ---------- Mixture CDF Inversion ----------

function invertMixtureCdf(means, sds, weights, count, targetP, loBound, hiBound) {
  let lo = loBound;
  let hi = hiBound;
  // Check boundary mass first
  let cdfLo = 0;
  for (let i = 0; i < count; i++) {
    cdfLo += weights[i] * normCdf((lo - means[i]) / sds[i]);
  }
  if (cdfLo >= targetP) return lo;

  let cdfHi = 0;
  for (let i = 0; i < count; i++) {
    cdfHi += weights[i] * normCdf((hi - means[i]) / sds[i]);
  }
  if (cdfHi <= targetP) return hi;

  for (let iter = 0; iter < 30; iter++) {
    const mid = 0.5 * (lo + hi);
    let cdf = 0;
    for (let i = 0; i < count; i++) {
      cdf += weights[i] * normCdf((mid - means[i]) / sds[i]);
    }
    if (cdf < targetP) lo = mid;
    else hi = mid;
  }
  return 0.5 * (lo + hi);
}

// ---------- Main Estimator Factory ----------

export function createTest({ words, rng, options = {} }) {
  const pool = getPoolData(words);
  const {
    N, b0, d, pNorm, negZNorm, traits,
    thetaPriorSd, invThetaPriorVar,
    thetaGrid, thetaLogPrior, nTheta,
    orderByB, orderByZ, orderByP,
    bins1D, coreset, lv, lvCounts, hasLv,
  } = pool;
  const [t0, t1, t2, t3, t4, t5] = traits;

  const opts = options || {};
  const minItems = Number.isFinite(opts.minItems) ? opts.minItems : 20;
  const maxItems = Number.isFinite(opts.maxItems) ? opts.maxItems : 60;

  // State tracked across answers
  const answers = [];          // { i, k, c }
  const asked = new Set();     // word indices answered
  const byWord = new Map();    // wordIdx -> [{ k, c }, ...]
  let missStreak = 0;
  let hitCount = 0;

  // Incremental exact 1D log-posterior table: N_1D x nTheta
  const logPost1D = new Float64Array(N_1D * nTheta);
  for (let m = 0; m < N_1D; m++) {
    const base = m * nTheta;
    for (let j = 0; j < nTheta; j++) logPost1D[base + j] = thetaLogPrior[j];
  }

  // Per-1D-model cached summaries
  const logZ1D = new Float64Array(N_1D);
  const mapTheta1D = new Float64Array(N_1D);
  const meanTheta1D = new Float64Array(N_1D);
  const sdTheta1D = new Float64Array(N_1D);
  const postW1D = new Float64Array(N_1D * nTheta);

  // Per-MT-model cached Laplace fits (warm-started across answers)
  const mtFits = new Array(N_MT);
  for (let m = 0; m < N_MT; m++) {
    const w = new Float64Array(DIM);
    const Sigma = new Float64Array(DIM * DIM);
    const R = new Float64Array(DIM * DIM);
    const spec = GRID_MT[m];
    Sigma[0] = thetaPriorSd * thetaPriorSd;
    R[0] = thetaPriorSd;
    for (let k = 1; k < DIM; k++) {
      Sigma[k * DIM + k] = spec.tau * spec.tau;
      R[k * DIM + k] = spec.tau;
    }
    mtFits[m] = {
      w,
      Sigma,
      R,
      logBF: 0,
      initialized: false,
      kMean: 0,
      cMean: 0,
      vbK: 0,
      vbC: 0,
      gK: new Float64Array(DIM),
      gC: new Float64Array(DIM),
      vK: new Float64Array(DIM),
      vC: new Float64Array(DIM),
      varKWithin: 0,
      varCWithin: 0,
    };
  }

  // Combined model weights over N_1D + N_MT
  const totalModels = N_1D + N_MT;
  const modelLogW = new Float64Array(totalModels);
  const modelW = new Float64Array(totalModels);
  const modelOrder = new Int32Array(totalModels);
  for (let m = 0; m < totalModels; m++) modelOrder[m] = m;

  let dirty = true;
  let cachedEstimate = null;
  let paramVarK = 0;
  let paramVarC = 0;

  // Scratch buffers for Newton-Raphson & linear algebra (zero inner allocations)
  const derivBuf = new Float64Array(3);
  const gradBuf = new Float64Array(DIM);
  const hObsBuf = new Float64Array(DIM * DIM);
  const hFishBuf = new Float64Array(DIM * DIM);
  const hMixBuf = new Float64Array(DIM * DIM);
  const cholBuf = new Float64Array(DIM * DIM);
  const stepBuf = new Float64Array(DIM);
  const wTryBuf = new Float64Array(DIM);
  const wAltBuf = new Float64Array(DIM);
  const xRowBuf = new Float64Array(DIM);

  // Scratch array for candidate deduplication in next()
  const seenMark = new Int32Array(N);
  let seenStamp = 0;

  // ---------- Observation Likelihood Helpers ----------

  function applyWordBayes(q, wordAnswers, err) {
    let l1 = 1;
    let l0 = 1;
    const e0 = err.e0;
    const gArr = err.g;
    for (let j = 0; j < wordAnswers.length; j++) {
      const ans = wordAnswers[j];
      const g = gArr[ans.c];
      if (ans.k) {
        l1 *= (1 - e0);
        l0 *= g;
      } else {
        l1 *= e0;
        l0 *= (1 - g);
      }
    }
    const num = l1 * q;
    const den = num + l0 * (1 - q);
    return den > 0 ? num / den : q;
  }

  function update1DIncremental(wordIdx, known, cls) {
    const bv = b0[wordIdx];
    const dv = d[wordIdx];
    for (let m = 0; m < N_1D; m++) {
      const spec = GRID_1D[m];
      const a = spec.a;
      const skew = spec.skew;
      const err = spec.err;
      const L = err.g[cls];
      const D = 1 - err.e0 - L;
      const ad = a * dv;
      const base = m * nTheta;
      for (let j = 0; j < nTheta; j++) {
        const eta = ad * (thetaGrid[j] - bv);
        const q = evalSkewQ(eta, skew);
        const p1 = L + D * q;
        const prob = known ? p1 : (1 - p1);
        logPost1D[base + j] += Math.log(prob > 1e-12 ? prob : 1e-12);
      }
    }
  }

  function evalObj1D(theta, spec) {
    const a = spec.a;
    const skew = spec.skew;
    const err = spec.err;
    const e0 = err.e0;
    const gArr = err.g;
    let obj = -0.5 * theta * theta * invThetaPriorVar;
    let grad = -theta * invThetaPriorVar;
    let hObs = invThetaPriorVar;
    let hFish = invThetaPriorVar;
    for (let j = 0; j < answers.length; j++) {
      const ans = answers[j];
      const idx = ans.i;
      const ad = a * d[idx];
      const eta = ad * (theta - b0[idx]);
      evalSkewDeriv(eta, skew, derivBuf);
      const q = derivBuf[0];
      const qp = derivBuf[1];
      const qpp = derivBuf[2];
      const L = gArr[ans.c];
      const D = 1 - e0 - L;
      const p1 = L + D * q;
      const p0 = 1 - p1;
      const dqp = D * qp;
      const dqpp = D * qpp;
      if (ans.k) {
        obj += Math.log(p1 > 1e-12 ? p1 : 1e-12);
        const g = dqp / p1;
        grad += g * ad;
        hObs += (g * g - dqpp / p1) * ad * ad;
      } else {
        obj += Math.log(p0 > 1e-12 ? p0 : 1e-12);
        const g = -dqp / p0;
        grad += g * ad;
        hObs += (g * g + dqpp / p0) * ad * ad;
      }
      hFish += (dqp * dqp / Math.max(1e-12, p1 * p0)) * ad * ad;
    }
    return { obj, grad, hObs, hFish };
  }

  function find1DMap(initTheta, spec) {
    let th = initTheta;
    for (let it = 0; it < 10; it++) {
      const r = evalObj1D(th, spec);
      if (Math.abs(r.grad) < 1e-6) return { th, ...r };
      const curv = r.hObs > 0.25 * r.hFish && r.hObs > 1e-5 ? r.hObs : r.hFish;
      let step = r.grad / Math.max(1e-5, curv);
      if (step > 4) step = 4;
      else if (step < -4) step = -4;
      let alpha = 1;
      let accepted = false;
      for (let ls = 0; ls < 6; ls++) {
        const cand = th + alpha * step;
        const rc = evalObj1D(cand, spec);
        if (rc.obj >= r.obj - 1e-11) {
          th = cand;
          accepted = true;
          break;
        }
        alpha *= 0.5;
      }
      if (!accepted || Math.abs(alpha * step) < 1e-6) break;
    }
    return { th, ...evalObj1D(th, spec) };
  }

  function evalObjMT(w, spec, needHess) {
    const a = spec.a;
    const skew = spec.skew;
    const err = spec.err;
    const e0 = err.e0;
    const gArr = err.g;
    const invTau2 = spec.invTau2;

    let obj = -0.5 * w[0] * w[0] * invThetaPriorVar;
    for (let k = 1; k < DIM; k++) obj -= 0.5 * w[k] * w[k] * invTau2;

    if (needHess) {
      gradBuf[0] = -w[0] * invThetaPriorVar;
      for (let k = 1; k < DIM; k++) gradBuf[k] = -w[k] * invTau2;
      hObsBuf.fill(0);
      hFishBuf.fill(0);
      hObsBuf[0] = invThetaPriorVar;
      hFishBuf[0] = invThetaPriorVar;
      for (let k = 1; k < DIM; k++) {
        hObsBuf[k * DIM + k] = invTau2;
        hFishBuf[k * DIM + k] = invTau2;
      }
    }

    const w0 = w[0], w1 = w[1], w2 = w[2], w3 = w[3], w4 = w[4], w5 = w[5], w6 = w[6];
    for (let j = 0; j < answers.length; j++) {
      const ans = answers[j];
      const idx = ans.i;
      const ad = a * d[idx];
      const u = w0 - b0[idx] + w1 * t0[idx] + w2 * t1[idx] + w3 * t2[idx] +
                w4 * t3[idx] + w5 * t4[idx] + w6 * t5[idx];
      const eta = ad * u;
      const L = gArr[ans.c];
      const D = 1 - e0 - L;

      if (!needHess) {
        const q = evalSkewQ(eta, skew);
        const p1 = L + D * q;
        const prob = ans.k ? p1 : (1 - p1);
        obj += Math.log(prob > 1e-12 ? prob : 1e-12);
        continue;
      }

      evalSkewDeriv(eta, skew, derivBuf);
      const q = derivBuf[0];
      const qp = derivBuf[1];
      const qpp = derivBuf[2];
      const p1 = L + D * q;
      const p0 = 1 - p1;
      const dqp = D * qp;
      const dqpp = D * qpp;
      let gEta, hEta;
      if (ans.k) {
        obj += Math.log(p1 > 1e-12 ? p1 : 1e-12);
        gEta = dqp / p1;
        hEta = gEta * gEta - dqpp / p1;
      } else {
        obj += Math.log(p0 > 1e-12 ? p0 : 1e-12);
        gEta = -dqp / p0;
        hEta = gEta * gEta + dqpp / p0;
      }
      const fEta = (dqp * dqp) / Math.max(1e-12, p1 * p0);

      xRowBuf[0] = ad;
      xRowBuf[1] = ad * t0[idx];
      xRowBuf[2] = ad * t1[idx];
      xRowBuf[3] = ad * t2[idx];
      xRowBuf[4] = ad * t3[idx];
      xRowBuf[5] = ad * t4[idx];
      xRowBuf[6] = ad * t5[idx];

      for (let r = 0; r < DIM; r++) {
        const xr = xRowBuf[r];
        gradBuf[r] += gEta * xr;
        const row = r * DIM;
        const hx = hEta * xr;
        const fx = fEta * xr;
        for (let c = 0; c <= r; c++) {
          const xc = xRowBuf[c];
          hObsBuf[row + c] += hx * xc;
          hFishBuf[row + c] += fx * xc;
        }
      }
    }

    if (needHess) {
      for (let r = 0; r < DIM; r++) {
        for (let c = 0; c < r; c++) {
          hObsBuf[c * DIM + r] = hObsBuf[r * DIM + c];
          hFishBuf[c * DIM + r] = hFishBuf[r * DIM + c];
        }
      }
    }
    return obj;
  }

  function fitOneMT(m, map1DCache) {
    const spec = GRID_MT[m];
    const fit = mtFits[m];
    const p1d = spec.parent1D;
    const initTh = mapTheta1D[p1d];

    // Choose better start between warm-start and 1D MAP
    wAltBuf.fill(0);
    wAltBuf[0] = initTh;
    let wCur = fit.w;
    if (!fit.initialized) {
      wCur.set(wAltBuf);
    } else {
      const objWarm = evalObjMT(wCur, spec, false);
      const objBase = evalObjMT(wAltBuf, spec, false);
      if (objBase > objWarm + 1e-6) wCur.set(wAltBuf);
    }

    let obj = evalObjMT(wCur, spec, true);
    const maxIter = fit.initialized && answers.length > 80 ? 8 : 12;

    for (let it = 0; it < maxIter; it++) {
      let maxGrad = 0;
      for (let k = 0; k < DIM; k++) {
        const ag = Math.abs(gradBuf[k]);
        if (ag > maxGrad) maxGrad = ag;
      }
      if (maxGrad < 1e-5) break;

      // Try observed Hessian first, fall back to Fisher blend for guaranteed positive definiteness
      let solved = false;
      const blends = [0, 0.25, 0.6, 1.0];
      for (let b = 0; b < blends.length; b++) {
        const lam = blends[b];
        if (lam === 0) {
          if (cholesky(hObsBuf, cholBuf, DIM, 1e-5)) {
            solveChol(cholBuf, gradBuf, stepBuf, DIM);
            solved = true;
            break;
          }
        } else {
          const om = 1 - lam;
          for (let i = 0; i < DIM * DIM; i++) hMixBuf[i] = om * hObsBuf[i] + lam * hFishBuf[i];
          if (cholesky(hMixBuf, cholBuf, DIM, 1e-5)) {
            solveChol(cholBuf, gradBuf, stepBuf, DIM);
            solved = true;
            break;
          }
        }
      }
      if (!solved) break;

      // Ensure ascent direction
      let dot = 0;
      for (let k = 0; k < DIM; k++) dot += gradBuf[k] * stepBuf[k];
      if (dot <= 0) {
        cholesky(hFishBuf, cholBuf, DIM, 1e-6);
        solveChol(cholBuf, gradBuf, stepBuf, DIM);
      }

      // Clamp huge steps
      let maxStep = 0;
      for (let k = 0; k < DIM; k++) {
        const as = Math.abs(stepBuf[k]);
        if (as > maxStep) maxStep = as;
      }
      if (maxStep > 4.0) {
        const sc = 4.0 / maxStep;
        for (let k = 0; k < DIM; k++) stepBuf[k] *= sc;
      }

      // Backtracking line search
      let alpha = 1.0;
      let accepted = false;
      for (let ls = 0; ls < 6; ls++) {
        for (let k = 0; k < DIM; k++) wTryBuf[k] = wCur[k] + alpha * stepBuf[k];
        const newObj = evalObjMT(wTryBuf, spec, false);
        if (newObj >= obj - 1e-10) {
          wCur.set(wTryBuf);
          accepted = true;
          break;
        }
        alpha *= 0.5;
      }
      if (!accepted) break;
      obj = evalObjMT(wCur, spec, true);
      if (alpha * maxStep < 1e-5) break;
    }

    // Stabilize final Hessian at mode with minimal Fisher blend
    let usedLam = 0;
    const finalBlends = [0, 0.15, 0.4, 0.75, 1.0];
    for (let b = 0; b < finalBlends.length; b++) {
      const lam = finalBlends[b];
      if (lam === 0) {
        if (cholesky(hObsBuf, cholBuf, DIM, 1e-5)) {
          usedLam = 0;
          break;
        }
      } else {
        const om = 1 - lam;
        for (let i = 0; i < DIM * DIM; i++) hMixBuf[i] = om * hObsBuf[i] + lam * hFishBuf[i];
        if (cholesky(hMixBuf, cholBuf, DIM, 1e-5)) {
          usedLam = lam;
          break;
        }
      }
    }

    const logDetH = logDetChol(cholBuf, DIM);
    invertFromChol(cholBuf, fit.R, fit.Sigma, DIM);
    const logDetPrior = Math.log(invThetaPriorVar) + D_TRAITS * Math.log(spec.invTau2);
    const logZLapMT = obj - 0.5 * (logDetH - logDetPrior);

    // Matched 1D Laplace at same parent1D & same stabilization blend for unbiased Bayes factor
    let m1d = map1DCache.get(p1d);
    if (!m1d) {
      m1d = find1DMap(initTh, GRID_1D[p1d]);
      map1DCache.set(p1d, m1d);
    }
    const h0 = Math.max(invThetaPriorVar * 1e-4, (1 - usedLam) * m1d.hObs + usedLam * m1d.hFish);
    const logZLap1D = m1d.obj - 0.5 * Math.log(h0 / invThetaPriorVar);

    const bf = logZLapMT - logZLap1D;
    fit.logBF = Number.isFinite(bf) ? bf : 0;
    fit.initialized = true;
  }

  // ---------- Full Posterior Update (Lazy) ----------

  function ensureFit() {
    if (!dirty) return;
    const nAns = answers.length;

    // 1. Summarize exact 1D grid posteriors
    for (let m = 0; m < N_1D; m++) {
      const base = m * nTheta;
      const slice = logPost1D.subarray(base, base + nTheta);
      const lse = logSumExp(slice, nTheta);
      logZ1D[m] = lse;

      let bestJ = 0;
      let bestVal = -Infinity;
      let mean = 0;
      for (let j = 0; j < nTheta; j++) {
        const v = slice[j];
        if (v > bestVal) {
          bestVal = v;
          bestJ = j;
        }
        const w = Math.exp(v - lse);
        postW1D[base + j] = w;
        mean += w * thetaGrid[j];
      }
      let vr = 0;
      for (let j = 0; j < nTheta; j++) {
        const diff = thetaGrid[j] - mean;
        vr += postW1D[base + j] * diff * diff;
      }
      mapTheta1D[m] = thetaGrid[bestJ];
      meanTheta1D[m] = mean;
      sdTheta1D[m] = Math.sqrt(vr);
      modelLogW[m] = GRID_1D[m].logPrior + lse;
    }

    // 2. Multi-trait Laplace fits & matched Bayes factors
    if (nAns === 0) {
      for (let m = 0; m < N_MT; m++) {
        const spec = GRID_MT[m];
        const fit = mtFits[m];
        fit.logBF = 0;
        fit.w.fill(0);
        fit.Sigma.fill(0);
        fit.R.fill(0);
        fit.Sigma[0] = thetaPriorSd * thetaPriorSd;
        fit.R[0] = thetaPriorSd;
        for (let k = 1; k < DIM; k++) {
          fit.Sigma[k * DIM + k] = spec.tau * spec.tau;
          fit.R[k * DIM + k] = spec.tau;
        }
        modelLogW[N_1D + m] = spec.logPrior + logZ1D[spec.parent1D];
      }
    } else {
      const map1DCache = new Map();
      for (let m = 0; m < N_MT; m++) {
        fitOneMT(m, map1DCache);
        const spec = GRID_MT[m];
        modelLogW[N_1D + m] = spec.logPrior + logZ1D[spec.parent1D] + mtFits[m].logBF;
      }
    }

    // 3. Normalize mixture weights over all models
    const lseAll = logSumExp(modelLogW, totalModels);
    for (let m = 0; m < totalModels; m++) {
      modelW[m] = Math.exp(modelLogW[m] - lseAll);
    }
    modelOrder.sort((a, b) => modelW[b] - modelW[a]);

    dirty = false;
    cachedEstimate = null;
  }

  function getActiveModels(massTarget, maxCount) {
    const out = [];
    let cum = 0;
    for (let k = 0; k < totalModels && out.length < maxCount; k++) {
      const m = modelOrder[k];
      const w = modelW[m];
      if (w <= 0) break;
      out.push(m);
      cum += w;
      if (cum >= massTarget) break;
    }
    if (out.length === 0) out.push(modelOrder[0]);
    let sum = 0;
    for (let i = 0; i < out.length; i++) sum += modelW[out[i]];
    const weights = new Float64Array(out.length);
    const inv = sum > 0 ? 1 / sum : 1 / out.length;
    for (let i = 0; i < out.length; i++) weights[i] = modelW[out[i]] * inv;
    return { ids: out, weights };
  }

  // Evaluates 1D count, coverage, and Bernoulli variances at a single theta using exact 2D bins + tested adjustment
  function eval1DStatsAtTheta(spec, theta) {
    const a = spec.a;
    const skew = spec.skew;
    const err = spec.err;
    let K = 0, C = 0, vbK = 0, vbC = 0;
    const nB = bins1D.n;
    const bCnt = bins1D.count;
    const bP = bins1D.p;
    const bP2 = bins1D.p2;
    const bB0 = bins1D.b0;
    const bD = bins1D.d;
    for (let i = 0; i < nB; i++) {
      const q = evalSkewQ(a * bD[i] * (theta - bB0[i]), skew);
      const q1q = q * (1 - q);
      K += bCnt[i] * q;
      C += bP[i] * q;
      vbK += bCnt[i] * q1q;
      vbC += bP2[i] * q1q;
    }
    if (byWord.size > 0) {
      for (const [idx, wAns] of byWord) {
        const q = evalSkewQ(a * d[idx] * (theta - b0[idx]), skew);
        const qp = applyWordBayes(q, wAns, err);
        const diff = qp - q;
        const pk = pNorm[idx];
        K += diff;
        C += pk * diff;
        const vDiff = qp * (1 - qp) - q * (1 - q);
        vbK += vDiff;
        vbC += pk * pk * vDiff;
      }
    }
    return {
      K: K < 0 ? 0 : (K > N ? N : K),
      C: C < 0 ? 0 : (C > 1 ? 1 : C),
      vbK: vbK > 0 ? vbK : 0,
      vbC: vbC > 0 ? vbC : 0,
    };
  }

  // Evaluates multi-trait coreset mean, Bernoulli variance, and optional gradients at w
  function evalMTCoreset(spec, w, gKOut, gCOut) {
    const a = spec.a;
    const skew = spec.skew;
    const err = spec.err;
    const w0 = w[0], w1 = w[1], w2 = w[2], w3 = w[3], w4 = w[4], w5 = w[5], w6 = w[6];
    let K = 0, C = 0, vbK = 0, vbC = 0;
    if (gKOut) {
      gKOut.fill(0);
      gCOut.fill(0);
    }
    const cn = coreset.n;
    const cIdx = coreset.idx;
    const cWC = coreset.wCount;
    const cWP = coreset.wP;
    const cWP2 = coreset.wP2;

    for (let j = 0; j < cn; j++) {
      const idx = cIdx[j];
      const ad = a * d[idx];
      const eta = ad * (w0 - b0[idx] + w1 * t0[idx] + w2 * t1[idx] + w3 * t2[idx] +
                        w4 * t3[idx] + w5 * t4[idx] + w6 * t5[idx]);
      let q, qp;
      if (gKOut) {
        evalSkewDeriv(eta, skew, derivBuf);
        q = derivBuf[0];
        qp = derivBuf[1];
      } else {
        q = evalSkewQ(eta, skew);
      }
      const wc = cWC[j];
      const wp = cWP[j];
      const q1q = q * (1 - q);
      K += wc * q;
      C += wp * q;
      vbK += wc * q1q;
      vbC += cWP2[j] * q1q;

      if (gKOut) {
        const mK = wc * qp * ad;
        const mC = wp * qp * ad;
        gKOut[0] += mK;
        gKOut[1] += mK * t0[idx];
        gKOut[2] += mK * t1[idx];
        gKOut[3] += mK * t2[idx];
        gKOut[4] += mK * t3[idx];
        gKOut[5] += mK * t4[idx];
        gKOut[6] += mK * t5[idx];

        gCOut[0] += mC;
        gCOut[1] += mC * t0[idx];
        gCOut[2] += mC * t1[idx];
        gCOut[3] += mC * t2[idx];
        gCOut[4] += mC * t3[idx];
        gCOut[5] += mC * t4[idx];
        gCOut[6] += mC * t5[idx];
      }
    }

    if (byWord.size > 0) {
      for (const [idx, wAns] of byWord) {
        const ad = a * d[idx];
        const eta = ad * (w0 - b0[idx] + w1 * t0[idx] + w2 * t1[idx] + w3 * t2[idx] +
                          w4 * t3[idx] + w5 * t4[idx] + w6 * t5[idx]);
        const q = evalSkewQ(eta, skew);
        const qp = applyWordBayes(q, wAns, err);
        const diff = qp - q;
        const pk = pNorm[idx];
        K += diff;
        C += pk * diff;
        const vDiff = qp * (1 - qp) - q * (1 - q);
        vbK += vDiff;
        vbC += pk * pk * vDiff;
      }
    }

    return {
      K: K < 0 ? 0 : (K > N ? N : K),
      C: C < 0 ? 0 : (C > 1 ? 1 : C),
      vbK: vbK > 0 ? vbK : 0,
      vbC: vbC > 0 ? vbC : 0,
    };
  }

  // ---------- Estimate (Counts, Coverage, 90% Intervals, Level, Band) ----------

  function computeEstimate() {
    ensureFit();
    if (cachedEstimate) return cachedEstimate;

    const active = getActiveModels(0.992, 12);
    const ids = active.ids;
    const weights = active.weights;

    // Collect posterior distribution nodes (weight, K, vbK) and (weight, C, vbC)
    const kNodesW = [];
    const kNodesV = [];
    const kNodesVb = [];
    const cNodesW = [];
    const cNodesV = [];
    const cNodesVb = [];

    let meanK = 0;
    let meanC = 0;
    let meanK2 = 0;
    let meanC2 = 0;

    const uRay = new Float64Array(DIM);
    const wShift = new Float64Array(DIM);

    for (let idxA = 0; idxA < ids.length; idxA++) {
      const m = ids[idxA];
      const wm = weights[idxA];

      if (m < N_1D) {
        const spec = GRID_1D[m];
        const base = m * nTheta;
        // Gather significant theta nodes for exact non-Gaussian integration
        let sumSub = 0;
        for (let j = 0; j < nTheta; j++) {
          if (postW1D[base + j] > 2e-4) sumSub += postW1D[base + j];
        }
        const invSub = sumSub > 0 ? wm / sumSub : wm / nTheta;
        for (let j = 0; j < nTheta; j++) {
          const pj = postW1D[base + j];
          if (sumSub > 0 && pj <= 2e-4) continue;
          const wj = sumSub > 0 ? pj * invSub : invSub;
          const st = eval1DStatsAtTheta(spec, thetaGrid[j]);
          kNodesW.push(wj);
          kNodesV.push(st.K);
          kNodesVb.push(st.vbK);
          cNodesW.push(wj);
          cNodesV.push(st.C);
          cNodesVb.push(st.vbC);
          meanK += wj * st.K;
          meanC += wj * st.C;
          meanK2 += wj * st.K * st.K;
          meanC2 += wj * st.C * st.C;
        }
      } else {
        const mtIdx = m - N_1D;
        const spec = GRID_MT[mtIdx];
        const fit = mtFits[mtIdx];
        const st0 = evalMTCoreset(spec, fit.w, fit.gK, fit.gC);
        fit.kMean = st0.K;
        fit.cMean = st0.C;
        fit.vbK = st0.vbK;
        fit.vbC = st0.vbC;

        // vK = Sigma * gK, vC = Sigma * gC
        let varK = 0, varC = 0;
        for (let r = 0; r < DIM; r++) {
          let sk = 0, sc = 0;
          const row = r * DIM;
          for (let c = 0; c < DIM; c++) {
            const sv = fit.Sigma[row + c];
            sk += sv * fit.gK[c];
            sc += sv * fit.gC[c];
          }
          fit.vK[r] = sk;
          fit.vC[r] = sc;
          varK += fit.gK[r] * sk;
          varC += fit.gC[r] * sc;
        }
        fit.varKWithin = varK > 0 ? varK : 0;
        fit.varCWithin = varC > 0 ? varC : 0;

        // 5-point Gauss-Hermite integration along primary count uncertainty ray
        const sdK = Math.sqrt(fit.varKWithin);
        if (sdK > 1e-6) {
          const invSd = 1 / sdK;
          for (let r = 0; r < DIM; r++) uRay[r] = fit.vK[r] * invSd;
          for (let g = 0; g < 5; g++) {
            const z = GH5_Z[g];
            const wg = wm * GH5_W[g];
            let st;
            if (g === 2) {
              st = st0;
            } else {
              for (let r = 0; r < DIM; r++) wShift[r] = fit.w[r] + z * uRay[r];
              st = evalMTCoreset(spec, wShift, null, null);
            }
            kNodesW.push(wg);
            kNodesV.push(st.K);
            kNodesVb.push(st.vbK);
            meanK += wg * st.K;
            meanK2 += wg * st.K * st.K;
          }
        } else {
          kNodesW.push(wm);
          kNodesV.push(st0.K);
          kNodesVb.push(st0.vbK);
          meanK += wm * st0.K;
          meanK2 += wm * st0.K * st0.K;
        }

        // 5-point Gauss-Hermite integration along primary coverage uncertainty ray
        const sdC = Math.sqrt(fit.varCWithin);
        if (sdC > 1e-8) {
          const invSd = 1 / sdC;
          for (let r = 0; r < DIM; r++) uRay[r] = fit.vC[r] * invSd;
          for (let g = 0; g < 5; g++) {
            const z = GH5_Z[g];
            const wg = wm * GH5_W[g];
            let st;
            if (g === 2) {
              st = st0;
            } else {
              for (let r = 0; r < DIM; r++) wShift[r] = fit.w[r] + z * uRay[r];
              st = evalMTCoreset(spec, wShift, null, null);
            }
            cNodesW.push(wg);
            cNodesV.push(st.C);
            cNodesVb.push(st.vbC);
            meanC += wg * st.C;
            meanC2 += wg * st.C * st.C;
          }
        } else {
          cNodesW.push(wm);
          cNodesV.push(st0.C);
          cNodesVb.push(st0.vbC);
          meanC += wm * st0.C;
          meanC2 += wm * st0.C * st0.C;
        }
      }
    }

    paramVarK = Math.max(0, meanK2 - meanK * meanK);
    paramVarC = Math.max(0, meanC2 - meanC * meanC);

    // Convolve posterior nodes with irreducible logit-scale model error + Bernoulli word luck
    const nKNodes = kNodesW.length;
    const kMixM = new Float64Array(nKNodes * 5);
    const kMixS = new Float64Array(nKNodes * 5);
    const kMixW = new Float64Array(nKNodes * 5);
    const invN = 1 / Math.max(1, N);
    let ptr = 0;
    for (let i = 0; i < nKNodes; i++) {
      const f = kNodesV[i] * invN;
      const lgt = logitClamped(f);
      const sdBern = Math.sqrt(kNodesVb[i] + 0.25);
      const wi = kNodesW[i];
      for (let g = 0; g < 5; g++) {
        const fShift = sigmoid(lgt + SYS_SD_KNOWN * GH5_Z[g]);
        kMixM[ptr] = fShift * N;
        kMixS[ptr] = sdBern;
        kMixW[ptr] = wi * GH5_W[g];
        ptr++;
      }
    }

    const nCNodes = cNodesW.length;
    const cMixM = new Float64Array(nCNodes * 5);
    const cMixS = new Float64Array(nCNodes * 5);
    const cMixW = new Float64Array(nCNodes * 5);
    ptr = 0;
    for (let i = 0; i < nCNodes; i++) {
      const lgt = logitClamped(cNodesV[i]);
      const sdBern = Math.sqrt(cNodesVb[i] + 1e-8);
      const wi = cNodesW[i];
      for (let g = 0; g < 5; g++) {
        cMixM[ptr] = sigmoid(lgt + SYS_SD_COV * GH5_Z[g]);
        cMixS[ptr] = sdBern;
        cMixW[ptr] = wi * GH5_W[g];
        ptr++;
      }
    }

    const known = Math.min(N, Math.max(0, meanK));
    const coverage = Math.min(1, Math.max(0, meanC));

    let lo = invertMixtureCdf(kMixM, kMixS, kMixW, kMixM.length, 0.05, 0, N);
    let hi = invertMixtureCdf(kMixM, kMixS, kMixW, kMixM.length, 0.95, 0, N);
    if (lo > known) lo = known;
    if (hi < known) hi = known;
    lo = Math.max(0, Math.min(N, lo));
    hi = Math.max(lo, Math.min(N, hi));

    let covLo = invertMixtureCdf(cMixM, cMixS, cMixW, cMixM.length, 0.05, 0, 1);
    let covHi = invertMixtureCdf(cMixM, cMixS, cMixW, cMixM.length, 0.95, 0, 1);
    if (covLo > coverage) covLo = coverage;
    if (covHi < coverage) covHi = coverage;
    covLo = Math.max(0, Math.min(1, covLo));
    covHi = Math.max(covLo, Math.min(1, covHi));

    const frac = known * invN;
    const level = Math.min(9.9, Math.max(0, Math.round(9.9 * frac * 10) / 10));

    let band;
    if (hasLv) {
      // Find band by cumulative share of words in bands 1..6 vs estimated known count
      let cum = 0;
      band = 6;
      for (let b = 0; b < 6; b++) {
        cum += lvCounts[b];
        if (known <= cum) {
          band = b + 1;
          break;
        }
      }
    } else {
      band = Math.min(6, Math.max(1, 1 + Math.floor(frac * 6)));
    }

    cachedEstimate = { known, lo, hi, coverage, covLo, covHi, level, band };
    return cachedEstimate;
  }

  // ---------- Word-Level Probability Predictions ----------

  function predict(indices) {
    ensureFit();
    const len = indices.length;
    const out = new Float64Array(len);
    if (len === 0) return out;

    const maxActive = len > 5000 ? 8 : 14;
    const active = getActiveModels(len > 5000 ? 0.985 : 0.994, maxActive);
    const ids = active.ids;
    const weights = active.weights;

    // Precompute compact 5-quantile nodes for active 1D models
    const q1DNodes = [];
    for (let aIdx = 0; aIdx < ids.length; aIdx++) {
      const m = ids[aIdx];
      if (m < N_1D) {
        const base = m * nTheta;
        const targets = [0.08, 0.28, 0.50, 0.72, 0.92];
        const thetas = new Float64Array(5);
        let j = 0;
        let cdf = postW1D[base];
        for (let t = 0; t < 5; t++) {
          while (j < nTheta - 1 && cdf < targets[t]) {
            j++;
            cdf += postW1D[base + j];
          }
          thetas[t] = thetaGrid[j];
        }
        q1DNodes.push(thetas);
      } else {
        q1DNodes.push(null);
      }
    }

    for (let aIdx = 0; aIdx < ids.length; aIdx++) {
      const m = ids[aIdx];
      const wm = weights[aIdx];

      if (m < N_1D) {
        const spec = GRID_1D[m];
        const a = spec.a;
        const skew = spec.skew;
        const err = spec.err;
        const thetas = q1DNodes[aIdx];
        const th0 = thetas[0], th1 = thetas[1], th2 = thetas[2], th3 = thetas[3], th4 = thetas[4];
        const wNode = wm * 0.2;

        for (let k = 0; k < len; k++) {
          const idx = indices[k];
          const ad = a * d[idx];
          const bv = b0[idx];
          let qm = 0.2 * (
            evalSkewQ(ad * (th0 - bv), skew) +
            evalSkewQ(ad * (th1 - bv), skew) +
            evalSkewQ(ad * (th2 - bv), skew) +
            evalSkewQ(ad * (th3 - bv), skew) +
            evalSkewQ(ad * (th4 - bv), skew)
          );
          if (byWord.has(idx)) qm = applyWordBayes(qm, byWord.get(idx), err);
          out[k] += wm * qm;
        }
        void wNode;
      } else {
        const mtIdx = m - N_1D;
        const spec = GRID_MT[mtIdx];
        const fit = mtFits[mtIdx];
        const a = spec.a;
        const skew = spec.skew;
        const err = spec.err;
        const w = fit.w;
        const R = fit.R;
        const w0 = w[0], w1 = w[1], w2 = w[2], w3 = w[3], w4 = w[4], w5 = w[5], w6 = w[6];
        const isSym = skew.nu === 1;

        for (let k = 0; k < len; k++) {
          const idx = indices[k];
          const ad = a * d[idx];
          const f1 = t0[idx], f2 = t1[idx], f3 = t2[idx], f4 = t3[idx], f5 = t4[idx], f6 = t5[idx];
          const mu = ad * (w0 - b0[idx] + w1 * f1 + w2 * f2 + w3 * f3 + w4 * f4 + w5 * f5 + w6 * f6);

          // Posterior predictive variance v = ||R * x||^2
          const r0 = R[0];
          const r1 = R[7] + R[8] * f1;
          const r2 = R[14] + R[15] * f1 + R[16] * f2;
          const r3 = R[21] + R[22] * f1 + R[23] * f2 + R[24] * f3;
          const r4 = R[28] + R[29] * f1 + R[30] * f2 + R[31] * f3 + R[32] * f4;
          const r5 = R[35] + R[36] * f1 + R[37] * f2 + R[38] * f3 + R[39] * f4 + R[40] * f5;
          const r6 = R[42] + R[43] * f1 + R[44] * f2 + R[45] * f3 + R[46] * f4 + R[47] * f5 + R[48] * f6;
          const v = ad * ad * (r0 * r0 + r1 * r1 + r2 * r2 + r3 * r3 + r4 * r4 + r5 * r5 + r6 * r6);

          let qm;
          if (isSym) {
            qm = sigmoid(mu / Math.sqrt(1 + PI_OVER_8 * v));
          } else if (v < 1e-4) {
            qm = evalSkewQ(mu, skew);
          } else {
            const sd = Math.sqrt(v);
            qm = GH3_W[0] * evalSkewQ(mu + GH3_Z[0] * sd, skew) +
                 GH3_W[1] * evalSkewQ(mu, skew) +
                 GH3_W[2] * evalSkewQ(mu + GH3_Z[2] * sd, skew);
          }
          if (byWord.has(idx)) qm = applyWordBayes(qm, byWord.get(idx), err);
          out[k] += wm * qm;
        }
      }
    }

    for (let k = 0; k < len; k++) {
      const v = out[k];
      out[k] = v < 1e-6 ? 1e-6 : (v > 1 - 1e-6 ? 1 - 1e-6 : v);
    }
    return out;
  }

  // ---------- Active Question Selection ----------

  function binarySearchB(val) {
    let lo = 0, hi = N - 1;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (b0[orderByB[mid]] < val) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  function gatherCandidates(estFrac, bEst) {
    const remaining = N - asked.size;
    if (remaining <= 0) return [];
    const cands = [];
    if (remaining <= 500) {
      for (let i = 0; i < N; i++) {
        if (!asked.has(i)) cands.push(i);
      }
      return cands;
    }

    seenStamp++;
    if (seenStamp >= 0x7FFFFFF0) {
      seenMark.fill(0);
      seenStamp = 1;
    }
    const stamp = seenStamp;
    const tryAdd = (idx) => {
      if (idx >= 0 && idx < N && !asked.has(idx) && seenMark[idx] !== stamp) {
        seenMark[idx] = stamp;
        cands.push(idx);
        return true;
      }
      return false;
    };

    // 1. Guaranteed easiest unasked words in b and z (protects beginners from miss streaks)
    let added = 0;
    for (let k = 0; k < N && added < 32; k++) {
      if (tryAdd(orderByB[k])) added++;
    }
    added = 0;
    for (let k = 0; k < N && added < 24; k++) {
      if (tryAdd(orderByZ[k])) added++;
    }

    // 2. Stratified easy tail (0.5%, 2%, 8% of b and z)
    const easyFracs = [0.005, 0.02, 0.08];
    for (let f = 0; f < easyFracs.length; f++) {
      const lim = Math.max(40, Math.floor(N * easyFracs[f]));
      for (let k = 0; k < 18; k++) {
        tryAdd(orderByB[rng.int(lim)]);
        tryAdd(orderByZ[rng.int(lim)]);
      }
    }

    // 3. Multi-scale windows around estimated frontier in b
    const posB = binarySearchB(bEst);
    const radii = [Math.max(30, Math.floor(N * 0.03)), Math.max(80, Math.floor(N * 0.12)), Math.max(150, Math.floor(N * 0.30))];
    const counts = [70, 60, 45];
    for (let r = 0; r < radii.length; r++) {
      const lo = Math.max(0, posB - radii[r]);
      const hi = Math.min(N - 1, posB + radii[r]);
      const span = hi - lo + 1;
      for (let k = 0; k < counts[r]; k++) {
        tryAdd(orderByB[lo + rng.int(span)]);
      }
    }

    // 4. Window around estimated frontier in z (for frequency-driven learners & coverage)
    const posZ = Math.min(N - 1, Math.max(0, Math.floor(estFrac * N)));
    const radZ = Math.max(80, Math.floor(N * 0.15));
    const loZ = Math.max(0, posZ - radZ);
    const hiZ = Math.min(N - 1, posZ + radZ);
    const spanZ = hiZ - loZ + 1;
    for (let k = 0; k < 70; k++) {
      tryAdd(orderByZ[loZ + rng.int(spanZ)]);
    }

    // 5. High-coverage words + uniform pool exploration
    const topPLim = Math.min(N, 500);
    for (let k = 0; k < 25; k++) tryAdd(orderByP[rng.int(topPLim)]);
    for (let k = 0; k < 90; k++) tryAdd(rng.int(N));

    if (cands.length === 0) {
      for (let i = 0; i < N; i++) {
        if (!asked.has(i)) {
          cands.push(i);
          if (cands.length >= 64) break;
        }
      }
    }
    return cands;
  }

  function next() {
    if (asked.size >= N) return rng.int(N);
    const est = computeEstimate();
    const estFrac = est.known / Math.max(1, N);

    // Prepare compact mixture components for fast EVR(known) + EVR(coverage) + frontier scoring
    const active = getActiveModels(0.985, 10);
    const ids = active.ids;
    const weights = active.weights;

    // Build flat component list: each 1D model -> 3 quantile sub-components; each MT model -> 1 Laplace component
    const comps = [];
    let meanTheta = 0;
    let sumK = 0, sumC = 0;

    for (let aIdx = 0; aIdx < ids.length; aIdx++) {
      const m = ids[aIdx];
      const wm = weights[aIdx];

      if (m < N_1D) {
        const spec = GRID_1D[m];
        const base = m * nTheta;
        meanTheta += wm * meanTheta1D[m];
        const qTargets = [0.16, 0.50, 0.84];
        const qWeights = [0.25, 0.50, 0.25];
        let j = 0;
        let cdf = postW1D[base];
        for (let t = 0; t < 3; t++) {
          while (j < nTheta - 1 && cdf < qTargets[t]) {
            j++;
            cdf += postW1D[base + j];
          }
          const th = thetaGrid[j];
          const st = eval1DStatsAtTheta(spec, th);
          const wc = wm * qWeights[t];
          comps.push({
            is1D: true,
            w: wc,
            spec,
            th,
            K: st.K,
            C: st.C,
            L: spec.err.g[1],
            D: 1 - spec.err.e0 - spec.err.g[1],
          });
          sumK += wc * st.K;
          sumC += wc * st.C;
        }
      } else {
        const mtIdx = m - N_1D;
        const spec = GRID_MT[mtIdx];
        const fit = mtFits[mtIdx];
        meanTheta += wm * fit.w[0];
        comps.push({
          is1D: false,
          w: wm,
          spec,
          fit,
          K: fit.kMean,
          C: fit.cMean,
          L: spec.err.g[1],
          D: 1 - spec.err.e0 - spec.err.g[1],
        });
        sumK += wm * fit.kMean;
        sumC += wm * fit.cMean;
      }
    }

    const cands = gatherCandidates(estFrac, meanTheta);
    const nC = cands.length;
    if (nC === 1) return cands[0];

    const scores = new Float64Array(nC);
    const meanQs = new Float64Array(nC);
    const invVarK = 1 / Math.max(1e-4, paramVarK);
    const invVarC = 1 / Math.max(1e-8, paramVarC);

    // Determine target probability modulation (miss-streak relief, easy after miss, early steepness probes)
    const nAns = answers.length;
    let targetQ = -1;
    let sigmaQ = 0.15;
    if (missStreak >= 5) {
      targetQ = 0.99;
      sigmaQ = 0.10;
    } else if (missStreak === 4) {
      targetQ = 0.90;
      sigmaQ = 0.12;
    } else if (missStreak === 3) {
      targetQ = 0.82;
      sigmaQ = 0.12;
    } else if (missStreak === 2) {
      targetQ = 0.76;
      sigmaQ = 0.14;
    } else if (missStreak === 1) {
      targetQ = 0.70;
      sigmaQ = 0.16;
    } else if ((nAns === 7 || nAns === 11) && hitCount >= 2 && estFrac > 0.08) {
      targetQ = 0.25;
      sigmaQ = 0.12;
    } else if ((nAns === 9 || nAns === 13) && hitCount >= 1 && estFrac < 0.92) {
      targetQ = 0.80;
      sigmaQ = 0.12;
    }

    let maxQSeen = 0;
    for (let ci = 0; ci < nC; ci++) {
      const idx = cands[ci];
      const bv = b0[idx];
      const dv = d[idx];
      const f1 = t0[idx], f2 = t1[idx], f3 = t2[idx], f4 = t3[idx], f5 = t4[idx], f6 = t5[idx];

      let meanQ = 0;
      let meanP1 = 0;
      let meanD = 0;
      let eKP1 = 0;
      let eCP1 = 0;
      let covKWithin = 0;
      let covCWithin = 0;

      for (let j = 0; j < comps.length; j++) {
        const cp = comps[j];
        const wc = cp.w;
        const spec = cp.spec;
        const ad = spec.a * dv;
        let q;
        if (cp.is1D) {
          q = evalSkewQ(ad * (cp.th - bv), spec.skew);
        } else {
          const fit = cp.fit;
          const fw = fit.w;
          const eta = ad * (fw[0] - bv + fw[1] * f1 + fw[2] * f2 + fw[3] * f3 +
                            fw[4] * f4 + fw[5] * f5 + fw[6] * f6);
          evalSkewDeriv(eta, spec.skew, derivBuf);
          q = derivBuf[0];
          const qp = derivBuf[1];
          const vK = fit.vK;
          const vC = fit.vC;
          const dotK = ad * (vK[0] + vK[1] * f1 + vK[2] * f2 + vK[3] * f3 + vK[4] * f4 + vK[5] * f5 + vK[6] * f6);
          const dotC = ad * (vC[0] + vC[1] * f1 + vC[2] * f2 + vC[3] * f3 + vC[4] * f4 + vC[5] * f5 + vC[6] * f6);
          const mult = wc * cp.D * qp;
          covKWithin += mult * dotK;
          covCWithin += mult * dotC;
        }
        const p1 = cp.L + cp.D * q;
        meanQ += wc * q;
        meanP1 += wc * p1;
        meanD += wc * cp.D;
        eKP1 += wc * cp.K * p1;
        eCP1 += wc * cp.C * p1;
      }

      meanQs[ci] = meanQ;
      if (meanQ > maxQSeen) maxQSeen = meanQ;

      const covK = (eKP1 - sumK * meanP1) + covKWithin;
      const covC = (eCP1 - sumC * meanP1) + covCWithin;
      const denom = Math.max(1e-4, meanP1 * (1 - meanP1));
      const evrK = Math.min(1, (covK * covK * invVarK) / denom);
      const evrC = Math.min(1, (covC * covC * invVarC) / denom);
      const dq = meanD * meanQ * (1 - meanQ);
      const frontInfo = Math.min(1, (dq * dq) / (denom * 0.21));

      scores[ci] = 0.48 * evrK + 0.27 * evrC + 0.25 * frontInfo;
    }

    // Apply targetQ or emergency beginner-relief scoring
    if (missStreak >= 5 || (missStreak >= 3 && maxQSeen < targetQ - 0.15)) {
      for (let ci = 0; ci < nC; ci++) {
        const idx = cands[ci];
        // Strongly prefer highest predicted probability, breaking tiny ties by easiest b and z
        const easyTie = -0.02 * (0.6 * b0[idx] + 0.4 * negZNorm[idx]);
        scores[ci] = meanQs[ci] + easyTie;
      }
    } else if (targetQ >= 0) {
      const inv2Sig2 = 0.5 / (sigmaQ * sigmaQ);
      for (let ci = 0; ci < nC; ci++) {
        const diff = meanQs[ci] - targetQ;
        const pref = Math.exp(-diff * diff * inv2Sig2);
        scores[ci] = (0.35 + 0.65 * scores[ci]) * pref;
      }
    }

    // Select top K candidates with light softmax randomness via rng
    const topK = Math.min(missStreak >= 3 ? 3 : 5, nC);
    const bestIdx = new Int32Array(topK);
    const bestScore = new Float64Array(topK);
    bestScore.fill(-Infinity);

    for (let ci = 0; ci < nC; ci++) {
      const sc = scores[ci];
      if (sc > bestScore[topK - 1]) {
        let pos = topK - 1;
        while (pos > 0 && sc > bestScore[pos - 1]) {
          bestScore[pos] = bestScore[pos - 1];
          bestIdx[pos] = bestIdx[pos - 1];
          pos--;
        }
        bestScore[pos] = sc;
        bestIdx[pos] = ci;
      }
    }

    const sMax = bestScore[0];
    const sMin = bestScore[topK - 1];
    const temp = Math.max(0.015, 0.35 * (sMax - sMin));
    let sumW = 0;
    const probs = new Float64Array(topK);
    for (let k = 0; k < topK; k++) {
      const w = Math.exp((bestScore[k] - sMax) / temp);
      probs[k] = w;
      sumW += w;
    }
    let u = rng.next() * sumW;
    for (let k = 0; k < topK; k++) {
      u -= probs[k];
      if (u <= 0) return cands[bestIdx[k]];
    }
    return cands[bestIdx[0]];
  }

  // ---------- Recording Answers, Stopping, Serialization ----------

  function answer(index, known, info) {
    if (!Number.isInteger(index) || index < 0 || index >= N) return;
    const k = Boolean(known);
    let cls = 1;
    if (info && (info.sentenceClass === 0 || info.sentenceClass === 1 || info.sentenceClass === 2)) {
      cls = info.sentenceClass;
    }
    answers.push({ i: index, k, c: cls });
    asked.add(index);
    let list = byWord.get(index);
    if (!list) {
      list = [];
      byWord.set(index, list);
    }
    list.push({ k, c: cls });

    if (k) {
      missStreak = 0;
      hitCount++;
    } else {
      missStreak++;
    }

    update1DIncremental(index, k, cls);
    dirty = true;
    cachedEstimate = null;
  }

  function done() {
    const nAns = answers.length;
    if (nAns < minItems) return false;
    if (nAns >= maxItems || asked.size >= N) return true;
    const est = computeEstimate();
    const sdFrac = Math.sqrt(paramVarK) / Math.max(1, N);
    const sdCov = Math.sqrt(paramVarC);
    const f = Math.min(1 - 1e-4, Math.max(1e-4, est.known / Math.max(1, N)));
    const relSd = sdFrac / Math.max(0.04, Math.sqrt(f * (1 - f)));
    return sdFrac < 0.042 && relSd < 0.11 && sdCov < 0.032;
  }

  function state() {
    const packed = new Array(answers.length);
    for (let j = 0; j < answers.length; j++) {
      const a = answers[j];
      packed[j] = [a.i, a.k ? 1 : 0, a.c];
    }
    return {
      v: 1,
      answers: packed,
      options: { minItems, maxItems },
    };
  }

  return {
    next,
    answer,
    done,
    estimate: computeEstimate,
    predict,
    state,
  };
}

export function restore(savedState, { words, rng, options = {} }) {
  const savedOpts = (savedState && savedState.options) ? savedState.options : {};
  const mergedOptions = { ...savedOpts, ...(options || {}) };
  const test = createTest({ words, rng, options: mergedOptions });
  if (savedState && Array.isArray(savedState.answers)) {
    for (let j = 0; j < savedState.answers.length; j++) {
      const rec = savedState.answers[j];
      if (Array.isArray(rec) && rec.length >= 2) {
        test.answer(rec[0], Boolean(rec[1]), { sentenceClass: rec.length >= 3 ? rec[2] : 1 });
      }
    }
  }
  return test;
}
