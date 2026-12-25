// Reads Japanese sentences for the sentence bank (tools/build_sentences.mjs): which dictionary word stands where, in which
// form, and how each kanji is read.
//
// 1. Kana helpers, zip files, JMdict and KANJIDIC2
// 2. Lexicon: every written form of every JMdict entry, cut into stems, and what may follow a stem
// 3. Numbers with their counters
// 4. Furigana: lining up kana with kanji, reading the decks' markup
// 5. The analyser: a lattice of all possible words, scored by word frequency and by weights learned from marked sentences
// 6. Learning the weights
// 7. Reading one source sentence with everything its author tells about it
//
// Plain JavaScript, no packages. Works in memory; writes nothing.
import fs from 'node:fs';
import zlib from 'node:zlib';

// ---------------------------------------------------------------- 1. helpers

// Small helpers shared by the sentence bank builder: kana, zip files, JMdict, seeded random numbers.

export const KANJI = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff々〆〇]/;
export const isKanji = (c) => (c >= '\u4e00' && c <= '\u9fff') || (c >= '\u3400' && c <= '\u4dbf') || (c >= '\uf900' && c <= '\ufaff') || c === '々' || c === '〆' || c === '〇';
export const isHira = (c) => c >= '\u3041' && c <= '\u309f';
export const isKata = (c) => (c >= '\u30a1' && c <= '\u30fa') || c === 'ー' || c === '\u30fd' || c === '\u30fe';
export const isDigit = (c) => (c >= '0' && c <= '9') || (c >= '０' && c <= '９');
export const isLatin = (c) => (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= 'Ａ' && c <= 'Ｚ') || (c >= 'ａ' && c <= 'ｚ');
export const hasKanji = (s) => KANJI.test(s);
export const hira = (s) => s.replace(/[\u30a1-\u30f6]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
export const kata = (s) => s.replace(/[\u3041-\u3096]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60));

// Deterministic random numbers (mulberry32) so that every build of the same inputs is identical.
export function rngOf(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// A read-only zip archive. Entries are read on demand, so a 400 MB deck never sits in memory.
export class Zip {
  constructor(path) {
    this.fd = fs.openSync(path, 'r');
    const size = fs.fstatSync(this.fd).size;
    const tail = this.#read(Math.max(0, size - 66000), Math.min(size, 66000));
    let e = tail.length - 22;
    while (e >= 0 && tail.readUInt32LE(e) !== 0x06054b50) e--;
    if (e < 0) throw new Error(`not a zip file: ${path}`);
    const n = tail.readUInt16LE(e + 10), len = tail.readUInt32LE(e + 12), off = tail.readUInt32LE(e + 16);
    const dir = this.#read(off, len);
    this.entries = new Map();
    let p = 0;
    for (let i = 0; i < n; i++) {
      if (dir.readUInt32LE(p) !== 0x02014b50) throw new Error('bad zip directory');
      const nl = dir.readUInt16LE(p + 28), xl = dir.readUInt16LE(p + 30), cl = dir.readUInt16LE(p + 32);
      this.entries.set(dir.toString('utf8', p + 46, p + 46 + nl), {
        method: dir.readUInt16LE(p + 10), csize: dir.readUInt32LE(p + 20), size: dir.readUInt32LE(p + 24), off: dir.readUInt32LE(p + 42),
      });
      p += 46 + nl + xl + cl;
    }
  }
  #read(off, len) {
    const b = Buffer.alloc(len);
    let got = 0;
    while (got < len) {
      const k = fs.readSync(this.fd, b, got, len - got, off + got);
      if (!k) throw new Error('short read');
      got += k;
    }
    return b;
  }
  has(name) { return this.entries.has(name); }
  read(name) {
    const t = this.entries.get(name);
    if (!t) throw new Error(`no ${name} in zip`);
    const h = this.#read(t.off, 30);
    const raw = this.#read(t.off + 30 + h.readUInt16LE(26) + h.readUInt16LE(28), t.csize);
    if (t.method === 0) return raw;
    if (t.method === 8) return zlib.inflateRawSync(raw);
    throw new Error(`zip method ${t.method}`);
  }
  close() { fs.closeSync(this.fd); }
}

