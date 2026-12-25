// A race for development: several candidates meet the same learners in rounds, and the clearly worse ones stop early.
//   node tools/bench/race.js <candidate>... [--rounds 6,12,24] [--pool 8000] [--jobs 5] [--types a,b] [--no-x] [--options '{..}']
// A candidate may carry its own options:  'mine@{"kin":0.4}' 'mine@{"kin":0.8}'
// Rounds are numbers of learners per type; each round adds learners to those already met. After a round a candidate is
// dropped if the 99% range of (its composite - the composite of the best so far) on the same learners lies above zero.
// The 99% holds for all pairs of a round together, because "the best so far" is partly the luckiest so far.
// Never fewer than 6 learners per type. The race only narrows the field: bench.js on the full list decides.
import { parseArgs } from 'node:util';
import { availableParallelism } from 'node:os';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT, candidatePath } from './harness.js';
import { mean, quantile } from './metrics.js';
import { makeRng } from './rng.js';
import { table } from './report.js';
import { runAll } from './run.js';
import { bootstrapComposites, composite } from './score.js';
import { benchHash, candidateHash } from './sources.js';
import { openWords } from './wordset.js';
import { useCache } from './cache.js';

export const MIN = 6, REF = 'baseline:rasch';
const key = (r) => `${r.type}/${r.run}`;

/** Order in which the learners 0..R-1 of a type are met: every beginning of it spans the whole range of ability. */
export function meetingOrder(R, first = MIN) {
  const half = (n) => { let v = 0, f = 0.5; for (let k = n; k; k >>= 1, f /= 2) v += (k & 1) * f; return v; };
  const out = [], seen = new Set(), shift = Math.floor(R / first / 2);
  for (let n = 0; out.length < R; n++) { // evenly spread first round, then the gaps between
    const r = n < first ? Math.floor((n * R) / first) + shift : Math.floor(half(n - first) * R);
    if (r < R && !seen.has(r)) { seen.add(r); out.push(r); }
  }
  return out;
}

/**
 * One decision. rows: name -> rows, ref: rows of the reference. Uses only learners that everybody finished.
 * Returns { n: learners in all, per: smallest number per type, best, list: [{ name, score, diff, lo, hi, drop }] }.
 * Ranges are simultaneous over all pairs (bootstrap of the largest standardised difference, as in Tukey's method) and
 * widened by sqrt(per / (per - 1)), because resampling few learners understates the spread.
 */
export function judge(rows, ref, rng, B = 2000) {
  const names = Object.keys(rows), maps = [ref, ...names.map((n) => rows[n])].map((R) => new Map(R.map((r) => [key(r), r])));
  const keys = [...maps[0].keys()].filter((k) => maps.every((m) => m.has(k))), [F, ...sets] = maps.map((m) => keys.map((k) => m.get(k)));
  const count = {};
  for (const r of ref) count[r.type] ??= 0;
  for (const r of F) count[r.type]++;
  const per = Math.min(...Object.values(count)), score = sets.map((s) => composite(s, F).score), best = score.indexOf(Math.min(...score));
  const boot = bootstrapComposites(sets, F, rng, B), wide = Math.sqrt(per / Math.max(1, per - 1));
  const worst = new Float64Array(B), spread = names.map(() => 0);
  for (let i = 0; i < names.length; i++) for (let j = 0; j < i; j++) {
    const d = boot.map((b) => b[i] - b[j]), m = mean(d), sd = Math.sqrt(mean(d.map((x) => (x - m) ** 2)));
    if (i === best) spread[j] = sd; else if (j === best) spread[i] = sd;
    if (sd > 0) d.forEach((x, k) => { worst[k] = Math.max(worst[k], Math.abs(x - (score[i] - score[j])) / sd); });
  }
  const crit = quantile(worst, 0.99) * wide;
  const list = names.map((name, i) => {
    const diff = score[i] - score[best], lo = diff - crit * spread[i], hi = diff + crit * spread[i];
    return { name, score: score[i], diff, lo, hi, drop: i !== best && per >= MIN && lo > 0 };
  });
  return { n: keys.length, per, best: names[best], list };
}

