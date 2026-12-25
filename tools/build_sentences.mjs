#!/usr/bin/env node
// The bank of real sentences: for each word of data/build/words.json, up to eight sentences people have written that show
// it in use, with the word's place, furigana for every kanji, the other words, and sound where a deck has it.
//
//   tools/heavy.sh node tools/build_sentences.mjs [--work DIR] [--no-media]
//                                                                build data/local/sentences.sqlite, media/ and the report
//   node tools/build_sentences.mjs sample SEED [N]               print a sample of the finished bank for reading by eye
//
// --work keeps the learned weights and the analysis in DIR, so that a second run takes two minutes and not ten.
// Needs Node 22 or later and about 4 GB of memory. No packages, no network. The same inputs give the same bank.
//
// Sources (all on this Mac; each row of `sent` names its own in src and ref):
//   data/raw/decks/eggrolls, data/raw/decks/kaishi      Anki decks with checked furigana and sound
//   data/raw/tatoeba                                    sentences and hand-corrected word lists (CC BY 2.0 FR)
//   ~/Documents/yomu/data/dictionaries                  rgko12, sankoku8, meikyo2, daijirin2: example sentences
//   ~/Downloads/Dictionaries, 新明解国語辞典 第八版        the same, from the Yomitan file
//   data/raw/jawiktionary                               editors' own examples, not the literary quotations
//   data/local/books                                    the user's e-books (tools/book_sentences.py); ref is "<book id>#<n>"
//
// How a sentence reaches a word:
//   1. build_sentences.sources.mjs reads every source into one shape.
//   2. build_sentences.analyser.mjs finds the dictionary words in each sentence. It learns from Tatoeba's word lists, the
//      decks' furigana and the dictionaries' examples for each reading of a shared spelling, and it must agree with
//      whatever the author of a sentence tells about it.
//   3. build_sentences.choose.mjs judges how good each sentence is for each of its words, throws out what is uncertain,
//      and picks the best few that differ from each other.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import v8 from 'node:v8';
import crypto from 'node:crypto';
import readline from 'node:readline';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import * as S from './build_sentences.sources.mjs';
import { loadJMdict, loadKanjidic, rngOf, hasKanji, hira, Lexicon, K, CONTENT, Aligner, refine, Analyzer, goldOf, HeadIndex, alignIndex, indexExample, furiExample, train, readingErrors, StageA, mergeFuri, rubyCheck } from './build_sentences.analyser.mjs';
import { Pool, sentenceFacts, scoreUse, margins, certainty, furiganaRisk, pick, isDeck, FLOOR } from './build_sentences.choose.mjs';
import { readOwn } from './build_sentences.own.mjs';
import { chooseSentence } from '../engine/sentence.js';

const VERSION = '2';
const HERE = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.dirname(HERE);
const RAW = path.join(ROOT, 'data', 'raw'), LOCAL = path.join(ROOT, 'data', 'local'), HOME = os.homedir();
const WORDS = path.join(ROOT, 'data', 'build', 'words.json');
const MORE = path.join(ROOT, 'data', 'build', 'more.json');
const ADDED = path.join(ROOT, 'data', 'build', 'sankoku.json'), OWN = path.join(LOCAL, 'sankoku_examples.jsonl');
const YOMU = path.join(HOME, 'Documents', 'yomu', 'data');
const DICTS = ['rgko12', 'sankoku8', 'meikyo2', 'daijirin2'];
const SRC = {
  jmdict: path.join(YOMU, 'raw', 'JMdict_e.gz'), kanjidic: path.join(YOMU, 'raw', 'kanjidic2.xml.gz'), names: path.join(YOMU, 'dictionaries', 'JMnedict.sqlite'),
  eggrolls: path.join(RAW, 'decks', 'eggrolls', 'eggrolls-JLPT10k-v4.apkg'), kaishi: path.join(RAW, 'decks', 'kaishi', 'Kaishi.1.5k.v2.4.3.apkg'),
  tatoeba: path.join(RAW, 'tatoeba'), online: path.join(RAW, 'online', 'sentences.jsonl'), wiktionary: path.join(RAW, 'jawiktionary', 'raw.jsonl.gz'), books: path.join(LOCAL, 'books'),
  smk8: path.join(HOME, 'Downloads', 'Dictionaries', '[Monolingual] 新明解国語辞典 第八版 (Recommended).zip'),
  ...Object.fromEntries(DICTS.map((d) => [d, path.join(YOMU, 'dictionaries', `${d}.sqlite`)])),
};
const MAX_CHARS = 60, KEEP = 24, PER_WORD = 8, CHECK = 11;
const REVEALS = [0.005, 0.05]; // hint from which a sentence is ordinary, and revealing

const argv = process.argv.slice(2), flag = (n) => argv.includes(n), value = (n) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : '');
const t0 = Date.now();
const log = (...a) => console.log(`${((Date.now() - t0) / 1000).toFixed(0).padStart(4)} s`, ...a);
const sha = (x, n = 16) => crypto.createHash('sha256').update(x).digest('hex').slice(0, n);
const pc = (a, b, d = 1) => (b ? `${(100 * a / b).toFixed(d)}%` : '-');
const others = (u, w) => u.r.ws.filter((y) => y.kind <= 2 && !y.helper && y.id !== w.id && y.s !== u.x.s);
const dot = (t) => (/[。．！？!?…」』）)]$/.test(t) ? t : `${t}。`);

if (argv[0] === 'sample') sample(+(argv[1] || 1), +(argv[2] || 100));
else if (v8.getHeapStatistics().heap_size_limit < 5.5e9) {
  const r = spawnSync(process.execPath, ['--max-old-space-size=8500', '--disable-warning=ExperimentalWarning', fileURLToPath(import.meta.url), ...argv], { stdio: 'inherit' });
  process.exitCode = r.status ?? 1;
} else await build();

