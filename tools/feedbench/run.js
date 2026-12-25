// Runs learners over worker threads. One job = one person with every feed, so the feeds are compared on the same people.
// A job depends only on the settings and its own number, never on the thread or the order.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { PUBLIC_TYPES } from '../bench/learners.js';
import { buildWorld, checkContract } from '../bench/world.js';
import { live, makePerson } from './life.js';
import { LAWS } from './memory.js';

const HERE = dirname(fileURLToPath(import.meta.url)), ROOT = resolve(HERE, '../..');
export const TYPES = Object.keys(PUBLIC_TYPES);

/** params.json without the notes: { group: { name: value } } */
export function loadParams(path = resolve(HERE, 'params.json')) {
  const out = {};
  for (const [g, xs] of Object.entries(JSON.parse(readFileSync(path, 'utf8')))) {
    if (typeof xs !== 'object') continue;
    out[g] = {};
    for (const [k, x] of Object.entries(xs)) {
      if (x.value === undefined || !x.source || !['guess', 'published', 'measured'].includes(x.status)) throw new Error(`params.json: ${g}.${k} needs value, status and source`);
      out[g][k] = x.value;
    }
  }
  return out;
}

const freeze = (x) => { if (x && typeof x === 'object' && !Object.isFrozen(x)) { Object.freeze(x); for (const v of Object.values(x)) freeze(v); } return x; };

const poolCache = new Map();
/** Changes when the file does: the list may be replaced while the bench is running. */
export const stamp = (path) => { const s = statSync(resolve(path)); return `${s.size}|${s.mtimeMs}`; };
const wholeSize = new WeakMap();
/** Words in the full list from which this sample was drawn. */
export const sizeOf = (words) => wholeSize.get(words) ?? words.length;
/** The word list, or an even sample of `pool` words from the most to the least frequent. Cached per file version and pool. */
export function loadPool(path, pool = 0, trusted = false, version = stamp(path)) {
  const key = `${resolve(path)}|${version}|${pool}`;
  if (poolCache.has(key)) return poolCache.get(key);
  let words = JSON.parse(readFileSync(path, 'utf8')).words;
  if (stamp(path) !== version) throw new Error('the word list was replaced during the run: start again');
  const whole = words.length;
  if (pool && pool < words.length) words = words.filter((_, i) => Math.floor(((i + 1) * pool) / words.length) > Math.floor((i * pool) / words.length));
  if (!trusted) {
    const bad = checkContract(words);
    if (bad.length) throw new Error('words.json breaks the contract:\n  ' + bad.slice(0, 5).join('\n  '));
  }
  const out = freeze(words);
  wholeSize.set(out, whole);
  if (poolCache.size >= 4) poolCache.delete(poolCache.keys().next().value);
  poolCache.set(key, out);
  return out;
}

/** 'name', 'control:name', 'path/x.js', each with options: 'placeholder@retention=0.8,x=[1,2]' -> { label, path, options, inside } */
export function parseFeed(text) {
  const at = text.indexOf('@'), name = at < 0 ? text : text.slice(0, at), options = {};
  if (at >= 0) for (const part of text.slice(at + 1).split(/,(?![^[]*\])/)) { const [k, v] = part.split('='); try { options[k] = JSON.parse(v); } catch { options[k] = v; } }
  const path = name.startsWith('control:') ? resolve(HERE, 'controls', name.slice(8) + '.js')
    : name.endsWith('.js') ? resolve(name) : resolve(ROOT, 'engine/feeds', name + '.js');
  if (!existsSync(path)) throw new Error(`no such feed: ${path}`);
  return { label: text, path, options, inside: name === 'control:inside' };
}

/** Who person number k is: every type in turn, memory laws in turn within a type, ability spread evenly over each type. */
export function plan({ learners, types = TYPES, laws = LAWS, seed }) {
  const per = Math.ceil(learners / types.length);
  return Array.from({ length: learners }, (_, k) => {
    const t = k % types.length, round = Math.floor(k / types.length);
    // a different third of the range for each law, so that ability and law do not go together over the rounds
    const q = ((((round * 0.6180339887 + t * 0.7548776662) % 1) * per + 0.5) / (per + 1)) % 1;
    return { k, type: types[t], law: laws[(round + t) % laws.length], q, seed: `${seed}/${types[t]}/${round}` };
  });
}

