// Checks that a candidate keeps the interface contract. Run it before bench.js.
//   node tools/bench/conformance.js <candidate>... [--words path]
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { performance } from 'node:perf_hooks';
import { ROOT, candidateRng, checkEstimate, checkPredict, loadCandidate } from './harness.js';
import { loadWords } from './world.js';
import { makeRng } from './rng.js';
import { sourceFiles } from './sources.js';

const { values: o, positionals: names } = parseArgs({ allowPositionals: true, options: { words: { type: 'string', default: resolve(ROOT, 'data/build/words.json') } } });
const full = loadWords(o.words);
const small = Object.freeze(full.filter((_, i) => i % Math.ceil(full.length / 400) === 0));
const all = (ws) => Int32Array.from(ws, (_, i) => i);
const same = (a, b, tol) => Math.abs(a - b) <= tol * Math.max(1, Math.abs(a), Math.abs(b));
const EST = ['known', 'lo', 'hi', 'coverage', 'covLo', 'covHi', 'level', 'band'];

/** Runs f while Math.random, Date.now and friends throw: the engine must get time and chance from outside. */
function sealed(f) {
  const keep = [Math.random, Date.now, performance.now, globalThis.crypto?.getRandomValues, globalThis.fetch];
  const no = (n) => () => { throw new Error(`used ${n}; randomness must come from rng and time must be passed in`); };
  Math.random = no('Math.random'); Date.now = no('Date.now'); globalThis.fetch = no('fetch');
  performance.now = no('performance.now');
  try { return f(); } finally { Math.random = keep[0]; Date.now = keep[1]; delete performance.now; globalThis.fetch = keep[4]; }
}

function play(cand, words, seed, answer, n, peek = 0) {
  const t = cand.createTest({ words, rng: candidateRng(seed), options: {} });
  const seen = [];
  let stop = null;
  for (let k = 1; k <= n; k++) {
    const i = t.next();
    if (!Number.isInteger(i) || i < 0 || i >= words.length) throw new Error(`next() returned ${i}`);
    if (seen.includes(i)) throw new Error(`next() repeated word ${i} at question ${k}`);
    t.answer(i, answer(i, k)); seen.push(i);
    if (typeof t.done() !== 'boolean') throw new Error('done() must return a boolean');
    if (stop === null && t.done()) stop = k;
    if (peek && k % peek === 0) checkEstimate(t.estimate(), words.length);
  }
  return { t, seen, stop };
}

