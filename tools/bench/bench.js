// Judges one or more candidates on simulated learners.
//   node tools/bench/bench.js <candidate>... [--runs 8] [--types a,b] [--jobs 1..8] [--words path] [--json out.json]
//     --quick            3 learners per type             --set public|control|heldout
//     --retest           test everyone twice             --no-x        hide the ratings x from the candidate
//     --feed [240]       feed mode instead of a test     --info        pass the sentence class to answer()
//     --choose own|random|nearest   who picks questions  --probe 12    every 12th question is random
//     --pool 8000        development mode: a fixed sample of the words   --no-cache   compute everything again
//     --options '{..}'   handed to createTest(), e.g. for ablations
// See README.md. The held-out set needs --judge and is logged.
import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { runAll } from './run.js';
import { feedReport, report, table } from './report.js';
import { ROOT, candidatePath } from './harness.js';
import { bootstrap, bootstrapComposites, composite } from './score.js';
import { openWords } from './wordset.js';
import { useCache } from './cache.js';
import { makeRng } from './rng.js';
import { mean, quantile } from './metrics.js';
import { benchHash, candidateHash } from './sources.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2).flatMap((a, i, all) => (a === '--feed' && !/^\d+$/.test(all[i + 1] ?? '') ? ['--feed', '240'] : [a]));
const { values: o, positionals } = parseArgs({
  args: argv,
  allowPositionals: true,
  options: {
    runs: { type: 'string', default: '8' }, types: { type: 'string' }, jobs: { type: 'string', default: '1' },
    words: { type: 'string', default: resolve(ROOT, 'data/build/words.json') }, json: { type: 'string' },
    set: { type: 'string', default: 'public' }, judge: { type: 'boolean', default: false },
    retest: { type: 'boolean', default: false }, 'no-x': { type: 'boolean', default: false }, feed: { type: 'string' }, info: { type: 'boolean', default: false },
    choose: { type: 'string', default: 'own' }, probe: { type: 'string', default: '0' }, options: { type: 'string', default: '{}' }, quick: { type: 'boolean', default: false }, quiet: { type: 'boolean', default: false },
    pool: { type: 'string', default: '0' }, 'no-cache': { type: 'boolean', default: false },
  },
});
const names = positionals;
if (!names.length) { console.error('usage: node tools/bench/bench.js <candidate>... (see tools/bench/README.md)'); process.exit(1); }
if (!existsSync(o.words)) { console.error(`${o.words} does not exist yet; pass --words <file>`); process.exit(1); }
const maxJobs = Number(process.env.YOMERU_MAX_JOBS || availableParallelism());
const runs = o.quick ? 3 : Number(o.runs), threads = Math.max(1, Math.min(maxJobs, Number(o.jobs))), types = o.types?.split(',');
const pool = Number(o.pool);
if (o['no-cache']) useCache(false);
if (pool && !(Number.isInteger(pool) && pool >= 1000)) { console.error('--pool needs a whole number of at least 1000 words'); process.exit(1); }
const REF = 'baseline:rasch', test = { options: JSON.parse(o.options), choose: o.choose, probe: Number(o.probe), info: o.info };
if (!['own', 'random', 'nearest'].includes(o.choose)) { console.error('--choose own|random|nearest'); process.exit(1); }
const setting = [pool && `DEVELOPMENT SAMPLE of ${pool} words; decide on the full list`, o['no-x'] && 'ratings x hidden', o.info && 'sentence class told', o.choose !== 'own' && `questions chosen by: ${o.choose}`, test.probe && `1 random question in ${test.probe}`, o.options !== '{}' && `options ${o.options}`].filter(Boolean).join(', ');
if (o.set === 'heldout') {
  if (!o.judge) { console.error('The held-out set is for the judge only. Competitors must not run it.'); process.exit(2); }
  appendFileSync(resolve(HERE, 'heldout_runs.log'), names.map((n) => `${new Date().toISOString()} heldout ${n} ${candidateHash(candidatePath(n))} runs=${o.quick ? 3 : o.runs}${o.feed ? ' feed=' + o.feed : ''}${setting ? ' ' + setting : ''}\n`).join(''));
}
const say = (s) => { if (!o.quiet && process.stderr.isTTY) process.stderr.write(s); };

console.log(`benchmark ${benchHash()}, words ${openWords(o.words).hash}, ${names.map((n) => `${n} ${candidateHash(candidatePath(n))}`).join(', ')}${setting ? `\nsettings: ${setting}` : ''}`);
if (!openWords(o.words).words[0].x) console.log('note: this word list has no ratings x yet, so runs with and without --no-x are the same');
const pairedNote = runs < 24 ? `Only ${runs} learners per type: use --runs 24 or more before accepting a change.` : 'Accept a difference only if its 90% range excludes zero.';

if (o.feed) {
  const cards = Number(o.feed), rows = {};
  for (const name of names) {
    const r = await runAll({ name, wordsPath: o.words, set: o.set, runs, types, threads, noX: o['no-x'], pool, feed: cards, test: { options: test.options, info: o.info }, progress: (a, b) => say(`\r${name} ${a}/${b}   `) });
    say('\n'); rows[name] = r.rows;
    for (const g of [...new Set(r.rows.map((x) => x.group))]) console.log('\n' + feedReport({ name, rows: r.rows.filter((x) => x.group === g), failed: r.failed, cards, title: g === o.set ? g : `${o.set} / ${g}` }));
    if (r.failed.length) process.exitCode = 1;
  }
  if (names.length > 1) {
    const n = [60, 120, 240, 500, 1000].filter((k) => k <= cards).at(-1), id = (r) => `${r.type}/${r.run}`, first = new Map(rows[names[0]].map((r) => [id(r), r]));
    console.log(`\n== Paired comparison with ${names[0]} after ${n} cards: change in |err|, points. ${pairedNote}`);
    for (const m of names.slice(1)) {
      const R = rows[m].filter((r) => first.has(id(r))), d = R.map((r) => Math.abs(r.est[n].err) - Math.abs(first.get(id(r)).est[n].err)), b = bootstrap((ix) => mean(ix.map((i) => d[i])), R, makeRng('feed', m));
      console.log(`${m}: ${mean(d).toFixed(2)}  (${quantile(b, 0.05).toFixed(2)} to ${quantile(b, 0.95).toFixed(2)})`);
    }
  }
  process.exit();
}