async function prepare(o) {
  const feeds = [];
  for (const f of o.feeds) feeds.push({ ...f, module: await import(pathToFileURL(f.path).href) });
  const words = loadPool(o.words, o.pool, !!o._trusted, o._version);
  return {
    world: buildWorld(words), whole: sizeOf(words), P: o.params, feeds, people: plan(o),
    estimator: await import(pathToFileURL(resolve(o.estimator)).href),
  };
}

function job(ctx, o, k) {
  const who = ctx.people[k], person = makePerson(ctx.world, ctx.P, { ...who, stage: o.stage, days: o.days, whole: ctx.whole });
  const row = { k, type: who.type, law: who.law, known: person.known, feeds: {} };
  for (const f of ctx.feeds) {
    const t0 = performance.now();
    try { row.feeds[f.label] = live(f.module, ctx.world, person, ctx.P, { estimator: ctx.estimator, options: f.options, inside: f.inside }); }
    catch (e) { row.feeds[f.label] = { failed: `${who.type}/${k}: ${e.stack?.split('\n').slice(0, 3).join(' | ')}` }; }
    row.feeds[f.label].ms = performance.now() - t0;
  }
  return row;
}

const workerPool = [];

/** o: { words, pool, feeds: [parseFeed()], stage, days, learners, types, laws, seed, jobs, params, estimator } -> rows by person */
export async function run(o, progress = () => {}) {
  o = { params: loadParams(), pool: 0, jobs: 1, seed: 'tuning-1', estimator: resolve(HERE, 'ability_fast.js'), ...o };
  const rows = new Array(o.learners);
  if (o.jobs <= 1) {
    const ctx = await prepare(o);
    for (let k = 0; k < o.learners; k++) { rows[k] = job(ctx, o, k); progress(k + 1); }
    return rows;
  }
  // Validate the word list contract once on the main thread so workers reuse it without re-checking.
  const version = stamp(o.words);
  loadPool(o.words, o.pool, false, version);
  const batch = { ...o, _trusted: true, _version: version };
  const nWorkers = Math.min(o.jobs, o.learners);
  while (workerPool.length < nWorkers) {
    const w = new Worker(fileURLToPath(import.meta.url), { workerData: { poolWorker: true } });
    w.unref();
    workerPool.push(w);
  }
  let next = 0, done = 0;
  await Promise.all(workerPool.slice(0, nWorkers).map((w) => new Promise((ok, fail) => {
    const end = (fn, val) => { w.off('message', onMsg); w.off('error', onErr); w.unref(); fn(val); };
    const onErr = (e) => { const idx = workerPool.indexOf(w); if (idx >= 0) workerPool.splice(idx, 1); end(fail, e); };
    const onMsg = (msg) => {
      if (msg.error) { end(fail, new Error(msg.error)); return; }
      if (msg.row) { rows[msg.row.k] = msg.row; progress(++done); }
      if (next < o.learners) w.postMessage({ k: next++ });
      else end(ok);
    };
    w.ref();
    w.on('message', onMsg);
    w.on('error', onErr);
    w.postMessage({ init: batch });
  }))).catch((e) => { for (const w of workerPool.splice(0)) w.terminate(); throw e; }); // others may still be sending rows
  return rows;
}

if (!isMainThread && workerData?.poolWorker) {
  let ctx = null, cfg = null;
  parentPort.on('message', async (msg) => {
    try {
      if (msg.init) { cfg = msg.init; ctx = await prepare(cfg); parentPort.postMessage({ ready: true }); }
      else if (msg.k !== undefined) parentPort.postMessage({ row: job(ctx, cfg, msg.k) });
    } catch (e) {
      parentPort.postMessage({ error: e.stack || String(e) });
    }
  });
}