async function main() {
  const { values: o, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      rounds: { type: 'string', default: '6,12,24' }, pool: { type: 'string', default: '8000' }, jobs: { type: 'string', default: '5' }, types: { type: 'string' }, words: { type: 'string', default: resolve(ROOT, 'data/build/words.json') },
      'no-x': { type: 'boolean', default: false }, options: { type: 'string', default: '{}' }, 'no-cache': { type: 'boolean', default: false },
    },
  });
  const maxJobs = Number(process.env.YOMERU_MAX_JOBS || availableParallelism());
  const rounds = o.rounds.split(',').map(Number), pool = Number(o.pool), threads = Math.max(1, Math.min(maxJobs, Number(o.jobs))), runs = rounds.at(-1);
  if (positionals.length < 2) { console.error('usage: node tools/bench/race.js <candidate> <candidate>... (see the top of the file)'); process.exit(1); }
  if (rounds.some((r, i) => !Number.isInteger(r) || r < MIN || (i && r <= rounds[i - 1]))) { console.error(`--rounds must be rising whole numbers of at least ${MIN} learners per type`); process.exit(1); }
  if (pool && !(Number.isInteger(pool) && pool >= 1000)) { console.error('--pool needs 0 (the full list) or at least 1000 words'); process.exit(1); }
  if (o['no-cache']) useCache(false);
  const shared = JSON.parse(o.options), entry = new Map(positionals.map((s) => { const [, file, json] = s.match(/^([^@]+)(?:@(.*))?$/s); return [s, { file, options: { ...shared, ...(json ? JSON.parse(json) : {}) } }]; }));
  const words = openWords(o.words), common = { wordsPath: o.words, set: 'public', runs, types: o.types?.split(','), threads, noX: o['no-x'], pool }, order = meetingOrder(runs, rounds[0]);
  console.log(`race, benchmark ${benchHash()}, words ${words.hash}${pool && pool < words.words.length ? `, sample of ${pool} of ${words.words.length}` : `, all ${words.words.length}`}${o['no-x'] ? ', ratings x hidden' : ''}`);
  for (const [n, e] of entry) console.log(`  ${n}  ${candidateHash(candidatePath(e.file))}`);
  const rows = Object.fromEntries([...entry.keys()].map((n) => [n, []])), gone = [], t0 = Date.now();
  let met = 0;
  for (const [k, upTo] of rounds.entries()) {
    const only = order.slice(met, upTo), all = new Set(order.slice(0, upTo)), t = Date.now();
    met = upTo;
    for (const n of Object.keys(rows)) {
      const { file, options } = entry.get(n), r = await runAll({ ...common, name: file, only, test: { options } });
      rows[n].push(...r.rows);
      if (r.failed.length) { // a crash is not a score: it leaves the race, but not as "worse"
        console.log(`\nOUT: ${n} FAILED on ${r.failed.length} learners, first ${key(r.failed[0])}: ${r.failed[0].error.split('\n')[0]}`);
        gone.push([n, `failed in round ${k + 1}`]); delete rows[n];
      }
    }
    if (!Object.keys(rows).length) break;
    const ref = (await runAll({ ...common, name: REF })).rows.filter((r) => all.has(r.run)), j = judge(rows, ref, makeRng('race', k));
    console.log(`\nRound ${k + 1}: ${j.per} learners per type, ${j.n} in all, ${((Date.now() - t) / 1000).toFixed(1)} s`);
    console.log(table(['candidate', 'composite', `minus ${j.best}`, '99% range', ''], j.list.slice().sort((a, b) => a.score - b.score).map((x) => [x.name, x.score.toFixed(3), x.diff.toFixed(3), x.name === j.best ? '' : `${x.lo.toFixed(3)} to ${x.hi.toFixed(3)}`, x.name === j.best ? 'best' : x.drop ? 'DROPPED' : 'stays'])));
    for (const x of j.list) if (x.drop) {
      console.log(`dropped ${x.name}: worse than ${j.best} by ${x.diff.toFixed(3)}, and the 99% range (${x.lo.toFixed(3)} to ${x.hi.toFixed(3)}) excludes a tie`);
      gone.push([x.name, `round ${k + 1}, ${x.diff.toFixed(3)} behind ${j.best}`]); delete rows[x.name];
    }
    if (Object.keys(rows).length === 1) break;
  }
  console.log(`\nStill in: ${Object.keys(rows).join(', ') || 'nobody'}.${gone.length ? ` Out: ${gone.map(([n, w]) => `${n} (${w})`).join('; ')}.` : ''} ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  console.log('This is a selection aid. Compare those still in with bench.js --runs 24 on the full list before deciding.');
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();
