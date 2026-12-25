// Runs one candidate against one learner and records everything the reports need.
import { pathToFileURL } from 'node:url';
import { existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRng } from '../../engine/rng.js';
import { makeRng } from './rng.js';
import { buildWorld } from './world.js';
import { auc, brier, intervalScore, logLoss, longestRun, reliability } from './metrics.js';
import { prepare } from './learner_store.js';

const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(HERE, '../..');

export const EST_AT = [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60]; // estimate() is read here
export const PRED_AT = [0, 10, 20, 40, 60];                              // predict() is scored here
export const SCORE_AT = [20, 40, 60];                                    // these enter the composite
export const MAX_Q = 60;

/** "baseline:rasch" -> tools/bench/baselines/rasch.js, "foo" -> engine/candidates/foo.js, or a path. */
export function candidatePath(name) {
  if (name.startsWith('baseline:')) return resolve(HERE, 'baselines', name.slice(9) + '.js');
  if (name.endsWith('.js') && existsSync(resolve(name))) return resolve(name);
  return resolve(ROOT, 'engine/candidates', name + '.js');
}
export async function loadCandidate(name) {
  const path = candidatePath(name);
  if (!existsSync(path)) throw new Error(`no such candidate: ${path}`);
  const m = await import(pathToFileURL(path).href);
  if (typeof m.createTest !== 'function') throw new Error(`${path} does not export createTest`);
  return { name, path, createTest: m.createTest, restore: m.restore ?? m.createTest.restore };
}

/** Throws if estimate() or predict() break the contract. */
export function checkEstimate(e, N) {
  const bad = [];
  for (const k of ['known', 'lo', 'hi', 'coverage', 'covLo', 'covHi', 'level']) if (!Number.isFinite(e?.[k])) bad.push(`${k}=${e?.[k]}`);
  const eps = 1e-6;
  if (!(e.lo >= -eps && e.lo <= e.known + eps && e.known <= e.hi + eps && e.hi <= N + eps)) bad.push(`need 0<=lo<=known<=hi<=N, got ${e.lo},${e.known},${e.hi}`);
  if (!(e.covLo >= -eps && e.covLo <= e.coverage + eps && e.coverage <= e.covHi + eps && e.covHi <= 1 + eps)) bad.push(`need 0<=covLo<=coverage<=covHi<=1, got ${e.covLo},${e.coverage},${e.covHi}`);
  if (!(e.level >= 0 && e.level <= 9.9 + eps)) bad.push(`level ${e.level} outside 0..9.9`);
  if (!(Number.isInteger(e.band) && e.band >= 1 && e.band <= 6)) bad.push(`band ${e.band} not 1..6`);
  if (bad.length) throw new Error('estimate(): ' + bad.join('; '));
}
export function checkPredict(p, n) {
  if (!(p instanceof Float64Array) || p.length !== n) throw new Error(`predict(): need a Float64Array of length ${n}`);
  for (let i = 0; i < n; i++) if (!(p[i] >= 0 && p[i] <= 1)) throw new Error(`predict(): value ${p[i]} at ${i} is not a probability`);
}

function scoreEstimate(e, N, { T, C, Ts }) {
  return {
    known: e.known, lo: e.lo, hi: e.hi, level: e.level, band: e.band,
    err: (100 * (e.known - T)) / N,                         // points of the pool, signed
    logErr: Math.log((e.known + 50) / (T + 50)),            // relative error, usable near zero
    covErr: 100 * (e.coverage - C),                         // points of text coverage, signed
    hit: e.lo <= T + 1e-9 && T <= e.hi + 1e-9 ? 1 : 0,
    width: (100 * (e.hi - e.lo)) / N,
    is: (100 * intervalScore(e.lo, e.hi, T)) / N,
    covHit: e.covLo <= C + 1e-9 && C <= e.covHi + 1e-9 ? 1 : 0,
    covWidth: 100 * (e.covHi - e.covLo),
    covIs: 100 * intervalScore(e.covLo, e.covHi, C),
    strictErr: (100 * (e.known - Ts)) / N,                  // against true reading+meaning knowledge
  };
}

/** Untested words in ascending order. `asked` has a 1 for every tested word. */
function untested(asked, nAsked) {
  const ix = new Int32Array(asked.length - nAsked);
  for (let i = 0, k = 0; i < asked.length; i++) if (!asked[i]) ix[k++] = i;
  return ix;
}

const count = (ix, asked) => { let n = 0; for (let j = 0; j < ix.length; j++) n += asked[ix[j]]; return n; };

