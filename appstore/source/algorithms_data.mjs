// Runs an invented learner through the app's real engine and writes algorithms.json: every curve, word and number that the
// algorithms trailer shows comes from here.   node algorithms_data.mjs [seed]
import { readFileSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { createTest } from '../../engine/estimator.js'
import { createFeed } from '../../engine/feed.js'
import { createRng } from '../../engine/rng.js'
import { sentenceFit, furiganaFor } from '../../engine/sentence.js'
import { first, next, recall, interval, LEARNERS } from '../../engine/fsrs7.js'
const root = join(import.meta.dirname, '../..'), seed = process.argv[2] ?? 'trailer', LEVEL = -1.5, STEEP = 1.35
const kanji = /[㐀-鿿豈-﫿々]|[\ud840-\ud87f]/
const all = JSON.parse(readFileSync(join(root, 'data/build/words.json'))).words
const words = all.filter(w => kanji.test(w.w) || !/[ぁ-ゖァ-ヺ]/.test(w.w)), counted = words.map((w, i) => i).filter(i => !words[i].far)
const db = new DatabaseSync(join(root, 'data/local/sentences.sqlite'), { readOnly: true })
const has = new Set(db.prepare('select distinct word_id from use').all().map(r => r.word_id))
const sig = x => 1 / (1 + Math.exp(-x)), r3 = x => +x.toFixed(4), share = words.reduce((s, w) => s + w.p, 0)
// the invented learner: a true chance for every word, fixed once
const luck = createRng('learner-' + seed), truth = words.map(w => sig(STEEP * (LEVEL - w.b) / 2 + 0.5 * (luck.next() + luck.next() - 1)))
const knows = truth.map(p => luck.next() < p), real = counted.filter(i => knows[i]).length
const out = { words: words.length, counted: counted.length, real }
// 1. difficulty: a sample for the cloud
const cloud = createRng('cloud'); out.cloud = Array.from({ length: 2600 }, () => { const i = counted[cloud.int(counted.length)], w = words[i]; return [r3(w.b), r3(w.z), knows[i] ? 1 : 0] })
const byB = [...counted].sort((a, b) => words[a].b - words[b].b); out.bRange = [words[byB[Math.floor(byB.length * .002)]].b, words[byB[Math.floor(byB.length * .998)]].b]
out.examples = ['時間', '挨拶', '沈黙', '曖昧', '憂鬱', '躊躇', '蜻蛉', '魑魅魍魎'].map(s => words.find(w => w.w === s)).filter(Boolean).map(w => ({ w: w.w, b: w.b, z: w.z, kg: w.x.kg, rank: w.rank }))
// 2. the estimator, question by question
const bins = 40, [b0, b1] = out.bRange, bin = Array.from({ length: bins }, () => []); for (const i of counted) { const k = Math.floor((words[i].b - b0) / (b1 - b0) * bins); if (k >= 0 && k < bins && bin[k].length < 60) bin[k].push(i) }
const test = createTest({ words, rng: createRng(seed) })
const look = () => { const e = test.estimate(); return { known: Math.round(e.known), lo: Math.round(e.lo), hi: Math.round(e.hi), curve: bin.map(l => l.length ? r3([...test.predict(l)].reduce((a, b) => a + b, 0) / l.length) : null) } }
out.steps = [look()]
for (let k = 0; k < 40; k++) { let i; do i = test.next(); while (!has.has(words[i].id)); const p = test.predict([i])[0], known = knows[i]; test.answer(i, known, { sentenceClass: 0 }); out.steps.push({ w: words[i].w, r: words[i].r, b: words[i].b, p: r3(p), ok: known, ...look() }) }
// 3. what to teach next: the rule of feeds/simple.js, spelled out
const P = test.predict(words.map((_, i) => i)), value = i => words[i].p / share * (1 - P[i]) / (10 + 100 * (1 - P[i]))
const row = i => ({ w: words[i].w, r: words[i].r, p: r3(P[i]), per: +(1e6 * words[i].p / share).toFixed(1), sec: Math.round(10 + 100 * (1 - P[i])), v: value(i) })
const asked = new Set(out.steps.map(s => s.w)), open = counted.filter(i => !asked.has(words[i].w))
out.teach = open.filter(i => P[i] <= .9).sort((a, b) => value(b) - value(a)).slice(0, 14).map(row)
out.skip = open.filter(i => P[i] > .9).sort((a, b) => words[b].p - words[a].p).slice(0, 4).map(row)
out.rare = open.filter(i => P[i] < .1 && has.has(words[i].id)).sort((a, b) => words[b].p - words[a].p).slice(400, 404).map(row)
// 4. sentences for one word
const at = new Map(words.map((w, i) => [w.id, i])), outside = new Map(all.map(w => [w.id, w.b]))
const pKnow = (id, b) => { const i = at.get(id); if (i !== undefined) return P[i]; const d = outside.get(id) ?? b; return d === undefined ? undefined : sig(STEEP * (LEVEL + 1 - d) / 2) }
out.sentences = {}
for (const s of ['憂鬱', '沈黙', '曖昧', '躊躇', '贅沢', '紫陽花']) {
  const w = words.find(w => w.w === s), rows = db.prepare(`select u.*, s.text, s.furi, s.chars, s.fragment, s.src, s.ref, s.toks, s.adult from use u join sent s on s.id = u.sent_id where u.word_id = ? and s.src = 'tatoeba'`).all(w.id)
  out.sentences[s] = rows.map(u => { const f = sentenceFit(u, pKnow); return { text: u.text, start: u.start, len: u.len, unknown: r3(f.unknown), fit: r3(f.fit), help: furiganaFor(u, pKnow).map(x => typeof x === 'string' ? x : x?.id ?? x) } }).sort((a, b) => b.fit - a.fit)
}
// 5. memory: missed, then read each time it comes back (75% the same day, 85% later)
let m = first(1, LEARNERS), t = 0; out.memory = []
for (let k = 0; k < 9; k++) {
  let gap = interval(m, .75, LEARNERS); const same = gap < .5; if (!same) gap = Math.max(1, Math.round(interval(m, .85, LEARNERS)))
  out.memory.push({ t, gap, same, before: r3(recall(gap, m, LEARNERS)), m: { s: r3(m.s), ss: r3(m.ss), d: r3(m.d) }, curve: Array.from({ length: 41 }, (_, j) => r3(recall(gap * j / 40, m, LEARNERS))), free: Array.from({ length: 61 }, (_, j) => r3(recall(30 * (j / 60) ** 3, m, LEARNERS))) })
  t += gap; m = next(m, 3, gap, LEARNERS)
}
// 6. the feed: which kind of card comes when
const feed = createFeed({ words, rng: createRng('feed-' + seed) }), seen = new Map(), start = Date.UTC(2027, 0, 11, 0), stream = []
for (let day = 0; day < 6; day++) { let now = start + day * 864e5; for (let k = 0; k < (day ? 40 : 60); k++) { const q = feed.next({ now }), n = seen.get(q.word) ?? 0, ok = n ? luck.next() < Math.max(q.p, .5) : knows[q.word]; seen.set(q.word, n + 1); stream.push([day, q.purpose, words[q.word].w, r3(q.p), ok ? 1 : 0]); now += ok ? 9e3 : 25e3; feed.answer({ word: q.word, known: ok, now, ms: 9e3, sentence: null, sentenceClass: 0, seenBefore: n > 0 }) } }
out.stream = stream; const s = feed.summary({ now: start + 6 * 864e5 }); out.after = { known: s.known, lo: s.lo, hi: s.hi, learning: s.learning }
writeFileSync(join(import.meta.dirname, 'algorithms.json'), JSON.stringify(out))
console.log(out.words, out.counted, 'really', real); for (const k of [0, 1, 2, 5, 10, 15, 20, 25, 40]) { const s = out.steps[k]; console.log(k, s.w ?? '', s.p ?? '', s.ok ?? '', s.known, s.lo, s.hi) }
console.log(out.steps.slice(1).map(s => s.w + (s.known === undefined ? '' : '') + Math.round(100 * s.p)).join(' '))
for (const k of ['examples', 'teach', 'skip', 'rare']) console.log(k, out[k].map(x => JSON.stringify(x)).join('\n  '))
for (const [k, v] of Object.entries(out.sentences)) { console.log(k, v.length); for (const s of [...v.slice(0, 3), ...v.slice(-2)]) console.log('  ', s.unknown, s.fit, s.text, s.help.join(',')) }
console.log(out.memory.map(x => `${x.same ? Math.round(x.gap * 1440) + ' min' : x.gap + ' d'} (${x.before})`).join(' -> '))
for (let d = 0; d < 6; d++) console.log(d, stream.filter(x => x[0] === d).map(x => ({ level: 'L', teach: 'n', review: 'R', random: '?' })[x[1]] + (x[4] ? '' : '×')).join(' ')); console.log(out.after)