const tagText = (block, tag) => {
  const out = [];
  const open = `<${tag}>`, close = `</${tag}>`;
  let p = 0;
  for (;;) {
    const a = block.indexOf(open, p);
    if (a < 0) return out;
    const b = block.indexOf(close, a);
    out.push(block.slice(a + open.length, b));
    p = b;
  }
};
const code = (s) => (s[0] === '&' && s.endsWith(';') ? s.slice(1, -1) : s);
const plain = (s) => (s.includes('&') ? s.replace(/&(amp|lt|gt|quot|apos);/g, (_, k) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" })[k]) : s);

// JMdict as compact objects: {seq, k: [{t, inf, pri}], r: [{t, inf, pri, nok, restr}], s: [{pos, misc, field, gloss, stagk, stagr}]}
export function loadJMdict(path) {
  const xml = zlib.gunzipSync(fs.readFileSync(path)).toString('utf8');
  const out = [];
  let p = xml.indexOf('<entry>');
  while (p >= 0) {
    const q = xml.indexOf('</entry>', p);
    const e = xml.slice(p, q);
    const firstSense = e.indexOf('<sense>');
    const head = e.slice(0, firstSense < 0 ? undefined : firstSense);
    const ent = { seq: +tagText(head, 'ent_seq')[0], k: [], r: [], s: [] };
    for (const b of tagText(head, 'k_ele')) ent.k.push({ t: plain(tagText(b, 'keb')[0]), inf: tagText(b, 'ke_inf').map(code), pri: tagText(b, 'ke_pri') });
    for (const b of tagText(head, 'r_ele')) ent.r.push({ t: plain(tagText(b, 'reb')[0]), inf: tagText(b, 're_inf').map(code), pri: tagText(b, 're_pri'), nok: b.includes('<re_nokanji/>'), restr: tagText(b, 're_restr').map(plain) });
    let pos = [];
    for (const b of tagText(e, 'sense')) {
      const ps = tagText(b, 'pos').map(code);
      if (ps.length) pos = ps;
      ent.s.push({ pos, misc: tagText(b, 'misc').map(code), field: tagText(b, 'field').map(code), gloss: tagText(b, 'gloss').map(plain), stagk: tagText(b, 'stagk').map(plain), stagr: tagText(b, 'stagr').map(plain) });
    }
    out.push(ent);
    p = xml.indexOf('<entry>', q);
  }
  return out;
}

// KANJIDIC2 readings, for lining up a word's kana with its kanji: Map(kanji -> [hiragana readings])
export function loadKanjidic(path) {
  const xml = zlib.gunzipSync(fs.readFileSync(path)).toString('utf8');
  const out = new Map();
  let p = xml.indexOf('<character>');
  while (p >= 0) {
    const q = xml.indexOf('</character>', p);
    const e = xml.slice(p, q);
    const lit = tagText(e, 'literal')[0];
    const rs = new Set();
    for (const m of e.matchAll(/<reading r_type="ja_(on|kun)">([^<]+)</g)) rs.add(hira(m[2].replace(/-/g, '').split('.')[0]));
    const g = /<grade>(\d+)</.exec(e), f = /<freq>(\d+)</.exec(e);
    out.set(lit, { r: [...rs], grade: g ? +g[1] : 0, freq: f ? +f[1] : 0 });
    p = xml.indexOf('<character>', q);
  }
  return out;
}

// ---------------------------------------------------------------- 2. lexicon

// Lexicon for the analyser: every written form of every JMdict entry, cut into stems that say what may follow.

// What may follow a stem. A stem is the part of an inflected word that is looked up in the lexicon;
// the rest (ました, なかった, ...) is read by the small automaton in CHAIN below.
export const C = {
  NONE: 0, DICT: 1, A: 2, O: 3, I: 4, T: 5, D: 6, E: 7, I1: 8, ADJ: 9, SI: 10, SA: 11, SE: 12, SU: 13, KO: 14, KI: 15, KU: 16, IMP: 17,
  COP: 18, DESU: 19, NAI: 20, MASU: 21, ITAI: 22, TE: 23, RR: 24, TEI: 25, TOK: 26, CHAU: 27, TEK: 28, ERU: 29, II: 30, V1S: 31, NARA: 32, REN: 33,
};
// How a token ends. Used to judge what may stand next to it.
export const F = { NONE: 0, END: 1, REN: 2, TE: 3, KU: 4, BA: 5, IMP: 6, VOL: 7, TARI: 8, ZU: 9, MZ: 10, STEM: 11, NA: 12, TA: 13, POL: 14, SA: 15, NEG: 16 };
export const FIN_NAME = Object.fromEntries(Object.entries(F).map(([k, v]) => [v, k]));

// CHAIN[state] = [[kana, next state or -1, final F or 0]]. Kana may be ''. A pair with next -1 stops there.
const X = -1;
const NAI = [['い', X, F.NEG], ['く', X, F.KU], ['くて', X, F.TE], ['かった', X, F.TA], ['かったら', X, F.BA], ['かったり', X, F.TARI], ['ければ', X, F.BA], ['けりゃ', X, F.BA], ['きゃ', X, F.BA], ['くちゃ', X, F.BA], ['いで', X, F.TE], ['かろう', X, F.VOL], ['さ', X, F.STEM], ['', X, F.STEM]];
const MASU = [['す', X, F.POL], ['した', X, F.POL], ['したら', X, F.BA], ['して', X, F.TE], ['せん', X, F.POL], ['せんでした', X, F.POL], ['しょう', X, F.VOL], ['しょ', X, F.VOL], ['せ', X, F.IMP], ['せんか', X, F.POL], ['したり', X, F.TARI]];
const TAIL_T = [['た', X, F.TA], ['たら', X, F.BA], ['たり', X, F.TARI], ['たろう', X, F.VOL], ['て', X, F.TE], ['ちゃ', X, F.BA], ['ちゃ', C.CHAU, 0], ['ちまっ', X, F.TE], ['て', C.TEI, 0], ['と', C.TOK, 0], ['て', C.TEK, 0]];
const TAIL_D = [['だ', X, F.TA], ['だら', X, F.BA], ['だり', X, F.TARI], ['だろう', X, F.VOL], ['で', X, F.TE], ['じゃ', X, F.BA], ['じゃ', C.CHAU, 0], ['で', C.TEI, 0], ['ど', C.TOK, 0], ['で', C.TEK, 0]];
const REN = [['', X, F.REN], ['ま', C.MASU, 0], ['た', C.ITAI, 0], ['なさい', X, F.IMP], ['たが', C.RR, 0]];
const NEG = [['な', C.NAI, 0], ['ず', X, F.ZU], ['ずに', X, F.ZU], ['ぬ', X, F.NEG], ['ん', X, F.NEG], ['ねば', X, F.BA], ['ざる', X, F.NEG], ['ねえ', X, F.NEG], ['ねぇ', X, F.NEG]];
const ADJ = [['い', X, F.END], ['く', X, F.KU], ['くて', X, F.TE], ['かった', X, F.TA], ['かったら', X, F.BA], ['かったり', X, F.TARI], ['ければ', X, F.BA], ['けりゃ', X, F.BA], ['くちゃ', X, F.BA], ['かろう', X, F.VOL], ['', X, F.STEM], ['さ', X, F.SA], ['き', X, F.END]];
export const CHAIN = {
  [C.A]: [['', X, F.MZ], ...NEG, ['れ', C.I1, 0], ['せ', C.I1, 0], ['さ', C.SA, 0], ['す', X, F.END]],
  [C.O]: [['う', X, F.VOL], ['っ', X, F.VOL]],
  [C.I]: REN,
  [C.T]: TAIL_T,
  [C.D]: TAIL_D,
  [C.E]: [['', X, F.IMP], ['ば', X, F.BA], ['ど', X, F.BA]],
  [C.ERU]: [['', C.I1, 0]], // 書ける, 読める: the potential, inflected like 食べる
  [C.I1]: [['る', X, F.END], ['れば', X, F.BA], ['りゃ', X, F.BA], ['ろ', X, F.IMP], ['よ', X, F.IMP], ['よう', X, F.VOL], ['よっ', X, F.VOL], ['られ', C.I1, 0], ['させ', C.I1, 0], ['れ', C.II, 0], ...NEG, ...REN, ...TAIL_T],
  [C.II]: [['る', X, F.END], ['れば', X, F.BA], ['な', C.NAI, 0], ['ま', C.MASU, 0], ['た', X, F.TA], ['て', X, F.TE]], // 食べれる
  [C.NAI]: NAI,
  [C.MASU]: MASU,
  [C.ADJ]: ADJ,
  [C.ITAI]: [['い', X, F.END], ['く', X, F.KU], ['くて', X, F.TE], ['かった', X, F.TA], ['かったら', X, F.BA], ['ければ', X, F.BA], ['くな', C.NAI, 0], ['', X, F.STEM], ['さ', X, F.SA], ['きゃ', X, F.BA]],
  [C.RR]: [['る', X, F.END], ['っ', C.T, 0], ['ら', C.A, 0], ['り', X, F.REN], ['りま', C.MASU, 0], ['れば', X, F.BA]],
  [C.TEI]: [['る', X, F.END], ['た', X, F.TA], ['て', X, F.TE], ['な', C.NAI, 0], ['ま', C.MASU, 0], ['れば', X, F.BA], ['たら', X, F.BA], ['ん', X, F.END], ['ろ', X, F.IMP], ['られ', C.I1, 0], ['よう', X, F.VOL], ['りゃ', X, F.BA], ['たり', X, F.TARI]],
  [C.TOK]: [['く', X, F.END], ['い', C.T, 0], ['き', C.I, 0], ['け', C.E, 0], ['け', C.I1, 0], ['こう', X, F.VOL], ['か', C.A, 0], ['きゃ', X, F.BA]],
  [C.TEK]: [['く', X, F.END], ['っ', C.T, 0], ['き', C.I, 0], ['け', C.E, 0], ['か', C.A, 0], ['こう', X, F.VOL]],
  [C.CHAU]: [['う', X, F.END], ['っ', C.T, 0], ['い', C.I, 0], ['わ', C.A, 0], ['え', C.E, 0], ['え', C.I1, 0], ['おう', X, F.VOL]],
  [C.SI]: [['', X, F.REN], ['ま', C.MASU, 0], ['た', C.ITAI, 0], ['なさい', X, F.IMP], ['たが', C.RR, 0], ['な', C.NAI, 0], ['ろ', X, F.IMP], ['よう', X, F.VOL], ['よっ', X, F.VOL], ['よ', X, F.VOL], ['ねえ', X, F.NEG], ...TAIL_T],
  [C.SA]: [['れ', C.I1, 0], ['せ', C.I1, 0], ['せ', C.E, 0], ['した', X, F.TA], ['して', X, F.TE], ['な', C.NAI, 0], ['ず', X, F.ZU], ['ん', X, F.NEG]],
  [C.SE]: [['ず', X, F.ZU], ['ずに', X, F.ZU], ['ぬ', X, F.NEG], ['ん', X, F.NEG], ['ざる', X, F.NEG], ['ねば', X, F.BA], ['よ', X, F.IMP]],
  [C.SU]: [['る', X, F.END], ['れば', X, F.BA], ['りゃ', X, F.BA], ['ん', X, F.END], ['ら', X, F.END], ['べき', X, F.END]],
  [C.KO]: [['な', C.NAI, 0], ['られ', C.I1, 0], ['させ', C.I1, 0], ['よう', X, F.VOL], ['れ', C.II, 0], ['ず', X, F.ZU], ['ずに', X, F.ZU], ['ぬ', X, F.NEG], ['ん', X, F.NEG], ['ねば', X, F.BA], ['い', X, F.IMP], ['ねえ', X, F.NEG]],
  [C.KI]: [...REN, ...TAIL_T],
  [C.KU]: [['る', X, F.END], ['れば', X, F.BA], ['りゃ', X, F.BA], ['んな', X, F.IMP]],
  [C.V1S]: [['', X, F.IMP]],
  [C.TE]: TAIL_T,
  [C.COP]: [['だ', X, F.END], ['だっ', C.T, 0], ['だろう', X, F.VOL], ['だろ', X, F.VOL], ['で', X, F.TE], ['な', X, F.NA], ['なら', X, F.BA], ['ならば', X, F.BA], ['だったら', X, F.BA]],
  [C.DESU]: [['です', X, F.POL], ['でし', C.T, 0], ['でしょう', X, F.VOL], ['でしょ', X, F.VOL]],
};

// Godan endings: dictionary kana -> [a, o, i, te-stem, e, voiced?]
const GODAN = { v5k: ['く', 'か', 'こ', 'き', 'い', 'け', 0], v5g: ['ぐ', 'が', 'ご', 'ぎ', 'い', 'げ', 1], v5s: ['す', 'さ', 'そ', 'し', 'し', 'せ', 0], v5t: ['つ', 'た', 'と', 'ち', 'っ', 'て', 0], v5n: ['ぬ', 'な', 'の', 'に', 'ん', 'ね', 1], v5b: ['ぶ', 'ば', 'ぼ', 'び', 'ん', 'べ', 1], v5m: ['む', 'ま', 'も', 'み', 'ん', 'め', 1], v5r: ['る', 'ら', 'ろ', 'り', 'っ', 'れ', 0], v5u: ['う', 'わ', 'お', 'い', 'っ', 'え', 0], 'v5k-s': ['く', 'か', 'こ', 'き', 'っ', 'け', 0], 'v5u-s': ['う', 'わ', 'お', 'い', 'う', 'え', 0], 'v5r-i': ['る', 'ら', 'ろ', 'り', 'っ', 'れ', 0] };
export const VERB = new Set([...Object.keys(GODAN), 'v5aru', 'v1', 'v1-s', 'vk', 'vs-i', 'vs-s', 'vz']);
export const INFLECT = new Set([...VERB, 'adj-i', 'adj-ix']);

// All stems of one inflecting word: calls add(surface, reading, stem class)
export function stems(w, r, pos, add) {
  const end = r.slice(-1);
  const W = w.slice(0, -1), R = r.slice(0, -1);
  if (pos === 'adj-i' || pos === 'adj-ix') {
    if (!w.endsWith('い')) return;
    add(W, R, C.ADJ);
    if (pos === 'adj-ix' || (w.endsWith('いい') && r.endsWith('いい'))) { // いい, かっこいい: other forms use よ
      const w2 = w.slice(0, -2), r2 = r.slice(0, -2);
      if (w.endsWith('いい')) add(`${w2}よ`, `${r2}よ`, C.ADJ);
      else add(W, `${r2}よ`, C.ADJ);
    }
    return;
  }
  if (pos === 'v1' || pos === 'v1-s') {
    if (end !== 'る' || !w.endsWith('る')) return;
    add(W, R, C.I1);
    if (pos === 'v1-s') add(W, R, C.V1S);
    return;
  }
  if (pos === 'vz') { // 感ずる
    if (!w.endsWith('ずる')) return;
    const w2 = w.slice(0, -2), r2 = r.slice(0, -2);
    add(w, r, C.DICT); add(`${w2}ずれ`, `${r2}ずれ`, C.E); add(`${w2}ぜ`, `${r2}ぜ`, C.SE);
    return;
  }
  if (pos === 'vk') {
    const w1 = w.slice(0, -1), last = w1.slice(-1); // 来る -> 来, くる -> く
    const r2 = r.slice(0, -2);
    if (last === '来') { add(w1, `${r2}く`, C.KU); add(w1, `${r2}き`, C.KI); add(w1, `${r2}こ`, C.KO); } else {
      const w2 = w.slice(0, -2);
      add(`${w2}く`, `${r2}く`, C.KU); add(`${w2}き`, `${r2}き`, C.KI); add(`${w2}こ`, `${r2}こ`, C.KO);
    }
    return;
  }
  if (pos === 'vs-i' || pos === 'vs-s') {
    if (!r.endsWith('する')) return;
    const w2 = w.slice(0, -2), r2 = r.slice(0, -2);
    if (w.endsWith('する')) {
      add(`${w2}す`, `${r2}す`, C.SU); add(`${w2}し`, `${r2}し`, C.SI); add(`${w2}さ`, `${r2}さ`, C.SA); add(`${w2}せ`, `${r2}せ`, C.SE);
      if (pos === 'vs-s') { add(`${w2}さ`, `${r2}さ`, C.A); add(`${w2}す`, `${r2}す`, C.DICT); add(`${w2}せ`, `${r2}せ`, C.ERU); }
    }
    return;
  }
  if (pos === 'v5aru') { // くださる, なさる, いらっしゃる
    if (!w.endsWith('る')) return;
    add(w, r, C.DICT); add(`${W}ら`, `${R}ら`, C.A); add(`${W}り`, `${R}り`, C.I); add(`${W}い`, `${R}い`, C.I); add(`${W}い`, `${R}い`, C.IMP); add(`${W}っ`, `${R}っ`, C.T); add(`${W}れ`, `${R}れ`, C.E); add(`${W}ろ`, `${R}ろ`, C.O);
    return;
  }
  const g = GODAN[pos];
  if (!g || !w.endsWith(g[0]) || end !== g[0]) return;
  add(w, r, C.DICT);
  add(W + g[1], R + g[1], C.A);
  add(W + g[2], R + g[2], C.O);
  add(W + g[3], R + g[3], C.I);
  add(W + g[4], R + g[4], g[6] ? C.D : C.T);
  add(W + g[5], R + g[5], C.E);
  if (pos !== 'v5r-i') add(W + g[5], R + g[5], C.ERU);
}

// Word classes
export const K = { N: 1, VS: 2, NA: 3, ADV: 4, V: 5, ADJ: 6, PN: 7, CONJ: 8, INT: 9, PRT: 10, AUX: 11, PRE: 12, ADN: 13, SUF: 14, CTR: 15, NUM: 16, EXP: 17, ADJT: 18, NAME: 19, UKATA: 20, UKANJI: 21, UHIRA: 22, PUNCT: 23, LATIN: 24, BOS: 25, EOS: 26, ADVTO: 27, NT: 28 };
export const K_NAME = Object.fromEntries(Object.entries(K).map(([k, v]) => [v, k]));
export const CONTENT = new Set([K.N, K.VS, K.NA, K.ADV, K.V, K.ADJ, K.PN, K.CONJ, K.INT, K.ADN, K.EXP, K.ADJT, K.ADVTO, K.SUF, K.PRE, K.CTR]);

function classOf(pos) {
  for (const p of pos) {
    if (p === 'pn') return K.PN;
    if (p === 'prt') return K.PRT;
    if (p === 'cop' || p === 'aux' || p === 'aux-v' || p === 'aux-adj') return K.AUX;
    if (p === 'conj') return K.CONJ;
    if (p === 'int') return K.INT;
    if (p === 'adj-pn') return K.ADN;
    if (p === 'ctr') return K.CTR;
    if (p === 'num') return K.NUM;
    if (p === 'suf' || p === 'n-suf') return K.SUF;
    if (p === 'pref' || p === 'n-pref') return K.PRE;
    if (p === 'adj-na') return K.NA;
    if (p === 'adv') return K.ADV;
    if (p === 'adv-to') return K.ADVTO;
    if (p === 'adj-t') return K.ADJT;
    if (p === 'n' || p === 'adj-no' || p === 'adj-f') return pos.includes('vs') ? K.VS : pos.includes('adj-na') ? K.NA : K.N;
    if (p === 'vs') return K.VS;
    if (p === 'exp') return K.EXP;
  }
  return K.N;
}

const PRI = (pri) => {
  let v = 0;
  for (const p of pri) {
    if (p === 'ichi1' || p === 'news1' || p === 'spec1' || p === 'gai1') v = Math.max(v, 3);
    else if (p[0] === 'n' && p[1] === 'f') v = Math.max(v, +p.slice(2) <= 12 ? 4 : +p.slice(2) <= 24 ? 3 : 2);
    else v = Math.max(v, 1);
  }
  return v;
};

// Flags of a written form
export const G = { KANA: 1, UK: 2, RARE: 4, IRREG: 8, OLD: 16, SEARCH: 32, KATAVAR: 64, NAME: 128, NOTFIRST: 256 };
const OLD = new Set(['arch', 'obs']);

export class Lexicon {
  constructor(jm) {
    this.seq = []; this.form = []; this.read = []; this.cat = []; this.flags = []; this.pri = []; this.ridx = []; this.stemLex = []; this.stemCls = []; this.stemRead = []; this.stemFin = [];
    this.map = new Map();   // surface -> [stem ids]
    this.entry = new Map(); // seq -> JMdict entry
    this.bySeq = new Map(); // seq -> [form ids]
    this.maxLen = 1;
    for (const e of jm) this.addEntry(e);
  }
  addStem(s, r, cls, lex, fin = F.NONE) {
    const id = this.stemLex.length;
    this.stemLex.push(lex); this.stemCls.push(cls); this.stemRead.push(r); this.stemFin.push(fin);
    const a = this.map.get(s);
    if (a) a.push(id); else this.map.set(s, [id]);
    if (s.length > this.maxLen) this.maxLen = s.length;
  }
  addForm(seq, form, read, cat, flags, pri, ridx, infl) {
    if (form.length > 24) return;
    const id = this.seq.length;
    this.seq.push(seq); this.form.push(form); this.read.push(read); this.cat.push(cat); this.flags.push(flags); this.pri.push(pri); this.ridx.push(ridx);
    let b = this.bySeq.get(seq);
    if (!b) this.bySeq.set(seq, b = []);
    b.push(id);
    let done = false;
    const seen = new Set();
    for (const p of infl) stems(form, read, p, (s, r, c) => { const key = `${s}|${r}|${c}`; if (s && !seen.has(key)) { seen.add(key); this.addStem(s, r, c, id); done = true; } });
    if (!done || !infl.length) this.addStem(form, read, C.NONE, id);
  }
  addEntry(e) {
    this.entry.set(e.seq, e);
    const pos = [...new Set(e.s.flatMap((s) => s.pos))];
    if (e.seq === 2089020) { this.addCopula(e.seq, C.COP); return; }
    if (e.seq === 1628500) { this.addCopula(e.seq, C.DESU); return; }
    const infl = pos.filter((p) => INFLECT.has(p));
    const other = pos.some((p) => !INFLECT.has(p) && !/^(vi|vt|exp|aux-v|aux-adj|aux|v2|v4|v-unspec|vn|vr|vs-c|unc)/.test(p));
    const first = e.s[0].pos;
    const cat0 = first.some((p) => p.startsWith('adj-i')) ? K.ADJ : first.some((p) => VERB.has(p)) ? K.V : classOf(first);
    const old = e.s.every((s) => s.misc.some((m) => OLD.has(m)));
    const uk = e.s.length && e.s[0].misc.includes('uk');
    const base = old ? G.OLD : 0;
    const put = (form, r, ridx, fl, pri) => {
      if (infl.length) this.addForm(e.seq, form, r.t, cat0 === K.ADJ || cat0 === K.V ? cat0 : (infl[0].startsWith('adj') ? K.ADJ : K.V), fl, pri, ridx, infl);
      if (!infl.length || other) this.addForm(e.seq, form, r.t, infl.length && (cat0 === K.V || cat0 === K.ADJ) ? classOf(pos.filter((p) => !INFLECT.has(p) && p !== 'vi' && p !== 'vt' && p !== 'exp')) : cat0, fl, pri, ridx, []);
    };
    const kflag = (inf) => (inf.includes('sK') ? G.SEARCH : 0) | (inf.includes('rK') || inf.includes('oK') ? G.RARE : 0) | (inf.includes('iK') || inf.includes('io') ? G.IRREG : 0);
    const rflag = (inf) => (inf.includes('sk') ? G.SEARCH : 0) | (inf.includes('rk') || inf.includes('ok') ? G.RARE : 0) | (inf.includes('ik') ? G.IRREG : 0);
    e.k.forEach((k, ki) => {
      let ri = 0;
      for (const r of e.r) {
        if (r.nok || (r.restr.length && !r.restr.includes(k.t))) continue;
        if (r.inf.includes('sk')) continue;
        put(k.t, r, ri, base | kflag(k.inf) | rflag(r.inf) | (uk ? G.UK : 0) | (ki ? G.NOTFIRST : 0), Math.max(0, Math.min(PRI(k.pri), PRI(r.pri))));
        ri++;
      }
    });
    e.r.forEach((r, ri) => {
      const fl = base | G.KANA | rflag(r.inf) | (uk || !e.k.length || r.nok ? G.UK : 0) | (ri ? G.NOTFIRST : 0);
      put(r.t, r, ri, fl, PRI(r.pri));
      // Words often written in katakana for effect or by convention: リンゴ, ダメ, コツ
      if (!infl.length && /^[\u3041-\u3096ー]+$/.test(r.t) && r.t.length >= 2 && !first.includes('prt')) this.addForm(e.seq, kata(r.t), r.t, cat0, fl | G.KATAVAR, 0, ri, []);
    });
  }
  addCopula(seq, cls) {
    const id = this.seq.length;
    this.seq.push(seq); this.form.push(cls === C.COP ? 'だ' : 'です'); this.read.push(this.form[id]); this.cat.push(K.AUX); this.flags.push(G.KANA | G.UK); this.pri.push(4); this.ridx.push(0);
    this.bySeq.set(seq, [id]);
    for (const [s, next, fin] of CHAIN[cls]) this.addStem(s, s, next === X ? C.NONE : next, id, fin);
  }
}

// ---------------------------------------------------------------- 3. numbers

// Numbers with their counters: 3人, 十八日, 1965年. The reading of the number and of the counter depend on each other.

const KD = { 〇: 0, 零: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const KU = { 十: 10, 百: 100, 千: 1000 };
const BIG = { 万: 10000, 億: 100000000, 兆: 1000000000000 };
const ONES = ['', 'いち', 'に', 'さん', 'よん', 'ご', 'ろく', 'なな', 'はち', 'きゅう'];

// Kana of a whole number, 1 to 10^16
export function kanaOf(v) {
  if (v === 0) return 'れい';
  let out = '';
  for (const [u, name] of [[1e12, 'ちょう'], [1e8, 'おく'], [1e4, 'まん'], [1, '']]) {
    const part = Math.floor(v / u) % 10000;
    if (!part) continue;
    const th = Math.floor(part / 1000), h = Math.floor(part / 100) % 10, t = Math.floor(part / 10) % 10, o = part % 10;
    let s = '';
    if (th) s += th === 1 ? (u > 1 && u < 1e12 ? 'いっせん' : 'せん') : th === 3 ? 'さんぜん' : th === 8 ? 'はっせん' : `${ONES[th]}せん`;
    if (h) s += h === 1 ? 'ひゃく' : h === 3 ? 'さんびゃく' : h === 6 ? 'ろっぴゃく' : h === 8 ? 'はっぴゃく' : `${ONES[h]}ひゃく`;
    if (t) s += (t === 1 ? '' : ONES[t]) + 'じゅう';
    if (o) s += ONES[o];
    if (u === 1e12) s = s.replace(/いち$/, 'いっ').replace(/はち$/, 'はっ').replace(/じゅう$/, 'じゅっ');
    out += s + name;
  }
  return out;
}

// Counter -> [kana, kind]. kind: how number and counter change each other.
//  k: 1 6 8 10 100 -> small っ;  s: 1 8 10 -> small っ;  t: same as s;  h: 1 6 8 10 100 -> っ + ぱ, 3 -> ば/ぱ;  n: no change
const CTR = {
  人: ['にん', 'nin'], 名: ['めい', 'n'], 日: ['にち', 'nichi'], 月: ['がつ', 'gatsu'], 年: ['ねん', 'yo'], 時: ['じ', 'ji'], 分: ['ふん', 'fun'], 秒: ['びょう', 'n'],
  歳: ['さい', 's'], 才: ['さい', 's'], 回: ['かい', 'k'], 円: ['えん', 'yo'], 度: ['ど', 'n'], 個: ['こ', 'k'], 本: ['ほん', 'hb'], 枚: ['まい', 'n'], 台: ['だい', 'n'],
  匹: ['ひき', 'hb'], 冊: ['さつ', 's'], 階: ['かい', 'kai'], 杯: ['はい', 'hb'], 週間: ['しゅうかん', 's'], 時間: ['じかん', 'ji'], 日間: ['にちかん', 'nichikan'], 年間: ['ねんかん', 'yo'],
  分間: ['ふんかん', 'fun'], 秒間: ['びょうかん', 'n'], 番: ['ばん', 'n'], 番目: ['ばんめ', 'n'], 号: ['ごう', 'n'], 倍: ['ばい', 'n'], 点: ['てん', 't'], 位: ['い', 'n'], 件: ['けん', 'k'],
  世紀: ['せいき', 's'], 年生: ['ねんせい', 'yo'], 代: ['だい', 'n'], 軒: ['けん', 'ken'], 頭: ['とう', 't'], 羽: ['わ', 'wa'], 足: ['そく', 'soku'], 着: ['ちゃく', 't'], 通: ['つう', 't'], 丁目: ['ちょうめ', 't'],
  か月: ['かげつ', 'k'], ヶ月: ['かげつ', 'k'], カ月: ['かげつ', 'k'], ヵ月: ['かげつ', 'k'], ケ月: ['かげつ', 'k'], 箇月: ['かげつ', 'k'], か国: ['かこく', 'k'], ヶ国: ['かこく', 'k'], カ国: ['かこく', 'k'], ヵ国: ['かこく', 'k'],
  か所: ['かしょ', 'k'], ヶ所: ['かしょ', 'k'], カ所: ['かしょ', 'k'], ヵ所: ['かしょ', 'k'], か国語: ['かこくご', 'k'], ヶ国語: ['かこくご', 'k'], カ国語: ['かこくご', 'k'], 歩: ['ほ', 'hp'], 泊: ['はく', 'hp'], 発: ['はつ', 'hp'], 票: ['ひょう', 'hb'],
  回目: ['かいめ', 'k'], 度目: ['どめ', 'n'], 人目: ['にんめ', 'nin'], 年目: ['ねんめ', 'yo'], 日目: ['にちめ', 'nichi'], 年前: ['ねんまえ', 'yo'], 週: ['しゅう', 's'], 周年: ['しゅうねん', 's'], 年代: ['ねんだい', 'yo'], 人前: ['にんまえ', 'n'],
  隻: ['せき', 's'], 機: ['き', 'k'], 校: ['こう', 'k'], 社: ['しゃ', 's'], 章: ['しょう', 's'], 巻: ['かん', 'k'], 行: ['ぎょう', 'n'], 語: ['ご', 'n'], 問: ['もん', 'n'], 敗: ['はい', 'hp'], 勝: ['しょう', 's'], 曲: ['きょく', 'k'], 話: ['わ', 'n'], 坪: ['つぼ', 'n'], 畳: ['じょう', 'yo'], 割: ['わり', 'n'], 段: ['だん', 'n'], 列: ['れつ', 'n'], 種類: ['しゅるい', 's'], 組: ['くみ', 'n'], 部: ['ぶ', 'n'], 票差: ['ひょうさ', 'hb'], 世: ['せい', 's'], 銭: ['せん', 's'], 錠: ['じょう', 'n'], 粒: ['つぶ', 'n'], 箱: ['はこ', 'n'], 皿: ['さら', 'n'], 県: ['けん', 'k'], 品: ['しな', 'n'],
};
const DAY = { 1: 'ついたち', 2: 'ふつか', 3: 'みっか', 4: 'よっか', 5: 'いつか', 6: 'むいか', 7: 'なのか', 8: 'ようか', 9: 'ここのか', 10: 'とおか', 14: 'じゅうよっか', 20: 'はつか', 24: 'にじゅうよっか' };
const small = (s) => s.replace(/いち$/, 'いっ').replace(/ろく$/, 'ろっ').replace(/はち$/, 'はっ').replace(/じゅう$/, 'じゅっ').replace(/ひゃく$/, 'ひゃっ').replace(/びゃく$/, 'びゃっ').replace(/ぴゃく$/, 'ぴゃっ');
const P = { は: 'ぱ', ひ: 'ぴ', ふ: 'ぷ', へ: 'ぺ', ほ: 'ぽ' }, B = { は: 'ば', ひ: 'び', ふ: 'ぶ', へ: 'べ', ほ: 'ぼ' };

// [number kana, counter kana, whole word is irregular]
export function countKana(v, ctr) {
  const [kana, kind] = CTR[ctr];
  const n = kanaOf(v), o = v % 10, tens = v % 100;
  const last = o || (tens ? 10 : v % 1000 ? 100 : 1000);
  switch (kind) {
    case 'nin':
      if (v === 1) return ['', kana.replace('にん', 'ひとり'), 1];
      if (v === 2) return ['', kana.replace('にん', 'ふたり'), 1];
      return [o === 4 ? n.replace(/よん$/, 'よ') : n.replace(/なな$/, 'なな'), kana, 0];
    case 'nichi': case 'nichikan': {
      const d = DAY[v];
      if (d && !(v === 1 && kind === 'nichikan') && !(v === 1 && ctr === '日目')) return ['', d + (kind === 'nichikan' ? 'かん' : ctr === '日目' ? 'め' : ''), 1];
      return [n.replace(/なな$/, 'しち').replace(/きゅう$/, 'く'), kana, 0];
    }
    case 'gatsu': return [n.replace(/よん$/, 'し').replace(/なな$/, 'しち').replace(/きゅう$/, 'く'), kana, 0];
    case 'ji': return [n.replace(/よん$/, 'よ').replace(/なな$/, 'しち').replace(/きゅう$/, 'く'), kana, 0];
    case 'yo': return [n.replace(/よん$/, 'よ'), kana, 0];
    case 'fun': return last === 1 || last === 6 || last === 8 || last === 10 || last === 100 ? [small(n), kana.replace('ふん', 'ぷん'), 0] : last === 3 || last === 4 ? [n, kana.replace('ふん', 'ぷん'), 0] : [n, kana, 0];
    case 'k': return [1, 6, 8, 10, 100].includes(last) ? [small(n), kana, 0] : [n, kana, 0];
    case 'kai': return [1, 6, 8, 10, 100].includes(last) ? [small(n), kana, 0] : last === 3 ? [n, 'がい', 0] : [n, kana, 0];
    case 'ken': return [1, 6, 8, 10, 100].includes(last) ? [small(n), kana, 0] : last === 3 ? [n, 'げん', 0] : [n, kana, 0];
    case 's': case 't': case 'soku': if (ctr === '歳' && v === 20) return ['', 'はたち', 1]; return [1, 8, 10].includes(last) ? [small(n), kana, 0] : last === 3 && kind === 'soku' ? [n, 'ぞく', 0] : [n, kana, 0];
    case 'hb': return [1, 6, 8, 10, 100].includes(last) ? [small(n), P[kana[0]] + kana.slice(1), 0] : last === 3 || last === 1000 ? [n, B[kana[0]] + kana.slice(1), 0] : [n, kana, 0];
    case 'hp': return [1, 6, 8, 10, 100].includes(last) ? [small(n), P[kana[0]] + kana.slice(1), 0] : last === 3 || last === 4 ? [n, P[kana[0]] + kana.slice(1), 0] : [n, kana, 0];
    case 'wa': return last === 3 ? [n, 'わ', 0] : [n, kana, 0];
    default: return [n, kana, 0];
  }
}

const half = (c) => (c >= '０' && c <= '９' ? c.charCodeAt(0) - 0xff10 : c.charCodeAt(0) - 48);

// The number at position i: [value, end, "digits" | "kanji" | "mixed"] or null
function parse(text, i) {
  let j = i, v = 0, any = false;
  if (isDigit(text[i] || '')) {
    while (j < text.length && (isDigit(text[j]) || ((text[j] === ',' || text[j] === '，') && /^[0-9０-９]{3}(?![0-9０-９])/.test(text.slice(j + 1, j + 5))))) { if (isDigit(text[j])) v = v * 10 + half(text[j]); j++; }
    if (/[.．]/.test(text[j] || '') && isDigit(text[j + 1] || '')) return null; // decimals: left to the general rules
    let end = j, kind = 'digits';
    while (BIG[text[end]] || (KU[text[end]] && text[end] !== '十')) { v *= BIG[text[end]] || KU[text[end]]; end++; kind = 'mixed'; let w = 0, k = end; while (isDigit(text[k] || '')) { w = w * 10 + half(text[k]); k++; } if (k > end) { v += w; end = k; } else break; }
    return [v, end, kind, j];
  }
  let total = 0, sec = 0, cur = 0, seen = 0;
  while (j < text.length) {
    const c = text[j];
    if (c in KD) { cur = seen ? cur * 10 + KD[c] : KD[c]; seen = 1; } else if (KU[c]) { sec += (seen ? cur : 1) * KU[c]; cur = 0; seen = 0; } else if (BIG[c] && (sec || seen)) { total += (sec + (seen ? cur : 0)) * BIG[c]; sec = 0; cur = 0; seen = 0; } else break;
    any = true; j++;
  }
  if (!any) return null;
  return [total + sec + (seen ? cur : 0), j, 'kanji', j];
}

export function numberEdges(text, i) {
  const c = text[i];
  if (!(isDigit(c) || c in KD || KU[c])) return [];
  if (i > 0 && (isDigit(text[i - 1]) || (/[.．,，]/.test(text[i - 1]) && isDigit(text[i - 2] || '')) || (text[i - 1] in KD && !isDigit(c)) || (KU[text[i - 1]] && !isDigit(c)))) return [];
  const p = parse(text, i);
  if (!p || p[0] > 1e15) return [];
  const [v, end, kind, dend] = p;
  const out = [];
  const digits = text.slice(i, dend);
  const mk = (e, read, alt, ctr) => out.push({ s: i, e, lex: -1, seq: ctr ? -20 : -21, cat: K.NUM, fin: 0, read, alt, stem: e - i, name: 0, num: v, ctr });
  const n = kanaOf(v);
  // the bare number
  if (kind === 'digits') mk(end, digits, [digits, n], ''); else if (kind === 'mixed') mk(end, n, [n, digits + kanaOf(v).replace(/^.*?(?=(まん|おく|ちょう|せん|ひゃく|ぜん|びゃく|ぴゃく))/, ''), n.replace('なな', 'しち')], ''); else mk(end, n, [n, n.replace('なな', 'しち'), n.replace('よん', 'し'), n.replace('きゅう', 'く')], '');
  for (let len = 4; len >= 1; len--) {
    const k = text.substr(end, len);
    if (k.length !== len || !CTR[k] || v < 1) continue;
    if (len === 1 && /^[週時分秒日年]間/.test(text.substr(end, 2))) continue; // 1週間, not 1週 + 間
    const [a, b, irr] = countKana(v, k);
    const full = a + b;
    const alts = [full];
    if (kind === 'digits' && !irr) alts.unshift(digits + b);
    alts.push(...[full.replace('じゅっ', 'じっ'), full.replace(/なな/, 'しち'), full.replace('しち', 'なな'), n + CTR[k][0], full.replace('よん', 'よ'), full.replace('きゅう', 'く'), full.replace('く', 'きゅう')]);
    if (k === '日' && v === 1) alts.push('いちにち');
    if (k === '人' && v <= 2) alts.push(n + 'にん');
    if (k === '年' || k === '円') alts.push(`${digits}${b}`);
    if (k === '歳' && v === 20) alts.push('にじゅっさい', 'にじっさい');
    if (k === '階' && v % 10 === 3) alts.push(n + 'かい');
    if (k === '月' || k === '日') alts.push(digits + b);
    if (kind === 'digits') alts.push(digits + CTR[k][0]);
    mk(end + len, alts[0], [...new Set(alts)], k);
  }
  return out;
}

// ---------------------------------------------------------------- 4. furigana

// Lining up kana with kanji, and reading furigana markup.

const DAKU = { か: 'が', き: 'ぎ', く: 'ぐ', け: 'げ', こ: 'ご', さ: 'ざ', し: 'じ', す: 'ず', せ: 'ぜ', そ: 'ぞ', た: 'だ', ち: 'ぢ', つ: 'づ', て: 'で', と: 'ど', は: 'ば', ひ: 'び', ふ: 'ぶ', へ: 'べ', ほ: 'ぼ' };
const HAND = { は: 'ぱ', ひ: 'ぴ', ふ: 'ぷ', へ: 'ぺ', ほ: 'ぽ' };

export function shapes(r) { // the sounds a kanji reading can take inside a word
  const out = new Set([r]);
  if (DAKU[r[0]]) out.add(DAKU[r[0]] + r.slice(1));
  if (HAND[r[0]]) out.add(HAND[r[0]] + r.slice(1));
  for (const x of [...out]) if (x.length > 1 && /[つちくき]$/.test(x)) out.add(`${x.slice(0, -1)}っ`);
  return out;
}

export class Aligner {
  constructor(kanjidic) { this.kd = kanjidic; this.memo = new Map(); }
  // can this run of kanji be read this way from the readings of its kanji? 1 = fully, less = partly
  fit(run, r) {
    const key = `${run}|${r}`;
    if (this.memo.has(key)) return this.memo.get(key);
    const go = (i, p) => { // best number of kanji explained
      if (i === run.length) return p === r.length ? 0 : -99;
      let best = -99;
      const kd = this.kd.get(run[i] === '々' && i ? run[i - 1] : run[i]);
      for (const base of kd ? kd.r : []) for (const s of shapes(base)) if (r.startsWith(s, p)) best = Math.max(best, 1 + go(i + 1, p + s.length));
      for (let k = 1; k <= 4 && p + k <= r.length; k++) best = Math.max(best, go(i + 1, p + k));
      return best;
    };
    const v = go(0, 0) / run.length;
    this.memo.set(key, v);
    return v;
  }
  // [[surface, reading or ""], ...] for one word, or null when kana and reading do not agree
  split(w, reading) {
    const r = hira(reading);
    if (hira(w) === r) return [[w, '']];
    const parts = [];
    for (const c of w) { const k = isKanji(c) || isDigit(c) || c === 'ヶ' || c === 'ヵ' || c === 'ケ' && /[0-9０-９一二三四五六七八九十数何]ケ/.test(w); const l = parts[parts.length - 1]; if (l && l[1] === k) l[0] += c; else parts.push([c, k]); }
    const sols = [];
    const go = (i, p, acc) => {
      if (sols.length > 40) return;
      if (i === parts.length) { if (p === r.length) sols.push(acc); return; }
      const [s, k] = parts[i];
      if (!k) { if (r.startsWith(hira(s), p)) go(i + 1, p + s.length, [...acc, [s, '']]); return; }
      for (let e = p + 1; e <= r.length; e++) go(i + 1, e, [...acc, [s, r.slice(p, e)]]);
    };
    go(0, 0, []);
    if (!sols.length) return null;
    if (sols.length === 1) return sols[0];
    let best = null, bv = -Infinity;
    for (const s of sols) { let v = 0; for (const [a, b] of s) if (b) v += this.fit(a, b) * a.length - 0.01 * Math.abs(b.length - 2 * a.length); if (v > bv) { bv = v; best = s; } }
    return best;
  }
}

// Anki furigana: " 漢字[かんじ]", <b> marks the word. -> {segs, text, mark: [start, end] or null, marks}
export function parseAnki(f) {
  const s = f.replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/<br\s*\/?>/g, '');
  const segs = [], marks = [];
  let text = '', open = -1;
  for (const t of s.split(/(<\/?b>)/)) {
    if (t === '<b>') { open = text.length; continue; }
    if (t === '</b>') { if (open >= 0) { const l = marks[marks.length - 1]; if (l && l[1] === open) l[1] = text.length; else marks.push([open, text.length]); } open = -1; continue; }
    let i = 0;
    const plain = (x) => { const y = x.replace(/ /g, ''); if (y) { segs.push([y, '']); text += y; } };
    for (const m of t.matchAll(/ ?([^ [\]<>]+)\[([^\]]*)\]/g)) { plain(t.slice(i, m.index)); segs.push([m[1], m[2]]); text += m[1]; i = m.index + m[0].length; }
    plain(t.slice(i));
  }
  return { segs, text, marks };
}

// Cut segments so that each kanji run stands alone: [食べ物, たべもの] -> [食, た][べ, ][物, もの]
export function refine(segs, al) {
  const out = [];
  for (const [a, r] of segs) {
    if (!r) { out.push([a, '']); continue; }
    if (/[0-9０-９]/.test(a)) { out.push([a, r]); continue; }
    const s = al.split(a, r);
    if (s) out.push(...s); else out.push([a, r]);
  }
  return out;
}

// ---------------------------------------------------------------- 5. analyser

// A lattice analyser for modern Japanese over the JMdict lexicon. The best path maximises
//   sum(log frequency of the word) + learned weights of features of a token and of two neighbouring tokens.
// Weights are learned by an averaged structured perceptron from sentences whose words or readings people have
// already marked (Tatoeba's index lines, decks and school dictionary with furigana). The marks are partial, so the
// right answer is itself searched for: the best path that agrees with the marks.

const BITS = 22, SIZE = 1 << BITS, MASK = SIZE - 1;
const mix = (a, b) => { let h = Math.imul(a ^ (b + 0x9e3779b9 + (a << 6) + (a >>> 2)), 0x85ebca6b); h ^= h >>> 13; return Math.imul(h, 0xc2b2ae35) ^ (h >>> 16); };
const S0 = 0x1234567;
const h2 = (t, a) => (mix(mix(0x1234567, t), a) >>> 0) & MASK;
const h3 = (t, a, b) => (mix(mix(mix(0x1234567, t), a), b) >>> 0) & MASK;
const h4 = (t, a, b, c) => (mix(mix(mix(mix(0x1234567, t), a), b), c) >>> 0) & MASK;
const h5 = (t, a, b, c, d) => (mix(mix(mix(mix(mix(0x1234567, t), a), b), c), d) >>> 0) & MASK;

const strHash = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h | 0; };
const charType = (c) => (c === undefined ? 0 : isKanji(c) ? 1 : isHira(c) ? 2 : isKata(c) ? 3 : isDigit(c) ? 4 : isLatin(c) ? 5 : 6);

