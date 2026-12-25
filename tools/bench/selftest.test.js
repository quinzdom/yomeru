// Tests of the benchmark itself:  node --test tools/bench/selftest.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { auc, brier, ece, frontier, intervalScore, isotonicFloor, logLoss, longestRun, quantile, reliability } from './metrics.js';
import { buildWorld, loadWords } from './world.js';
import { loadCandidate, makeLearner, runTest } from './harness.js';
import { PUBLIC_TYPES } from './learners.js';
import { finish, normal, uniform } from './learner_kit.js';
import { makeRng } from './rng.js';
import { COMPONENTS, bootstrap, bootstrapComposites, composite } from './score.js';
import { allReady, get, newStore, put, restrict } from './learner_store.js';
import { CONTROL_TYPES } from './learners.js';
import { runAll } from './run.js';
import { samplePool, wordSet } from './wordset.js';
import { judge, meetingOrder } from './race.js';

const here = (f) => fileURLToPath(new URL(f, import.meta.url));
const path = join(mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'bench-')), 'words.json');
execFileSync(process.execPath, [here('./synth_words.js'), path, '6000']);
process.env.BENCH_CACHE_DIR = join(dirname(path), 'cache');
const words = loadWords(path), world = buildWorld(words);
test.after(() => rmSync(dirname(path), { recursive: true }));

test('metrics agree with hand-computed values', () => {
  const p = Float64Array.of(0.9, 0.2, 0.6, 0.4), y = Uint8Array.of(1, 0, 0, 1);
  assert.ok(Math.abs(logLoss(p, y) - (-Math.log(0.9) - Math.log(0.8) - Math.log(0.4) - Math.log(0.4)) / 4) < 1e-12);
  assert.ok(Math.abs(brier(p, y) - (0.01 + 0.04 + 0.36 + 0.36) / 4) < 1e-12);
  assert.equal(auc(p, y), 0.75);
  assert.equal(auc(Float64Array.of(0.5, 0.5), Uint8Array.of(0, 1)), 0.5);
  assert.equal(intervalScore(10, 20, 15), 10);
  assert.equal(intervalScore(10, 20, 25), 10 + 20 * 5);
  assert.equal(longestRun([1, 0, 0, 1, 0, 0, 0, 1], 0), 3);
  assert.equal(quantile([1, 2, 3, 4, 5], 0.5), 3);
  assert.ok(Math.abs(ece(reliability(Float64Array.of(0.25, 0.25), Uint8Array.of(0, 1))) - 0.25) < 1e-12);
});

test('AUC equals the pairwise definition, also with many ties and clustered values', () => {
  const r = makeRng('auc');
  for (const g of [() => r(), () => Math.round(r() * 8) / 8, () => r() ** 30, () => 0.4, () => (r() < 0.5 ? -0 : 0), () => 5 - 9 * r()]) {
    const p = Float64Array.from({ length: 700 }, g), y = Uint8Array.from(p, (v) => (r() < 0.3 + 0.3 * (v > 0.4) ? 1 : 0));
    let s = 0, n = 0;
    for (let i = 0; i < 700; i++) if (y[i]) for (let j = 0; j < 700; j++) if (!y[j]) { n++; s += p[i] > p[j] ? 1 : p[i] === p[j] ? 0.5 : 0; }
    assert.equal(auc(p, y), s / n);
  }
});

test('packed learners are the same people, on the full list and on a sample', () => {
  const { index, words: some } = samplePool(words, 2000), small = buildWorld(some);
  const drifting = { share: () => 0.4, make: (w, rng, share) => { const T = Float64Array.from(w.b, (v) => v + normal(rng)); return finish(w, rng, { Tr: T, Tm: T, share, slip: (n) => (n < 30 ? 0.02 : 0.15), drift: { after: 25, claim: { strict: 0.5 } } }); } };
  for (const [name, type] of [...Object.entries(PUBLIC_TYPES), ...Object.entries(CONTROL_TYPES), ['drifting', drifting]]) for (const [w, cut] of [[world, null], [small, index]]) {
    let L = makeLearner(world, name, type, 't', 1, 2);
    if (cut) L = restrict(L, cut);
    const s = newStore(w.N, 2, name === 'drifting');
    assert.ok(put(s, 1, w, L), name); assert.ok(!allReady(s));
    const q = get(s, 1);
    for (const k of ['target', 'truth', 'sentence']) assert.deepEqual(q[k], L[k]);
    for (const n of [1, 25, 26, 29, 30, 1000]) for (let i = 0; i < w.N; i++) assert.equal(q.answer(i, n), L.answer(i, n));
  }
});

