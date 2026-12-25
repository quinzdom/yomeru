// The composite score. Weights were fixed before any competitor existed; see README.md for the reasons.
import { SCORE_AT } from './harness.js';
import { mean } from './metrics.js';

export const COMPONENTS = {
  countErr: { w: 0.15, f: (r, n) => Math.abs(r.est[n].err), label: 'word count error, points of the pool' },
  countLog: { w: 0.15, f: (r, n) => Math.abs(r.est[n].logErr), label: 'word count error, relative (|log ratio|)' },
  covErr: { w: 0.15, f: (r, n) => Math.abs(r.est[n].covErr), label: 'text coverage error, points' },
  countIS: { w: 0.15, f: (r, n) => r.est[n].is, label: '90% interval score, word count' },
  covIS: { w: 0.10, f: (r, n) => r.est[n].covIs, label: '90% interval score, coverage' },
  llAll: { w: 0.10, f: (r, n) => r.pred[n].ll, label: 'log loss, all untested words' },
  llFront: { w: 0.20, f: (r, n) => r.pred[n].fll, label: 'log loss, frontier words' },
};
export const WORST = 0.3; // share of the score that comes from the worst quarter of the learner types

const KEYS = Object.keys(COMPONENTS), M = SCORE_AT.length;
const WEIGHTS = Float64Array.from(KEYS, (k) => COMPONENTS[k].w);
/** The numbers the composite needs, once per learner, so that a bootstrap only adds them up. */
export function tabulate(rows) {
  const types = [...new Set(rows.map((r) => r.type))], at = new Map(types.map((t, i) => [t, i]));
  const v = new Float64Array(rows.length * KEYS.length * M);
  rows.forEach((r, i) => KEYS.forEach((k, c) => SCORE_AT.forEach((n, m) => { v[(i * KEYS.length + c) * M + m] = COMPONENTS[k].f(r, n); })));
  return { types, type: Int32Array.from(rows, (r) => at.get(r.type)), v };
}

/** component -> { mean over types, mean of the worst quarter of types, name of the worst }, for the rows listed in ix */
export function summariseAt({ types, type, v }, ix) {
  const nT = types.length, nK = KEYS.length, s = new Float64Array(nT * nK), n = new Float64Array(nT * nK), order = [], seen = new Uint8Array(nT), out = {};
  for (const i of ix) {
    const t = type[i];
    if (!seen[t]) { seen[t] = 1; order.push(t); }
    for (let c = 0; c < nK; c++) for (let m = 0; m < M; m++) { const x = v[(i * nK + c) * M + m]; if (Number.isFinite(x)) { s[t * nK + c] += x; n[t * nK + c]++; } }
  }
  KEYS.forEach((k, c) => {
    const per = order.map((t) => [t, n[t * nK + c] ? s[t * nK + c] / n[t * nK + c] : NaN]);
    per.sort((a, b) => b[1] - a[1]);
    out[k] = { mean: mean(per.map((x) => x[1])), worst: mean(per.slice(0, Math.ceil(per.length / 4)).map((x) => x[1])), worstType: types[per[0][0]] };
  });
  return out;
}
const mix = (x) => (1 - WORST) * x.mean + WORST * x.worst;
/** Composite from two summaries of the same learners. */
export function compare(a, b) {
  const parts = {};
  let s = 0;
  for (const [k, c] of Object.entries(COMPONENTS)) { parts[k] = mix(a[k]) / mix(b[k]); s += c.w * parts[k]; }
  return { score: s, parts, summary: a };
}
/** 1.00 = as good as the Rasch baseline on the same learners; lower is better. */
export function composite(rows, refRows) {
  return compare(summariseAt(tabulate(rows), rows.keys()), summariseAt(tabulate(refRows), refRows.keys()));
}
/**
 * Fast inner summary for bootstrapComposites: exact same math as summariseAt + mix, zero per-resample allocations.
 * Writes mix(component c) into `dest[c]` for c = 0..nK-1.
 */
function mixInto(tab, pick, s, n, vals, nT, dest) {
  const { type, v } = tab, nK = KEYS.length;
  s.fill(0); n.fill(0);
  for (let p = 0; p < pick.length; p++) {
    const i = pick[p], tBase = type[i] * nK, vBase = i * nK * M;
    for (let c = 0; c < nK; c++) {
      const b = vBase + c * M;
      for (let m = 0; m < M; m++) { const x = v[b + m]; if (Number.isFinite(x)) { s[tBase + c] += x; n[tBase + c]++; } }
    }
  }
  const q = Math.ceil(nT / 4);
  for (let c = 0; c < nK; c++) {
    for (let t = 0; t < nT; t++) {
      const cnt = n[t * nK + c];
      vals[t] = cnt ? s[t * nK + c] / cnt : NaN;
    }
    // Descending sort (finite values first, NaN last); insertion sort on small nT (~17)
    for (let a = 1; a < nT; a++) {
      const x = vals[a];
      if (!Number.isFinite(x)) continue;
      let j = a - 1;
      while (j >= 0 && (!Number.isFinite(vals[j]) || vals[j] < x)) { vals[j + 1] = vals[j]; j--; }
      vals[j + 1] = x;
    }
    let finite = 0, sumAll = 0, sumW = 0, finW = 0;
    for (let a = 0; a < nT; a++) {
      const mv = vals[a];
      if (Number.isFinite(mv)) {
        sumAll += mv; finite++;
        if (a < q) { sumW += mv; finW++; }
      }
    }
    const meanAll = finite ? sumAll / finite : NaN, meanW = finW ? sumW / finW : NaN;
    dest[c] = (1 - WORST) * meanAll + WORST * meanW;
  }
}
/** Composites of several candidates (arrays of rows for the same learners, in the same order) in B resamples. */
export function bootstrapComposites(sets, refRows, rng, B = 500) {
  const T = sets.map(tabulate), F = tabulate(refRows);
  const nT = F.types.length, nK = KEYS.length;
  const by = F.types.map((_, t) => { const a = []; for (let i = 0; i < F.type.length; i++) if (F.type[i] === t) a.push(i); return Int32Array.from(a); });
  const pick = new Int32Array(refRows.length), s = new Float64Array(nT * nK), n = new Float64Array(nT * nK);
  const vals = new Float64Array(nT), fMix = new Float64Array(nK), cMix = new Float64Array(nK);
  const out = new Array(B);
  for (let b = 0; b < B; b++) {
    let pos = 0;
    for (let t = 0; t < nT; t++) { const ix = by[t], len = ix.length; for (let j = 0; j < len; j++) pick[pos++] = ix[Math.floor(rng() * len)]; }
    mixInto(F, pick, s, n, vals, nT, fMix);
    const scores = new Array(T.length);
    for (let k = 0; k < T.length; k++) {
      mixInto(T[k], pick, s, n, vals, nT, cMix);
      let sc = 0;
      for (let c = 0; c < nK; c++) sc += WEIGHTS[c] * (cMix[c] / fMix[c]);
      scores[k] = sc;
    }
    out[b] = scores;
  }
  return out;
}

/** Bootstrap over learners (resampled within type, the same learners for both sides). */
export function bootstrap(fn, rows, rng, B = 500) {
  const types = [...new Set(rows.map((r) => r.type))];
  const by = types.map((t) => rows.map((r, i) => [r, i]).filter(([r]) => r.type === t).map((x) => x[1]));
  const out = [];
  for (let b = 0; b < B; b++) {
    const pick = by.flatMap((ix) => ix.map(() => ix[Math.floor(rng() * ix.length)]));
    out.push(fn(pick));
  }
  return out;
}
