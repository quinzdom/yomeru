// Sources of the sentence bank (tools/build_sentences.mjs). All are files people wrote, already on this Mac; they are
// data and are only read. Every reader returns the same shape:
//   {src, ref, text, segs, rubies, head, sense, audio, owner, idx, note}
//   segs   full furigana [[surface, reading or ""], ...] when the author gives it, else null
//   rubies [[start, end, reading], ...] readings given for some kanji only
//   head   {form, reading, s, e} the word the source shows this sentence for, and where it stands (e may be -1: not told)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { Zip, isKanji, hira, hasKanji, parseAnki } from './build_sentences.analyser.mjs';

const plainWord = (s) => s.replace(/<[^>]*>/g, '').replace(/\[[^\]]*\]/g, '').replace(/&nbsp;/g, ' ').replace(/[〜～ ]/g, '');
const soundOf = (s) => { const m = /\[sound:([^\]]+)\]/.exec(s || ''); return m ? m[1] : ''; };

function withTempDb(bytes, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yomeru-db-'));
  const f = path.join(dir, 'c.sqlite');
  try { fs.writeFileSync(f, bytes); const db = new DatabaseSync(f, { readOnly: true }); try { return fn(db); } finally { db.close(); } } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

// The deck's own media names are data, not paths: they are only ever used as keys.
export function readEggrolls(file) {
  const zip = new Zip(file);
  const media = new Map(Object.entries(JSON.parse(zip.read('media').toString('utf8'))).map(([k, v]) => [v, k]));
  const rows = withTempDb(zip.read('collection.anki21'), (db) => {
    const names = Object.values(JSON.parse(db.prepare('select models from col').get().models))[0].flds.map((f) => f.name);
    return db.prepare('select id, flds from notes order by id').all().map(({ id, flds }) => { const a = flds.split('\x1f'); return Object.fromEntries([['id', id], ...names.map((n, i) => [n, a[i] || ''])]); });
  });
  const items = [], words = [];
  for (const r of rows) {
    const form = plainWord(r.VocabKanji);
    const affix = /[〜～]/.test(r.VocabKanji);
    const rd = plainWord(r.VocabFurigana);
    const reading = /^[ぁ-ゖァ-ヴー・]+$/.test(rd) ? rd : form; // loanwords carry their source word instead of a reading
    words.push({ form, reading, audio: soundOf(r.VocabAudio), ref: String(r.id), pos: r.VocabPoS });
    for (let i = 1; i <= 4; i++) {
      if (r[`SentType${i}`] || !r[`SentKanji${i}`]) continue; // 対 and 関 are antonyms and related words
      const p = parseAnki(r[`SentFurigana${i}`]);
      if (!p.text || p.segs.some(([a, b]) => b && !/^[ぁ-ゖァ-ヴー]+$/.test(b)) || p.segs.some(([a, b]) => !b && hasKanji(a))) continue;
      const m = p.marks[0];
      items.push({ src: 'eggrolls', ref: `${r.id}#${i}`, text: p.text, segs: p.segs, rubies: [], head: m ? { form, reading, s: m[0], e: m[1], affix, pos: r.VocabPoS } : null, sense: i, audio: soundOf(r[`SentAudio${i}`]) });
    }
  }
  const get = (name) => (media.has(name) ? zip.read(media.get(name)) : null);
  return { items, words, get, close: () => zip.close() };
}

export function readKaishi(file) {
  const zip = new Zip(file);
  // media: protobuf, repeated field 1 = {1: name, 2: size, 3: sha1}
  const pb = zlib.zstdDecompressSync(zip.read('media'));
  const media = new Map();
  let p = 0, k = 0;
  const varint = () => { let v = 0, s = 0, b; do { b = pb[p++]; v += (b & 127) * 2 ** s; s += 7; } while (b & 128); return v; };
  while (p < pb.length) {
    varint(); const len = varint(), end = p + len; let name = '';
    while (p < end) { const tag = varint(); if (tag >> 3 === 1) { const l = varint(); name = pb.toString('utf8', p, p + l); p += l; } else if ((tag & 7) === 2) { const l = varint(); p += l; } else varint(); }
    media.set(name, String(k++));
  }
  const rows = withTempDb(zlib.zstdDecompressSync(zip.read('collection.anki21b')), (db) => {
    // The table that names the fields sorts with a rule only Anki has, which newer SQLite refuses; the deck's 14 fields are listed here.
    const names = ['Word', 'Word Reading', 'Word Meaning', 'Word Furigana', 'Word Audio', 'Sentence', 'Sentence Meaning', 'Sentence Furigana', 'Sentence Audio', 'Notes', 'Pitch Accent', 'Pitch Accent Notes', 'Frequency', 'Picture'];
    const width = db.prepare('select flds from notes limit 1').get().flds.split('\x1f').length;
    if (width !== names.length) throw new Error(`Kaishi: ${width} fields, expected ${names.length}`);
    return db.prepare('select id, flds from notes order by id').all().map(({ id, flds }) => { const a = flds.split('\x1f'); return Object.fromEntries([['id', id], ...names.map((n, i) => [n, a[i] || ''])]); });
  });
  const items = [], words = [];
  for (const r of rows) {
    if (!r['Sentence Furigana'] || !r['Word Reading']) continue;
    const form = plainWord(r.Word), reading = plainWord(r['Word Reading']);
    words.push({ form, reading, audio: soundOf(r['Word Audio']), ref: String(r.id), pos: '' });
    if (/<br/.test(r['Sentence Furigana']) || /「/.test(r.Sentence)) continue; // dialogues over several lines
    const s = parseAnki(r['Sentence Furigana']);
    const same = r.Sentence.replace(/<[^>]*>/g, '').replace(/&nbsp;| /g, '');
    if (!s.text || s.text !== same || s.segs.some(([a, b]) => b && !/^[ぁ-ゖァ-ヴー]+$/.test(b)) || s.segs.some(([a, b]) => !b && hasKanji(a))) continue;
    const m = s.marks[0];
    items.push({ src: 'kaishi', ref: String(r.id), text: s.text, segs: s.segs, rubies: [], head: m ? { form, reading, s: m[0], e: m[1], pos: '' } : null, sense: 1, audio: soundOf(r['Sentence Audio']) });
  }
  const get = (name) => (media.has(name) ? zlib.zstdDecompressSync(zip.read(media.get(name))) : null);
  return { items, words, get, close: () => zip.close() };
}

export function readTatoeba(dir) {
  const run = (cmd, args) => execFileSync(cmd, args, { maxBuffer: 1 << 28 }).toString('utf8').split('\n');
  const S = new Map();
  for (const l of run('/usr/bin/bzcat', [path.join(dir, 'jpn_sentences_detailed.tsv.bz2')])) {
    const a = l.split('\t');
    if (a.length < 4 || a[1] !== 'jpn') continue;
    S.set(+a[0], { src: 'tatoeba', ref: a[0], id: +a[0], text: a[2], segs: null, rubies: [], head: null, sense: 0, audio: '', owner: a[3] === '\\N' ? '' : a[3], added: (a[4] || '').slice(0, 10), time: Date.parse(`${(a[4] || '').replace(' ', 'T')}Z`) || 0, idx: '', recorded: false });
  }
  for (const l of run('/usr/bin/tar', ['-xOjf', path.join(dir, 'jpn_indices.tar.bz2')])) { const a = l.split('\t'); const s = S.get(+a[0]); if (s && !s.idx) s.idx = a[2]; }
  // Since 2023: whole batches posted at one sentence a second. Nobody types like that, and what wrote them cannot be known.
  const days = new Map();
  for (const s of S.values()) if (/^\d{4}-/.test(s.added) && s.added >= '2023') { const k = `${s.owner} ${s.added}`; if (!days.has(k)) days.set(k, []); days.get(k).push(s); }
  for (const v of days.values()) { if (v.length < 30) continue; const t = v.map((s) => s.time).sort((a, b) => a - b); let fast = 0; for (let i = 1; i < t.length; i++) if (t[i] - t[i - 1] <= 3000) fast++; if (fast > 0.7 * (t.length - 1)) for (const s of v) S.delete(s.id); }
  for (const l of run('/usr/bin/bzcat', [path.join(dir, 'jpn_sentences_with_audio.tsv.bz2')])) { const a = l.split('\t'); const s = S.get(+a[0]); if (s) s.recorded = true; }
  return [...S.values()];
}

// Sentences from the user's own e-books, taken out by tools/book_sentences.py. That script has already left out passages
// that are sexual about children or teenagers; they must not come back another way.
// Sentences of public collections (tools/online_sentences.py), for words the other sources leave short
export function readOnline(file) {
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
    .map(({ src, ref, text }) => ({ src, ref, text, segs: null, rubies: [], head: null, sense: 0, audio: '' }));
}

export function readBooks(dir) {
  const list = JSON.parse(fs.readFileSync(path.join(dir, 'books.json'), 'utf8')).map(({ id, title, author, era }) => ({ id, title, author, era }));
  const items = [], names = new Map();
  for (const line of fs.readFileSync(path.join(dir, 'sentences.jsonl'), 'utf8').split('\n')) {
    if (!line) continue;
    const r = JSON.parse(line), book = r.ref.split('#')[0];
    const rubies = (r.rubies || []).filter(([a, b, k]) => b > a && /^[ぁ-ゖァ-ヴー]+$/.test(k)).map(([a, b, k]) => [a, b, hira(k)]);
    items.push({ src: 'book', ref: r.ref, text: r.text, segs: null, rubies, head: null, sense: 0, audio: '', era: r.era, talk: !!r.talk, dep: r.dep || 0, adult: !!r.adult });
    // The first place a book gives a reading holds for the rest of it: 綾小路(あやのこうじ)
    if (!names.has(book)) names.set(book, new Map());
    const m = names.get(book);
    for (let i = 0; i < rubies.length; i++) { let read = ''; for (let j = i; j < rubies.length && (j === i || rubies[j][0] === rubies[j - 1][1]); j++) { read += rubies[j][2]; const w = r.text.slice(rubies[i][0], rubies[j][1]); if (w.length > 6) break; if (!m.has(w)) m.set(w, [read]); } }
  }
  return { list, items, names };
}

// ---- dictionaries ----
const O = '\u0001', Q = '\u0002'; // ruby is carried in the text as O + kana + Q

export function unruby(s) { // -> {text, rubies, full: every kanji has one}
  let text = '';
  const rubies = [];
  let free = 0; // start of the kanji run that a ruby may cover
  for (let i = 0; i < s.length; i++) {
    if (s[i] === O) {
      const j = s.indexOf(Q, i);
      const r = hira(s.slice(i + 1, j));
      let a = text.length;
      while (a > free && isKanji(text[a - 1])) a--;
      if (a < text.length && /^[ぁ-ゖー]+$/.test(r)) rubies.push([a, text.length, r]);
      free = text.length;
      i = j;
    } else text += s[i];
  }
  const covered = new Array(text.length).fill(false);
  for (const [a, b] of rubies) for (let i = a; i < b; i++) covered[i] = true;
  return { text, rubies, full: [...text].every((c, i) => !isKanji(c) || covered[i]) };
}

function segsFrom(text, rubies) {
  const segs = [];
  let p = 0;
  for (const [a, b, r] of rubies) { if (a > p) segs.push([text.slice(p, a), '']); segs.push([text.slice(a, b), r]); p = b; }
  if (p < text.length) segs.push([text.slice(p), '']);
  return segs;
}

const RUBY = /^[(（]([\u3041-\u3096\u30a1-\u30faー・]+)[)）](\n?)$/;
function flat(runs) { // stored runs [[text, flag], ...] -> one string with ruby marks; pitch numbers, school years and icons go
  let out = '';
  for (const [t, f] of runs) {
    if (f === 2 || f === 6) { const m = RUBY.exec(t); if (m) { out += O + m[1] + Q + m[2]; continue; } if (f === 2) { out += t.includes('\n') ? '\n' : ''; continue; } }
    out += t;
  }
  return out;
}

const SKIP = /[〈〉／△▽▼［］\[\]（）()＝=⇨→⇔☞…‥〜～○◯×@⓪①-⑳❶-❿㊀-㊉‐◆◇■□●*＊:：;；＋+／]/;
const LIST = /[\u4e00-\u9fff々ぁ-ゖ]・|・[\u4e00-\u9fff々ぁ-ゖ]/; // 茄子・胡瓜: a list of words, not an example

const strip = (s) => { let p; do { p = s; s = s.replace(/〔[^〔〕]*〕/g, '').replace(/〘[^〘〙]*〙/g, ''); } while (s !== p); return s; };

// Dictionary examples write the headword as ━; "━・って" gives only the ending of an inflected form.
function fill(ex, w, tail) {
  let s = '', first = -1, end = -1, n = 0;
  for (let i = 0; i < ex.length; i++) {
    if (ex[i] !== '━') { s += ex[i]; continue; }
    n++;
    if (ex[i + 1] === '・' && tail && /[ぁ-ゖ]/.test(ex[i + 2] || '')) { if (first < 0) first = s.length; s += w.slice(0, w.length - tail); i++; } else { if (first < 0) { first = s.length; end = s.length + w.length; } s += w; }
  }
  return { s, first, end, n };
}

// Children's books write 抜群 as ばつ群 and 連絡 as 連らく. Nobody else does, so such sentences are of no use here.
// All such spellings of the pool's words, unless a dictionary lists them (子ども).
export function halfKana(words, listed) {
  const out = new Set();
  for (const w of words) {
    const k = (w.segs || []).map((x, i) => (hasKanji(x[0]) && x[1] ? i : -1)).filter((i) => i >= 0);
    if (k.length < 2 || k.length > 4) continue;
    for (let mask = 1; mask < (1 << k.length) - 1; mask++) { const t = w.segs.map(([a, r], i) => { const j = k.indexOf(i); return j >= 0 && mask >> j & 1 ? r : a; }).join(''); if (t.length >= 3 && !listed(t)) out.add(t); }
  }
  return out;
}
export const hasHalfKana = (text, set) => { for (let i = 0; i < text.length; i++) for (let n = 3; n <= 9 && i + n <= text.length; n++) if (set.has(text.substr(i, n))) return true; return false; };

function hybrid(text, w) {
  if (!w.segs || w.segs.filter(([a]) => hasKanji(a)).length < 2) return false;
  const rx = w.segs.map(([a, r]) => (hasKanji(a) && r ? `(?:${a}|${r}|${r.replace(/.$/, 'っ')})` : a)).join('').replace(/[ぁ-ゖ]$/, '');
  let m;
  try { m = new RegExp(rx).exec(text); } catch { return false; }
  return !!m && hasKanji(m[0]) && m[0] !== w.w;
}

export function readYomuDict(file, name, wanted) {
  const db = new DatabaseSync(file, { readOnly: true });
  const terms = db.prepare('select expression, reading, content from terms where expression = ? and score >= 0');
  const content = db.prepare('select data from contents where id = ?');
  const items = [];
  const seen = new Set();
  for (const w of wanted) {
    const rows = terms.all(w.w).filter((t) => { const rd = hira(t.reading || t.expression); return rd === hira(w.r) || w.rs.some((r) => hira(r) === rd); });
    const amb = new Set(rows.map((t) => t.content)).size > 1; // several words with this spelling and reading: どれ (which) and どれ (well then)
    for (const t of rows) {
      const runs = JSON.parse(zlib.inflateRawSync(content.get(t.content).data).toString('utf8'));
      const key = `${t.content}|${w.w}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const s = flat(runs);
      const exs = name === 'rgko12' ? examplesRgko(runs) : examplesQuoted(s, name);
      if (!exs.length) continue;
      const head = s.slice(0, 160).split('\n')[0];
      const dot = /^[^ぁ-ゖァ-ヴ]*([ぁ-ゖァ-ヴー‐]+)・([ぁ-ゖ]+)/.exec(head.replace(/[０-９]/g, ''));
      const tail = dot && w.w.endsWith(dot[2]) ? dot[2].length : 0;
      const forms = headForms(s);
      if (hasKanji(w.w) && forms.length && !forms.includes(w.w)) continue;
      const multi = forms.length > 1 ? Math.max(0, forms.indexOf(w.w)) : 0;
      let k = 0;
      for (const ex of exs) {
        k++;
        const f = fill(ex.t, w.w, tail);
        const u = unruby(f.s);
        // positions move when ruby marks are taken out
        let at = f.first < 0 ? -1 : unruby(f.s.slice(0, f.first)).text.length;
        if (!u.text) continue;
        if (at < 0 && hasKanji(w.w)) { // written out: find it by its kanji. The school dictionary gives every reading but that of the headword.
          const stem = w.w.replace(/[ぁ-ゖ]+$/, '');
          const i = u.text.indexOf(stem);
          if (i >= 0 && !u.rubies.some(([a, b]) => a < i + stem.length && b > i)) at = i;
          else if (name === 'rgko12' && hybrid(u.text, w)) continue;
        }
        items.push({ src: name, ref: `${t.content}#${k}`, text: u.text, segs: u.full && u.rubies.length ? segsFrom(u.text, u.rubies) : null, rubies: u.rubies, head: { form: w.w, reading: t.reading || t.expression, s: at, e: -1, id: w.id, spelling: multi, nforms: forms.length, amb }, sense: ex.sense, audio: '', note: ex.note });
      }
    }
  }
  db.close();
  return items;
}

