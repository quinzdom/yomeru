// Real people judge the estimators. FOR THE JUDGE ONLY: never tune an entry on this.
//   node tools/learners/judge.js <candidate>... [--part 0/2] [--out file.json]      then: node tools/learners/judge.js --sum a.json b.json
// From data/local/learners/learners.sqlite: each use_first person's block of up to 800 consecutive new words (the middle of
// their history, so that knowledge changes little within it). The candidate sees only these words and chooses 60 questions;
// the person's real first answers reply. Scored on the words not asked. Aggregates over people, never one person.
// Weak points: self-graded answers, words in deck order, English-speaking Anki users; every miss was followed by a lesson.
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { ROOT, candidateRng, checkEstimate, checkPredict, loadCandidate } from '../bench/harness.js';
import { buildWorld, loadWords } from '../bench/world.js';
import { auc, logLoss, mean } from '../bench/metrics.js';

/** One block per person: [position in words.json, 1 known / 0 missed], sorted by position. */
async function fromDatabase(at) {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(resolve(ROOT, 'data/local/learners/learners.sqlite'), { readOnly: true }), out = [];
  for (const { u } of db.prepare('select user u from person where use_first=1 order by user').all()) {
    const all = db.prepare("select word_id w, rating r, spelling s from first where user=? and test='read' and word_id is not null order by seq").all(u).filter((x) => at.has(x.w) && x.w.slice(x.w.indexOf('|') + 1) === x.s);
    const uniq = [...new Map(all.map((x) => [x.w, x])).values()];
    if (uniq.length < 400) continue;
    const len = Math.min(800, uniq.length), from = (uniq.length - len) >> 1;
    out.push(uniq.slice(from, from + len).map((x) => [at.get(x.w), x.r > 1 ? 1 : 0]).sort((a, b) => a[0] - b[0]));
  }
  return out;
}

const { values: o, positionals: names } = parseArgs({ allowPositionals: true, options: { part: { type: 'string', default: '0/1' }, out: { type: 'string' }, sum: { type: 'boolean', default: false }, options: { type: 'string', default: '{}' }, data: { type: 'string' }, seed: { type: 'string', default: 'real' } } });
const AT = [20, 40, 60], KEYS = ['|err|', 'bias', 'hit', 'width', '|covErr|', 'covHit', 'logloss', 'auc'];
let rows = [];
if (o.sum) rows = names.flatMap((f) => JSON.parse(readFileSync(f, 'utf8')));
else {
  const words = loadWords(resolve(ROOT, 'data/build/words.json')), at = new Map(words.map((w, i) => [w.id, i]));
  const [k, n] = o.part.split('/').map(Number), cands = {};
  for (const c of names) cands[c] = { m: await loadCandidate(c.split('@')[0]), o: { ...JSON.parse(o.options), ...JSON.parse(c.split('@').slice(1).join('@') || '{}') } }; // name@{"option":1}
  const blocks = o.data ? JSON.parse(readFileSync(o.data, 'utf8')) : await fromDatabase(at); // --data: the same blocks, anonymous, made for running elsewhere
  for (const [u, pairs] of blocks.entries()) {
    if (u % n !== k) continue;
    const block = pairs.map(([i, y]) => ({ i, y }));
    const pool = Object.freeze(block.map((x) => words[x.i])), y = Uint8Array.from(block, (x) => x.y), T = y.reduce((a, b) => a + b, 0), H = y.length;
    const world = buildWorld(pool), C = world.p.reduce((a, v, i) => a + v * y[i], 0);
    for (const c of names) {
      const t = cands[c].m.createTest({ words: pool, rng: candidateRng(o.seed + u), options: cands[c].o }), asked = new Set(), r = { u, c, share: T / H };
      for (let q = 1; q <= 60; q++) {
        const i = t.next();
        if (asked.has(i)) throw new Error('repeated question');
        asked.add(i); t.answer(i, y[i] === 1);
        if (!AT.includes(q)) continue;
        const e = t.estimate(), rest = Int32Array.from(y.keys()).filter((j) => !asked.has(j)), p = t.predict(rest), yy = Uint8Array.from(rest, (j) => y[j]);
        checkEstimate(e, H); checkPredict(p, yy.length);
        r[q] = [Math.abs(e.known - T) * 100 / H, (e.known - T) * 100 / H, +(e.lo <= T && T <= e.hi) * 100, (e.hi - e.lo) * 100 / H, Math.abs(e.coverage - C) * 100, +(e.covLo <= C && C <= e.covHi) * 100, logLoss(p, yy), auc(p, yy)];
      }
      rows.push(r);
    }
  }
  if (o.out) writeFileSync(o.out, JSON.stringify(rows));
}
const cs = [...new Set(rows.map((r) => r.c))], f = (x, d) => x.toFixed(d).padStart(8);
for (const half of [0, 1, 2]) {
const people = [...new Set(rows.map((r) => r.u))].sort((a, b) => a - b).filter((_, i) => half === 2 || i % 2 === half);
console.log(`\n${['Half A (choose here)', 'Half B (confirm here)', 'All'][half]}: ${people.length} real people; ranges are 90% over people\n${'candidate'.padEnd(20)}  n ${KEYS.map((x) => x.padStart(8)).join('')}   log loss minus ${cs[0]}`);
for (const n of AT) for (const c of cs) {
  const mine = people.map((u) => rows.find((r) => r.u === u && r.c === c)[n]), ref = people.map((u) => rows.find((r) => r.u === u && r.c === cs[0])[n]);
  const d = mine.map((m, i) => m[6] - ref[i][6]), rng = candidateRng('boot'), b = Array.from({ length: 1000 }, () => mean(d.map(() => d[Math.floor(rng.next() * d.length)]))).sort((a, z) => a - z);
  console.log(`${c.padEnd(20)} ${n} ${KEYS.map((_, k) => f(mean(mine.map((m) => m[k]).filter(Number.isFinite)), k >= 6 ? 3 : 1)).join('')}   ${mean(d).toFixed(3)} [${b[50].toFixed(3)}, ${b[949].toFixed(3)}]`);
}
}
