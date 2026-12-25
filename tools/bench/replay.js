// Replays one person's real first answers against a candidate. FOR THE JUDGE ONLY; never tune on this.
//   node tools/bench/replay.js <candidate>... --judge --data <answers.json> [--words path] [--splits 20] [--no-x] [--options '{..}']
// The data file comes from extract_anki.py and must stay outside the project. Prints aggregates only.
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { ROOT, candidatePath, candidateRng, checkEstimate, checkPredict, loadCandidate } from './harness.js';
import { buildWorld, loadWords, withoutRatings } from './world.js';
import { auc, brier, ece, isotonicFloor, kinCorrelation, logLoss, mean, reliability } from './metrics.js';
import { makeRng, shuffle } from './rng.js';
import { table } from './report.js';
import { candidateHash } from './sources.js';

const { values: o, positionals: names } = parseArgs({
  allowPositionals: true,
  options: {
    judge: { type: 'boolean', default: false }, data: { type: 'string' }, splits: { type: 'string', default: '20' },
    words: { type: 'string', default: resolve(ROOT, 'data/build/words.json') },
    options: { type: 'string', default: '{}' }, 'no-x': { type: 'boolean', default: false },
  },
});
if (!o.judge) { console.error('The replay is for the judge only. Competitors must not run it or tune on it.'); process.exit(2); }
if (!names.length || !o.data || !existsSync(o.data)) { console.error('usage: replay.js <candidate>... --judge --data <answers.json>'); process.exit(1); }
if (resolve(o.data).startsWith(ROOT + '/')) { console.error('refusing: personal answers must not live inside the project'); process.exit(1); }
appendFileSync(resolve(dirname(fileURLToPath(import.meta.url)), 'heldout_runs.log'), names.map((n) => `${new Date().toISOString()} replay ${n} ${candidateHash(candidatePath(n))}${o['no-x'] ? ' no-x' : ''}${o.options !== '{}' ? ' ' + o.options : ''}\n`).join(''));