// The spellings an entry gives: 【会う・遭う】, ［走る］, 【取（り）上げる】, 【壊す（毀す）】. Dictionaries also file an entry
// under spellings that belong to other words (体制 under 大勢), so a word takes examples only from entries that name it.
export function headForms(s) {
  const out = new Set();
  const line = s.slice(0, 400).split('\n')[0].replace(/\u0001[^\u0002]*\u0002/g, '');
  for (const m of line.matchAll(/[【［]([^】］]+)[】］]/g)) {
    const t = m[1].replace(/[〈〉《》△▽▼×＊*\s‐-]/g, '');
    const outer = t.replace(/[（(]([^）)]*)[）)]/g, (_, x) => (/^[ぁ-ゖ]+$/.test(x) ? `<${x}>` : '・' + x + '・'));
    for (const f of outer.split(/[・、，,]/)) { if (!f) continue; out.add(f.replace(/[<>]/g, '')); out.add(f.replace(/<[^>]*>/g, '')); }
  }
  return [...out].filter(Boolean);
}

const CIRC = '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳', NEG = '❶❷❸❹❺❻❼❽❾❿⓫⓬⓭⓮⓯⓰⓱⓲⓳⓴', KAKO = '㊀㊁㊂㊃㊄㊅㊆㊇㊈㊉';
function senseMark(line) { const c = line[0]; let i = CIRC.indexOf(c); if (i < 0) i = NEG.indexOf(c); if (i < 0) i = KAKO.indexOf(c); return i + 1; }

