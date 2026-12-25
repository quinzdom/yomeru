// Files under tools/bench/.cache: packed learners and the baselines' rows, named by everything they depend on (word
// list, code, settings), so nothing stale can be read. Safe to delete at any time. --no-cache or BENCH_CACHE=off skips it.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deserialize, serialize } from 'node:v8';
import { hashFiles } from './sources.js';

const HERE = dirname(fileURLToPath(import.meta.url)), LIMIT = 300e6;
const file = (f) => resolve(HERE, f);
const LEARNER_CODE = ['rng.js', 'learner_kit.js', 'learners.js', 'world.js', 'wordset.js', 'learner_store.js', 'metrics.js', 'harness.js'].map(file);
const ROW_CODE = [...LEARNER_CODE, file('run.js'), file('../../engine/rng.js')];
const memo = new Map(), code = (k, files) => { if (!memo.has(k)) memo.set(k, hashFiles(files) + process.versions.v8); return memo.get(k); };
const dir = () => process.env.BENCH_CACHE_DIR ?? file('.cache');
let on = process.env.BENCH_CACHE !== 'off';
export const useCache = (v) => { on = v; };

const name = (kind, key) => resolve(dir(), `${kind}-${createHash('sha256').update(JSON.stringify([code(kind, kind === 'rows' ? ROW_CODE : LEARNER_CODE), key])).digest('hex').slice(0, 24)}.bin`);
function read(path) {
  if (!on) return null;
  try {
    if (!existsSync(path)) return null;
    const b = readFileSync(path), t = new Date();
    try { utimesSync(path, t, t); } catch { /* only the age matters */ }
    return b;
  } catch { return null; }
}
/** A cache that cannot be written (no permission, full disk) only costs time. */
function write(path, bytes) {
  if (on) try { store(path, bytes); } catch { on = false; }
}
function store(path, bytes) {
  mkdirSync(dir(), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, bytes); renameSync(tmp, path); // whole or not at all, also with two runs at once
  const all = readdirSync(dir()).filter((f) => /^(rows|learners)-[0-9a-f]{24}\.bin$/.test(f)).map((f) => { const p = resolve(dir(), f), s = statSync(p, { throwIfNoEntry: false }); return { p, t: s?.mtimeMs ?? 0, n: s?.size ?? 0 }; }).sort((a, b) => b.t - a.t);
  let sum = 0;
  for (const f of all) if ((sum += f.n) > LIMIT && f.p !== path) try { unlinkSync(f.p); } catch { /* another run was faster */ }
}
export function loadLearners(key, store) {
  const b = read(name('learners', key));
  if (!b || b.length !== store.sab.byteLength) return false;
  new Uint8Array(store.sab).set(b);
  return true;
}
export const saveLearners = (key, store) => write(name('learners', key), new Uint8Array(store.sab));
export function loadRows(key) { const b = read(name('rows', key)); return b && deserialize(b); }
export const saveRows = (key, rows) => write(name('rows', key), serialize(rows));