// ---------------------------------------------------------------- build

async function build() {
  const missing = Object.entries(SRC).filter(([, p]) => !fs.existsSync(p)).map(([k]) => k);
  if (missing.some((k) => ['jmdict', 'kanjidic', 'eggrolls', 'kaishi', 'tatoeba'].includes(k))) throw new Error(`missing sources: ${missing.join(', ')}`);
  if (missing.length) log('left out, not on this Mac:', missing.join(', '));
  const has = (k) => !missing.includes(k);
  const work = value('--work') || fs.mkdtempSync(path.join(os.tmpdir(), 'yomeru-sentences-'));
  fs.mkdirSync(work, { recursive: true });
  const bytes = fs.readFileSync(WORDS), words = JSON.parse(bytes).words.filter((w) => !w.far); // far: too rare to look for sentences
  log(`${words.length} words (${sha(bytes)})`);

  const jm = loadJMdict(SRC.jmdict), kd = loadKanjidic(SRC.kanjidic);
  // The words that tools/add_sankoku.py added; those that JMdict lacks get an entry like JMdict's
  const added = fs.existsSync(ADDED) ? JSON.parse(fs.readFileSync(ADDED, 'utf8')) : {}, listed = new Set(jm.map((e) => e.seq));
  const more = fs.existsSync(MORE) ? JSON.parse(fs.readFileSync(MORE, 'utf8')) : {}; // of tools/add_more.py
  for (const id in more) added[id] = [0, more[id].pos];
  for (const w of words) {
    if (!added[w.id]) continue;
    w.added = true;
    const seq = +w.id.split('|')[0];
    if (!listed.has(seq)) jm.push({ seq, k: w.w === w.r ? [] : [{ t: w.w, inf: [], pri: [] }], r: [{ t: w.r, inf: [], pri: [], restr: [] }], s: [{ pos: added[w.id][1], misc: [], field: [], gloss: [], stagk: [], stagr: [] }] });
  }
  const lex = new Lexicon(jm), heads = new HeadIndex(jm), al = new Aligner(kd), an = new Analyzer(lex);
  const decks = [S.readKaishi(SRC.kaishi), S.readEggrolls(SRC.eggrolls)];
  const tatoeba = S.readTatoeba(SRC.tatoeba);
  log(`${jm.length} JMdict entries, ${lex.seq.length} written forms, ${tatoeba.length} Tatoeba sentences`);
  const books = has('books') && fs.existsSync(path.join(SRC.books, 'sentences.jsonl')) ? S.readBooks(SRC.books) : null;
  if (books) log(`${books.items.length} sentences from ${books.names.size} e-books`); else if (has('books')) missing.push('books');
  const accuracy = learn({ an, lex, heads, al, words, decks, tatoeba, books, has, work });
  log('analyser:', accuracy.text);

  const pool = new Pool({ lex, an, al, words, kd, surnames: has('names') ? S.readSurnames(SRC.names, words) : new Set(), isPersonOrPlace: has('names') ? S.nameLookup(SRC.names) : undefined });
  const stage = new StageA({ an, lex, heads, al });
  const school = S.halfKana(words, (t) => lex.map.has(t));
  const fromDict = (d) => S.readYomuDict(SRC[d], d, words).filter((it) => d !== 'rgko12' || !S.hasHalfKana(it.text, school));
  const sources = [() => decks[0].items, () => decks[1].items, ...DICTS.filter((d) => has(d) && d !== 'sankoku8').map((d) => () => fromDict(d)), has('smk8') && (() => S.readSmk(SRC.smk8, words)), has('wiktionary') && (() => S.readWiktionary(SRC.wiktionary, words)), books && (() => books.items), () => tatoeba, fs.existsSync(SRC.online) && (() => S.readOnline(SRC.online))].filter(Boolean);

  const own = readOwn(OWN, { stage, pool, al, max: MAX_CHARS });
  log('三省堂:', JSON.stringify(own.count), `${own.uses.size} words`);
  if (flag('--own-only')) { for (const [, l] of [...own.uses].filter((_, i) => i % 1500 === 7)) for (const u of l) console.log(JSON.stringify([u.r.furi, u.x.surf, u.def, u.frag])); return; }

  // Every sentence, every word in it: keep the most promising uses of each word
  const cands = new Map(words.map((w) => [w.id, []])), seen = new Map(), stats = {};
  const inSentence = []; // pool words of every usable sentence, for counting which words go together
  const order = (p, q) => p.frag - q.frag || p.old - q.old || q.q - p.q;
  for await (const r of analysed(stage, sources, words, work, accuracy.key, books)) {
    const st = stats[r.src] ||= { read: 0, usable: 0, sentences: 0 };
    st.read++;
    const key = r.text.replace(/[。、\s]/g, '');
    if (seen.has(key)) { const o = seen.get(key); if (o && !o.audio && r.audio && o.text === r.text) o.audio = r.audio; continue; }
    seen.set(key, null);
    const ws = pool.wordsOf(r), f = sentenceFacts(r, ws, pool);
    if (!f || r.furi.some(([a, b]) => hasKanji(a) && !/^[ぁ-ゖー]+$/.test(b))) continue;
    st.usable++; if (f.sent) st.sentences++;
    r.ws = ws;
    inSentence.push(Int32Array.from(new Set(ws.filter((x) => x.w && !x.helper).map((x) => x.w.idx))));
    const idx = r.idx && new Map(r.idx.map((x) => [x[0], x]));
    let kept = false;
    for (const x of ws) {
      if (x.kind !== 0 || !x.exact || x.helper || x.lx < 0) continue;
      if (!x.w.okRead.has(hira(lex.read[x.lx])) && !x.w.kata) continue;
      const it = idx ? idx.get(x.s) : null, s = scoreUse(r, f, ws, x, it, pool);
      if (!s) continue;
      const a = cands.get(x.w.id);
      kept = true;
      a.push({ r, x, it, q: s.q, why: s.why, headed: s.headed, frag: f.sent ? 0 : 1, old: r.era === 'older' ? 1 : 0 });
      if (isDeck(r)) seen.set(key, r); // only decks have sound that a repeat could add
      if (a.length > KEEP * 1.3) { a.sort(order); a.length = KEEP; }
    }
    if (kept) { r.packed = JSON.stringify(r.toks); r.toks = null; } // a fraction of the memory; opened again when looked at
  }
  seen.clear();
  for (const a of cands.values()) if (a.length > KEEP) { a.sort(order); a.length = KEEP; }
  log('read:', Object.entries(stats).map(([k, v]) => `${k} ${v.usable}/${v.read}`).join(', '));

  // Second look at the best: is it this word, and are the furigana right?
  const known = knownMargins(work, accuracy.key), uses = [];
  for (const w of words) {
    for (const u of own.uses.get(w.id) || []) uses.push({ w, u });
    const a = cands.get(w.id).sort(order), sure = [], maybe = [];
    cands.delete(w.id); // frees what is not chosen
    for (const u of a) {
      if (sure.length >= CHECK || (u.frag && sure.length && !sure[0].frag)) break;
      if (u.old && sure.filter((v) => !v.old && !v.frag).length >= 5) break;
      const r = u.r;
      if (r.packed) { r.toks = JSON.parse(r.packed); r.packed = null; }
      if (!r.margin && (!isDeck(r) || w.otherWord)) r.margin = known.get(r) || known.add(r, margins(an, dot(r.text), r.toks));
      const c = certainty(u, pool);
      if (!c) continue;
      const risk = furiganaRisk(r, u.x, pool);
      if (risk > 0.3) continue;
      u.q *= (1 - risk) ** 1.5 * (c === 2 ? 1 : 0.5);
      if (u.q < FLOOR || !pool.cutFuri(r, u.x)) continue;
      (c === 2 ? sure : maybe).push(u);
    }
    const whole = (l) => l.filter((u) => !u.frag), part = (l) => l.filter((u) => u.frag);
    // A phrase is used only when there is no whole sentence; an uncertain use only when there is no certain one; books of
    // before about 1970 only when there are fewer than three good modern sentences.
    for (const l of [whole(sure), whole(maybe), part(sure), part(maybe)]) {
      let p = pick(l.filter((u) => !u.old), { max: PER_WORD });
      if (p.length < 3) p = pick(l.filter((u) => u.old), { max: PER_WORD, have: p });
      if (p.length) { for (const u of p) uses.push({ w, u }); break; }
    }
  }
  // A sentence chosen for two words can have its furigana joined for one (誕生日) across the other (日): the other goes.
  const cutAt = (r, v) => { let at = 0; for (const [t, y] of r.furi) { if (v === at || (!y && v > at && v < at + t.length)) return true; at += t.length; } return v === at; };
  let kept = 0;
  for (const it of uses) if (cutAt(it.u.r, it.u.x.s) && cutAt(it.u.r, it.u.x.e)) uses[kept++] = it;
  uses.length = kept;
  log(`checked ${known.close()} sentences again; ${uses.length} uses chosen`);
  addHints(uses, inSentence, words.length);
  const media = flag('--no-media') ? null : extractMedia(uses, words, decks);
  for (const d of decks) d.close();
  if (media) log(`${media.files} sound files, ${(media.bytes / 1e6).toFixed(0)} MB; ${media.words.length} words and ${media.sentences.size} sentences have sound`);
  const bank = write({ uses, media, words, wordsSha: sha(bytes), accuracy, books });
  log(`wrote ${bank.sent} sentences, ${bank.use} uses`);
  report({ words, uses: uses.filter((y) => !y.u.own), stats, accuracy, media, pool, missing, books, wordsSha: sha(bytes) });
  log('report written');
  if (!value('--work')) fs.rmSync(work, { recursive: true, force: true });
}