function examplesQuoted(s, name) {
  const out = [];
  let sense = 1, count = 0, note = '';
  for (const raw of s.split('\n')) {
    const line = raw.trim();
    const k = senseMark(line);
    if (k) { count++; sense = count; note = /〔文〕|〘文〙|〔古風|〔古|〔俗|〔雅|〔方|〔隠語/.test(line) ? 'marked' : ''; } else if (!line.startsWith('「') && /〔文〕|〔古風|〔古〕|〔雅/.test(line)) note = 'marked';
    if (!line.startsWith('「')) continue;
    // one line may hold several 「…」「…」
    let d = 0, st = 0;
    const parts = [];
    for (let i = 0; i < line.length; i++) { if (line[i] === '「') { if (d++ === 0) st = i + 1; } else if (line[i] === '」') { if (--d === 0) parts.push(line.slice(st, i)); } else if (d === 0 && /[はのがをにとも]/.test(line[i])) { d = -99; break; } }
    if (d < 0) continue; // a remark about words, not an example
    for (const part of parts) {
      let t = strip(part);
      if (name === 'daijirin2' && t.includes('／')) continue; // quotations from literature
      if (name === 'sankoku8') {
        const xs = t.split('・');
        if (xs.length > 1) { if (xs.every((x) => x.includes('━'))) { for (const x of xs) if (!SKIP.test(x)) out.push({ t: x, sense, note }); } continue; }
      }
      if (SKIP.test(t) || LIST.test(t.replace(/━・/g, ''))) continue;
      out.push({ t, sense, note });
    }
  }
  return out;
}

