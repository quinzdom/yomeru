// What the simulated learners look like on a word list: a check on their realism, no candidate involved.
//   node tools/bench/describe.js [--words path] [--runs 8] [--set public|control]
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { ROOT, makeLearner } from './harness.js';
import { buildWorld, loadWords } from './world.js';
import { typesFor } from './run.js';
import { auc, frontier, isotonicFloor, kinCorrelation, logLoss, mean } from './metrics.js';
import { makeRng } from './rng.js';
import { table } from './report.js';

const { values: o } = parseArgs({ options: { words: { type: 'string', default: resolve(ROOT, 'data/build/words.json') }, runs: { type: 'string', default: '8' }, set: { type: 'string', default: 'public' }, judge: { type: 'boolean', default: false } } });
if (o.set === 'heldout' && !o.judge) { console.error('The held-out set is for the judge only.'); process.exit(2); }
const world = buildWorld(loadWords(o.words)), { groups, seed } = await typesFor(o.set), R = Number(o.runs), N = world.N;
const nn = (s) => (s === 'NaN' ? '-' : s), pct = (x) => (100 * x).toFixed(1), nb = Float64Array.from(world.b, (b) => -b), out = [];
for (const [name, type] of Object.entries(Object.assign({}, ...Object.values(groups)))) {
  const s = [];
  for (let r = 0; r < R; r++) {
    const L = makeLearner(world, name, type, seed, r, R), y = L.target;
    let T = 0, Ts = 0, C = 0, slips = 0;
    for (let i = 0; i < N; i++) { T += y[i]; Ts += L.truth[i]; if (y[i]) C += world.p[i]; slips += (L.answer(i, 1) ? 1 : 0) !== y[i] ? 1 : 0; }
    // where P(know) crosses 80% and 20% along b, as a width in sd of b: how gradual the frontier is
    const q = isotonicFloor(world, y), at = (v) => { for (const i of world.byB) if (q[i] < v) return world.b[i]; return NaN; };
    s.push({ share: T / N, C, kj: kinCorrelation(world.kanjiOf, world.byB, y, q, makeRng('kin', name, r)).r, kr: kinCorrelation(world.keysOf, world.byB, y, q, makeRng('kin', name, r)).r, a: auc(nb, y), z: auc(world.z, y), ll: logLoss(q, y), claim: (T - Ts) / N, slips: slips / N, w: (at(0.2) - at(0.8)) / world.bSd, f: mean(Array.from(frontier(world, y), (i) => y[i])) });
  }
  const m = (k) => mean(s.map((x) => x[k])), lo = (k) => Math.min(...s.map((x) => x[k])), hi = (k) => Math.max(...s.map((x) => x[k]));
  out.push([name, `${pct(lo('share'))}-${pct(hi('share'))}`, `${pct(lo('C'))}-${pct(hi('C'))}`, m('a').toFixed(3), m('z').toFixed(3), m('ll').toFixed(3), nn(m('w').toFixed(1)), m('kj').toFixed(2), m('kr').toFixed(2), m('f').toFixed(2), (100 * m('claim')).toFixed(1), pct(m('slips'))]);
}
console.log(`pool ${N}, ${world.K} kanji, ${world.R} kanji readings, ${R} learners per type`);
console.log(`width: sd of b between 80% and 20% known; r: correlation, beyond b, between words sharing a kanji or a kanji reading`);
console.log(table(['type', 'known %', 'coverage %', 'AUC of b', 'AUC of z', 'best logloss from b', 'width', 'same kanji r', 'same reading r', 'front. known', 'claimed-true pts', 'slips %'], out));