// ---------------------------------------------------------------- learning

// The weights are learned from sentences whose words or readings a person has marked, and measured on others kept aside.
function learn({ an, lex, heads, al, words, decks, tatoeba, books, has, work }) {
  const kept = (id) => id % 20 === 7; // Tatoeba sentences kept aside
  // Word frequency: counts in Tatoeba's word lists, and the pool's Zipf values
  const count = new Map();
  let total = 0;
  for (const s of tatoeba) {
    if (!s.idx || kept(s.id)) continue;
    for (const t of alignIndex(s.text, s.idx, heads).toks) { if (!t.seqs.length) continue; total++; for (const q of t.seqs) count.set(q, (count.get(q) || 0) + (t.seqs.length === 1 ? 1 : 0.3 / t.seqs.length)); }
  }
  const zipf = new Map(words.map((w) => [+w.id.split('|')[0], w.z]));
  an.setPrior((q) => (count.get(q) || 0) + (zipf.has(q) ? 0.6 * 10 ** (zipf.get(q) - 3) * total / 1e6 : 0), total);
  const shared = an.markShared();

  const rnd = rngOf(3), seen = new Set(), sets = { index: [], deck: [], reading: [], school: [], book: [] }, test = { index: [], deck: [], kaishi: [], reading: [], book: [] };
  for (const s of tatoeba) { if (!s.idx || s.text.length > MAX_CHARS) continue; const ex = indexExample({ text: s.text, idx: [s.idx] }, heads, lex); if (kept(s.id)) test.index.push(ex); else if (!ex.missed && rnd() < 0.4) sets.index.push(ex); }
  const entries = (form, reading) => (heads.byForm.get(form) || []).filter((q) => heads.entry.get(q).r.some((r) => hira(r.t) === hira(reading)));
  const closed = (segs) => { const t = segs.map((x) => x[0]).join(''); return dot(t) === t ? segs : [...segs, ['。', '']]; };
  for (const it of decks[1].items) { if (seen.has(it.text)) continue; seen.add(it.text); const q = it.head && !it.head.affix ? entries(it.head.form, it.head.reading) : []; const ex = furiExample(closed(refine(it.segs, al)), q.length ? [it.head.s, it.head.e] : null, q); (+it.ref.split('#')[0] % 10 === 3 ? test.deck : sets.deck).push(ex); }
  for (const it of decks[0].items) if (!seen.has(it.text)) { seen.add(it.text); test.kaishi.push(furiExample(closed(refine(it.segs, al)), null, [])); }
  // Dictionaries give examples under each reading of a shared spelling: 辛い under からい and under つらい
  const inPool = new Set(words.map((w) => w.w)), wanted = [], asked = new Set();
  for (const g of shared) for (const i of g) { const f = lex.form[i], k = `${f}|${hira(lex.read[i])}`; if ((!hasKanji(f) && !inPool.has(f)) || asked.has(k)) continue; asked.add(k); wanted.push({ id: k, w: f, r: lex.read[i], rs: [] }); }
  for (const d of DICTS.filter(has)) for (const it of S.readYomuDict(SRC[d], d, wanted)) {
    if (it.text.length > MAX_CHARS || it.head.s < 0 || (it.head.amb && !hasKanji(it.head.form))) continue;
    const q = entries(it.head.form, it.head.reading); if (!q.length) continue;
    (parseInt(sha(it.src + it.ref, 6), 16) % 10 === 3 ? test.reading : sets.reading).push({ text: dot(it.text), marks: [{ s: it.head.s, e: it.head.s + 1, seqs: new Set(q) }], gold: null, rubies: it.rubies });
  }
  if (has('rgko12')) for (const it of S.readYomuDict(SRC.rgko12, 'rgko12', words)) { if (it.text.length > MAX_CHARS || seen.has(it.text)) continue; seen.add(it.text); sets.school.push({ text: dot(it.text), marks: it.head.s >= 0 && !it.head.amb ? [{ s: it.head.s, e: it.head.s + 1, seqs: new Set([+it.head.id.split('|')[0]]) }] : [], gold: null, rubies: it.rubies }); }

  // Publishers print furigana where a reading is hard or unusual: exactly the cases to learn from
  if (books) for (const it of books.items) if (it.rubies.length && it.text.length <= MAX_CHARS) { const h = parseInt(sha(it.ref, 6), 16) % 20; if (h === 3) test.book.push(it); else if (h < 13) sets.book.push({ text: dot(it.text), marks: [], gold: null, rubies: it.rubies }); }

  const key = sha(JSON.stringify([VERSION, fs.readFileSync(path.join(HERE, 'build_sentences.analyser.mjs'), 'utf8'), words.map((w) => [w.id, w.r, w.z]), Object.values(SRC).map((p) => (fs.existsSync(p) && !fs.statSync(p).isDirectory() ? fs.statSync(p).size : 0)), sets.book.length]));
  const file = path.join(work, `weights-${key}.bin`), nums = path.join(work, `accuracy-${key}.json`);
  if (fs.existsSync(file) && fs.existsSync(nums)) { an.w = new Float32Array(fs.readFileSync(file).buffer.slice(0)); return { ...JSON.parse(fs.readFileSync(nums)), key }; }
  log(`learning from ${sets.index.length} word lists, ${sets.deck.length} deck sentences, ${sets.reading.length} dictionary examples of shared spellings, ${sets.school.length} school dictionary examples, ${sets.book.length} book sentences with printed furigana`);
  train(an, [...sets.index, ...sets.deck, ...sets.deck, ...sets.deck, ...sets.reading, ...sets.reading, ...sets.school, ...sets.book], { epochs: 3, rate: 0.3, log });

  let right = 0, n = 0;
  for (const ex of test.index) { const at = new Map(an.decode(ex.text).tokens.map((t) => [t.s, t])); for (const m of ex.marks) { const f = lex.bySeq.get([...m.seqs][0]); if (!f || !CONTENT.has(lex.cat[f[0]])) continue; n++; const t = at.get(m.s); if (t && m.seqs.has(t.seq)) right++; } }
  const readings = (list) => { let runs = 0, bad = 0; for (const ex of list) { runs += ex.segs.filter((s) => s[1]).length; bad += readingErrors(an.decode(ex.text).tokens, ex.gold); } return [bad, runs]; };
  let hom = 0; for (const ex of test.reading) { const t = an.decode(ex.text).tokens.find((x) => x.s === ex.marks[0].s); if (t && ex.marks[0].seqs.has(t.seq)) hom++; }
  let printed = 0, wrong = 0;
  for (const it of test.book) { const text = dot(it.text), T = an.decode(text).tokens; printed += it.rubies.length; wrong += T.filter((t) => t.read !== null && rubyCheck(text, t, it.rubies) < 0).length + it.rubies.filter(([a]) => T.some((t) => t.read === null && t.s <= a && t.e > a)).length; }
  const out = { index: [right, n], deck: readings(test.deck), kaishi: readings(test.kaishi), shared: [hom, test.reading.length], book: [wrong, printed] };
  const pct = ([a, b]) => pc(a, b);
  out.text = `on sentences kept aside, ${pct(out.index)} of ${n} content words agree with Tatoeba's word lists; wrong readings: ${pct(out.deck)} of ${out.deck[1]} kanji runs in the deck, ${pct(out.kaishi)} of ${out.kaishi[1]} in Kaishi, ${pct(out.book)} of ${out.book[1]} furigana printed in books (names and hard words); the right one of several words with one spelling in ${pct(out.shared)} of ${out.shared[1]} dictionary examples`;
  fs.writeFileSync(file, Buffer.from(an.w.buffer)); fs.writeFileSync(nums, JSON.stringify(out));
  return { ...out, key };
}

