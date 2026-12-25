// node tools/feedbench/feedbench.js --feeds placeholder,two_phase [--stage screen|final] [--days 90] ...   see README.md
import { writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { LAWS } from './memory.js';
import { checkFeed, readSource } from './check.js';
import { TYPES, loadParams, loadPool, parseFeed, run } from './run.js';
import { print, summarise } from './report.js';

const HERE = dirname(fileURLToPath(import.meta.url)), ROOT = resolve(HERE, '../..');
const { values: a } = parseArgs({ options: {
  feeds: { type: 'string', multiple: true }, ref: { type: 'string' }, stage: { type: 'string', default: 'screen' }, days: { type: 'string' },
  learners: { type: 'string' }, pool: { type: 'string' }, seed: { type: 'string', default: 'tuning-1' }, jobs: { type: 'string', default: '5' },
  types: { type: 'string' }, laws: { type: 'string' }, words: { type: 'string', default: resolve(ROOT, 'data/build/words.json') },
  estimator: { type: 'string' }, set: { type: 'string', multiple: true }, unchecked: { type: 'boolean' }, out: { type: 'string' },
} });
if (!['screen', 'final'].includes(a.stage)) throw new Error('--stage is screen or final');
const screen = a.stage === 'screen';
const feeds = (a.feeds ?? ['placeholder two_phase lowest_recall random_sensible only_measure only_teach control:inside control:noise']).flatMap((x) => x.split(/\s+/)).filter(Boolean).map(parseFeed);
const params = loadParams();
for (const s of a.set ?? []) { // --set outside.transfer=0
  const [k, v] = s.split('='), [g, n] = k.split('.');
  if (params[g]?.[n] === undefined) throw new Error(`no such number: ${k}`);
  params[g][n] = JSON.parse(v);
}
const maxJobs = Number(process.env.YOMERU_MAX_JOBS || availableParallelism());
const o = {
  feeds, params, stage: a.stage, days: Number(a.days ?? (screen ? 30 : 90)), learners: Number(a.learners ?? (screen ? 45 : 90)), pool: Number(a.pool ?? (screen ? 8000 : 0)),
  seed: a.seed, jobs: Math.max(1, Math.min(maxJobs, Number(a.jobs))), types: a.types?.split(',') ?? TYPES, laws: a.laws?.split(',') ?? LAWS, words: a.words,
  ...(a.estimator ? { estimator: resolve(a.estimator) } : {}),
};
// A feed that breaks the rules is not judged: --unchecked lets an experiment through.
if (!a.unchecked) {
  const words = loadPool(a.words, 2000), estimator = await import(pathToFileURL(o.estimator ?? resolve(HERE, 'ability_fast.js')).href);
  for (const f of feeds) if (!f.label.startsWith('control:')) {
    const broken = [...readSource(f.path), ...checkFeed(await import(pathToFileURL(f.path).href), words, estimator, { options: f.options, cards: 250 }).broken];
    if (broken.length) { console.error(`${f.label} breaks the rules:\n  ${broken.join('\n  ')}`); process.exit(1); }
  }
}
const t0 = Date.now(), rows = await run(o), s = summarise(rows, feeds.map((f) => f.label), a.ref ?? feeds[0].label);
console.log(`${a.stage}, ${o.days} days${screen ? ' + 14 away + 7 back' : ''}, ${o.pool || 'all'} words, seed ${o.seed}, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
console.log(print(s, a.stage));
if (a.out) writeFileSync(a.out, JSON.stringify({ settings: { ...o, feeds: feeds.map((f) => f.label) }, summary: s, rows }));
