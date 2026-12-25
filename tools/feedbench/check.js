// Does a feed keep the promises of the interface (DESIGN.md, "How the parts fit together"), and is it fast enough?
//   node tools/feedbench/check.js placeholder [--words file.json] [--cards 1500] [--estimator engine/estimator.js]
// Without --words it uses 50,000 invented words. Exit code 1 if a promise is broken.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { createRng } from '../../engine/rng.js';
import { createScheduler } from '../../engine/fsrs.js';
import { EPOCH, DAY, TZ } from './life.js';
import { loadPool, parseFeed } from './run.js';

export function inventedWords(count = 50000) {
  const dir = mkdtempSync(join(tmpdir(), 'feedbench-')), file = join(dir, 'words.json');
  try {
    execFileSync(process.execPath, [fileURLToPath(new URL('../bench/synth_words.js', import.meta.url)), file, String(count)], { stdio: 'ignore' });
    return loadPool(file);
  } finally { rmSync(dir, { recursive: true }); }
}

/**
 * Reads the source of a feed and of what it imports: it may use engine/ only, no clock, no luck of its own, no Node modules,
 * nothing global. A feed that opens the files of the bench could look up the learner. Returns what it found.
 */
export function readSource(path, root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')) {
  const found = [], done = new Set(), engine = join(root, 'engine') + '/', start = resolve(path);
  const rules = [[/\bMath\s*\.\s*random\b/, 'Math.random'], [/\bDate\b/, 'Date'], [/\bperformance\b/, 'performance'], [/\bglobalThis\b/, 'globalThis'],
    [/\bprocess\b/, 'process'], [/\brequire\s*\(/, 'require'], [/\bimport\s*\(/, 'import()'], [/\beval\b|\bnew\s+Function\b/, 'eval'], [/\.prototype\b|__proto__/, 'prototype'], [/\binside\b\s*[.,}\]]/, 'options.inside']];
  const visit = (file) => {
    if (done.has(file)) return;
    done.add(file);
    const code = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\/|(^|\s)\/\/.*$/gm, ' ');
    for (const [re, what] of rules) if (re.test(code)) found.push(`${file.slice(root.length + 1)} uses ${what}`);
    for (const [, from] of code.matchAll(/(?:\bfrom|\bimport)\s*['"]([^'"]+)['"]/g)) {
      const to = resolve(dirname(file), from);
      if (from.startsWith('.') && file.startsWith(engine) && file.endsWith('/estimator.js')) continue; // the estimator has its own bench
      if (from.startsWith('.') && existsSync(to) && (to.startsWith(engine) || dirname(to) === dirname(start))) visit(to);
      else found.push(`${file.slice(root.length + 1)} imports ${from}`);
    }
  };
  visit(start);
  return found;
}