// Every source sentence with its tokens and furigana, from the cache when there is one
async function* analysed(stage, sources, words, work, weights, books) {
  const key = sha(JSON.stringify([weights, fs.readFileSync(path.join(HERE, 'build_sentences.sources.mjs'), 'utf8'), words.map((w) => [w.id, w.r, w.rs, w.segs]), books ? books.items.length : 0, fs.existsSync(SRC.online) ? fs.statSync(SRC.online).size : 0]));
  const file = path.join(work, `analysis-${key}.jsonl`);
  if (fs.existsSync(file)) { for await (const line of readline.createInterface({ input: fs.createReadStream(file) })) yield JSON.parse(line); return; }
  // A run that was cut off goes on after the last whole line it had written.
  const part = `${file}.part`;
  let last = null;
  if (value('--work') && fs.existsSync(part)) {
    const fd = fs.openSync(part, 'r+'), size = fs.fstatSync(fd).size, tail = Buffer.alloc(Math.min(size, 1 << 20));
    fs.readSync(fd, tail, 0, tail.length, size - tail.length);
    fs.ftruncateSync(fd, size - tail.length + tail.lastIndexOf(10) + 1);
    fs.closeSync(fd);
    let n = 0;
    for await (const line of readline.createInterface({ input: fs.createReadStream(part) })) { const r = JSON.parse(line); last = [r.src, r.ref, r.text]; n++; yield r; }
    log(`going on after ${n} sentences analysed before`);
  }
  const out = value('--work') ? fs.createWriteStream(part, { flags: last ? 'a' : 'w' }) : null;
  for (const read of sources) for (const it of read()) {
    if (last) { if (it.src === last[0] && it.ref === last[1] && it.text === last[2]) last = null; continue; }
    if (it.text.length > MAX_CHARS || it.text.length < 2) continue;
    stage.an.names = it.src === 'book' ? books.names.get(it.ref.split('#')[0]) : null;
    const a = stage.run(it);
    if (!a) continue;
    const r = {
      src: it.src, ref: it.ref, text: it.text, sure: a.sure, furi: mergeFuri(a.furi), head: it.head, sense: it.sense, audio: it.audio, owner: it.owner, rec: it.recorded, note: it.note, rubies: it.rubies, ...(it.src === 'book' ? { era: it.era, talk: it.talk, dep: it.dep, adult: it.adult } : {}),
      toks: a.tokens.map((x) => [x.s, x.e, x.seq, x.lex, x.cat, x.fin, x.read, a.flagged.has(x.s) ? 1 : 0, x.stem, x.loose ? 1 : 0]),
      idx: a.idx ? a.idx.toks.map((x) => [x.s, x.e, x.sense, x.good ? 1 : 0, x.reading, x.seqs.length]) : null,
    };
    if (out && !out.write(`${JSON.stringify(r)}\n`)) await new Promise((k) => out.once('drain', k));
    yield r;
  }
  if (last) throw new Error(`${part}: its last sentence is in no source`);
  if (out) { await new Promise((k) => out.end(k)); fs.renameSync(part, file); }
}

