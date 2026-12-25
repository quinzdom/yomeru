// Executes a list of (type, run) jobs for one candidate, in this thread or in worker threads.
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { buildWorld, parseWords, withoutRatings } from './world.js';
import { candidatePath, cpu, loadCandidate, makeLearner, runFeed, runTest } from './harness.js';
import { MAX_CARDS, allReady, get, isReady, newStore, put, restrict } from './learner_store.js';
import { loadLearners, loadRows, saveLearners, saveRows } from './cache.js';
import { candidateHash } from './sources.js';
import { wordSet } from './wordset.js';

export async function typesFor(set) {
  const pub = await import('./learners.js');
  if (set === 'public') return { groups: { public: pub.PUBLIC_TYPES }, seed: pub.TUNING_SEED };
  if (set === 'control') return { groups: { control: pub.CONTROL_TYPES }, seed: pub.TUNING_SEED };
  if (set === 'heldout') {
    const h = await import('./heldout.js');
    return { groups: { fresh: pub.PUBLIC_TYPES, novel: h.NOVEL_TYPES }, seed: h.HELDOUT_SEED };
  }
  throw new Error(`unknown set ${set}`);
}

// Word lists this thread has parsed (the last two): candidates keep their tables in WeakMaps keyed by the array.
const parsed = new Map();
function wordsOf(key, bytes) {
  let w = parsed.get(key);
  if (!w) {
    if (parsed.size >= 2) parsed.delete(parsed.keys().next().value);
    parsed.set(key, (w = { all: parseWords(Buffer.from(bytes.buffer).toString('utf8'), true), bare: null }));
  }
  return w;
}

export async function runJobs({ name, W, set, runs, jobs, next, stores, seedKey, noX, feed, test }, emit) {
  const w = wordsOf(W.key, W.bytes), words = noX ? (w.bare ??= withoutRatings(w.all)) : w.all;
  const cand = await loadCandidate(name), { groups, seed } = await typesFor(set), flat = Object.assign({}, ...Object.values(groups));
  const world = { ...W.cols, words: w.all };
  const learner = (type, run) => {
    const s = stores[type];
    if (s && isReady(s, run)) return get(s, run);
    const big = W.full ? buildWorld(wordsOf(`${W.key} full`, W.full).all) : buildWorld(w.all);
    let L = makeLearner(big, type, flat[type], seed, run, runs);
    if (W.index) L = restrict(L, W.index);
    return s && put(s, run, world, L) ? get(s, run) : L;
  };
  for (let j; (j = Atomics.add(next, 0, 1)) < jobs.length;) {
    const { type, run, group } = jobs[j], t0 = cpu(), L = learner(type, run), key = `${set}|${type}|${run}|${seedKey}`, t1 = cpu();
    let row;
    try {
      row = feed ? runFeed(cand, world, L, key, { ...test, words, cards: feed }) : runTest(cand, world, L, key, { ...test, words });
      row.benchMs = cpu() - t1 - row.candMs; row.learnerMs = t1 - t0;
    } catch (e) { row = { error: e.stack || String(e) }; }
    emit({ type, run, group, kanji: !!flat[type].kanji, ...row });
  }
}

const pool = [];
/** Runs one batch on `threads` workers. Workers are kept for the next batch and do not keep the process alive. */
function onWorkers(threads, batch, take) {
  while (pool.length < threads) { const w = new Worker(fileURLToPath(new URL('./worker.js', import.meta.url))); w.unref(); pool.push(w); }
  return Promise.all(pool.slice(0, threads).map((w) => new Promise((ok, no) => {
    const end = (f, v) => { w.off('message', got); w.off('error', bad); w.unref(); f(v); };
    const bad = (e) => { pool.splice(pool.indexOf(w), 1); end(no, e); };
    const got = (m) => { if (m.row) take(m.row); else if (m.error) end(no, new Error(m.error)); else end(ok); };
    w.ref(); w.on('message', got); w.on('error', bad); w.postMessage(batch);
  })));
}

const storeCache = new Map();
/** Packed learners of the wanted types: from this process, from disk, or empty and filled by the first batch. */
function storesFor(W, set, runs, types) {
  const out = {};
  for (const type of types) {
    const key = [W.key, set, type, runs];
    let s = storeCache.get(key.join('|'));
    if (!s) {
      s = newStore(W.N, runs, set === 'heldout');
      if (set !== 'heldout') loadLearners(key, s);
      storeCache.set(key.join('|'), s);
    }
    out[type] = s;
  }
  return out;
}

const PLAIN = { options: {}, choose: 'own', probe: 0, info: false, predict: true };
/**
 * test: extra settings for runTest (predict, options, choose, probe, info). feed: number of cards, 0 = a plain test.
 * pool: size of the development sample, 0 = the full list. only: run just these learner numbers of the `runs` per type.
 * Returns { rows, failed, cached }: cached rows are a baseline's rows from an earlier identical run, CPU times included.
 */
export async function runAll({ name, wordsPath, set, runs, types, threads = 1, seedKey = 'a', noX = false, feed = 0, test = {}, progress = null, pool: size = 0, only = null }) {
  const { groups } = await typesFor(set), W = wordSet(wordsPath, size), keep = name.startsWith('baseline:') && set !== 'heldout';
  const list = Object.entries(groups).flatMap(([group, ts]) => Object.keys(ts).filter((t) => !types || types.includes(t)).map((type) => ({ type, group })));
  const rows = [], jobs = [], mine = new Set(only ?? Array.from({ length: runs }, (_, r) => r));
  const settings = { ...PLAIN, ...test }, rowKey = (type) => [W.key, name, candidateHash(candidatePath(name)), set, type, runs, seedKey, noX, feed, settings];
  let cached = 0;
  for (const { type, group } of list) {
    const had = keep ? loadRows(rowKey(type)) : null;
    if (had) { rows.push(...had); cached += had.length; } else for (let run = 0; run < runs; run++) if (keep || mine.has(run)) jobs.push({ type, run, group });
  }
  if (jobs.length) {
    const want = [...new Set(jobs.map((j) => j.type))], stores = feed > MAX_CARDS ? {} : storesFor(W, set, runs, want), fresh = Object.keys(stores).filter((t) => !allReady(stores[t]));
    const base = { name, set, runs, seedKey, noX, feed, test, jobs, stores, next: new Int32Array(new SharedArrayBuffer(4)), W: { key: W.key, N: W.N, bytes: W.bytes, cols: W.cols, full: W.full, index: W.index } };
    const take = (row) => { rows.push(row); progress?.(rows.length, jobs.length + cached); };
    if (threads <= 1) await runJobs(base, take); else await onWorkers(threads, base, take);
    if (set !== 'heldout') for (const t of fresh) if (allReady(stores[t])) saveLearners([W.key, set, t, runs], stores[t]);
    if (keep) for (const t of want) { const R = rows.filter((r) => r.type === t); if (R.length === runs && !R.some((r) => r.error)) saveRows(rowKey(t), R); }
  }
  const pos = new Map(list.map((x, i) => [x.type, i])), out = rows.filter((r) => mine.has(r.run)).sort((a, b) => pos.get(a.type) - pos.get(b.type) || a.run - b.run);
  return { rows: out.filter((r) => !r.error), failed: out.filter((r) => r.error), cached };
}