/** Plays `cards` cards (60 a day) with a made-up reader and returns { broken: [...], times: {...} in ms }. */
export function checkFeed(module, words, estimator, { options = {}, cards = 300, seed = 1 } = {}) {
  const broken = new Set(), N = words.length, times = { next: [], answer: [], summary: [], state: [] }, bad = (ok, text) => { if (!ok) broken.add(text); };
  const timed = (k, f) => { // processor time: the Mac may be busy with other things
    const t = process.cpuUsage(), v = f(), d = process.cpuUsage(t); (times[k] ??= []).push((d.user + d.system) / 1000); return v;
  };
  const o = { tzOffsetMinutes: TZ, seed: 1, ...options }, extra = () => ({ estimator, scheduler: createScheduler({ retention: 0.85, tzOffsetMinutes: TZ, seed: 1 }) });
  const make = () => module.createFeed({ words, rng: createRng([seed, 'check']), options: o, ...extra() });
  let f = timed('create', make), last = -1, now = EPOCH + 9 * 3600000;
  const luck = createRng([seed, 'reader']);
  const card = (c) => {
    bad(c && Number.isInteger(c.word) && c.word >= 0 && c.word < N, 'next() must give a word of the list');
    bad(['level', 'teach', 'review', 'random'].includes(c?.purpose), 'purpose must be level, teach, review or random');
    bad(c?.p >= 0 && c?.p <= 1, 'p must be between 0 and 1');
    return c;
  };
  const seen = new Set(), give = (word, known) => ({ word, known, now, ms: 6000, sentence: 's' + word, sentenceClass: 1, seenBefore: false });
  const total = (s) => {
    bad([s.known, s.lo, s.hi, s.coverage].every(Number.isFinite) && s.lo >= -1e-6 && s.lo <= s.known + 1e-6 && s.known <= s.hi + 1e-6 && s.hi <= N + 1e-6, 'summary(): 0 <= lo <= known <= hi <= words');
    bad(s.coverage >= 0 && s.coverage <= 1 + 1e-9 && typeof s.shown === 'boolean' && s.learning >= 0 && s.due >= 0, 'summary(): coverage 0 to 1, shown true or false, learning and due counts');
    return s;
  };
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  total(f.summary({ now }));
  for (let k = 0; k < cards; k++) {
    if (k % 60 === 0) now += DAY - 60 * 9000;
    const c = card(timed('next', () => f.next({ now })));
    bad(c.word !== last, 'the same word twice in a row');
    now += 9000;
    const known = luck.next() < (seen.has(c.word) ? 0.8 : Math.max(0.03, 0.9 - (1.6 * c.word) / N));
    seen.add(c.word);
    timed('answer', () => f.answer(give(c.word, known)));
    last = c.word;
    if (k % 97 === 50) {
      const s = timed('summary', () => total(f.summary({ now }))), saved = timed('state', () => f.state());
      bad(same(saved, JSON.parse(JSON.stringify(saved))), 'state() must be plain JSON');
      const g = timed('restore', () => module.restoreFeed(JSON.parse(JSON.stringify(saved)), { words, rng: createRng([seed, 'check']), options: o, ...extra() }));
      const s2 = g.summary({ now });
      bad(Math.abs(s.known - s2.known) < 1e-6 * N && s.due === s2.due, 'restoreFeed() must give the same summary');
      const a = f.next({ now }), b = g.next({ now });
      bad(same([a.word, a.purpose], [b.word, b.purpose]), 'restoreFeed() must give the same next card');
      // undo: after a wrong tap taken back, everything is as before
      const was = f.summary({ now });
      now += 5000;
      f.answer(give(a.word, false));
      timed('undo', () => f.undo());
      const is = f.summary({ now: now - 5000 });
      bad(Math.abs(was.known - is.known) < 1e-6 * N && was.due === is.due && was.learning === is.learning, 'undo() must bring the summary back');
      // a word the feed did not propose
      const own = (c.word * 7919 + 13) % N;
      if (own !== a.word) { f.answer(give(own, k % 2 === 0)); seen.add(own); last = own; total(f.summary({ now })); }
    }
  }
  // Nothing may pass from one learner to the next: two feeds played in turn give what one gives alone.
  const play = (feeds) => {
    const got = feeds.map(() => []);
    let t = EPOCH + 9 * 3600000;
    for (let k = 0; k < Math.min(80, cards); k++, t += k % 40 ? 9000 : DAY) feeds.forEach((g, j) => {
      const { word } = g.next({ now: t });
      got[j].push(word);
      g.answer({ word, known: j ? word % 2 === 0 : word % 3 > 0, now: t, ms: 6000, sentence: 's' + word, sentenceClass: 1, seenBefore: false });
    });
    return got[0];
  };
  bad(same(play([make()]), play([make(), make()])), 'a feed must not carry anything over from another learner');
  const pick = (x, q) => { const s = Float64Array.from(x).sort(); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };
  const out = {};
  for (const [k, x] of Object.entries(times)) if (x.length) out[k] = { typical: pick(x, 0.5), p95: pick(x, 0.95), most: pick(x, 1) };
  const slow = pick(times.next, 0.995);
  if (slow > 50) broken.add(`next() is slower than 50 ms in one card in 200 (${slow.toFixed(0)} ms)`);
  return { broken: [...broken], times: out };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values: a, positionals } = parseArgs({ allowPositionals: true, options: { words: { type: 'string' }, cards: { type: 'string', default: '1500' }, estimator: { type: 'string', default: fileURLToPath(new URL('../../engine/estimator.js', import.meta.url)) } } });
  const words = a.words ? loadPool(a.words) : inventedWords(), estimator = await import(pathToFileURL(resolve(a.estimator)).href);
  for (const name of positionals.length ? positionals : ['placeholder']) {
    const f = parseFeed(name), found = readSource(f.path), r = checkFeed(await import(pathToFileURL(f.path).href), words, estimator, { options: f.options, cards: Number(a.cards) });
    r.broken.push(...found);
    console.log(`${name}, ${words.length} words, ${a.cards} cards: ${r.broken.length ? 'BROKEN' : 'ok'}`);
    for (const b of r.broken) console.log('  ' + b);
    console.log('  ms, typical / 95% / most:  ' + Object.entries(r.times).map(([k, t]) => `${k} ${t.typical.toFixed(2)} / ${t.p95.toFixed(2)} / ${t.most.toFixed(1)}`).join('   '));
    if (r.broken.length) process.exitCode = 1;
  }
}