// The second look costs a few minutes; with --work it is remembered as well.
function knownMargins(work, key) {
  const file = path.join(work, `margins-${key}.jsonl`), old = new Map(), fresh = [];
  let n = 0;
  if (fs.existsSync(file)) for (const l of fs.readFileSync(file, 'utf8').split('\n')) if (l) { const [t, m] = JSON.parse(l); old.set(t, m); }
  return {
    get(r) {
      const m = old.get(r.text);
      if (!m) return null;
      const at = new Map(m.map(([s, e, seq, read, word]) => [s, { e, seq, read, word }]));
      if (r.toks.some((t) => t[4] !== K.PUNCT && !(at.has(t[0]) && at.get(t[0]).e === t[1] && at.get(t[0]).seq === t[2]))) return null;
      n++;
      return at;
    },
    add(r, m) { n++; if (value('--work')) fresh.push(JSON.stringify([r.text, r.toks.filter((t) => m.has(t[0])).map((t) => [t[0], t[1], t[2], +m.get(t[0]).read.toFixed(2), +m.get(t[0]).word.toFixed(2)])])); return m; },
    close() { if (fresh.length) fs.appendFileSync(file, `${fresh.join('\n')}\n`); return n; },
  };
}

// ---------------------------------------------------------------- how much does the rest of the sentence give away?

// hint: among other sentences that hold the most telling neighbour, how much more often this word appears than usual
// (傘 -> さす). class: 0 gives little away, 1 ordinary, 2 revealing. A rough sign: it sees which words keep company, not
// what a sentence means.
function addHints(uses, sentences, n) {
  const need = new Map(), total = new Int32Array(n);
  for (const { w, u } of uses) for (const y of u.r.ws) if (y.w && !y.helper && y.w !== w) { let m = need.get(y.w.idx); if (!m) need.set(y.w.idx, m = new Map()); m.set(w.idx, 0); }
  for (const list of sentences) for (const a of list) { total[a]++; const m = need.get(a); if (m) for (const b of list) if (b !== a && m.has(b)) m.set(b, m.get(b) + 1); }
  for (const { w, u } of uses) {
    let h = 0;
    for (const y of u.r.ws) if (y.w && !y.helper && y.w !== w) h = Math.max(h, (need.get(y.w.idx).get(w.idx) - 1) / (total[y.w.idx] - 1 + 10) - total[w.idx] / sentences.length);
    u.hint = h; u.cls = h < REVEALS[0] ? 0 : h < REVEALS[1] ? 1 : 2;
  }
}

