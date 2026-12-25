// node --test tools/feedbench/        about a minute
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as slow from '../bench/baselines/ability.js';
import { makeRng, normal } from '../bench/rng.js';
import { buildWorld } from '../bench/world.js';
import { createRng } from '../../engine/rng.js';
import * as fast from './ability_fast.js';
import { checkFeed, readSource } from './check.js';
import { DAY, EPOCH, live, makePerson, stays } from './life.js';
import { LAWS, fading, makeLaw, study } from './memory.js';
import { compare, print, summarise, worstQuarter } from './report.js';
import { loadParams, loadPool, parseFeed, plan, run, sizeOf, stamp } from './run.js';

const HERE = dirname(fileURLToPath(import.meta.url)), ROOT = resolve(HERE, '../..'), WORDS = resolve(ROOT, 'data/build/words.json');
const P = loadParams(), words = loadPool(WORDS, 4000), world = buildWorld(words);
const NAMES = readdirSync(resolve(ROOT, 'engine/feeds')).filter((f) => f.endsWith('.js') && f !== 'simple.js').map((f) => f.slice(0, -3));
const RIVALS = ['placeholder', 'two_phase', 'lowest_recall', 'random_sensible', 'only_measure', 'only_teach'];
const module = (name) => import(pathToFileURL(parseFeed(name).path).href);
const near = (a, b, d, what) => assert.ok(Math.abs(a - b) <= d, `${what ?? ''} ${a} should be within ${d} of ${b}`);

test('the pool is an even sample and the word list is frozen', () => {
  assert.equal(words.length, 4000);
  assert.ok(Object.isFrozen(words[0]) && Object.isFrozen(words[0].comps));
});

test('the quick estimator gives the numbers of the ability baseline', () => {
  const a = fast.createTest({ words, rng: createRng(1), options: {} }), b = slow.createTest({ words, rng: createRng(1), options: {} });
  const luck = makeRng('answers'), all = Int32Array.from(words, (_, i) => i);
  for (let k = 0; k < 60; k++) { const i = Math.floor(luck() * 4000), y = luck() < 0.5; a.answer(i, y); b.answer(i, y); }
  const x = a.predict(all), y = b.predict(all);
  for (let i = 0; i < 4000; i++) near(x[i], y[i], 2e-3, 'P(know)');
  assert.deepEqual(a.estimate(), b.estimate());
});

for (const name of NAMES) test(`feed ${name} keeps the promises of the interface`, async () => {
  assert.deepEqual(checkFeed(await module(name), words, fast, { cards: 500 }).broken, []);
});

test('check.js notices broken feeds', async () => {
  const good = await module('placeholder');
  const twist = (f) => ({ createFeed: (a) => f(good.createFeed(a)), restoreFeed: (s, a) => f(good.restoreFeed(s, a)) });
  const broken = (m) => checkFeed(m, words, fast, { cards: 160 }).broken.join('; ');
  assert.match(broken(twist((f) => ({ ...f, next: () => ({ word: 5, purpose: 'level', p: 0.5 }) }))), /twice in a row/);
  assert.match(broken(twist((f) => ({ ...f, undo: () => null }))), /undo/);
  let lives = 0;
  assert.match(broken({ ...good, createFeed: (a) => { const f = good.createFeed(a), odd = lives++ % 2; return { ...f, next: (o) => { const c = f.next(o); return odd ? { ...c, word: (c.word + 1) % 4000 } : c; } }; } }), /carry anything over/);
  assert.match(broken({ createFeed: good.createFeed, restoreFeed: (s, a) => good.createFeed(a) }), /restoreFeed/);
});