const cut = (words) => words.map((w) => w.b).sort((a, b) => a - b)[Math.floor(words.length * 0.45)];
let bad = 0;
for (const name of names) {
  const cand = await loadCandidate(name);
  console.log(`\n${name}  (${cand.path})`);
  const test = (label, f) => {
    try { const note = f(); console.log(`  ok    ${label}${note ? ': ' + note : ''}`); } catch (e) { bad++; console.log(`  FAIL  ${label}: ${e.message}`); }
  };
  const files = [...sourceFiles(cand.path)], src = files.map((f) => readFileSync(f, 'utf8')).join('\n');
  test('source uses no clock, global randomness, Node or network', () => {
    const m = src.replace(/\/\/.*|\/\*[\s\S]*?\*\//g, '').match(/Math\.random|Date\.now|new Date|performance\.|from\s+['"]node:|require\(|fetch\(|process\./);
    if (m) throw new Error(`found "${m[0]}"`);
    return `${files.length} file(s)`;
  });
  test('source does not touch the held-out set or the replay', () => {
    const m = src.match(/heldout|collection\.anki|replay\.js|tools\/bench\/(?!README)/i);
    if (m) throw new Error(`mentions "${m[0]}"`);
  });
  for (const [label, words] of [['full pool', full], ['small pool', small]]) {
    const c = cut(words), N = words.length;
    test(`${label}: usable before any answer`, () => sealed(() => {
      const t = cand.createTest({ words, rng: candidateRng('x'), options: {} });
      checkEstimate(t.estimate(), N); checkPredict(t.predict(all(words)), N);
    }));
    test(`${label}: 100 questions without a repeat, continues after done()`, () => sealed(() => {
      const r = play(cand, words, 's1', (i) => words[i].b < c, Math.min(100, N), 10);
      if (r.stop !== null && r.stop < 10) throw new Error(`done() after ${r.stop} questions`);
      return `done() at ${r.stop ?? 'never'}`;
    }));
    test(`${label}: survives all-yes, all-no and random answers`, () => sealed(() => {
      const f = makeRng('coin');
      return ['all yes', 'all no', 'random'].map((k) => {
        const r = play(cand, words, k, () => (k === 'all yes' ? true : k === 'all no' ? false : f() < 0.5), 60, 5);
        checkPredict(r.t.predict(all(words)), N);
        const e = r.t.estimate();
        if (k === 'all yes' && e.known < 0.6 * N) throw new Error(`60 yes in a row but known = ${Math.round(e.known)} of ${N}`);
        if (k === 'all no' && e.known > 0.1 * N) throw new Error(`60 no in a row but known = ${Math.round(e.known)} of ${N}`);
        return `${k}: ${Math.round(e.known)} [${Math.round(e.lo)}, ${Math.round(e.hi)}], done at ${r.stop}`;
      }).join('; ');
    }));
  }
  test('same seed and answers, same questions; no state shared between tests', () => sealed(() => {
    const a = play(cand, full, 'd', (i) => i % 3 > 0, 30);
    play(cand, full, 'other', () => false, 30);
    const b = play(cand, full, 'd', (i) => i % 3 > 0, 30);
    if (a.seen.join() !== b.seen.join()) throw new Error('question order changed');
    const x = a.t.estimate(), y = b.t.estimate();
    for (const k of EST) if (!same(x[k], y[k], 1e-6)) throw new Error(`estimate().${k} differs: ${x[k]} and ${y[k]}`);
  }));
  test('different seeds give different tests', () => sealed(() => {
    const a = play(cand, full, 'e1', (i) => i % 2 > 0, 20), b = play(cand, full, 'e2', (i) => i % 2 > 0, 20);
    const both = b.seen.filter((i) => a.seen.includes(i)).length;
    if (both === 20) throw new Error('two seeds, identical question sets');
    return `${both} of 20 questions in common`;
  }));
  test('accepts answers to words it did not choose', () => sealed(() => {
    const t = cand.createTest({ words: full, rng: candidateRng('y'), options: {} }), r = makeRng('pick');
    const ix = new Set();
    while (ix.size < 200) ix.add(Math.floor(r() * full.length));
    for (const i of ix) t.answer(i, full[i].b < cut(full));
    checkEstimate(t.estimate(), full.length); checkPredict(t.predict(all(full)), full.length);
    const n = t.next();
    if (ix.has(n)) throw new Error('next() returned a word that was already answered');
  }));
  test('predict() on a subset agrees with predict() on everything', () => sealed(() => {
    const { t } = play(cand, full, 'p', (i) => full[i].b < cut(full), 25);
    const a = t.predict(all(full)), sub = Int32Array.from({ length: 50 }, (_, k) => k * 7 + 3), b = t.predict(sub);
    sub.forEach((i, k) => { if (!same(a[i], b[k], 1e-6)) throw new Error(`word ${i}: ${a[i]} and ${b[k]}`); });
  }));
  test('answers move predictions the right way', () => sealed(() => {
    const mk = (v) => { const { t } = play(cand, full, 'm', () => v, 25); const p = t.predict(all(full)); return p.reduce((s, x) => s + x, 0) / p.length; };
    const hi = mk(true), lo = mk(false);
    if (!(hi > lo + 0.2)) throw new Error(`mean P ${hi} after 25 yes, ${lo} after 25 no`);
  }));
  const cutoff = (q) => full.map((w) => w.b).sort((a, b) => a - b)[Math.floor(full.length * q)];
  test('odd answer patterns over 250 questions stay finite and sensible (DESIGN.md, JiKen requirement 1)', () => sealed(() => {
    const f = makeRng('odd'), c30 = cutoff(0.3), pats = {
      'sharp cutoff': [(i) => full[i].b < c30, 0.2, 0.4], 'all known': [() => true, 0.9, 1], 'none known': [() => false, 0, 0.03],
      'coin flips': [() => f() < 0.5, 0, 1], 'backwards (hard known, easy not)': [(i) => full[i].b > c30, 0, 1], 'alternating': [(_, k) => k % 2 === 0, 0, 1],
    };
    return Object.entries(pats).map(([k, [g, lo, hi]]) => {
      const r = play(cand, full, k, g, 250, 25), p = r.t.predict(all(full)), s = r.t.estimate().known / full.length;
      checkPredict(p, full.length);
      if (s < lo || s > hi) throw new Error(`${k}: estimate ${(100 * s).toFixed(1)}% of the pool, expected ${100 * lo} to ${100 * hi}%`);
      return `${k} ${(100 * s).toFixed(0)}%`;
    }).join(', ');
  }));
  test('one slip hardly matters: an easy word missed after 40 steady answers moves the count by under 3 points (requirement 2)', () => sealed(() => {
    const c = cutoff(0.4), easy = full.map((w, i) => [w.b, i]).sort((a, b) => a[0] - b[0]).slice(Math.floor(full.length * 0.03)).map((x) => x[1]);
    const move = ['u', 'v', 'w'].map((seed) => {
      const { t, seen } = play(cand, full, seed, (i) => full[i].b < c, 40), before = t.estimate().known;
      t.answer(easy.find((i) => !seen.includes(i)), false);
      return (100 * (t.estimate().known - before)) / full.length;
    });
    const worst = Math.max(...move.map(Math.abs));
    if (worst > 3) throw new Error(`the count moved by ${worst.toFixed(1)} points`);
    return `${worst.toFixed(1)} points`;
  }));
  test('still fast after 300 answers (under 50 ms of CPU time per question)', () => {
    const { t } = play(cand, full, 'long', (i) => full[i].b < cut(full), 300), u = process.threadCpuUsage();
    for (let k = 0; k < 10; k++) { const i = t.next(); t.answer(i, k % 2 === 0); t.done(); }
    const v = process.threadCpuUsage(u), ms = (v.user + v.system) / 10000;
    if (ms > 50) throw new Error(`${ms.toFixed(1)} ms`);
    return `${ms.toFixed(1)} ms`;
  });
  test('accepts the optional third argument of answer()', () => sealed(() => {
    const t = cand.createTest({ words: full, rng: candidateRng('info'), options: {} });
    for (let k = 0; k < 12; k++) t.answer(t.next(), k % 2 === 0, { sentenceClass: k % 3, purpose: k % 4 ? 'level' : 'teach', day: 0 });
    checkEstimate(t.estimate(), full.length);
  }));
  test('state() is JSON and restore() continues from it', () => sealed(() => {
    if (typeof cand.restore !== 'function') throw new Error('no restore export');
    const { t } = play(cand, full, 'r', (i) => full[i].b < cut(full), 25);
    const s = JSON.stringify(t.state()), u = cand.restore(JSON.parse(s), { words: full, rng: candidateRng('r2'), options: {} });
    const x = t.estimate(), y = u.estimate();
    for (const k of EST) if (!same(x[k], y[k], 0.02)) throw new Error(`estimate().${k}: ${x[k]} before, ${y[k]} after`);
    const a = t.predict(all(full)), b = u.predict(all(full));
    for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > 1e-6) throw new Error(`predict() differs at ${i}: ${a[i]} and ${b[i]}`);
    if (t.done() !== u.done()) throw new Error('done() differs');
    const i = u.next(); u.answer(i, true); checkEstimate(u.estimate(), full.length);
    return `${s.length} characters after 25 answers`;
  }));
}
console.log(bad ? `\n${bad} check(s) failed` : '\nall checks passed');
process.exitCode = bad ? 1 : 0;