// ---------------------------------------------------------------- sound

// Files are named by their content, so no name from a deck is ever used as a path and unchanged files stay in place.
function extractMedia(uses, words, decks) {
  const dir = path.join(LOCAL, 'media');
  fs.mkdirSync(dir, { recursive: true });
  const from = { kaishi: decks[0], eggrolls: decks[1] }, done = new Map(), counted = new Set(), sentences = new Map(), wordRows = [];
  let bytes = 0;
  const save = (src, name) => {
    if (!name || !from[src]) return '';
    const k = `${src}\t${name}`;
    if (done.has(k)) return done.get(k);
    const b = from[src].get(name);
    const ext = !b || b.length < 200 || b.length > 5e6 ? '' : b.toString('latin1', 0, 3) === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0) ? 'mp3' : b.toString('latin1', 0, 4) === 'OggS' ? 'ogg' : b.toString('latin1', 0, 4) === 'RIFF' ? 'wav' : b.toString('latin1', 4, 8) === 'ftyp' ? 'm4a' : '';
    const file = ext ? `${sha(b, 20)}.${ext}` : '';
    if (file) { const p = path.join(dir, file); if (!fs.existsSync(p) || fs.statSync(p).size !== b.length) { fs.writeFileSync(`${p}.part`, b); fs.renameSync(`${p}.part`, p); } if (!counted.has(file)) { counted.add(file); bytes += b.length; } }
    done.set(k, file);
    return file;
  };
  for (const { u } of uses) if (isDeck(u.r) && u.r.audio && !sentences.has(u.r)) { const f = save(u.r.src, u.r.audio); if (f) sentences.set(u.r, f); }
  const sound = new Map();
  for (const src of ['eggrolls', 'kaishi']) for (const w of from[src].words) if (w.audio) { const k = `${w.form}|${hira(w.reading)}`; if (!sound.has(k)) sound.set(k, [src, w.audio]); }
  for (const w of words) { const s = sound.get(`${w.w}|${hira(w.r)}`); if (!s) continue; const f = save(...s); if (f) wordRows.push([w.id, f, s[0]]); }
  const keep = new Set(done.values());
  for (const f of fs.readdirSync(dir)) if (/^[0-9a-f]{20}\.(?:mp3|ogg|wav|m4a)(?:\.part)?$/.test(f) && !keep.has(f)) fs.rmSync(path.join(dir, f));
  return { files: counted.size, bytes, sentences, words: wordRows };
}

// ---------------------------------------------------------------- the database

function write({ uses, media, words, wordsSha, accuracy, books }) {
  fs.mkdirSync(LOCAL, { recursive: true });
  const file = path.join(LOCAL, 'sentences.sqlite'), tmp = `${file}.part`;
  for (const f of [tmp, `${tmp}-journal`]) fs.rmSync(f, { force: true });
  const db = new DatabaseSync(tmp);
  db.exec(`pragma journal_mode = off; pragma synchronous = off;
    create table sent(id integer primary key, text text not null, furi text not null, src text not null, ref text not null, audio text, chars integer not null, fragment integer not null, toks text not null, adult integer not null);
    create table use(word_id text not null, sent_id integer not null references sent(id), start integer not null, len integer not null, form text not null, q real not null, others text not null, hint real not null, class integer not null, own text); -- own: the meaning in 三省堂 that this example of its stands under
    create table audio(word_id text not null, file text not null, src text not null);
    create table book(id text primary key, title text not null, author text not null, era text not null);
    create table meta(key text primary key, value text not null);
    begin`);
  const addSent = db.prepare('insert into sent values (?,?,?,?,?,?,?,?,?,?)'), addUse = db.prepare('insert into use values (?,?,?,?,?,?,?,?,?,?)'), addAudio = db.prepare('insert into audio values (?,?,?)'), addMeta = db.prepare('insert into meta values (?,?)');
  const ids = new Map();
  for (const { w, u } of uses) {
    const r = u.r, x = u.x;
    if (!ids.has(r)) {
      ids.set(r, ids.size + 1);
      const toks = r.ws.filter((y) => y.kind !== 4 || hasKanji(y.surf)).map((y) => (y.id ? [y.s, y.e - y.s, y.id, y.helper ? 4 : y.kind, ...(y.helper ? [-7] : [])] : [y.s, y.e - y.s, '', y.kind, +y.b.toFixed(1)]));
      if (r.furi.map((s) => s[0]).join('') !== r.text || r.furi.some(([a, b]) => hasKanji(a) && !b)) throw new Error(`furigana do not fit: ${r.text}`);
      addSent.run(ids.get(r), r.text, JSON.stringify(r.furi), r.src, r.ref, (media && media.sentences.get(r)) || null, r.text.length, u.frag, JSON.stringify(toks), r.adult);
    }
    const others = [...new Set(r.ws.filter((y) => y.id && !y.helper && y.id !== w.id).map((y) => y.id))];
    addUse.run(w.id, ids.get(r), x.s, x.e - x.s, r.text.slice(x.s, x.e), +Math.min(1, u.q).toFixed(3), JSON.stringify(others), +u.hint.toFixed(3), u.cls, u.own ? u.def : null);
  }
  if (media) for (const a of media.words) addAudio.run(...a);
  if (books) { const used = new Set([...ids.keys()].filter((r) => r.src === 'book').map((r) => r.ref.split('#')[0])), add = db.prepare('insert into book values (?,?,?,?)'); for (const b of books.list) if (used.has(b.id)) add.run(b.id, b.title, b.author, b.era); }
  for (const [k, v] of Object.entries({ version: VERSION, words_sha256_16: wordsSha, words: words.length, uses: uses.length, sentences: ids.size, analyser: accuracy.text, toks: '[start, length, word id, kind, difficulty]; kind 0 pool word, 1 pool word in other kanji, 2 other word, 3 name, 4 grammar, affix or number', class: '0 gives little away, 1 ordinary, 2 revealing' })) addMeta.run(k, String(v));
  db.exec('commit; create index use_word on use(word_id, q desc); create index use_sent on use(sent_id); create index audio_word on audio(word_id); analyze;');
  const check = db.prepare('pragma integrity_check').get().integrity_check;
  db.close();
  if (check !== 'ok') throw new Error(`database check: ${check}`);
  fs.renameSync(tmp, file);
  return { sent: ids.size, use: uses.length };
}