export class Analyzer {
  constructor(lex) {
    this.lex = lex;
    this.w = new Float32Array(SIZE);
    this.acc = new Float64Array(SIZE); // for averaging
    this.t = 1;
    this.base = new Float32Array(lex.seq.length);
    this.weak = new Uint8Array(lex.seq.length);
    this.amb = new Uint8Array(lex.seq.length);   // the spelling also stands for another word
    this.multi = new Uint8Array(lex.seq.length); // ... that is read otherwise
    this.names = null; // optional: Map(kanji string -> [readings]) for names not in JMdict
  }

  // Log-frequency prior of every written form
  setPrior(freqOfSeq, total) {
    const L = this.lex;
    for (let i = 0; i < L.seq.length; i++) {
      const f = freqOfSeq(L.seq[i]) + 0.03 + 0.08 * L.pri[i];
      const fl = L.flags[i];
      let b = Math.log(f / total);
      if (fl & G.KANA && !(fl & G.UK)) b -= 3;                 // a word normally written in kanji
      if (!(fl & G.KANA) && fl & G.UK) b -= 1.5;               // kanji form of a word normally in kana
      if (fl & G.KATAVAR) b -= 2.5;
      if (fl & (G.RARE | G.SEARCH)) b -= 3;
      if (fl & G.IRREG) b -= 2;
      if (fl & G.OLD) b -= 5;
      if (L.ridx[i]) b -= 1.2 * Math.min(3, L.ridx[i]);
      this.base[i] = Math.max(b, -26);
      // に for 荷, は for 羽: never meant in running text, and they would fill the lattice
      const kana = !hasKanji(L.form[i]);
      this.weak[i] = (b < -17.5 && kana && L.form[i].length <= 2 && L.cat[i] !== K.PRT && L.cat[i] !== K.AUX) || (kana && L.cat[i] === K.PRE && L.form[i].length === 1 && !/[おごみ]/.test(L.form[i])) ? 1 : 0;
    }
  }