function examplesRgko(runs) { // 例 marks examples; every kanji has its reading
  const out = [];
  let sense = 1, count = 0, on = false, buf = '';
  const flush = () => {
    if (!on) return;
    for (const x of buf.split('。')) { const t = x.replace(/^\s+|\s+$/g, ''); if (t && !SKIP.test(t.replace(/\u0001[^\u0002]*\u0002/g, ''))) out.push({ t: `${t}。`, sense, note: '' }); }
    buf = ''; on = false;
  };
  for (const [t, f] of runs) {
    if (f === 4) { if (t === '例') { flush(); on = true; } else if (on && !/^[例類対関連参考⇨➡活用使い分け注ことば]/.test(t)) flush(); else flush(); continue; }
    if (f === 2 || f === 6) { const m = RUBY.exec(t); if (m && on) { buf += O + m[1] + Q; if (m[2]) flush(); } else if (t.includes('\n')) flush(); continue; }
    const lines = t.split('\n');
    lines.forEach((l, i) => { if (i) { flush(); if (NEG.includes(l[0]) && l) { count++; sense = count; } } if (on) buf += l; });
  }
  flush();
  return out;
}

export function readSmk(file, wanted) {
  const zip = new Zip(file);
  const by = new Map();
  for (const w of wanted) by.set(w.w, w);
  const items = [], entries = new Map();
  const flatNode = (n) => {
    if (typeof n === 'string') return n;
    if (Array.isArray(n)) return n.map(flatNode).join('');
    if (!n) return '';
    const name = n.data && n.data.name;
    if (name === 'ルビG' || name === 'ルビ') { const t = flatNode2(n).replace(/[()（）]/g, ''); return O + t + Q; }
    if (name === '見出語省略') return '━';
    if (name === '言換' || name === '言換M') return '△';
    if (n.tag === 'img') return '△';
    return flatNode(n.content);
  };
  const flatNode2 = (n) => (typeof n === 'string' ? n : Array.isArray(n) ? n.map(flatNode2).join('') : n ? flatNode2(n.content) : '');
  for (const f of [...zip.entries.keys()].filter((x) => /^term_bank_\d+\.json$/.test(x)).sort((a, b) => parseInt(a.slice(10), 10) - parseInt(b.slice(10), 10))) {
    for (const e of JSON.parse(zip.read(f).toString('utf8'))) {
      const w = by.get(e[0]);
      if (!w || e[4] < 0) continue;
      const rd = hira(e[1] || e[0]);
      if (rd !== hira(w.r) && !w.rs.some((r) => hira(r) === rd)) continue;
      if (!entries.has(w.id)) entries.set(w.id, new Set());
      entries.get(w.id).add(e[6]);
      const exs = [];
      let sense = 0;
      let forms = [];
      const walk = (n) => {
        if (!n || typeof n === 'string') return;
        if (Array.isArray(n)) { n.forEach(walk); return; }
        const name = n.data && n.data.name;
        if (name === '標準表記') forms = flatNode2(n).split('・').map((x) => x.replace(/[（(][^）)]*[）)]/g, ''));
        if (name === '語義') sense++;
        if (name === '用例') { const t = flatNode(n.content); exs.push([t, Math.max(1, sense)]); return; }
        walk(n.content);
      };
      walk(e[5]);
      const w0 = w.w;
      if (hasKanji(w0) && forms.length && !forms.some((x) => x.replace(/[^\u3041-\u30ff\u3400-\u9fff々]/g, '') === w0)) continue;
      exs.forEach(([t, s], i) => {
        const inner = strip(t.replace(/^「|」$/g, ''));
        if (SKIP.test(inner) || LIST.test(inner) || /[「」]/.test(inner)) return;
        const fl = fill(inner, w0, 0);
        const u = unruby(fl.s);
        const at = fl.first < 0 ? -1 : unruby(fl.s.slice(0, fl.first)).text.length;
        if (!u.text) return;
        items.push({ src: 'smk8', ref: `${f.slice(10, -5)}/${e[0]}/${e[6]}#${i + 1}`, text: u.text, segs: null, rubies: u.rubies, head: { form: w0, reading: e[1] || e[0], s: at, e: -1, id: w.id, spelling: forms.length > 1 ? Math.max(0, forms.indexOf(w0)) : 0, nforms: forms.length }, sense: s, audio: '', note: '' });
      });
    }
  }
  zip.close();
  for (const x of items) x.head.amb = entries.get(x.head.id).size > 1;
  return items;
}