// ---------------------------------------------------------------- report

function report({ words, uses, stats, accuracy, media, pool, missing, books, wordsSha }) {
  const by = new Map();
  for (const { w, u } of uses) { const a = by.get(w.id) || []; a.push(u); by.set(w.id, a); }
  const L = [];
  const row = (...c) => L.push(`| ${c.join(' | ')} |`);
  const cover = (name, list) => {
    let one = 0, three = 0, part = 0, none = 0;
    for (const w of list) { const a = by.get(w.id) || [], n = a.filter((u) => !u.frag).length; if (n) one++; if (n >= 3) three++; if (!n && a.length) part++; if (!a.length) none++; }
    row(name, list.length, pc(one, list.length), pc(three, list.length), pc(part, list.length), pc(none, list.length));
  };
  const sents = new Set(uses.map(({ u }) => u.r));
  L.push('# Sentence bank report', '', `Made by \`tools/build_sentences.mjs\` for the word list with sha256 ${wordsSha}. All numbers are printed by the build except the reading by eye, which was counted by hand.`, '');
  L.push(`${sents.size} different sentences, ${uses.length} uses (a word marked in a sentence), ${(uses.length / by.size).toFixed(1)} per word that has any.`, '');
  if (missing.length) L.push(`**Left out because the file was not found: ${missing.join(', ')}.**`, '');
  L.push('## How many words have a sentence', '', '"Phrase only" means no whole sentence was found, only something like 経験を積む. Such a use has `fragment = 1`.', '');
  row('words', 'number', '1 or more sentences', '3 or more', 'phrase only', 'nothing'); row('---', '---', '---', '---', '---', '---');
  cover('all', words); cover('rank 1 to 5,000', words.filter((w) => w.rank <= 5000));
  ['初級前半', '初級後半', '中級前半', '中級後半', '上級前半', '上級後半'].forEach((n, i) => cover(`lv ${i + 1} ${n}`, words.filter((w) => w.lv === i + 1)));
  cover('spellings read in more than one way', words.filter((w) => w.otherReading));
  const nothing = words.filter((w) => !by.has(w.id));
  L.push('', `The ${nothing.length} words with nothing begin, by usefulness: ${nothing.slice(0, 80).map((w) => w.w).join(' ')}`, '');

  L.push('## Can the other words be read?', '', 'Simulated readers who know the N easiest words by `b`. For the next fifth of the list (N to 1.2 N), the words they would learn next: is there a whole sentence in which they can read every other word?', '');
  row('reader knows', 'words just beyond', 'every other listed word known', 'and every unlisted word probably known', 'at most one unknown', 'a sentence at all'); row('---', '---', '---', '---', '---', '---');
  const byB = [...words].sort((a, b) => a.b - b.b);
  const levels = [500, 1500, 4000, 9000, 15000];
  for (const n of levels) {
    const edge = byB[n - 1].b, next = byB.slice(n, Math.round(n * 1.2));
    let a = 0, b = 0, c = 0, d = 0;
    for (const w of next) {
      const u = (by.get(w.id) || []).filter((x) => !x.frag);
      const hidden = u.map((x) => { const o = others(x, w); return [o.filter((y) => y.id && y.b > edge).length, o.filter((y) => y.b > edge).length]; });
      if (hidden.some((h) => !h[0])) a++; if (hidden.some((h) => !h[1])) b++; if (hidden.some((h) => h[1] <= 1)) c++; if (u.length) d++;
    }
    row(n, next.length, pc(a, next.length), pc(b, next.length), pc(c, next.length), pc(d, next.length));
  }
  L.push('', 'Real people know some harder words and miss some easier ones. The same test with readers for whom P(know) = sigmoid(1.2 x (level - b)), 20 readers per level, sentences picked by `chooseSentence`:', '');
  row('level (words known on average)', 'words just beyond', 'has a sentence with every other listed word known', 'the one picked has', 'unknown words in the one picked'); row('---', '---', '---', '---', '---');
  for (const n of levels) {
    const at = byB[n - 1].b, p = (b) => 1 / (1 + Math.exp(-1.2 * (at - b)));
    const rnd = rngOf(1000 + n), next = byB.slice(n, Math.round(n * 1.2));
    let known = 0; for (const w of words) known += p(w.b);
    let any = 0, picked = 0, miss = 0, total = 0;
    for (let k = 0; k < 20; k++) {
      const know = new Map(), knows = (w) => { if (!know.has(w.id)) know.set(w.id, rnd() < p(w.b)); return know.get(w.id); };
      for (const w of next) {
        const u = (by.get(w.id) || []).filter((x) => !x.frag);
        if (!u.length) continue;
        total++;
        const gaps = u.map((x) => others(x, w).filter((y) => y.id && !knows(y.w)).length);
        if (gaps.includes(0)) any++;
        const rows = u.map((x, i) => ({ sent_id: i, q: x.q, chars: x.r.text.length, fragment: 0, others: [...new Set(others(x, w).filter((y) => y.id).map((y) => y.id))] }));
        const c = chooseSentence({ uses: rows, pKnow: (id) => p(pool.byId.get(id).b), rng: null });
        if (!gaps[c.sent_id]) picked++;
        miss += gaps[c.sent_id];
      }
    }
    row(Math.round(known), next.length, pc(any, total), pc(picked, total), (miss / total).toFixed(2));
  }

  L.push('', '## Sources', ''); row('source', 'sentences read', 'usable', 'whole sentences', 'chosen uses', 'of them phrases'); row('---', '---', '---', '---', '---', '---');
  for (const [k, v] of Object.entries(stats)) { const u = uses.filter((x) => x.u.r.src === k); row(k, v.read, v.usable, v.sentences, u.length, u.filter((x) => x.u.frag).length); }
  L.push('', 'Repeats of the same text count once, for the first source in this order.', '');
  if (media) L.push(`Sound: ${media.words.length} words and ${media.sentences.size} sentences, ${media.files} files, ${(media.bytes / 1e6).toFixed(0)} MB in \`data/local/media\`. Word sound is recorded speech. In the eggrolls deck the sentences are read by a speech program (VOICEPEAK), in Kaishi most by people.`, '');
  const len = uses.map(({ u }) => u.r.text.length).sort((a, b) => a - b);
  L.push('## The chosen sentences', '', `Length: middle half ${len[len.length >> 2]} to ${len[(3 * len.length) >> 2]} characters, median ${len[len.length >> 1]}; ${pc(len.filter((x) => x >= 8 && x <= 35).length, len.length)} have 8 to 35. Median q ${uses.map(({ u }) => u.q).sort((a, b) => a - b)[uses.length >> 1].toFixed(2)}.`, '');
  const cls = [0, 1, 2].map((c) => uses.filter(({ u }) => u.cls === c).length), adult = [...sents].filter((r) => r.adult).length;
  L.push(`How much the other words give away (\`class\`): little ${pc(cls[0], uses.length)}, ordinary ${pc(cls[1], uses.length)}, revealing ${pc(cls[2], uses.length)}. ${pc(words.filter((w) => (by.get(w.id) || []).some((u) => u.cls === 0)).length, by.size)} of the words with a sentence have one that gives little away. This is a rough sign: it counts which words keep company, and does not understand the sentence.`, '');
  L.push(`${adult} sentences (${pc(adult, sents.size)}) have sexual or violent words, insults or old slurs and carry \`adult = 1\`. They are kept because the user, an adult, asked for no filter; nothing sexual about children or teenagers is taken from any source.`, '');
  if (books) { const u = uses.filter(({ u: x }) => x.r.src === 'book'), old = u.filter(({ u: x }) => x.old).length, n = new Map(); for (const { u: x } of u) { const k = x.r.ref.split('#')[0]; n.set(k, (n.get(k) || 0) + 1); } L.push(`Books: ${u.length} uses from ${n.size} books, ${old} of them from older ones (only for words with fewer than three good modern sentences). At most two uses of a word come from one book.`, ''); }
  L.push('## The analyser', '', `Checked on sentences it had not learned from: ${accuracy.text}. Many of the "wrong" readings are other correct ones (明日 あす for あした), and Tatoeba's word lists have mistakes of their own. Furigana printed in a source are used as they are; the analyser reads only the rest.`, '');
  const audit = path.join(HERE, 'build_sentences.audit.md');
  if (fs.existsSync(audit)) L.push(fs.readFileSync(audit, 'utf8').trim(), '');
  fs.writeFileSync(path.join(LOCAL, 'sentences_report.md'), `${L.join('\n')}\n`);
}