  // Spellings that stand for several words (辛い からい/つらい; いる 居る/要る). Returns [form id, ...] groups.
  markShared() {
    const L = this.lex, by = new Map();
    for (let i = 0; i < L.seq.length; i++) { if (this.weak[i] || this.base[i] < -19 || L.flags[i] & (G.SEARCH | G.KATAVAR)) continue; const f = L.form[i]; if (f.length < 2 && !hasKanji(f)) continue; let a = by.get(f); if (!a) by.set(f, a = []); a.push(i); }
    const out = [];
    for (const a of by.values()) {
      if (a.length < 2) continue;
      const top = Math.max(...a.map((i) => this.base[i]));
      const b = a.filter((i) => this.base[i] > top - 9);
      if (new Set(b.map((i) => L.seq[i])).size < 2) continue;
      const readings = hasKanji(L.form[b[0]]) ? new Set(b.map((i) => hira(L.read[i]))).size : 1;
      for (const i of b) { this.amb[i] = 1; if (readings > 1) this.multi[i] = 1; }
      out.push(b);
    }
    return out;
  }

  expand(text, pos, state, memo) {
    const key = pos * 64 + state;
    const m = memo.get(key);
    if (m) return m;
    const out = [];
    memo.set(key, out);
    for (const [s, next, fin] of CHAIN[state]) {
      if (s && !text.startsWith(s, pos)) continue;
      const p = pos + s.length;
      if (next < 0) { if (!out.some((o) => o[0] === p && o[1] === fin)) out.push([p, fin]); } else for (const o of this.expand(text, p, next, memo)) if (!out.some((x) => x[0] === o[0] && x[1] === o[1])) out.push(o);
    }
    return out;
  }