export function readWiktionary(file, wanted) {
  const by = new Set(wanted.map((w) => w.w));
  const items = [];
  const data = zlib.gunzipSync(fs.readFileSync(file));
  let p = 0;
  while (p < data.length) {
    let q = data.indexOf(10, p); if (q < 0) q = data.length;
    const line = data.subarray(p, q);
    p = q + 1;
    if (!line.includes('"examples"') || !line.includes('"lang_code": "ja"')) continue;
    const j = JSON.parse(line.toString('utf8'));
    if (j.lang_code !== 'ja') continue;
    let k = 0;
    (j.senses || []).forEach((s, si) => {
      for (const x of s.examples || []) {
        k++;
        if (x.ref || !x.text || x.translation || SKIP.test(x.text) || LIST.test(x.text) || /[\n~]|類義語|対義語|関連語/.test(x.text)) continue; // quotations, mostly from literature before 1950
        const b = x.bold_text_offsets && x.bold_text_offsets[0];
        items.push({ src: 'jawiktionary', ref: `${j.word}/${j.pos}#${k}`, text: x.text, segs: null, rubies: [], head: { form: j.word, reading: '', s: b ? b[0] : -1, e: b ? b[1] : -1 }, sense: si + 1, audio: '', note: (s.tags || []).join(' ') });
      }
    });
  }
  return items;
}

// Pool words that are also family names (林, 森, 川口)
export function readSurnames(file, words) {
  const db = new DatabaseSync(file, { readOnly: true });
  const q = db.prepare("select 1 from terms where expression = ? and tags like '%surname%' limit 1");
  const out = new Set();
  for (const w of words) if (hasKanji(w.w) && w.w.length <= 4 && q.get(w.w)) out.add(w.w);
  db.close();
  return out;
}

// Is this spelling a family or place name? Asked only for the few that come up, so the 650,000 names stay on disk.
export function nameLookup(file) {
  const db = new DatabaseSync(file, { readOnly: true }), memo = new Map();
  const q = db.prepare("select 1 from terms where expression = ? and (tags like '%surname%' or tags like '%place%') limit 1");
  return (s) => { if (!memo.has(s)) memo.set(s, !!q.get(s)); return memo.get(s); };
}
