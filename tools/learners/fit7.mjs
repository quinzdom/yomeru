// Fit the FSRS-7 numbers to real learners' MISSED words: the only words this app schedules. Two buttons.
//   node tools/learners/fit7.mjs --make FILE                                  a sample without names, for running elsewhere
//   node tools/learners/fit7.mjs --data FILE --fold 0 --prior 0.01 --out F    fit on half the people, judge on the others (fold -1: fit on all)
// Loss: each person's mean log loss on later days + the same within a day + NIGHT times the same on the first later day alone;
// people equal; + prior * squared distance from the published numbers.
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { createRng } from '../../engine/rng.js';
import * as F from '../../engine/fsrs7.js';

const SIGMA = [9999.0, 9999.0, 9999.0, 9999.0, 0.523, 0.2528, 0.4329, 0.2966, 0.2139, 0.2889, 0.1862, 0.175, 0.3812, 0.3013, 0.9104, 0.3234, 0.2448, 0.3273, 0.1842, 0.1735, 0.4608, 0.311, 0.864, 0.0418, 0.2596, 0.0798, 0.0682, 0.1282, 0.1397, 0.1407, 0.1489, 0.2, 0.15, 0.15]; // spread of each number between people, from srs-benchmark
const FIXED = new Set([1, 2, 3, 13, 14, 21, 22]); // other first answers, hard and easy: never used here
const { values: o } = parseArgs({ options: { make: { type: 'string' }, data: { type: 'string' }, fold: { type: 'string', default: '-1' }, prior: { type: 'string', default: '0.01' }, out: { type: 'string' }, cards: { type: 'string', default: '200' }, steps: { type: 'string', default: '40' }, night: { type: 'string', default: '1' } } });
const NIGHT = +o.night;
if (o.make) {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync('data/local/learners/learners.sqlite', { readOnly: true }), all = [];
  for (const { u } of db.prepare('select user u from person where use_memory=1 order by user').all()) {
    const cards = new Map(), rng = createRng(['fit7', u]);
    for (const x of db.prepare('select card_id c, test t, n, elapsed_s e, elapsed_days d, rating r from rev where user=? order by rowid').iterate(u)) {
      const id = `${x.c}|${x.t}`;
      if (x.n === 1) { if (x.r === 1) cards.set(id, []); continue; }
      const c = cards.get(id);
      if (c && c.length < 14) c.push([+(x.e >= 0 ? x.e / 86400 : Math.max(0, x.d)).toPrecision(5), x.d >= 1 ? 1 : 0, x.r > 1 ? 1 : 0]);
    }
    const list = rng.shuffle([...cards.values()].filter((c) => c.some((x) => x[1]))).slice(0, +o.cards);
    if (list.length >= 20) all.push(list);
  }
  writeFileSync(o.make, JSON.stringify(createRng('people').shuffle(all)));
  console.log(all.length, 'people', all.reduce((a, p) => a + p.length, 0), 'words', all.reduce((a, p) => a + p.reduce((b, c) => b + c.length, 0), 0), 'reviews');
  process.exit();
}
const people = JSON.parse(readFileSync(o.data, 'utf8')), fold = +o.fold;
const fitOn = people.filter((_, i) => fold < 0 || i % 2 !== fold), judge = people.filter((_, i) => fold < 0 || i % 2 === fold);
const loss = (p, y) => -Math.log(Math.min(1 - 1e-4, Math.max(1e-4, y ? p : 1 - p)));
function score(list, w, detail) {
  let total = 0;
  for (const cards of list) {
    const L = [0, 0, 0], N = [0, 0, 0];
    for (const c of cards) {
      let m = F.first(1, w), nights = 0, looks = 1, days = 0;
      for (const [t, later, y] of c) {
        const p = F.recall(t, m, w), l = loss(p, y);
        L[later] += l; N[later]++;
        if (later && !nights) { L[2] += l; N[2]++; }
        if (detail) { detail(later ? (nights < 3 ? `later day ${nights + 1}` : 'later day 4+') : 'same day', p, y, l, cards); if (later && !nights) { detail('first later day, ' + (t < 2.5 ? '1-2 days' : t < 6 ? '3-5 days' : '6+ days'), p, y, l, cards); detail(`first later day, ${Math.min(5, looks)} looks`, p, y, l, cards); } }
        if (later) nights++; else looks++;
        m = F.next(m, y ? 3 : 1, t, w);
      }
    }
    total += (N[1] ? L[1] / N[1] : 0) + (N[0] ? L[0] / N[0] : 0) + (N[2] ? (NIGHT * L[2]) / N[2] : 0);
  }
  return total / list.length;
}
const free = F.PARAMS.map((_, i) => i).filter((i) => !FIXED.has(i)), scale = (i) => (i === 0 ? 0.1 : SIGMA[i]);
const toW = (z) => { const w = F.PARAMS.slice(); free.forEach((i, k) => { const [lo, hi] = F.BOUNDS[i]; w[i] = Math.min(hi, Math.max(lo, F.PARAMS[i] + z[k] * scale(i))); }); w[26] = Math.max(w[26], w[25]); return w; };
const f = (z) => score(fitOn, toW(z)) + +o.prior * z.reduce((a, x) => a + x * x, 0);
const grad = (z, f0) => z.map((_, k) => { const y = z.slice(); y[k] += 1e-3; return (f(y) - f0) / 1e-3; });
let z = free.map(() => 0), fz = f(z), g = grad(z, fz), H = free.map((_, i) => free.map((__, j) => +(i === j)));
const start = Date.now(), f00 = fz;
for (let step = 0; step < +o.steps; step++) { // BFGS
  const dir = H.map((r) => -r.reduce((a, x, j) => a + x * g[j], 0)), slope = dir.reduce((a, x, j) => a + x * g[j], 0);
  let a = Math.min(1, 1.5 / Math.max(...dir.map(Math.abs))), y, fy;
  for (;;) { y = z.map((x, j) => x + a * dir[j]); fy = f(y); if (fy <= fz + 1e-4 * a * slope || a < 1e-6) break; a /= 2.5; }
  if (!(fy < fz)) break;
  const g2 = grad(y, fy), s = y.map((x, j) => x - z[j]), q = g2.map((x, j) => x - g[j]), sq = s.reduce((b, x, j) => b + x * q[j], 0), gain = fz - fy;
  if (sq > 1e-10) { const Hq = H.map((r) => r.reduce((b, x, j) => b + x * q[j], 0)), qHq = q.reduce((b, x, j) => b + x * Hq[j], 0); H = H.map((r, i) => r.map((x, j) => x + ((sq + qHq) * s[i] * s[j]) / sq ** 2 - (Hq[i] * s[j] + s[i] * Hq[j]) / sq)); }
  [z, fz, g] = [y, fy, g2];
  if (gain < 1e-6) break;
}
const w = toW(z).map((x) => +x.toFixed(4)), rows = {};
for (const [k, v] of [[0, F.PARAMS], [1, w]]) score(judge, v, (name, p, y, l, who) => { const r = (rows[name] ??= new Map()), b = r.get(who) ?? r.set(who, [0, 0, 0, 0, 0, 0]).get(who); if (!k) { b[0]++; b[1] += y; } b[2 + 2 * k] += p; b[3 + 2 * k] += l; });
const table = Object.entries(rows).map(([name, r]) => { const P = [...r.values()].filter((b) => b[0] >= 8), m = (h) => P.reduce((a, b) => a + h(b) / b[0], 0) / P.length; return [name, P.length, m((b) => b[1]), m((b) => b[2]), m((b) => b[4]), m((b) => b[3]), m((b) => b[5])]; });
console.log(`fold ${fold}, prior ${o.prior}, night ${NIGHT}: fit ${f00.toFixed(4)} -> ${fz.toFixed(4)}; judged on ${judge.length} others: ${score(judge, F.PARAMS).toFixed(4)} -> ${score(judge, w).toFixed(4)}; ${((Date.now() - start) / 1000).toFixed(0)} s`);
console.log('what | people | recalled | published says | fitted says | log loss published -> fitted');
for (const r of table.sort((a, b) => a[0].localeCompare(b[0]))) console.log(`${r[0].padEnd(28)} ${r[1]}  ${r.slice(2, 5).map((x) => x.toFixed(3)).join('  ')}  ${r[5].toFixed(4)} -> ${r[6].toFixed(4)}`);
console.log(JSON.stringify(w));