// ---------------------------------------------------------------- sample for reading

function sample(seed, n) {
  const db = new DatabaseSync(path.join(LOCAL, 'sentences.sqlite'), { readOnly: true });
  const words = new Map(JSON.parse(fs.readFileSync(WORDS)).words.map((w) => [w.id, w]));
  const strata = new Map();
  for (const u of db.prepare('select u.*, s.text, s.furi, s.src, s.ref, s.fragment from use u join sent s on s.id = u.sent_id order by u.rowid').all()) {
    const w = words.get(u.word_id); if (!w) continue;
    const rank = w.rank <= 1500 ? 1 : w.rank <= 5000 ? 2 : w.rank <= 12000 ? 3 : 4, src = u.src === 'eggrolls' || u.src === 'kaishi' ? 'deck' : ['tatoeba', 'rgko12', 'jawiktionary', 'book'].includes(u.src) ? u.src : 'dictionary';
    const k = `${rank} ${src}`;
    if (!strata.has(k)) strata.set(k, []);
    strata.get(k).push([w, u]);
  }
  const rnd = rngOf(seed), keys = [...strata.keys()].sort();
  for (let i = 0, k = 0; i < n && keys.some((x) => strata.get(x).length); k++) {
    const g = strata.get(keys[k % keys.length]);
    if (!g.length) continue;
    const [w, u] = g.splice(Math.floor(rnd() * g.length), 1)[0];
    console.log(`${++i}. ${w.w}（${w.r}） rank ${w.rank} ${u.src}${u.fragment ? ' phrase' : ''} q ${u.q.toFixed(2)} | ${u.text.slice(0, u.start)}【${u.form}】${u.text.slice(u.start + u.len)} | ${JSON.parse(u.furi).map(([a, b]) => (b ? `${a}[${b}]` : a)).join('')}`);
  }
  db.close();
}
