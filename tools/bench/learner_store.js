// Simulated learners, packed: one byte per word plus the numbers the scoring needs, in SharedArrayBuffers, so that
// each learner is made once and every candidate meets exactly the same person, slips and guesses included.
// Learners of the public and control sets are also kept on disk (cache.js). Held-out learners never are.
import { frontier, isotonicFloor, logLoss } from './metrics.js';

const META = 8, RATES = 1201; // slip rates that change with the question number are tabulated up to question 1200
const TARGET = 1, TRUTH = 2, LATE = 4, GUESS = 8, SLIP = 16; // bits 5 and 6: sentence class
export const MAX_CARDS = RATES - 1;

/** Facts about a learner that do not depend on the candidate. */
const prepared = new WeakMap();
export function prepare(world, L) {
  let c = prepared.get(L);
  if (c) return c;
  const { N, p } = world, y = L.target;
  let T = 0, C = 0, Ts = 0;
  for (let i = 0; i < N; i++) { T += y[i]; C += y[i] ? p[i] : 0; Ts += L.truth[i]; }
  const front = frontier(world, y), iso = isotonicFloor(world, y);
  c = { T, C, Ts, front, iso: { ll: logLoss(iso, y), fll: logLoss(Float64Array.from(front, (i) => iso[i]), Uint8Array.from(front, (i) => y[i])) } };
  prepared.set(L, c);
  return c;
}

const align = (n) => Math.ceil(n / 8) * 8;
export function layout(N, runs, varying) {
  const nf = Math.round(N * 0.1), meta = META * 8, front = meta + align(nf * 4), slot = front + align(N) + (varying ? align(N) + align(RATES) : 0), head = align(runs * 4);
  return { N, runs, varying, nf, head, slot, metaAt: 0, frontAt: meta, flagsAt: front, classAt: front + align(N), ratesAt: front + 2 * align(N), bytes: head + runs * slot };
}
/** Room for all `runs` learners of one type. `varying`: slip rates may depend on the question number. */
export const newStore = (N, runs, varying) => ({ N, runs, varying, sab: new SharedArrayBuffer(layout(N, runs, varying).bytes) });
const slotOf = (s, r) => {
  const l = layout(s.N, s.runs, s.varying), o = l.head + r * l.slot;
  return {
    ready: new Int32Array(s.sab, 0, s.runs), meta: new Float64Array(s.sab, o, META), front: new Int32Array(s.sab, o + l.frontAt, l.nf), flags: new Uint8Array(s.sab, o + l.flagsAt, s.N),
    cls: s.varying ? new Uint8Array(s.sab, o + l.classAt, s.N) : null, rates: s.varying ? new Uint8Array(s.sab, o + l.ratesAt, RATES) : null,
  };
};
export const isReady = (s, r) => Atomics.load(new Int32Array(s.sab, 0, s.runs), r) === 1;
export const allReady = (s) => { for (let r = 0; r < s.runs; r++) if (!isReady(s, r)) return false; return true; };

/** Packs learner L (world and learner have s.N words). Returns false, and stores nothing, if it does not fit the format. */
export function put(s, r, world, L) {
  const raw = L.raw, m = slotOf(s, r);
  if (!raw) return false;
  const { slipU, guessU, late, after, rate, constant } = raw, { N } = s;
  if (!constant) {
    if (!s.varying) return false;
    const at = Array.from({ length: RATES }, (_, n) => rate(Math.max(1, n))), distinct = [...new Set(at)].sort((a, b) => a - b);
    if (distinct.length > 250 || distinct.some((x) => !Number.isFinite(x))) return false;
    for (let n = 0; n < RATES; n++) m.rates[n] = distinct.indexOf(at[n]);
    for (let i = 0; i < N; i++) { let c = 0; while (c < distinct.length && distinct[c] <= slipU[i]) c++; m.cls[i] = c; }
  }
  const slip = constant ? rate(1) : 0;
  for (let i = 0; i < N; i++) m.flags[i] = (L.target[i] ? TARGET : 0) | (L.truth[i] ? TRUTH : 0) | (late?.[i] ? LATE : 0) | (guessU[i] ? GUESS : 0) | (constant && slipU[i] < slip ? SLIP : 0) | (L.sentence[i] << 5);
  const c = prepare(world, L);
  m.front.set(c.front);
  m.meta.set([c.T, c.C, c.Ts, c.iso.ll, c.iso.fll, late ? after : -1, constant ? 1 : 0, 0]);
  // The packed person must answer like the original one.
  const q = get(s, r);
  for (const n of [1, 21, 60, 240, MAX_CARDS]) for (let i = 0; i < N; i++) if (q.answer(i, n) !== L.answer(i, n)) return false;
  Atomics.store(m.ready, r, 1);
  return true;
}

export function get(s, r) {
  const { meta, front, flags, cls, rates } = slotOf(s, r), { N } = s, target = new Uint8Array(N), truth = new Uint8Array(N), sentence = new Uint8Array(N);
  for (let i = 0; i < N; i++) { const f = flags[i]; target[i] = f & 1; truth[i] = (f >> 1) & 1; sentence[i] = f >> 5; }
  const [T, C, Ts, ll, fll, after, constant] = meta;
  const L = {
    target, truth, sentence,
    answer(i, n) {
      const f = flags[i], a = (f & (after >= 0 && n > after ? LATE : TARGET)) !== 0 || (f & GUESS) !== 0;
      return (constant ? (f & SLIP) !== 0 : cls[i] <= rates[n]) ? !a : a;
    },
  };
  prepared.set(L, { T, C, Ts, front, iso: { ll, fll } });
  return L;
}

/** The same person asked only about a sample of the words. */
export function restrict(L, index) {
  const pick = (a) => (a ? a.constructor.from(index, (i) => a[i]) : a), { raw } = L;
  return {
    target: pick(L.target), truth: pick(L.truth), sentence: pick(L.sentence), answer: (k, n) => L.answer(index[k], n),
    raw: raw && { ...raw, slipU: pick(raw.slipU), guessU: pick(raw.guessU), late: pick(raw.late) },
  };
}