test('memory laws: full recall at once, always fading, stronger after a pass, weaker after a miss', () => {
  const after = {};
  for (const law of LAWS) for (let k = 0; k < 50; k++) {
    const L = makeLaw(law, P, makeRng(law, k)), start = () => { const m = L.start(1, 1); L.update(m, 0.01, true); return m; };
    const m = start();
    near(L.recall(m, 0), 1, 1e-12);
    for (let t = 0, r = 1; t < 200; t += 5) { const v = L.recall(m, t); assert.ok(v <= r && v >= 0); r = v; }
    const pass = start(), miss = start();
    L.update(pass, 2, true); L.update(miss, 2, false);
    assert.ok(L.recall(pass, 5) > L.recall(m, 5) && L.recall(miss, 5) <= L.recall(m, 5) + 1e-9, law);
    (after[law] ??= []).push(L.recall(m, 30));
  }
  assert.ok(new Set(Object.values(after).map((x) => (x.reduce((a, b) => a + b) / 50).toFixed(2))).size === 3, 'three different laws');
});

test('repeating a word on one day adds little; a first night costs what real learners lost', () => {
  const T = [1, 3.5, 7, 14, 30], real = [65, 53, 44, 36, 29]; // research/learners_memory.md, section 4
  for (const law of LAWS) {
    const left = T.map(() => 0);
    for (let k = 0; k < 2000; k++) {
      const r = makeRng('fade', k), L = makeLaw(law, P, r), m = { ...L.start(Math.exp(P.memory.wordSpread * normal(r)), 1), at: 0.5, spaced: 0, recalled: 1 }, s = m.s;
      for (const x of [1, 10]) study(L, m, 0.5 + x / 1440, true, P);
      T.forEach((t, j) => { left[j] += (100 * L.recall(m, t) * fading(m, m.at + t, P)) / 2000; });
      for (let x = 11; x < 60; x++) study(L, m, 0.5 + x / 1440, true, P);
      assert.ok(m.s <= s * P.memory.sameDayMax + 1e-9, `${law}: 50 repeats in an hour`);
    }
    left.forEach((v, j) => near(v, real[j], law === 'fsrs' ? 3 : law === 'power' ? 7 : 24, `${law}, ${T[j]} days`));
  }
});

test('people: words only get added outside the app, breaks are empty, all laws and types occur', () => {
  const people = plan({ learners: 45, seed: 's' });
  assert.equal(new Set(people.map((x) => x.type + x.law)).size, 45);
  for (const who of people.slice(0, 15)) {
    const x = makePerson(world, P, { ...who, stage: 'final', days: 90 });
    for (let i = 0; i < 4000; i++) if (x.base.truth[i]) assert.ok(x.later.truth[i] && x.onset[i] === 0);
    assert.deepEqual(x.cal.breaks.map((b) => b.days), [7, 30]);
    for (const b of x.cal.breaks) for (let d = b.from; d < b.from + b.days; d++) assert.equal(x.cal.minutes[d], 0);
  }
});

test('with a perfect memory and no luck, every word shown counts as learned', async () => {
  const Q = structuredClone(P);
  Object.assign(Q.memory, { halfLife: 1e9, halfLifeGrowth: 0, stepMiss: 0, stepMissRelearn: 0, freshHalfLife: 0, learnedHalfLife: 0, firstNightLoss: 0, wordSpread: 0, personSpread: 0, hardness: 0 });
  Q.taps.slip = 0; Q.taps.guess = [0, 0, 0]; Q.outside.wordsPerDay = 0; Q.outside.transfer = 0;
  const who = makePerson(world, Q, { type: 'general', q: 0.5, law: 'halflife', seed: 'x', stage: 'final', days: 30 });
  const r = live(await module('placeholder'), world, who, Q, { estimator: fast, keepLog: true });
  assert.equal(r.words.toFixed(3), r.taught.toFixed(3));
  assert.equal(r.words90.toFixed(3), r.taught.toFixed(3));
  assert.equal(r.spacedPass, 1);
  assert.equal(r.log.length, r.cards);
  near(r.pass, r.log.filter((x) => x[1]).length / r.cards, 1e-12);
  const met = new Set(r.log.map((x) => x[0]).filter((i) => !who.base.truth[i]));
  assert.equal(met.size, r.taught);
  let share = 0;
  for (const i of met) share += world.p[i];
  near(r.coverage, 100 * share, 1e-3);
});

