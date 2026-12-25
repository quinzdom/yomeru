// The word list as the runner sees it: read once, hashed, and shared with the worker threads as bytes and as
// columns in SharedArrayBuffers. Also the development sample (--pool N).
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { buildColumns, parseWords } from './world.js';
import { makeRng } from './rng.js';

const share = (buf) => { const s = Buffer.from(new SharedArrayBuffer(buf.length)); buf.copy(s); return new Uint8Array(s.buffer); };
const sha = (buf) => createHash('sha256').update(buf).digest('hex').slice(0, 12);
const sharedCopy = (a) => { const c = new a.constructor(new SharedArrayBuffer(a.byteLength)); c.set(a); return c; };
const lists = new Map(), sets = new Map();

/** The file as it is now. Later calls in this process return the same list even if the file is replaced meanwhile. */
export function openWords(path) {
  let f = lists.get(path);
  if (!f) {
    const buf = readFileSync(path);
    lists.set(path, (f = { hash: sha(buf), bytes: share(buf), words: parseWords(buf.toString('utf8')) }));
  }
  return f;
}

/**
 * What a run needs: { key, N, bytes, cols, full, index }. With pool = 0 (or more than there are words) it is the
 * whole list. `full` (only for a sample) holds the bytes of the whole list, from which learners are made.
 */
export function wordSet(path, pool = 0) {
  const f = openWords(path), id = `${path}|${pool}`;
  let s = sets.get(id);
  if (s) return s;
  if (!pool || pool >= f.words.length) s = { key: f.hash, N: f.words.length, bytes: f.bytes, words: f.words };
  else {
    const { index, words } = samplePool(f.words, pool), json = Buffer.from(JSON.stringify({ words }));
    s = { key: `${f.hash}-p${pool}-${sha(json)}`, N: pool, bytes: share(json), words, full: f.bytes, index: sharedCopy(index) };
  }
  s.cols = Object.fromEntries(Object.entries(buildColumns(s.words)).map(([k, v]) => [k, ArrayBuffer.isView(v) ? sharedCopy(v) : v]));
  sets.set(id, s);
  return s;
}

const B_BINS = 40, ORIGINS = ['wago', 'kango', 'gairaigo', 'mixed'];
/**
 * A fixed sample of n words. All words are put in order by difficulty (40 equal bins of b), then origin, then text
 * share p, and cut into n groups of neighbours of (almost) equal size. One word per group is kept, drawn with a fixed
 * seed, so every word has the same chance: shares of the sample estimate shares of the list. Text share is
 * concentrated in few words, so each kept word carries the p of its whole group; coverage computed from the sample
 * then estimates coverage of the full list. Ranks are renumbered 1..n; everything else is unchanged.
 */
export function samplePool(words, n) {
  const N = words.length, byB = Array.from(words, (_, i) => i).sort((i, j) => words[i].b - words[j].b || i - j), bin = new Int32Array(N);
  byB.forEach((i, k) => { bin[i] = Math.floor((k * B_BINS) / N); });
  const cell = Int32Array.from(words, (w, i) => bin[i] * 4 + ORIGINS.indexOf(w.origin));
  const order = byB.sort((i, j) => cell[i] - cell[j] || words[j].p - words[i].p || i - j), rng = makeRng('development pool'), kept = [];
  for (let g = 0; g < n; g++) {
    const a = Math.floor((g * N) / n), e = Math.floor(((g + 1) * N) / n);
    let p = 0;
    for (let k = a; k < e; k++) p += words[order[k]].p;
    kept.push([order[a + Math.floor(rng() * (e - a))], p]);
  }
  kept.sort((a, b) => a[0] - b[0]);
  return { index: Int32Array.from(kept, (x) => x[0]), words: kept.map(([i, p], k) => ({ ...words[i], p, rank: k + 1 })) };
}