function scorePredict(test, world, y, asked, nAsked, front, time) {
  const { N, p, byP } = world, idx = untested(asked, nAsked), t0 = cpu();
  const pr = test.predict(idx);
  time.cand += cpu() - t0;
  checkPredict(pr, idx.length);
  const yy = new Uint8Array(idx.length), at = new Int32Array(N).fill(-1);
  for (let k = 0; k < idx.length; k++) { yy[k] = y[idx[k]]; at[idx[k]] = k; }
  let nf = 0;
  const pf = new Float64Array(front.length - count(front, asked)), yf = new Uint8Array(pf.length);
  for (let j = 0; j < front.length; j++) { const k = at[front[j]]; if (k >= 0) { pf[nf] = pr[k]; yf[nf++] = yy[k]; } }
  // What a recommender would do with these numbers: most useful words with P in 0.2..0.6.
  const el = [];
  let nBand = 0;
  for (let k = 0; k < idx.length; k++) if (pr[k] >= 0.2 && pr[k] <= 0.6) nBand++;
  for (let j = 0; j < N && el.length < Math.min(50, nBand); j++) { const k = at[byP[j]]; if (k >= 0 && pr[k] >= 0.2 && pr[k] <= 0.6) el.push(k); }
  let n9 = 0, k9 = 0;
  for (let k = 0; k < idx.length; k++) if (pr[k] > 0.9) { n9++; k9 += yy[k]; }
  return {
    ll: logLoss(pr, yy), br: brier(pr, yy), auc: auc(pr, yy), bins: reliability(pr, yy),
    fll: logLoss(pf, yf), fbr: brier(pf, yf), fauc: auc(pf, yf), fbins: reliability(pf, yf),
    recN: nBand, recP: el.length ? el.reduce((s, k) => s + pr[k], 0) / el.length : NaN,
    recY: el.length ? el.reduce((s, k) => s + yy[k], 0) / el.length : NaN,
    n9, k9,
  };
}

/** What a candidate gets as `rng`: the app's own generator object (next, int, normal, pick, weighted, shuffle, ...). */
export const candidateRng = (seed) => createRng(['bench', String(seed)]);

/** CPU time of this thread in ms: unlike the wall clock it does not depend on what else the Mac is doing. */
export const cpu = () => { const u = process.threadCpuUsage(); return (u.user + u.system) / 1000; };

/** What a candidate is told about a card, if --info is on. Matches the optional third argument of answer(). */
const infoFor = (learner, i, purpose) => ({ sentenceClass: learner.sentence[i], purpose, day: 0 });

/**
 * Who picks the next question. own: the candidate. random: any untested word. nearest: of 400 random untested words
 * the one the candidate's own predict() puts closest to 50/50. probe = k: every k-th question is random instead
 * (from question 6 on). The last three are controls and need no support from the candidate.
 */
function chooser(test, N, asked, rng, { choose = 'own', probe = 0 }) {
  const any = () => { let i; do { i = Math.floor(rng() * N); } while (asked.has(i)); return i; };
  return (n) => {
    if (choose === 'random' || (probe && n > 5 && n % probe === 0)) return any();
    if (choose === 'nearest') {
      const c = new Set();
      while (c.size < Math.min(400, N - asked.size)) c.add(any());
      const ix = Int32Array.from(c), p = test.predict(ix);
      let best = 0;
      for (let k = 1; k < ix.length; k++) if (Math.abs(p[k] - 0.5) < Math.abs(p[best] - 0.5)) best = k;
      return ix[best];
    }
    return test.next();
  };
}

/**
 * One full test. `seedKey` fixes the candidate's rng. `words` is what the candidate sees (it may lack the ratings x);
 * the learner always comes from the complete list.
 */
