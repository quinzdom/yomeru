#!/usr/bin/env node
// Golden cases: runs the reference in engine/*.js and writes inputs and outputs, which `swift test` must reproduce.
//   node ios/tools/golden.mjs        writes ios/Engine/Tests/EngineTests/golden.json
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRng } from '../../engine/rng.js';
import { createScheduler, newCard } from '../../engine/fsrs.js';
import { LEARNERS } from '../../engine/fsrs7.js';
import { chooseSentence, furiganaFor, layoutFor, sentenceFit } from '../../engine/sentence.js';
import { createTest, restore } from '../../engine/estimator.js';
import { createFeed, restoreFeed } from '../../engine/feed.js';

const HERE = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.join(HERE, '..', '..');
const all = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/build/words.json'), 'utf8')).words;
const deck = createRng('golden words');
const words = deck.shuffle(all).slice(0, 2500).sort((a, b) => a.rank - b.rank);
words.forEach((w, i) => { w.ask = i % 4 > 0; }); // false: has no sentence
const out = { words: words.map((w) => [w.id, w.p, w.b, w.bs, w.w, w.z, w.x?.kg ?? null, w.origin, w.far ? 7 : w.lv, +w.ask]) };

// ---- rng
out.rng = [1, 0, -7, 0.1, 1e21, 1.5e-7, 123456.789, 'fuzz', '読める', [7, 'fuzz', '1234|猫', 3]].map((seed) => {
  const r = createRng(seed);
  return { seed, next: [r.next(), r.next()], ints: [r.int(6), r.int(50000), r.int(4294967296)], normal: [r.normal(), r.normal(), r.normal()],
    weighted: r.weighted([1, 0, 2.5, 3]), shuffle: r.shuffle([0, 1, 2, 3, 4, 5, 6, 7]), state: r.state().slice(0, 4) };
});

// ---- fsrs: random histories, all four outcomes at each step
{
  const rng = createRng('golden fsrs');
  out.fsrs = [];
  for (let k = 0; k < 120; k++) {
    const o = { retention: rng.pick([0.8, 0.85, 0.9]), tzOffsetMinutes: rng.pick([540, -300, 345]), seed: k, fuzz: k % 5 !== 0, soonest: rng.pick([1, 3]), today: rng.pick([0.6, 0.75, 0.8]), params: LEARNERS };
    const srs = createScheduler(o);
    let now = 1.79e12 + rng.next() * 1e10, card = newCard(`${k}|語`, now);
    const steps = [];
    for (let j = 0; j < 12; j++) {
      const grade = rng.pick([1, 2, 3, 3, 3, 4]);
      const all4 = srs.preview(card, now);
      steps.push({ now, grade, recall: srs.retrievability(card, now), out: [1, 2, 3, 4].map((g) => { const c = all4[g]; return [c.state, c.step, c.s, c.ss, c.d, c.reps, c.lapses, c.ivl, c.due, c.dueDay, c.lastDay]; }) });
      card = srs.review(card, grade, now).card;
      now += rng.pick([30e3, 700e3, 86400e3 * (1 + rng.int(3)), Math.max(1, card.ivl) * 86400e3 * (0.5 + rng.next())]);
    }
    out.fsrs.push({ o, id: `${k}|語`, steps });
  }
}

// ---- sentences: made-up sentences over real words
{
  const rng = createRng('golden sentences'), glyph = [...'山川空海語読書木火水のにをがはたい、。カー'];
  const pOf = Array.from({ length: 40 }, () => rng.next());
  const pKnow = (id, b) => (id ? (id === 'w39' ? undefined : pOf[+id.slice(1)]) : b === undefined || b === null ? undefined : 1 / (1 + Math.exp(b)));
  out.sentences = { p: pOf, cases: [] };
  let sid = 0;
  for (let k = 0; k < 300; k++) {
    const uses = Array.from({ length: rng.int(8) + 1 }, () => {
      const furi = Array.from({ length: 2 + rng.int(12) }, () => { const t = Array.from({ length: 1 + rng.int(4) }, () => rng.pick(glyph)).join(''); return [t, rng.next() < 0.5 ? 'よみ' : '']; });
      const text = furi.map((x) => x[0]).join(''), toks = [];
      for (let at = rng.int(3); at < text.length;) { const len = Math.min(text.length - at, 1 + rng.int(4)); toks.push([at, len, rng.next() < 0.75 ? `w${rng.int(40)}` : '', rng.pick([0, 0, 0, 1, 3, 4]), rng.next() < 0.5 ? +(rng.normal() * 3).toFixed(2) : null]); at += len + rng.int(2); }
      const t = rng.pick(toks.length ? toks : [[0, 1, 'w0', 0, null]]);
      return { word_id: 'w0', sent_id: rng.next() < 0.1 ? Math.max(1, sid) : ++sid, text, furi, start: t[0], len: t[1], q: +rng.next().toFixed(3), class: rng.int(3), chars: rng.next() < 0.1 ? 0 : rng.int(60) + 1, own: rng.next() < 0.1 ? 1 : 0, fragment: +(rng.next() < 0.1), toks };
    });
    // a kanji of two UTF-16 units, before and inside the marked word
    if (k === 1) uses[0] = { ...uses[0], text: '𠮟る人を𠮟った。', furi: [['𠮟', 'しか'], ['る', ''], ['人', 'ひと'], ['を', ''], ['𠮟', 'しか'], ['った。', '']], start: 5, len: 4, toks: [[0, 3, 'w3', 0], [3, 1, 'w4', 0], [5, 4, 'w0', 0]] };
    const shown = Array.from({ length: rng.int(6) }, () => rng.pick(uses).sent_id), reveal = rng.pick(['little', 'clear', '']);
    const pick = chooseSentence({ uses, pKnow, shown, rng: createRng(k), options: { reveal } }), sure = chooseSentence({ uses, pKnow, shown, options: { reveal } });
    out.sentences.cases.push({ uses, shown, reveal, pick: uses.indexOf(pick), sure: uses.indexOf(sure), fits: uses.map((u) => { const f = sentenceFit(u, pKnow, { reveal }); return [f.fit, f.unknown]; }),
      furigana: furiganaFor(uses[0], pKnow), layout: layoutFor(uses[0], pKnow) });
  }
}