test('the sample is fixed, follows the contract, keeps the mix and stands for all of the text', () => {
  const a = samplePool(words, 2000), b = samplePool(words, 2000), P = (W) => W.reduce((s, w) => s + w.p, 0);
  assert.deepEqual(a.words, b.words); assert.equal(new Set(a.index).size, 2000); assert.ok(a.words.every((w, k) => w.rank === k + 1 && w.id === words[a.index[k]].id));
  assert.ok(Math.abs(P(a.words) / P(words) - 1) < 1e-9);
  for (const o of ['wago', 'kango', 'gairaigo', 'mixed']) assert.ok(Math.abs(a.words.filter((w) => w.origin === o).length / 2000 - words.filter((w) => w.origin === o).length / words.length) < 0.01, o);
  assert.ok(Math.abs(a.words.reduce((s, w) => s + w.b, 0) / 2000 - words.reduce((s, w) => s + w.b, 0) / words.length) < 0.03);
  assert.equal(wordSet(path, 2000).N, 2000);
});

test('threads, cache and order of runs do not change a result', async () => {
  const job = { name: 'baseline:ability', wordsPath: path, set: 'public', runs: 2, types: ['general', 'textbook', 'beginner'] };
  const bare = ({ rows, failed }) => { assert.equal(failed.length, 0); return rows.map(({ qMs, initMs, estMs, candMs, benchMs, learnerMs, ...x }) => x); };
  const first = await runAll({ ...job, threads: 3 }), again = await runAll({ ...job, threads: 1 });
  assert.equal(first.cached, 0); assert.equal(again.cached, 6); assert.deepEqual(bare(again), bare(first));
  const direct = Object.entries(PUBLIC_TYPES).filter(([t]) => job.types.includes(t)), cand = await loadCandidate(job.name), plain = [];
  for (const [t, type] of direct) for (let r = 0; r < 2; r++) plain.push({ type: t, run: r, ...runTest(cand, world, makeLearner(world, t, type, 'tuning-1', r, 2), `public|${t}|${r}|a`) });
  assert.deepEqual(bare(first).map(({ group, kanji, ...x }) => x), bare({ rows: plain, failed: [] }));
  const part = await runAll({ ...job, name: here('./baselines/ability.js'), threads: 2, only: [1] });
  assert.deepEqual(bare(part), bare(first).filter((r) => r.run === 1));
});

test('the fast bootstrap equals composites computed row by row; the race drops only what is clearly worse', () => {
  const r = makeRng('race test'), make = (extra) => Array.from({ length: 6 * 8 }, (_, i) => {
    const e = (v) => v + 0.3 * r(), n = [20, 40, 60];
    return { type: `t${i % 6}`, run: Math.floor(i / 6), est: Object.fromEntries(n.map((k) => [k, { err: e(3 + extra), logErr: e(0.3 + extra / 10), covErr: e(3 + extra), is: e(20 + 5 * extra), covIs: e(20) }])), pred: Object.fromEntries(n.map((k) => [k, { ll: e(0.4), fll: e(0.6) }])) };
  });
  const F = make(0), A = make(0), B = make(3), fast = bootstrapComposites([A, B], F, makeRng('b'), 20), slow = bootstrap((ix) => [A, B].map((s) => composite(ix.map((i) => s[i]), ix.map((i) => F[i])).score), F, makeRng('b'), 20);
  assert.deepEqual(fast, slow); assert.equal(Object.keys(COMPONENTS).length, 7);
  const j = judge({ A, B }, F, makeRng('j'), 500), few = judge({ A: A.filter((x) => x.run < 5), B }, F, makeRng('j'), 500);
  assert.deepEqual(j.list.map((x) => x.drop), [false, true]); assert.deepEqual(few.list.map((x) => x.drop), [false, false]);
  for (const R of [6, 12, 24, 25]) { const o = meetingOrder(R); assert.equal(new Set(o).size, R); assert.ok(o.slice(0, 6).some((x) => x < R / 4) && o.slice(0, 6).some((x) => x >= R * 0.7)); }
});

test('log loss is proper: the true probabilities score best', () => {
  const r = makeRng('proper'), q = Float64Array.from({ length: 20000 }, () => r()), y = Uint8Array.from(q, (x) => (r() < x ? 1 : 0));
  const base = logLoss(q, y);
  assert.ok(logLoss(q.map((x) => x ** 1.3), y) > base);
  assert.ok(logLoss(q.map((x) => 0.5 + 0.8 * (x - 0.5)), y) > base);
});

test('isotonic floor is monotone and no worse than a constant', () => {
  const L = makeLearner(world, 'general', PUBLIC_TYPES.general, 't', 3, 8), q = isotonicFloor(world, L.target);
  for (let k = 1; k < world.N; k++) assert.ok(q[world.byB[k]] <= q[world.byB[k - 1]] + 1e-12);
  const s = L.target.reduce((a, b) => a + b, 0) / world.N;
  assert.ok(logLoss(q, L.target) < logLoss(new Float64Array(world.N).fill(s), L.target));
  assert.equal(new Set(frontier(world, L.target)).size, Math.round(world.N * 0.1));
});