  // All tokens that could stand in the text. edge: {s, e, lex (form id or -1), seq, cat, fin, read, stem (length of the looked-up part), u: score of its own features, f: features}
  edges(text) {
    const L = this.lex, n = text.length, by = Array.from({ length: n + 1 }, () => []), memo = new Map();
    const add = (e) => { by[e.s].push(e); };
    for (let i = 0; i < n; i++) {
      const c = text[i], ct = charType(c);
      const max = Math.min(L.maxLen, n - i);
      const nums = numberEdges(text, i);
      let numLen = 0; // 四番: 四 is よん here, not the word 四 (し)
      if (nums.some((e) => e.ctr)) while (i + numLen < n && /[〇一二三四五六七八九十百千]/.test(text[i + numLen])) numLen++;
      for (let len = 1; len <= max; len++) {
        if (len <= numLen) continue;
        const ids = L.map.get(text.substr(i, len));
        if (!ids) continue;
        const j = i + len;
        for (const id of ids) {
          const lx = L.stemLex[id], cls = L.stemCls[id];
          if (len <= 2 && this.weak[lx]) continue;
          if (cls === C.NONE || cls === C.DICT || cls === C.IMP) add({ s: i, e: j, lex: lx, seq: L.seq[lx], cat: L.cat[lx], fin: cls === C.DICT ? F.END : cls === C.IMP ? F.IMP : L.stemFin[id], read: L.stemRead[id], stem: len, name: 0 });
          else for (const [end, fin] of this.expand(text, j, cls, memo)) add({ s: i, e: end, lex: lx, seq: L.seq[lx], cat: L.cat[lx], fin, read: L.stemRead[id] + text.slice(j, end), stem: len, name: 0 });
        }
      }
      for (const e of nums) add(e);
      if (ct === 3) { // an unlisted katakana word
        if (i === 0 || charType(text[i - 1]) !== 3) { let j = i + 1; while (j < n && (charType(text[j]) === 3 || (text[j] === '・' && charType(text[j + 1]) === 3))) j++; add({ s: i, e: j, lex: -1, seq: -1, cat: K.UKATA, fin: 0, read: text.slice(i, j), stem: j - i, name: 0 }); const k = text.slice(i, j).indexOf('・'); if (k > 0) add({ s: i, e: i + k, lex: -1, seq: -1, cat: K.UKATA, fin: 0, read: text.slice(i, i + k), stem: k, name: 0 }); }
        else if (text[i - 1] === '・') { let j = i + 1; while (j < n && charType(text[j]) === 3) j++; add({ s: i, e: j, lex: -1, seq: -1, cat: K.UKATA, fin: 0, read: text.slice(i, j), stem: j - i, name: 0 }); }
      } else if (ct === 1) {
        let j = i + 1;
        while (j < n && j < i + 6 && charType(text[j]) === 1) j++;
        for (let k = i + 1; k <= j; k++) add({ s: i, e: k, lex: -1, seq: -2, cat: K.UKANJI, fin: 0, read: null, stem: k - i, name: 0 });
        if (this.names) for (let k = i + 1; k <= j; k++) for (const r of this.names.get(text.slice(i, k)) || []) add({ s: i, e: k, lex: -1, seq: -7, cat: K.NAME, fin: 0, read: r, stem: k - i, name: 1 });
      } else if (ct === 4 || ct === 5) {
        if (i === 0 || charType(text[i - 1]) !== ct) { let j = i + 1; while (j < n && (charType(text[j]) === ct || (/[.,．，:'’\-]/.test(text[j]) && charType(text[j + 1]) === ct))) j++; if (ct === 5 || !/^[0-9０-９]+$/.test(text.slice(i, j))) add({ s: i, e: j, lex: -1, seq: -4, cat: K.LATIN, fin: 0, read: text.slice(i, j), stem: j - i, name: 0 }); }
      } else if (ct === 2) add({ s: i, e: i + 1, lex: -1, seq: -3, cat: K.UHIRA, fin: 0, read: c, stem: 1, name: 0 });
      if (ct === 6 || (ct !== 1 && ct !== 2)) add({ s: i, e: i + 1, lex: -1, seq: ct === 6 ? -5 : -6, cat: K.PUNCT, fin: 0, read: c, stem: 1, name: 0 });
    }
    for (let i = 0; i < n; i++) for (const e of by[i]) this.score(text, e);
    return by;
  }

  score(text, e) {
    const L = this.lex, lx = e.lex, f = [];
    const len = e.e - e.s;
    const prev = text[e.s - 1], next = text[e.e];
    const surf = text.slice(e.s, e.e);
    let b;
    if (lx >= 0) {
      b = this.base[lx];
      f.push(h2(1, lx), h2(2, e.seq), h4(3, e.cat, e.fin, 0), h3(8, e.seq, e.fin), h4(6, L.flags[lx] & 127, e.cat, 0), h4(5, L.pri[lx], e.cat, 0), h4(7, L.ridx[lx], hasKanji(L.form[lx]) ? 1 : 0, 0));
      f.push(h3(10, lx, next === undefined ? 0 : next.charCodeAt(0)), h3(11, lx, prev === undefined ? 0 : prev.charCodeAt(0)));
      if (len > e.stem) { f.push(h2(12, strHash(text.slice(e.s + e.stem, e.e)))); b -= 0.6; }
      if (e.fin === F.MZ) b -= 5;
      if (e.fin === F.STEM) b -= 2;
      if (e.fin === F.IMP) b -= 2;
      // An adjective cannot stand before を, へ, は, に: その臭いは is におい, not くさい. (高いはず, 高いに違いない can.)
      if (e.cat === K.ADJ && e.fin === F.END && (/^(?:を|へ|は(?!ず)|に(?!違|ちが|決|き[まめ]|も|は|越|し|過|すぎ|つれ|つけ|せ))/.test(text.slice(e.e, e.e + 3)) || (/[のな]/.test(prev || '') && /^[がも]/.test(next || '')))) b -= 9;
    } else if (e.cat === K.UKATA) b = -16.5 - 0.1 * len;
    else if (e.cat === K.UKANJI) b = -16 - 5 * len;
    else if (e.cat === K.NAME) b = -17 - 0.5 * len;
    else if (e.cat === K.NUM) b = -6;
    else if (e.cat === K.LATIN) b = -8;
    else if (e.cat === K.UHIRA) b = -22;
    else b = e.seq === -5 ? -1 : -25;
    if (lx < 0) f.push(h4(3, e.cat, e.fin, 0), h4(13, e.cat, Math.min(len, 8), 0));
    if (lx >= 0 && this.amb[lx]) { // a spelling shared by several words: the kanji and katakana around it help to tell them apart
      const from = Math.max(0, e.s - 8), to = Math.min(text.length, e.e + 8);
      for (let i = from; i < to; i++) if ((i < e.s || i >= e.e) && (isKanji(text[i]) || isKata(text[i]))) f.push(h3(30, lx, text.charCodeAt(i)));
    }
    let kj = 0;
    for (let i = 0; i < surf.length; i++) if (isKanji(surf[i])) kj++;
    f.push(h5(4, e.cat, Math.min(kj, 5), Math.min(len - kj, 8), 0));
    f.push(h5(9, charType(prev), charType(surf[0]), charType(surf[len - 1]) * 8 + charType(next), e.cat));
    let u = b;
    const w = this.w;
    for (let i = 0; i < f.length; i++) u += w[f[i]];
    e.f = f; e.u = u; e.b = b;
  }

  // Hashes that depend on one token only are kept on it: the lattice asks for each pair of neighbours.
  left(p) {
    const cf = p.cat * 32 + p.fin;
    p.l = [mix(mix(S0, 20), cf), mix(mix(S0, 21), p.seq), mix(mix(S0, 22), cf), mix(mix(S0, 23), p.seq), mix(mix(S0, 24), cf)];
    return p.l;
  }
  bigram(p, q, out) {
    // p, q: tokens (or the sentence boundary)
    const l = p.l || this.left(p);
    const a = (mix(l[0], q.cat) >>> 0) & MASK, b = (mix(l[1], q.cat) >>> 0) & MASK, c = (mix(l[2], q.seq) >>> 0) & MASK, d = (mix(l[3], q.seq) >>> 0) & MASK, e = (mix(l[4], q.cat * 32 + q.fin) >>> 0) & MASK;
    if (out) { out.push(a, b, c, d, e); return 0; }
    const w = this.w;
    return w[a] + w[b] + w[c] + w[d] + w[e];
  }

  // The word before a particle and the word after it (目が覚める, 傘をさす). The word before is taken from the best path
  // that ends in the particle, so this is a cheap approximation of a longer memory.
  skip(c, q, out) {
    const p = c[0], pp = c[2];
    if (p.cat !== K.PRT || !pp || pp[0].seq === undefined) return 0;
    const l = c[4] || (c[4] = [mix(mix(mix(S0, 25), pp[0].seq), p.seq), mix(mix(mix(S0, 26), pp[0].cat), p.seq), mix(mix(mix(S0, 27), pp[0].seq), p.seq)]);
    const a = (mix(l[0], q.seq) >>> 0) & MASK, b = (mix(l[1], q.seq) >>> 0) & MASK, d = (mix(l[2], q.cat) >>> 0) & MASK;
    if (out) { out.push(a, b, d); return 0; }
    const w = this.w;
    return w[a] + w[b] + w[d];
  }

  // Best path. `bonus(edge)` may add to an edge's score (marks known to be right), `ok(edge)` may forbid it.
  // `gold`: full reading of the text with offsets, see goldOf(); then only tokens whose reading agrees are used.
  decode(text, { bonus = null, gold = null, by = null, margins = false } = {}) {
    by = by || this.edges(text);
    const n = text.length;
    const BOS = { s: -1, e: 0, cat: K.BOS, fin: 0, seq: -10 }, EOS = { s: n, e: n, cat: K.EOS, fin: 0, seq: -11, u: 0 };
    // Nodes are (position, offset in the reading); without a gold reading the offset is always 0.
    const ends = Array.from({ length: n + 1 }, () => new Map());
    ends[0].set(0, [[BOS, 0, null]]);
    const starts = margins ? Array.from({ length: n + 1 }, () => []) : null;
    for (let i = 0; i <= n; i++) {
      if (!ends[i].size) continue;
      for (const [off, cells] of ends[i]) {
        if (i === n) continue;
        for (const e of by[i]) {
          let off2 = 0, read = e.read;
          if (gold) {
            const r = gold.match(e, off);
            if (r === null) continue;
            off2 = r.off; read = r.read;
          }
          let best = -Infinity, arg = null;
          for (const c of cells) { const v = c[1] + this.bigram(c[0], e, null) + this.skip(c, e, null); if (v > best) { best = v; arg = c; } }
          let u = e.u;
          if (bonus) u += bonus(e);
          const cell = [e, best + u, arg, read];
          let m = ends[e.e].get(off2);
          if (!m) ends[e.e].set(off2, m = []);
          m.push(cell);
        }
      }
    }
    let best = -Infinity, arg = null;
    for (const [off, cells] of ends[n]) {
      if (gold && off !== gold.len) continue;
      for (const c of cells) { const v = c[1] + this.bigram(c[0], EOS, null); if (v > best) { best = v; arg = c; } }
    }
    if (!arg) return null;
    const path = [];
    for (let c = arg; c && c[0].cat !== K.BOS; c = c[2]) path.push(c);
    path.reverse();
    const out = { score: best, tokens: path.map((c) => ({ ...c[0], read: c[3] ?? c[0].read })) };
    if (margins && !gold) out.alt = this.maxMarginals(by, ends, n, EOS, bonus);
    return out;
  }

  // For every edge, the score of the best path through it (forward score + backward score).
  maxMarginals(by, ends, n, EOS, bonus) {
    const back = new Map(), cellOf = new Map(), res = [];
    for (let i = 1; i <= n; i++) for (const cells of ends[i].values()) for (const c of cells) cellOf.set(c[0], c);
    const bwd = (c) => {
      const e = c[0];
      if (back.has(e)) return back.get(e);
      let v;
      if (e.e === n) v = this.bigram(e, EOS, null);
      else {
        v = -Infinity;
        for (const q of by[e.e]) { const cq = cellOf.get(q); if (!cq) continue; const x = this.bigram(e, q, null) + this.skip(c, q, null) + q.u + (bonus ? bonus(q) : 0) + bwd(cq); if (x > v) v = x; }
      }
      back.set(e, v);
      return v;
    };
    for (const c of cellOf.values()) res.push([c[0], c[1] + bwd(c)]);
    return res;
  }

  update(tokens, sign, text) {
    const n = text.length;
    let c = [{ cat: K.BOS, fin: 0, seq: -10 }, 0, null];
    const f = [];
    for (const t of tokens) { for (const x of t.f) f.push(x); this.bigram(c[0], t, f); this.skip(c, t, f); c = [t, 0, c]; }
    this.bigram(c[0], { cat: K.EOS, fin: 0, seq: -11 }, f);
    const d = sign * this.rate;
    for (const x of f) { this.w[x] += d; this.acc[x] += d * this.t; }
  }

  finish() { // replace weights by their average over training
    for (let i = 0; i < SIZE; i++) this.w[i] -= this.acc[i] / this.t;
    this.acc = null;
  }
}

// The reading of a whole text from furigana segments [[surface, reading or ""], ...]. A token agrees when the kana it
// stands for are found at its place; a token may cut a kanji run only where the readings meet.
export function goldOf(segs) {
  let s = '', g = '';
  const at = new Map([[0, 0]]); // text position -> reading offset, known at segment ends and inside kana
  const run = [];               // run[i] = segment index of char i
  segs.forEach(([a, r], k) => {
    if (r) { for (let i = 0; i < a.length; i++) run.push(k); s += a; g += hira(r); at.set(s.length, g.length); } else for (const c of a) for (const u of c.length > 1 ? [c] : c) { for (let i = 0; i < u.length; i++) run.push(-1); s += u; g += hira(u); at.set(s.length, g.length); }
  });
  const voiced = { か: 'が', き: 'ぎ', く: 'ぐ', け: 'げ', こ: 'ご', さ: 'ざ', し: 'じ', す: 'ず', せ: 'ぜ', そ: 'ぞ', た: 'だ', ち: 'ぢ', つ: 'づ', て: 'で', と: 'ど', は: 'ば', ひ: 'び', ふ: 'ぶ', へ: 'べ', ほ: 'ぼ' };
  const half = { は: 'ぱ', ひ: 'ぴ', ふ: 'ぷ', へ: 'ぺ', ほ: 'ぽ' };
  return {
    text: s, kana: g, len: g.length, at,
    match(e, off) {
      const known = at.get(e.e);
      if (e.read === null) { // unlisted kanji: may stand only for whole segments
        if (at.get(e.s) !== off || known === undefined) return null;
        return { off: known, read: g.slice(off, known) };
      }
      const alts = e.alt || [e.read];
      for (const a of alts) {
        const r = hira(a);
        if (g.startsWith(r, off) && (known === undefined || known === off + r.length)) return { off: off + r.length, read: a };
      }
      const r = hira(e.read);
      if (e.s > 0 && (voiced[r[0]] || half[r[0]])) for (const v of [voiced[r[0]], half[r[0]]]) {
        if (!v) continue;
        const r2 = v + r.slice(1);
        if (g.startsWith(r2, off) && (known === undefined || known === off + r2.length)) return { off: off + r2.length, read: r2 };
      }
      return null;
    },
  };
}

// ---------------------------------------------------------------- 6. learning

// Tatoeba index lines ("B lines"): each word of a sentence as headword(reading)[sense]{form in the sentence}~

const TOK = /^([^([{~|]+)(?:\|\d+)?(?:\(([^)]*)\))?(?:\|\d+)?(?:\[(\d+)\])?(?:\{([^}]*)\})?(~)?$/;

export class HeadIndex {
  constructor(jm) {
    this.byForm = new Map();
    this.entry = new Map();
    for (const e of jm) {
      this.entry.set(e.seq, e);
      for (const x of [...e.k, ...e.r]) { let a = this.byForm.get(x.t); if (!a) this.byForm.set(x.t, a = []); if (!a.includes(e.seq)) a.push(e.seq); }
    }
  }
  seqs(head, reading) {
    if (reading && reading[0] === '#') return [+reading.slice(1)];
    let c = this.byForm.get(head) || [];
    if (reading && c.length > 1) { const d = c.filter((s) => this.entry.get(s).r.some((r) => r.t === reading)); if (d.length) c = d; }
    return c;
  }
}

// -> [{s, e, form, head, reading, sense, good, seqs}] in text order; words that cannot be found are skipped
export function alignIndex(text, line, heads) {
  const out = [];
  let p = 0, missed = 0;
  for (const t of line.split(' ')) {
    if (!t) continue;
    const m = TOK.exec(t);
    if (!m) { missed++; continue; }
    const [, head, reading, sense, form0, good] = m;
    const form = form0 || head;
    const at = text.indexOf(form, p);
    if (at < 0 || at - p > 24) { missed++; continue; }
    out.push({ s: at, e: at + form.length, form, head, reading: reading || '', sense: sense ? +sense : 0, good: !!good, seqs: heads.seqs(head, reading), gap: at - p });
    p = at + form.length;
  }
  return { toks: out, missed };
}

// Training examples and the training loop for the analyser.

// marks: [{s, e, seqs:Set, soft}] ; gold: goldOf(...) or null
export function indexExample(s, heads, lex) {
  const { toks, missed } = alignIndex(s.text, s.idx[0], heads);
  const marks = [];
  for (const t of toks) {
    if (!t.seqs.length) continue;
    if (/[0-9０-９〇一二三四五六七八九十百千万億兆数何]/.test(s.text[t.s - 1] || '') && /^[人名日月年時分秒歳才回円度個本枚台匹冊階杯週間番号倍点位件世紀代軒頭羽足着通丁か箇ヶカヵ歩泊発票]/.test(t.form)) continue; // counters are read together with their number
    if (/^[〇一二三四五六七八九十百千万億兆]+$/.test(t.form)) continue;
    marks.push({ s: t.s, e: t.e, seqs: new Set(t.seqs), rd: t.reading && t.reading[0] !== '#' ? t.reading : '' });
  }
  return { text: s.text, marks, gold: null, missed };
}

export function furiExample(segs, mark, seqs) {
  const text = segs.map((x) => x[0]).join('');
  return { text, marks: mark ? [{ s: mark[0], e: mark[1], seqs: new Set(seqs), rd: '' }] : [], gold: goldOf(segs), segs };
}

const at = (marks, n) => { const a = new Array(n + 1).fill(null); for (const m of marks) a[m.s] = m; return a; };

export function bonusFor(marks, n, good, bad) {
  const a = at(marks, n);
  return (e) => {
    let v = 0;
    const m = a[e.s];
    if (m) v += m.seqs.has(e.seq) ? good : -bad;
    for (let i = e.s + 1; i < e.e; i++) if (a[i]) v -= bad;
    return v;
  };
}

export function unmet(tokens, marks) {
  const st = new Map(tokens.map((t) => [t.s, t]));
  let k = 0;
  for (const m of marks) { const t = st.get(m.s); if (!t || !m.seqs.has(t.seq)) k++; }
  return k;
}

// Reading of the text as the tokens give it, cut at the segments of `segs`; counts segments that differ
export function readingErrors(tokens, gold) {
  // walk along both: a kanji segment is right when the tokens' kana over it are the same
  let off = 0, bad = 0;
  for (const t of tokens) {
    const m = gold.match(t, off);
    if (m === null) { bad++; const k = gold.at.get(t.e); if (k === undefined) { // resynchronise at the next known place
        const later = tokens.find((u) => u.s >= t.e && gold.at.has(u.s)); if (!later) return bad; off = gold.at.get(later.s); continue; } off = k; } else off = m.off;
  }
  return bad;
}

export function train(an, examples, { epochs = 3, rate = 0.3, seed = 1, log = console.log } = {}) {
  const rnd = rngOf(seed);
  an.rate = rate;
  const order = examples.map((_, i) => i);
  for (let ep = 0; ep < epochs; ep++) {
    for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
    let ups = 0, skipped = 0; const t0 = Date.now();
    for (const i of order) {
      const ex = examples[i], n = ex.text.length;
      const by = an.edges(ex.text);
      const cost = bonusFor(ex.marks, n, 0, -1); // words that break a mark look better by one point, so the model must win clearly
      const pred = an.decode(ex.text, { by, bonus: ex.marks.length ? cost : null });
      if (!pred) { skipped++; continue; }
      const rub = ex.rubies && ex.rubies.length ? ex.rubies : null;
      const badRuby = (T) => (rub ? T.reduce((s, t) => s + (rubyCheck(ex.text, t, rub) < 0 ? 1 : 0), 0) : 0);
      const lossP = unmet(pred.tokens, ex.marks) + (ex.gold ? readingErrors(pred.tokens, ex.gold) : 0) + badRuby(pred.tokens);
      an.t++;
      if (!lossP) continue;
      const mb = ex.marks.length ? bonusFor(ex.marks, n, 40, 40) : null;
      const goldp = an.decode(ex.text, { by, bonus: mb || rub ? (e) => (mb ? mb(e) : 0) + (rub ? 30 * rubyCheck(ex.text, e, rub) : 0) : null, gold: ex.gold });
      if (!goldp) { skipped++; continue; }
      const lossG = unmet(goldp.tokens, ex.marks) + badRuby(goldp.tokens);
      if (lossG >= lossP) continue;
      an.update(goldp.tokens, 1, ex.text); an.update(pred.tokens, -1, ex.text); ups++;
    }
    log(`epoch ${ep + 1}: updates ${ups} of ${order.length}, skipped ${skipped}, ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  }
  an.finish();
}

// ---------------------------------------------------------------- 7. one sentence

// Stage A: every source sentence -> tokens with entry, reading, inflection, and full furigana

const rxEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Does a token's reading agree with readings the source gives for some of its kanji? 1 yes, -1 no, 0 nothing to compare
export function rubyCheck(text, e, rubies) {
  let rx = '', any = false, p = e.s;
  for (const [a, b, r] of rubies) {
    if (b <= e.s || a >= e.e) continue;
    if (a < e.s || b > e.e) { // the ruby covers more than this token
      const read = hira(e.read || '');
      if (!read) return -1;
      any = true;
      if (a === e.s && !r.startsWith(read)) return -1;
      if (b === e.e && !r.endsWith(read)) return -1;
      if (!r.includes(read)) return -1;
      return 1;
    }
    any = true;
    rx += wild(text.slice(p, a)) + rxEsc(r);
    p = b;
  }
  if (!any) return 0;
  if (e.read === null) return 1;
  rx += wild(text.slice(p, e.e));
  return new RegExp(`^${rx}$`).test(hira(e.read)) ? 1 : -1;
}
const wild = (s) => { let o = ''; for (const c of s) o += isKanji(c) ? '[ぁ-ゖー]+' : rxEsc(hira(c)); return o; };

export class StageA {
  constructor({ an, lex, heads, al, poolBySeq }) { Object.assign(this, { an, lex, heads, al, poolBySeq }); }

  seqsOf(form, reading) {
    return (this.heads.byForm.get(form) || []).filter((q) => !reading || this.heads.entry.get(q).r.some((r) => hira(r.t) === hira(reading)));
  }

  // -> null when the text cannot be read with certainty
  run(item) {
    // Decks and dictionaries leave out the full stop. The analyser has learned from sentences that have one, and
    // without it takes a closing だ for something else, so it is put in while reading and taken out again.
    const stop = /[。．！？!?…」』）)]$/.test(item.text) ? '' : '。';
    const text = item.text + stop, an = this.an, n = text.length;
    const by = an.edges(text);
    const free = an.decode(text, { by });
    if (!free) return null;
    let tokens = free.tokens, flagged = new Set(), gold = null, marks = [];
    let idx = null;
    if (item.idx) {
      const a = alignIndex(text, item.idx, this.heads);
      idx = a;
      for (const t of a.toks) {
        if (!t.seqs.length) continue;
        if (/[0-9０-９〇一二三四五六七八九十百千万億兆数何]/.test(text[t.s - 1] || '') && /^[人名日月年時分秒歳才回円度個本枚台匹冊階杯週間番号倍点位件世紀代軒頭羽足着通丁か箇ヶカヵ歩泊発票]/.test(t.form)) continue;
        if (/^[〇一二三四五六七八九十百千万億兆]+$/.test(t.form)) continue;
        marks.push({ s: t.s, e: t.e, seqs: new Set(t.seqs) });
      }
    }
    if (item.head && item.head.s >= 0) {
      const seqs = item.head.id ? [+item.head.id.split('|')[0]] : this.seqsOf(item.head.form, item.head.reading);
      if (seqs.length && !item.head.affix && !item.head.amb) marks.push({ s: item.head.s, e: item.head.e, seqs: new Set(seqs), head: true });
    }
    if (item.segs) gold = goldOf([...refine(item.segs, this.al), ...(stop ? [[stop, '']] : [])]);
    const needRuby = item.rubies.length && !gold;
    const wrongRuby = needRuby && tokens.some((t) => rubyCheck(text, t, item.rubies) < 0);
    if (gold || wrongRuby || unmet(tokens, marks)) {
      const soft = bonusFor(marks, n, item.idx ? 7 : 25, item.idx ? 7 : 25);
      const bonus = (e) => (marks.length ? soft(e) : 0) + (needRuby ? 30 * rubyCheck(text, e, item.rubies) : 0);
      let p = an.decode(text, { by, bonus, gold });
      let relaxed = false;
      if (!p && gold) { p = an.decode(text, { by, bonus }); relaxed = true; } // the furigana cannot be matched to words
      if (!p) return null;
      const f0 = new Map(free.tokens.map((t) => [t.s, t]));
      for (const t of p.tokens) { const o = f0.get(t.s); if (!o || o.seq !== t.seq || o.read !== t.read) flagged.add(t.s); }
      tokens = p.tokens;
      if (relaxed) for (const t of tokens) t.loose = true;
    }
    if (stop) { if (tokens[tokens.length - 1].s !== n - 1) return null; tokens = tokens.slice(0, -1); }
    if (needRuby && tokens.some((t) => t.read !== null && rubyCheck(text, t, item.rubies) < 0)) return null; // the printed furigana say something else
    // furigana
    const furi = [];
    let sure = true;
    const goldSegs = item.segs ? refine(item.segs, this.al) : null;
    for (const t of tokens) {
      const s = text.slice(t.s, t.e);
      if (!hasKanji(s)) { furi.push([s, '']); continue; }
      if (t.read === null) { // unlisted, but the source may print how it is read
        const own = item.rubies.filter(([a, b]) => a >= t.s && b <= t.e);
        const read = own.reduce((p, [a, b]) => (p === a ? b : -1), t.s) === t.e ? own.map((x) => x[2]).join('') : '';
        if (read) { t.read = read; for (const [a, b, k] of own) furi.push([text.slice(a, b), k]); } else { sure = false; furi.push([s, null]); }
        continue;
      }
      if (t.cat === K.NUM && t.lex < 0) { const m = /^[0-9０-９,，]+/.exec(s); const r = t.read; if (m && r.startsWith(m[0])) furi.push([m[0], ''], [s.slice(m[0].length), hira(r.slice(m[0].length))]); else furi.push([s, hira(r)]); continue; }
      const sp = this.al.split(s, t.read);
      if (!sp) { sure = false; furi.push([s, null]); continue; }
      furi.push(...sp);
    }
    return { tokens, flagged, furi: goldSegs && !sure ? goldSegs : furi, goldSegs, sure: sure || !!goldSegs, idx, marks };
  }
}

export function mergeFuri(furi) { // join neighbouring kana
  const out = [];
  for (const [a, r] of furi) { const l = out[out.length - 1]; if (l && !l[1] && !r) l[0] += a; else out.push([a, r]); }
  return out;
}