// ---- estimator: a person who knows words with P = sigmoid(level - b)
const person = (level, rng) => (i) => rng.next() < 1 / (1 + Math.exp(words[i].b - level));
{
  const sample = createRng('golden probe'), probe = Array.from({ length: 200 }, () => sample.int(words.length));
  const patterns = [['beginner', 90, -4], ['middle', 140, -0.5], ['advanced', 200, 3.5], ['all', 70, 99], ['none', 70, -99], ['random', 120, null], ['long', 200, 0.5]];
  out.estimator = { probe, cases: patterns.map(([name, count, level], s) => {
    const rng = createRng(s), chance = createRng(['taps', name]), half = count >> 1;
    let t = createTest({ words, rng }), day = 20000;
    const steps = [];
    for (let k = 0; k < count; k++) {
      let word = t.next();
      const asked = word;
      // now and then a word answered before, and no sentence class
      if (k > 5 && chance.next() < 0.05) word = steps[chance.int(k)].word;
      const known = chance.next() < (level === null ? 0.5 : 1 / (1 + Math.exp(words[word].b - level)));
      const cls = chance.next() < 0.1 ? null : chance.int(3);
      // the first case has no days; the others move on, and sometimes an answer is from an earlier day
      let d = null;
      if (s > 0) { if (chance.next() < 0.12) day += 1 + chance.int(chance.next() < 0.1 ? 40 : 4); d = chance.next() < 0.04 ? day - 1 - chance.int(3) : day; }
      t.answer(word, known, { sentenceClass: cls ?? undefined, day: d ?? undefined });
      const look = k % 17 === 16 || k === count - 1 || k < 3;
      steps.push({ asked, word, known, cls, day: d, e: look || k % 5 === 0 ? t.estimate() : null, p: look ? [...t.predict(probe)] : null, restore: k === half });
      if (k === half) t = restore(JSON.parse(JSON.stringify(t.state())), { words, rng });
    }
    return { name, steps, seed: s };
  }) };
}

// ---- feed: people over 40 days in sessions, with breaks and undos; the last two on a list short enough to run out
out.feed = [[-3, 0], [0, 0], [1.5, 0], [3.5, 0], [0, 60], [-99, 30]].map(([level, short], s) => {
  const list = short ? words.slice(0, short) : words;
  let f = createFeed({ words: list, rng: createRng(['feed', s]), options: { seed: s, tzOffsetMinutes: 540 } });
  const knows = person(level, createRng(['reader', s])), chance = createRng(['taps', s]), steps = [];
  const plan = [];
  for (let day = 0; day < 40; day++) {
    if (chance.next() < 0.04) { day += 2 + chance.int(6); continue; } // a break
    let at = 1.79e12 + day * 86400e3 + chance.int(3600e3);
    for (let session = 1 + chance.int(3); session > 0; session--) {
      for (let card = 5 + chance.int(short ? 10 : 30); card > 0; card--) { plan.push(at); at += 4000 + chance.int(9000); }
      at += 1800e3 + chance.int(4 * 3600e3);
    }
  }
  const snapshot = () => {
    const x = f.state();
    return x.seen.map(([id, status, belief, parkedAt, checkAt, due]) => [id, status, belief, parkedAt, checkAt, due]);
  };
  const half = plan.length >> 1;
  plan.forEach((now, k) => {
    const { word, purpose, p } = f.next({ now }), known = purpose === 'review' ? chance.next() < 0.75 : knows(word), cls = chance.int(3);
    f.answer({ word, known, now, sentenceClass: cls });
    const undo = chance.next() < 0.05, look = k % 50 === 49 || k === plan.length - 1;
    steps.push([now, word, purpose, p, +known, cls, +undo, look ? f.summary({ now }) : null, look || k === half ? snapshot() : null, +(k === half)]);
    if (undo) f.undo();
    if (k === half) f = restoreFeed(JSON.parse(JSON.stringify(f.state())), { words: list, rng: createRng(0), options: { seed: s, tzOffsetMinutes: 540 } });
  });
  return { seed: s, short, steps };
});

const file = path.join(HERE, '../Engine/Tests/EngineTests/golden.json');
fs.writeFileSync(file, JSON.stringify(out));
console.log(`${file}: ${(fs.statSync(file).size / 1e6).toFixed(1)} MB; feed purposes`, out.feed.map((f) => f.steps.reduce((m, s) => ((m[s[2]] = (m[s[2]] || 0) + 1), m), {})));