test('learners are reproducible, span their range, and answer consistently', () => {
  for (const [name, type] of Object.entries(PUBLIC_TYPES)) {
    const a = makeLearner(world, name, type, 't', 2, 4), b = makeLearner(world, name, type, 't', 2, 4);
    assert.deepEqual(a.target, b.target);
    const c = makeLearner(world, name, type, 'other', 2, 4);
    assert.notDeepEqual(a.target, c.target, name);
    const share = [0, 1, 2, 3].map((r) => makeLearner(world, name, type, 't', r, 4).truth.reduce((x, v) => x + v, 0) / world.N);
    assert.ok(share[3] > share[0], `${name}: ${share}`);
    for (let i = 0; i < 50; i++) assert.equal(a.answer(i, 5), a.answer(i, 5));
  }
});

test('slip rate is what it says', () => {
  const T = new Float64Array(world.N), L = finish(world, makeRng('slip'), { Tr: T, Tm: T, V: 1, slip: 0.1, guess: 0, claim: { partial: 0, near: 0, strict: 0 } });
  let no = 0;
  for (let i = 0; i < world.N; i++) no += L.answer(i, 1) ? 0 : 1;
  assert.ok(Math.abs(no / world.N - 0.1) < 0.015);
});

test('guesses from sentences are answers, not knowledge, and depend on the sentence class', () => {
  const T = new Float64Array(world.N).fill(1), L = finish(world, makeRng('guess'), { Tr: T, Tm: T, V: 0, slip: 0, guess: 2, claim: { partial: 0, near: 0, strict: 0 } });
  assert.equal(L.target.reduce((a, b) => a + b, 0), 0);
  const yes = [0, 0, 0], n = [0, 0, 0];
  for (let i = 0; i < world.N; i++) { n[L.sentence[i]]++; yes[L.sentence[i]] += L.answer(i, 1) ? 1 : 0; }
  [0.04, 0.1, 0.3].forEach((g, c) => assert.ok(Math.abs(yes[c] / n[c] - g) < 0.04, `class ${c}: ${yes[c] / n[c]}`));
});

test('a correct model gets correct intervals: Rasch baseline on pure Rasch learners hits about 90%', async () => {
  const cand = await loadCandidate('baseline:rasch');
  let hit = 0, cov = 0, bias = 0;
  const n = 240;
  for (let r = 0; r < n; r++) {
    const g = makeRng('pure', r), th = uniform(g, -2.5, 2.5), T = new Float64Array(world.N);
    for (let i = 0; i < world.N; i++) { const u = Math.min(1 - 1e-12, Math.max(1e-12, g())); T[i] = world.b[i] + Math.log(u / (1 - u)); }
    const L = finish(world, g, { Tr: T, Tm: T, V: th, slip: 0, guess: 0, claim: { partial: 0, near: 0, strict: 0 } });
    const res = runTest(cand, world, L, `pure${r}`, { predict: false, maxQ: 40 });
    hit += res.est[40].hit; cov += res.est[40].covHit; bias += res.est[40].err / n;
  }
  assert.ok(hit / n > 0.84 && hit / n < 0.96, `count interval hit ${hit / n}`);
  assert.ok(cov / n > 0.84 && cov / n < 0.96, `coverage interval hit ${cov / n}`);
  assert.ok(Math.abs(bias) < 0.8, `bias ${bias}`);
});

test('composite is 1 for the reference itself and rises when the estimate gets worse', async () => {
  const cand = await loadCandidate('baseline:rasch'), rows = [];
  for (const [name, type] of Object.entries(PUBLIC_TYPES).slice(0, 4)) for (let r = 0; r < 2; r++) rows.push({ type: name, run: r, ...runTest(cand, world, makeLearner(world, name, type, 't', r, 2), `c${name}${r}`) });
  assert.ok(Math.abs(composite(rows, rows).score - 1) < 1e-12);
  const worse = rows.map((x) => ({ ...x, est: Object.fromEntries(Object.entries(x.est).map(([k, e]) => [k, { ...e, err: e.err * 2, logErr: e.logErr * 2 }])) }));
  assert.ok(composite(worse, rows).score > 1.2);
});

test('the held-out set and the replay refuse to run without --judge', () => {
  for (const a of [[here('./bench.js'), 'baseline:rasch', '--words', path, '--set', 'heldout'], [here('./replay.js'), 'baseline:rasch', '--words', path], [here('./describe.js'), '--words', path, '--set', 'heldout']]) {
    assert.equal(spawnSync(process.execPath, a).status, 2, a[0]);
  }
});