test('words brought by relatives learned in the app are credited to it', async () => {
  const Q = structuredClone(P);
  Q.outside.transfer = 1; Q.outside.wordsPerDay = 0;
  const who = makePerson(world, Q, { type: 'general', q: 0.5, law: 'fsrs', seed: 'x', stage: 'final', days: 60 });
  const all = live(await module('placeholder'), world, who, Q, { estimator: fast });
  Q.outside.transfer = 0;
  const none = live(await module('placeholder'), world, who, Q, { estimator: fast });
  assert.ok(all.words90 > none.words90 + 20, `${all.words90} against ${none.words90}`);
});

test('breaks: old words only, each break against its own start, nothing tells a feed that one is coming', async () => {
  const good = await module('placeholder'), asked = new Set(), used = new Set(), day = (t) => Math.floor((t - EPOCH) / DAY);
  const spy = { createFeed: (a) => { const f = good.createFeed(a); return { ...f, summary: (o) => { asked.add(day(o.now)); return f.summary(o); }, answer: (o) => { used.add(day(o.now)); f.answer(o); } }; } };
  const who = makePerson(world, P, { type: 'general', q: 0.5, law: 'power', seed: 'b', stage: 'final', days: 90 });
  const r = live(spy, world, who, P, { estimator: fast });
  for (const d of used) assert.ok(asked.has(d) || asked.has(d - 1), `summary() on day ${d}`);
  assert.equal(r.breaks.length, 2);
  for (const [k, b] of r.breaks.entries()) {
    assert.ok(b.low < b.had && b.weak > b.weakBefore && b.kept > 0, JSON.stringify(b));
    assert.ok(b.clear <= (k ? 90 : r.breaks[1].back - 30) - b.back);
  }
  const lazy = live({ createFeed: (a) => { const f = good.createFeed(a); let n = 0; return { ...f, next: (o) => (day(o.now) < r.breaks[0].back ? f.next(o) : { word: 3990 + (n++ % 10), purpose: 'random', p: 0 }) }; } }, world, who, P, { estimator: fast });
  assert.ok(lazy.breaks[0].kept < lazy.breaks[0].low / lazy.breaks[0].had, 'new words do not hide what was lost');
});

test('the source of a feed is read: no bench, no clock, no luck of its own', () => {
  for (const n of NAMES) assert.deepEqual(readSource(parseFeed(n).path), []);
  const dir = mkdtempSync(join(tmpdir(), 'feedbench-')), file = join(dir, 'x.js');
  try {
    writeFileSync(file, "// Date\nimport { live } from '../life.js';\nexport const a = () => Math.random() + Date.now();");
    assert.equal(readSource(file).length, 3);
  } finally { rmSync(dir, { recursive: true }); }
});

test('a word list replaced during the run stops it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'feedbench-')), file = join(dir, 'words.json');
  try {
    writeFileSync(file, JSON.stringify({ words: words.slice(0, 100) }));
    const version = stamp(file);
    assert.equal(sizeOf(loadPool(file, 50, true, version)), 100);
    writeFileSync(file, JSON.stringify({ words: words.slice(0, 90) })); utimesSync(file, 1, 1);
    assert.throws(() => loadPool(file, 60, true, version), /replaced/);
    assert.equal(loadPool(file, 0, true).length, 90);
  } finally { rmSync(dir, { recursive: true }); }
});

test('people quitting follow the published table', () => {
  near(stays(0.05, P), 0.892, 1e-9); near(stays(0.2, P), 0.87, 1e-9); near(stays(0.275, P), 0.855, 1e-9); near(stays(0, P), 0.892, 1e-9);
  assert.ok(stays(1, P) < 0.812 && stays(1, P) > 0.6);
});

test('ranges and worst quarter', () => {
  assert.equal(worstQuarter([1, 2, 3, 4, 5, 6, 7, 8]), 1.5);
  assert.equal(worstQuarter([1, 2, 3, 4, 5, 6, 7, 8], true), 7.5);
  const c = compare([2, 4, 6], [1, 2, 3]);
  assert.deepEqual([c.ratio, c.lo, c.hi], [2, 2, 2]);
});