const options = JSON.parse(o.options), words = o['no-x'] ? withoutRatings(loadWords(o.words)) : loadWords(o.words);
const hira = (s) => s.replace(/[\u30a1-\u30f6]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
const bySurface = new Map();
words.forEach((w, i) => { if (!bySurface.has(w.w)) bySurface.set(w.w, []); bySurface.get(w.w).push(i); });
const data = [], count = { exact: 0, 'without する/な/に/と': 0, 'spelling found, reading differs': 0, 'not in the word list': 0 }, used = new Set();
for (const a of JSON.parse(readFileSync(o.data, 'utf8')).sort((x, y) => x.t - y.t)) {
  const find = (w, r) => (bySurface.get(w) ?? []).find((i) => [words[i].r, ...words[i].rs].some((x) => hira(x) === hira(r)));
  let i = find(a.w, a.r), how = 'exact';
  for (const x of ['する', 'な', 'に', 'と']) if (i === undefined && a.w.endsWith(x) && a.r.endsWith(x)) { i = find(a.w.slice(0, -x.length), a.r.slice(0, -x.length)); how = 'without する/な/に/と'; }
  if (i === undefined) { count[bySurface.has(a.w) ? 'spelling found, reading differs' : 'not in the word list']++; continue; }
  if (used.has(i)) continue;
  used.add(i); count[how]++;
  data.push({ i, y: a.known ? 1 : 0, t: a.t });
}
// A pause of more than 90 days starts a new era: the person has changed, so eras are never mixed.
const GAP = 90 * 86400e3, eras = [];
data.forEach((d, k) => { if (!k || d.t - data[k - 1].t > GAP) eras.push([]); eras.at(-1).push(k); });
const big = eras.filter((e) => e.length >= 400);
console.log(`Real answers: ${Object.entries(count).map(([k, v]) => `${v} ${k}`).join(', ')}.\nUsed ${data.length} words in ${eras.length} eras (split at pauses over 90 days); ${big.length} eras with at least 400 answers are scored.`);

const REF = 'baseline:random'; // its model, P = sigmoid(a - c*b), is the simple fit every candidate should beat
const cands = {};
for (const n of [...new Set([REF, ...names])]) cands[n] = await loadCandidate(n);
const METRICS = ['log loss', 'brier', 'auc', 'ece', 'bias'];
const score = (p, y) => [logLoss(p, y), brier(p, y), auc(p, y), ece(reliability(p, y)), mean(p) - mean(y)];
const rows = (acc) => Object.entries(acc).map(([k, v]) => [k, ...METRICS.map((_, m) => mean(v.map((x) => x[m])).toFixed(3))]);

/**
 * Control for kanji links: the same list, but spelling, reading and kanji parts are exchanged between words of the same
 * era first seen within 30 days of each other that have the same number of kanji parts. Ratings, frequency and b stay.
 * A gain from kanji links is real only if the candidate does better with the true spellings than with these.
 */
function swapSpellings(era) {
  const groups = new Map(), out = words.slice();
  let start = data[era[0]].t, win = 0;
  for (const d of era) {
    if (data[d].t - start > 30 * 86400e3) { start = data[d].t; win++; }
    const k = `${win}|${words[data[d].i].comps.length}|${words[data[d].i].segs.length}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(data[d].i);
  }
  for (const g of groups.values()) {
    const to = shuffle(g.slice(), makeRng('swap', g.length, g[0]));
    g.forEach((i, n) => { const { w, r, rs, segs, comps } = words[to[n]]; out[i] = Object.freeze({ ...words[i], w, r, rs, segs, comps }); });
  }
  return Object.freeze(out);
}

/** revealed and hidden are lists of data positions. Adds one score per predictor to acc. */
function once(acc, revealed, hidden, key, prior, swapped) {
  const idx = Int32Array.from(hidden, (d) => data[d].i), y = Uint8Array.from(hidden, (d) => data[d].y);
  const push = (n, p) => (acc[n] ??= []).push(score(p, y));
  const yes = revealed.reduce((s, d) => s + data[d].y, 0);
  push('base rate of the revealed answers', new Float64Array(y.length).fill((yes + 1) / (revealed.length + 2)));
  const near = hidden.map((d) => { // knows nothing but the date
    const r = revealed.slice().sort((a, b) => Math.abs(a - d) - Math.abs(b - d)).slice(0, 10);
    return (r.reduce((s, e) => s + data[e].y, 0) + (2 * (yes + 1)) / (revealed.length + 2)) / (r.length + 2);
  });
  push('date only (10 revealed answers nearest in time)', Float64Array.from(near));
  const ask = (c, list) => {
    const t = c.createTest({ words: list, rng: candidateRng('replay' + key), options });
    for (const d of revealed) t.answer(data[d].i, data[d].y === 1);
    const p = t.predict(idx);
    checkPredict(p, y.length);
    return p;
  };
  for (const [n, c] of Object.entries(cands)) {
    if (prior) { const p = c.createTest({ words, rng: candidateRng('prior' + key), options }).predict(idx); checkPredict(p, y.length); push(`${n}, before any answer`, p); }
    push(n === REF ? `${n} (logistic in b)` : n, ask(c, words));
    if (!n.startsWith('baseline:')) push(`${n}, spellings swapped (control)`, ask(c, swapped));
  }
}

const splits = Number(o.splits);
for (const [eraNo, era] of big.entries()) {
const M = era.length, ys = Uint8Array.from(era, (d) => data[d].y), q = Math.floor(M / 4);
console.log(`\n######## Era ${eraNo + 1}: ${M} words, passed at first sight ${(100 * mean(ys)).toFixed(1)}%; by quarters of the era ${[0, 1, 2, 3].map((t) => (100 * mean(ys.slice(t * q, (t + 1) * q))).toFixed(0) + '%').join(', ')}.`);
console.log(`Ranking power of the prior alone (AUC): difficulty b ${auc(Float64Array.from(era, (d) => -words[data[d].i].b), ys).toFixed(3)}, frequency z ${auc(Float64Array.from(era, (d) => words[data[d].i].z), ys).toFixed(3)}.`);
{ // Do words sharing kanji go together in real answers? Only pairs at least 200 answers apart, so that being taught on the same day does not count.
  const ids = era.map((d) => data[d].i), sub = ids.map((_, k) => k).sort((a, b) => ids[a] - ids[b]), pool = Object.freeze(sub.map((k) => words[ids[k]]));
  const wd = buildWorld(pool), y = Uint8Array.from(sub, (k) => ys[k]), iso = isotonicFloor(wd, y), far = (a, b) => Math.abs(sub[a] - sub[b]) >= 200;
  // expected = what b says, moved by the pass rate of the 200 surrounding answers, so the trend within the era is not mistaken for kinship
  const q0 = iso.map((v, n) => { const c = Math.min(M - 1, Math.max(0, sub[n])), a = Math.max(0, c - 100), e = Math.min(M, c + 101); return Math.min(1, Math.max(0, v + mean(ys.slice(a, e)) - mean(ys))); });
  const kin = (parts, label, ok = far) => { const c = kinCorrelation(parts, wd.byB, y, q0, makeRng('kin', label), ok); return `${label} ${c.r.toFixed(2)} +- ${c.se.toFixed(2)} (${c.n} pairs)`; };
  console.log(`Correlation beyond b between words answered at least 200 cards apart: ${kin(wd.kanjiOf, 'same kanji')}, ${kin(wd.keysOf, 'same kanji reading')}, ${kin(Array.from(y, () => Array.from({ length: 200 }, (_, v) => v)), 'any two words')}. Closer than 200 cards: ${kin(wd.kanjiOf, 'same kanji', (a, b) => !far(a, b))}, ${kin(wd.keysOf, 'same kanji reading', (a, b) => !far(a, b))}.`);
}
const swapped = swapSpellings(era);
const NS = [10, 20, 40, 60, 100, 200].filter((n) => n < M / 4);
console.log(`\n== Random: N random answers revealed, all other words of the era predicted, ${splits} splits`);
for (const N of NS) {
  const acc = {};
  for (let s = 0; s < splits; s++) {
    const ord = shuffle([...era], makeRng('split', s));
    once(acc, ord.slice(0, N), ord.slice(N), `r${s}`, N === NS[0], swapped);
  }
  console.log(`\nN = ${N}\n` + table(['predictor', ...METRICS], rows(acc)));
}
const maxN = Math.min(100, Math.floor(M / 4)), blocks = 40;
console.log(`\n== In sequence: the last N answers revealed, the next 100 predicted, ${blocks} points in the era`);
for (const N of NS.filter((n) => n <= maxN)) {
  const acc = {};
  for (let s = 0; s < blocks; s++) {
    const e = Math.round(maxN + (s * (M - 100 - maxN)) / (blocks - 1)), r = (a, b) => Array.from({ length: b - a }, (_, k) => era[a + k]);
    once(acc, r(e - N, e), r(e, e + 100), `s${s}`, false, swapped);
  }
  console.log(`\nN = ${N}\n` + table(['predictor', ...METRICS], rows(acc)));
}

console.log(`\n== Adaptive: the candidate chooses its own questions from a random half of the era's words, ${splits} halves`);
const head = ['candidate', 'n', '|err| pts', 'bias pts', 'hit90', 'width', '|covErr|', 'covHit', 'log loss rest', 'auc rest'], out = [];
for (const n of [...new Set(['baseline:rasch', ...names])]) {
  const c = cands[n] ?? (await loadCandidate(n)), at = { 20: [], 40: [], 60: [] };
  for (let s = 0; s < splits; s++) {
    const half = shuffle([...era], makeRng('half', s)).slice(0, M >> 1).sort((a, b) => data[a].i - data[b].i);
    const pool = Object.freeze(half.map((d) => words[data[d].i])), y = Uint8Array.from(half, (d) => data[d].y);
    const world = buildWorld(pool), t = c.createTest({ words: pool, rng: candidateRng('adaptive' + s), options }), asked = new Set();
    const T = y.reduce((a, b) => a + b, 0), C = world.p.reduce((a, v, i) => a + v * y[i], 0), H = pool.length;
    for (let q = 1; q <= 60; q++) {
      const i = t.next();
      if (asked.has(i)) throw new Error('repeated question');
      asked.add(i); t.answer(i, y[i] === 1);
      if (!at[q]) continue;
      const e = t.estimate(); checkEstimate(e, H);
      const rest = Int32Array.from(half.map((_, k) => k).filter((k) => !asked.has(k))), p = t.predict(rest), yy = Uint8Array.from(rest, (k) => y[k]);
      at[q].push([Math.abs(e.known - T) * 100 / H, (e.known - T) * 100 / H, e.lo <= T && T <= e.hi ? 100 : 0, (e.hi - e.lo) * 100 / H, Math.abs(e.coverage - C) * 100, e.covLo <= C && C <= e.covHi ? 100 : 0, logLoss(p, yy), auc(p, yy)]);
    }
  }
  for (const [q, v] of Object.entries(at)) out.push([n, q, ...v[0].map((_, m) => mean(v.map((x) => x[m])).toFixed(m >= 6 ? 3 : 1))]);
}
console.log(table(head, out));
}
console.log('\nOne person, textbook words, answers given while studying: see "Limits of the replay" in README.md. The halves overlap, so hit90 here is not an independent test of the intervals.');
