// How readable are the sentences shown? Simulated readers meet the words just beyond their level, six times each.
//   node tools/readable.mjs
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import { chooseSentence, sentenceFit } from '../engine/sentence.js';
import { createRng } from '../engine/rng.js';
const at = (p) => new URL(`../${p}`, import.meta.url);
const words = JSON.parse(fs.readFileSync(at('data/build/words.json'))).words, B = new Map(words.map((w) => [w.id, w.b]));
const db = new DatabaseSync(at('data/local/sentences.sqlite').pathname, { readOnly: true });
const q = db.prepare('select u.*, s.text, s.chars, s.fragment, s.toks from use u join sent s on s.id = u.sent_id where u.word_id = ?');
const sorted = [...words].sort((x, y) => x.b - y.b), rng = createRng('readable');
for (const know of [1000, 3000, 8000, 15000, 25000]) {
  const level = sorted[know].b, p = (id, b) => 1 / (1 + Math.exp(-1.7 * (level - (id ? B.get(id) : b ?? 9))));
  const next = sorted.slice(know, Math.floor(know * 1.2)), sample = next.filter((_, i) => i % Math.ceil(next.length / 250) === 0);
  const row = (options) => {
    let n = 0, easy = 0, hard = 0, repeats = 0, none = 0;
    for (const w of sample) {
      const uses = q.all(w.id); if (!uses.length) { none++; continue; }
      const shown = [];
      for (let k = 0; k < 6; k++) { const u = chooseSentence({ uses, pKnow: p, shown, rng, options }), x = sentenceFit(u, p).unknown; n++; if (x <= 0.5) easy++; if (x > 1) hard++; if (u.sent_id === shown.at(-1)) repeats++; shown.push(u.sent_id); }
    }
    const pc = (v) => `${(100 * v / n).toFixed(1)}%`;
    return `readable ${pc(easy)}, over 1 unknown word ${pc(hard)}, same as last time ${pc(repeats)}, words without a sentence ${none}/${sample.length}`;
  };
  console.log(`knows ${know}\n  before: ${row({ easy: 1e9, hard: 1e9 })}\n  now:    ${row({})}`);
}
