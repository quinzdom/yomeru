// 三省堂国語辞典's own examples, each tied to the meaning it stands under (data/local/sankoku_examples.jsonl, written by
// tools/build_local_defs.py). The dictionary says which word is meant and where it stands, so these are taken as they are,
// phrases as well; only the furigana of the other words come from the analyser.

import fs from 'node:fs';
import { hasKanji, isKanji, hira, K, F, mergeFuri } from './build_sentences.analyser.mjs';
import { never, adultWord } from './build_sentences.choose.mjs';

const PER_WORD = 8;

/** [['text'] | ['ruby', kana] | ['w']] -> {text, rubies, s, e} */
export function compose(pieces, w, al) {
  let text = '', s = -1, e = -1;
  const rubies = [];
  for (const p of pieces) {
    if (typeof p === 'string') text += p;
    else if (p[0] === 'w') { if (s < 0) s = text.length; text += w.w; if (e < 0) e = text.length; } else if (/^[ぁ-ゖァ-ヴー]+$/.test(p[1])) {
      let a = text.length; // the kanji before it, as few as can be read so: 大河童(かっぱ)
      while (a > 0 && isKanji(text[a - 1]) && a > e) a--;
      let from = a;
      for (let i = text.length - 1; i > a; i--) if (al.fit(text.slice(i), hira(p[1])) >= 1) { from = i; break; }
      if (from < text.length) rubies.push([from, text.length, p[1]]);
    }
  }
  return { text, rubies, s, e };
}

/** Where the word stands when the dictionary writes it out, inflected: 電車が行ってしまった */
function find(text, w) {
  const stem = hasKanji(w.w) ? w.w.replace(/[ぁ-ゖ]+$/, '') : w.w.length > 2 ? w.w.slice(0, -1) : w.w;
  return stem && !text.includes(w.w) ? text.indexOf(stem) : text.indexOf(w.w);
}

const cut = (item, a, b) => ({ ...item, text: item.text.slice(a, b), head: null, rubies: item.rubies.filter(([x, y]) => x >= a && y <= b).map(([x, y, k]) => [x - a, y - a, k]) });

export function readOwn(file, { stage, pool, al, max }) {
  const out = new Map(), count = { read: 0, kept: 0, 'not found': 0, unread: 0, 'left out': 0 }, rows = new Map();
  for (const l of fs.readFileSync(file, 'utf8').split('\n')) if (l) { const x = JSON.parse(l); if (!rows.has(x.id)) rows.set(x.id, []); rows.get(x.id).push(x); }
  for (const [id, list] of rows) {
    const w = pool.byId.get(id);
    if (!w) continue;
    const uses = [], seen = new Set();
    list.forEach((x, i) => {
      count.read++;
      const c = compose(x.ex, w, al), marked = c.s >= 0;
      if (!marked) c.s = find(c.text, w);
      if (c.s < 0) { count['not found']++; return; }
      if (c.text.length < 2 || c.text.length > max || never(c.text) || seen.has(c.text) || c.text === w.w) { count['left out']++; return; }
      seen.add(c.text);
      const item = { src: 'sankoku8', ref: `${id}#${i}`, text: c.text, segs: null, rubies: c.rubies, head: { form: w.w, reading: w.r, s: c.s, e: -1, id } };
      let a = stage.run(item), toks = a && a.tokens, furi = a && a.furi;
      const at = toks && toks.find((t) => t.s === c.s);
      if (!marked) { // the analyser must see the word there
        if (!at || at.seq !== w.seq) { count['not found']++; return; }
        c.e = at.e;
      } else if (!at || !toks.some((t) => t.e === c.e)) { // it cuts the text elsewhere: read both sides by themselves
        toks = []; furi = [];
        for (const [p, q] of [[0, c.s], [c.e, c.text.length]]) {
          if (p === c.s) continue;
          if (p === q) continue;
          const part = q - p === 1 && !hasKanji(c.text[p]) ? { tokens: [{ s: 0, e: 1, seq: 0, lex: -1, cat: K.PRT, fin: F.NONE, read: c.text[p] }], furi: [[c.text[p], '']] } : stage.run(cut(item, p, q));
          if (!part) { count.unread++; return; }
          if (p) { toks.push({ s: c.s, e: c.e, seq: w.seq, lex: w.lx ?? -1, cat: K.N, fin: F.NONE, read: w.r }); furi.push(...w.segs.map(([t, k]) => [t, t === k ? '' : k])); }
          toks.push(...part.tokens.map((t) => ({ ...t, s: t.s + p, e: t.e + p })));
          furi.push(...part.furi);
        }
        if (c.e === c.text.length) { toks.push({ s: c.s, e: c.e, seq: w.seq, lex: w.lx ?? -1, cat: K.N, fin: F.NONE, read: w.r }); furi.push(...w.segs.map(([t, k]) => [t, t === k ? '' : k])); }
      }
      if (furi.some(([t, k]) => k === null)) { count.unread++; return; }
      const r = { src: item.src, ref: item.ref, text: c.text, sure: true, furi: mergeFuri(furi), head: item.head, rubies: c.rubies, toks: toks.map((t) => [t.s, t.e, t.seq, t.lex, t.cat, t.fin, t.read, 0, t.stem, 0]) };
      const ws = pool.wordsOf(r);
      if (marked) pool.setFuri(r, c.s, c.e, w.segs.map(([t, k]) => [t, t === k ? '' : k]));
      let mine = ws.find((y) => y.s === c.s && y.id === id);
      if (!mine) { mine = { kind: 0, b: w.b, cat: K.N, fin: F.NONE, surf: c.text.slice(c.s, c.e), lx: w.lx ?? -1, seq: w.seq, id, w, exact: true, read: w.r }; }
      Object.assign(mine, { s: c.s, e: c.e, kind: 0, helper: false });
      r.ws = [...ws.filter((y) => y !== mine && (y.e <= c.s || y.s >= c.e)), mine].sort((p, q) => p.s - q.s);
      if (r.furi.map((f) => f[0]).join('') !== c.text || r.furi.some(([t, k]) => hasKanji(t) && !/^[ぁ-ゖァ-ヴー]+$/.test(k))) { count.unread++; return; }
      r.adult = w.adult || adultWord(c.text) ? 1 : 0;
      uses.push({ r, x: mine, q: 1, frag: pool.isSentence(r, r.ws) ? 0 : 1, own: 1, def: x.def, why: {}, headed: true });
    });
    // every meaning gets its turn
    const by = new Map();
    for (const u of uses) { if (!by.has(u.def)) by.set(u.def, []); by.get(u.def).push(u); }
    const take = [];
    for (let k = 0; take.length < PER_WORD && [...by.values()].some((l) => l[k]); k++) for (const l of by.values()) if (l[k] && take.length < PER_WORD) take.push(l[k]);
    count.kept += take.length;
    if (take.length) out.set(id, take);
  }
  return { uses: out, count };
}