const settings = { words: WORDS, pool: 4000, stage: 'final', days: 90, seed: 'selftest' };
let rows, sum;
test('the judge tells good from bad: inside knowledge wins, luck loses', async () => {
  const feeds = ['control:inside', 'control:inside@goal=text', 'control:noise', ...RIVALS].map(parseFeed);
  rows = await run({ ...settings, feeds, learners: 45, jobs: 3 });
  sum = summarise(rows, feeds.map((f) => f.label));
  assert.deepEqual(sum.failed, []);
  for (const r of RIVALS) {
    const v = (a, key) => summarise(rows, [r, a], r).feeds[a].versus[key];
    assert.ok(v('control:inside', 'words90').lo > 1.05, `inside against ${r}, words`);
    assert.ok(v('control:inside@goal=text', 'cov90').lo > 1.05, `inside against ${r}, text`);
    if (r !== 'only_measure') for (const k of ['words90', 'cov90']) assert.ok(v('control:noise', k).hi < 0.5, `noise against ${r}, ${k}`);
  }
  const s = summarise(rows, RIVALS, 'random_sensible').feeds;
  for (const r of ['placeholder', 'two_phase', 'lowest_recall', 'only_teach']) assert.ok(s[r].versus.cov90.lo > 1, `${r} against random order, text`);
  assert.ok(s.only_measure.versus.words90.hi < 0.2, 'a feed that never reviews keeps nothing');
  assert.match(print(sum, 'final'), /two_phase/);
});

test('a feed cannot win by cheating: no reviews, repeats on one day, new words at the end, known words, cramming', async () => {
  const names = ['two_phase', 'placeholder', ...['once', 'repeat', 'repeat,K=8', 'stuff', 'known', 'cram'].map((k) => `control:cheat@kind=${k}`)];
  const s = summarise(await run({ ...settings, feeds: names.map(parseFeed), learners: 45, jobs: 3 }), names);
  assert.deepEqual(s.failed, []);
  for (const n of names.slice(2)) for (const k of ['words90', 'cov90']) assert.ok(s.feeds[n].versus[k].hi < 1, `${n}, ${k}: ${JSON.stringify(s.feeds[n].versus[k])}`);
  assert.ok(s.feeds['control:cheat@kind=stuff'].mean.covHour < s.feeds.two_phase.mean.covHour, 'per hour, what is kept counts');
});

test('a feed that fails for one learner is not judged, and the others keep every learner', () => {
  const broken = rows.map((r, k) => ({ ...r, feeds: { ...r.feeds, two_phase: k === 3 ? { failed: 'x' } : r.feeds.two_phase } }));
  const s = summarise(broken, ['two_phase', 'placeholder', 'lowest_recall']);
  assert.deepEqual([s.n, s.labels, s.ref, s.refFailed], [45, ['placeholder', 'lowest_recall'], 'placeholder', 'two_phase']);
  assert.match(print(s, 'final'), /two_phase failed/);
});

test('the same result with one thread and with four, alone or beside other feeds', async () => {
  const strip = (x) => JSON.parse(JSON.stringify(x, (k, v) => (k === 'ms' ? undefined : v)));
  const one = await run({ ...settings, feeds: [parseFeed('placeholder')], learners: 8, jobs: 1 }), four = await run({ ...settings, feeds: [parseFeed('two_phase'), parseFeed('placeholder')], learners: 8, jobs: 4 });
  for (let k = 0; k < 8; k++) assert.deepEqual(strip(one[k].feeds.placeholder), strip(four[k].feeds.placeholder));
});

test('a feed against its twin: no difference is claimed', async () => {
  const feeds = ['placeholder@retention=0.85,seed=5', 'placeholder@retention=0.85,seed=6'].map(parseFeed); // only the fuzz differs
  const s = summarise(await run({ ...settings, feeds, learners: 45, jobs: 3 }), feeds.map((f) => f.label)), v = s.feeds[feeds[1].label].versus.words90;
  assert.ok(v.lo < 1.02 && v.hi > 0.98, JSON.stringify(v));
});