export function runTest(cand, world, learner, seedKey, { maxQ = MAX_Q, predict = true, options = {}, words = world.words, choose = 'own', probe = 0, info = false } = {}) {
  const { N } = world;
  const y = learner.target, facts = prepare(world, learner), { front } = facts, time = { cand: 0 };
  const t0 = cpu();
  const test = cand.createTest({ words, rng: candidateRng(seedKey), options });
  const initMs = cpu() - t0;
  const asked = new Set(), tested = new Uint8Array(N), answers = [], order = [], qMs = [];
  const est = {}, pred = {};
  let stopAt = null, stop = null, estMs = 0, estN = 0;
  const snap = (n) => {
    const t = cpu();
    const e = test.estimate();
    estMs += cpu() - t; estN++;
    checkEstimate(e, N);
    return scoreEstimate(e, N, facts);
  };
  const wantPred = new Set(PRED_AT), pick = chooser(test, N, asked, makeRng('chooser', seedKey), { choose, probe });
  if (EST_AT.includes(0)) est[0] = snap(0);
  if (predict && wantPred.has(0)) pred[0] = scorePredict(test, world, y, tested, 0, front, time);
  for (let n = 1; n <= Math.min(maxQ, N); n++) {
    const a = cpu();
    const i = pick(n);
    const b = cpu();
    if (!Number.isInteger(i) || i < 0 || i >= N) throw new Error(`next() returned ${i}`);
    if (asked.has(i)) throw new Error(`next() repeated word ${i} at question ${n}`);
    const ans = learner.answer(i, n);
    const c = cpu();
    if (info) test.answer(i, ans, infoFor(learner, i, 'level')); else test.answer(i, ans);
    const isDone = !!test.done();
    qMs.push(b - a + cpu() - c);
    asked.add(i); tested[i] = 1; answers.push(ans ? 1 : 0); order.push(i);
    if (EST_AT.includes(n)) est[n] = snap(n);
    if (predict && wantPred.has(n)) pred[n] = scorePredict(test, world, y, tested, n, front, time);
    if (isDone && stopAt === null) {
      stopAt = n;
      stop = { ...(est[n] ?? snap(n)) };
    }
  }
  const nStop = stopAt ?? answers.length;
  const { T, C, Ts } = facts;
  // how kind the order is: 読めた right after a miss, and the worst stretch of 20 cards after the first 15
  let after = 0, afterYes = 0, low20 = 1;
  for (let k = 1; k < answers.length; k++) if (!answers[k - 1]) { after++; afterYes += answers[k]; }
  for (let k = 15; k + 20 <= answers.length; k++) low20 = Math.min(low20, answers.slice(k, k + 20).reduce((a, b) => a + b, 0) / 20);
  return {
    afterMiss: after ? afterYes / after : NaN, low20,
    N, T, share: T / N, coverage: C, strictT: Ts, stopAt, est, pred, stop: stop ?? est[Math.min(maxQ, 60)],
    initMs, qMs, estMs: estMs / Math.max(1, estN),
    failRun: longestRun(answers.slice(0, nStop), 0),
    failShare: answers.slice(0, nStop).filter((x) => !x).length / nStop,
    firstYes: answers.indexOf(1) + 1 || null,
    order, iso: predict ? facts.iso : null, candMs: time.cand + initMs + estMs + qMs.reduce((a, b) => a + b, 0),
  };
}

export const FEED_AT = [20, 60, 120, 240, 500, 1000];
/**
 * Feed mode: 20 cards chosen by the candidate, then a teaching feed. Three cards in four are the most useful
 * untested words the candidate itself gives P 0.2 to 0.6, picked by the harness; the fourth is the candidate's own
 * next(). Knowledge stays as it was at the start: the question is whether being fed useful words bends the estimate.
 */
export function runFeed(cand, world, learner, seedKey, { cards = 240, evidence = 4, options = {}, words = world.words, info = false } = {}) {
  const { N, byP } = world, y = learner.target, facts = prepare(world, learner), time = { cand: 0 };
  const test = cand.createTest({ words, rng: candidateRng(seedKey), options }), tested = new Uint8Array(N), prob = new Float64Array(N), est = {}, pred = {}, ms = [];
  let queue = [], yes = 0, nAsked = 0;
  const refill = () => {
    const ix = untested(tested, nAsked), t = cpu(), q = test.predict(ix);
    time.cand += cpu() - t;
    prob.fill(-1);
    for (let k = 0; k < ix.length; k++) prob[ix[k]] = q[k];
    queue = [];
    for (let j = 0; j < N && queue.length < 10; j++) { const v = prob[byP[j]]; if (v >= 0.2 && v <= 0.6) queue.push(byP[j]); }
  };
  for (let n = 1; n <= Math.min(cards, N - 10); n++) {
    let i = -1, purpose = 'level';
    if (n > 20 && n % evidence) {
      if (!queue.length) refill();
      while (queue.length && tested[queue[0]]) queue.shift();
      if (queue.length) { i = queue.shift(); purpose = 'teach'; }
    }
    const t = cpu();
    if (i < 0) i = test.next();
    if (!Number.isInteger(i) || i < 0 || i >= N || tested[i]) throw new Error(`feed: next() returned ${i} at card ${n}`);
    const a = learner.answer(i, n);
    if (info) test.answer(i, a, infoFor(learner, i, purpose)); else test.answer(i, a);
    ms.push(cpu() - t);
    tested[i] = 1; nAsked++; yes += a ? 1 : 0;
    if (FEED_AT.includes(n)) {
      const u = cpu(), e = test.estimate();
      time.cand += cpu() - u;
      checkEstimate(e, N);
      est[n] = scoreEstimate(e, N, facts); pred[n] = scorePredict(test, world, y, tested, nAsked, facts.front, time);
    }
  }
  return { est, pred, yes: yes / cards, msLast: ms.slice(-20).reduce((a, b) => a + b, 0) / 20, candMs: time.cand + ms.reduce((a, b) => a + b, 0) };
}

/** Learner number r of R for a type: ability is stratified over the type's range, so every run set spans it. */
export function makeLearner(world, typeName, type, seed, r, R) {
  const rng = makeRng('learner', seed, typeName, r);
  const q = (r + rng()) / R;
  const L = type.make(world, rng, type.share(q));
  L.type = typeName; L.run = r; L.kanji = !!type.kanji;
  return L;
}
export { buildWorld };
