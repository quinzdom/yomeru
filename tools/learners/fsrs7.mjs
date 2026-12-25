// Which memory model predicts real learners better, with the published numbers and two buttons: FSRS-6 or FSRS-7?
//   node tools/learners/fsrs7.mjs --part 0/4 --out a.json      then: node tools/learners/fsrs7.mjs --sum a.json b.json ...
// All reviews of the people marked use_memory in data/local/learners/learners.sqlite. Aggregates over people, never one person.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import * as F6 from '../../engine/fsrs.js';
import * as F7 from '../../engine/fsrs7.js';

const { values: o, positionals: files } = parseArgs({ allowPositionals: true, options: { part: { type: 'string', default: '0/1' }, out: { type: 'string' }, sum: { type: 'boolean', default: false } } });
const GAPS = [[2, '<2 min'], [6, '2-6 min'], [20, '6-20 min'], [90, '20-90 min'], [1e9, 'later same day']];
const clip = (p) => Math.min(1 - 1e-4, Math.max(1e-4, p)), loss = (p, y) => -Math.log(clip(y ? p : 1 - p));
let people = [];
if (o.sum) people = files.flatMap((f) => JSON.parse(readFileSync(f, 'utf8')));
else {
  const [k, n] = o.part.split('/').map(Number), db = new DatabaseSync('data/local/learners/learners.sqlite', { readOnly: true });
  const users = db.prepare('select user u from person where use_memory=1 order by user').all().map((x) => x.u);
  const get = db.prepare('select card_id c, test t, n, day, elapsed_s e, elapsed_days d, rating r from rev where user=? order by rowid');
  for (const [i, u] of users.entries()) {
    if (i % n !== k) continue;
    const cards = new Map(), sums = {};
    const add = (key, y, p6, p7) => { const b = (sums[key] ??= [0, 0, 0, 0, 0, 0]); b[0]++; b[1] += y; b[2] += p6; b[3] += p7; b[4] += loss(p6, y); b[5] += loss(p7, y); };
    for (const x of get.iterate(u)) {
      const id = `${x.c}|${x.t}`, y = x.r > 1 ? 1 : 0, g = y ? 3 : 1;
      let c = cards.get(id);
      if (!c) { if (x.n === 1) cards.set(id, { a: F6.initialMemory(g), b: F7.first(g), miss: !y, spaced: 0, today: 1, day: x.day }); continue; }
      const days = Math.max(0, x.d), t = x.e >= 0 ? x.e / 86400 : days, p6 = F6.recallProbability(days, c.a.s), p7 = F7.recall(t, c.b);
      if (days < 1) { add('same day', y, p6, p7); const m = t * 1440; if (c.miss && !c.spaced) add('new, missed: ' + GAPS.find(([hi]) => m < hi)[1], y, p6, p7); }
      else {
        add('later day', y, p6, p7);
        if (c.miss) { const name = ['first', 'second', 'third'][c.spaced]; if (name) add(`missed word, ${name} later day`, y, p6, p7);
          if (!c.spaced) { add(`first later day after ${Math.min(5, c.today)}${c.today >= 5 ? '+' : ''} looks`, y, p6, p7); add('first later day, ' + (days < 2 ? '1 day' : days < 5 ? '2-4 days' : days < 10 ? '5-9 days' : '10+ days'), y, p6, p7); } }
        c.spaced++;
      }
      if (!c.spaced) c.today++;
      c.a = F6.nextMemory(c.a, g, days); c.b = F7.next(c.b, g, t);
    }
    people.push(sums);
  }
  if (o.out) { writeFileSync(o.out, JSON.stringify(people)); process.exit(); }
}
const keys = [...new Set(people.flatMap((s) => Object.keys(s)))].sort((a, b) => (a.includes('day') === b.includes('day') ? a.localeCompare(b) : a.includes('day') ? 1 : -1));
console.log(`${people.length} people; each person counts the same\n${'reviews'.padEnd(40)}people   recalled  FSRS-6 said  FSRS-7 said   log loss 6 -> 7 (difference, 90% range), 7 better for`);
for (const key of keys) {
  const P = people.map((s) => s[key]).filter((b) => b && b[0] >= 20), m = (f) => P.reduce((a, b) => a + f(b), 0) / P.length;
  if (P.length < 10) continue;
  const d = P.map((b) => (b[5] - b[4]) / b[0]), mean = m((b) => (b[5] - b[4]) / b[0]), se = Math.sqrt(d.reduce((a, x) => a + (x - mean) ** 2, 0) / (P.length - 1) / P.length);
  console.log(`${key.padEnd(40)}${String(P.length).padStart(4)}   ${m((b) => b[1] / b[0]).toFixed(3)}      ${m((b) => b[2] / b[0]).toFixed(3)}        ${m((b) => b[3] / b[0]).toFixed(3)}        ${m((b) => b[4] / b[0]).toFixed(4)} -> ${m((b) => b[5] / b[0]).toFixed(4)} (${mean.toFixed(4)}, ${(mean - 1.645 * se).toFixed(4)} to ${(mean + 1.645 * se).toFixed(4)}), ${d.filter((x) => x < 0).length}`);
}