const results = {};
for (const name of [...new Set([REF, ...names])]) {
  const t0 = Date.now();
  results[name] = await runAll({ name, wordsPath: o.words, set: o.set, runs, types, threads, noX: o['no-x'], pool, test: name === REF && !names.includes(REF) ? {} : test, progress: (a, b) => say(`\r${name} ${a}/${b}   `) });
  results[name].seconds = (Date.now() - t0) / 1000;
  say('\n');
}
// Compare only learners that every candidate finished, so the reference covers the same people.
const key = (r) => `${r.type}/${r.run}`;
for (const name of names) {
  const { rows, failed, seconds, cached } = results[name], have = new Set(rows.map(key));
  const ref = results[REF].rows.filter((r) => have.has(key(r)));
  const groups = [...new Set(rows.map((r) => r.group))];
  for (const g of groups.length ? groups : ['none']) {
    const R = rows.filter((r) => r.group === g), F = ref.filter((r) => r.group === g);
    console.log('\n' + report({ name, rows: R, refRows: F, failed, title: `${o.set}${groups.length > 1 ? ' / ' + g : ''}`, N: R[0]?.N }));
    if (R.length) {
      const bs = bootstrapComposites([R], F, makeRng('bootstrap', g), 300).map((x) => x[0]);
      console.log(`Composite 90% bootstrap range over learners: ${quantile(bs, 0.05).toFixed(3)} to ${quantile(bs, 0.95).toFixed(3)}.`);
    }
  }
  if (o.retest) {
    const again = await runAll({ name, wordsPath: o.words, set: o.set, runs, types, threads, seedKey: 'b', noX: o['no-x'], pool, test: { ...test, predict: false } });
    const by = new Map(again.rows.map((r) => [key(r), r]));
    const d = [], dl = [], ov = [];
    for (const r of rows) {
      const s = by.get(key(r));
      if (!s) continue;
      d.push((r.est[40].err - s.est[40].err) ** 2); dl.push((r.est[40].logErr - s.est[40].logErr) ** 2);
      const q = new Set(r.order.slice(0, 40)); ov.push(s.order.slice(0, 40).filter((i) => q.has(i)).length / 40);
    }
    console.log(`Retest (same person, new test seed, 40 questions): standard error of one test ${Math.sqrt(mean(d) / 2).toFixed(1)} points, ${Math.sqrt(mean(dl) / 2).toFixed(2)} on the log scale; ${(100 * mean(ov)).toFixed(0)}% of questions repeat.`);
  }
  const own = mean(rows.map((r) => r.benchMs)) / 60, theirs = mean(rows.map((r) => r.candMs)) / 60;
  console.log(`(${seconds.toFixed(1)} s${cached ? `; ${cached} rows and their CPU times from the cache` : ''}; CPU time per question: benchmark ${own.toFixed(2)} ms, candidate ${theirs.toFixed(2)} ms with estimate() and predict())`);
}
if (names.length > 1) {
  console.log(`\n== Paired comparison (same learners). ${pairedNote}`);
  for (const g of [...new Set(results[names[0]].rows.map((r) => r.group))]) {
    const maps = names.map((n) => new Map(results[n].rows.filter((r) => r.group === g).map((r) => [key(r), r])));
    const keys = [...maps[0].keys()].filter((k) => maps.every((m) => m.has(k)));
    const refM = new Map(results[REF].rows.map((r) => [key(r), r]));
    const sets = maps.map((m) => keys.map((k) => m.get(k))), ref = keys.map((k) => refM.get(k));
    const sc = sets.map((s) => composite(s, ref).score);
    const best = sc.indexOf(Math.min(...sc));
    const boot = bootstrapComposites(sets, ref, makeRng('paired', g), 300);
    console.log(`${g}, ${keys.length} learners`);
    console.log(table(['candidate', 'composite', `minus ${names[best]}`, '90% range', 'P(better than it)'], names.map((n, i) => {
      const d = boot.map((b) => b[i] - b[best]);
      return [n, sc[i].toFixed(3), (sc[i] - sc[best]).toFixed(3), i === best ? '' : `${quantile(d, 0.05).toFixed(3)} to ${quantile(d, 0.95).toFixed(3)}`, i === best ? '' : mean(d.map((x) => (x < 0 ? 1 : 0))).toFixed(2)];
    })));
  }
}
if (o.json) {
  const slim = Object.fromEntries(Object.entries(results).map(([n, r]) => [n, { rows: r.rows.map(({ qMs, candMs, benchMs, learnerMs, ...x }) => x), failed: r.failed }]));
  writeFileSync(o.json, JSON.stringify({ meta: { set: o.set, runs, setting, words: openWords(o.words).hash, bench: benchHash(), candidates: Object.fromEntries(names.map((n) => [n, candidateHash(candidatePath(n))])) }, results: slim }));
  console.log(`written ${o.json}`);
}
if (names.some((n) => results[n].failed.length)) process.exitCode = 1;
