// Which sentences suit which word (tools/build_sentences.mjs).
//
// 1. Sentences for adults, and what is never taken
// 2. The words of a sentence as a reader of the pool meets them; is it a sentence or only a phrase?
// 3. How good a sentence is for one of its words (q)
// 4. How sure the analyser is of the word and of the furigana
// 5. The best few sentences for a word
//
// Every weight here is a judgement, not a fitted value, except the error rates in section 4, which were measured on
// decks with checked furigana that the analyser had not learned from.
import { hira, isKanji, hasKanji, isKata, isHira, isLatin, K, F, G } from './build_sentences.analyser.mjs';

// ---------------------------------------------------------------- 1. sentences for adults, and what is never taken

// Sentences with sexual or violent words, insults or
// old slurs stay and are marked adult = 1, so that a version for other people can leave them out.
// Words are listed in the forms people write. Katakana and Latin ones count only when they stand alone (ブス must not hit
// コロンブス).
const SEXUAL = `セックス 性交 性行為 性器 性欲 性感 性的 性犯罪 性奴隷 性奉仕 陰茎 陰部 陰毛 陰嚢 膣 精液 射精 勃起 自慰 手淫 オナニー マスターベーション マスターベート ポルノ アダルトビデオ アダルトサイト エロ エロい エロゲ エロ本 エッチ えっち Ｈな Hな エロティック エロチック
スケベ すけべ 助平 淫 売春 買春 娼婦 売女 風俗嬢 痴漢 痴女 強姦 輪姦 レイプ わいせつ 猥褻 卑猥 乳首 おっぱい オッパイ 巨乳 貧乳 爆乳 ボイン 全裸 ヌード 素っ裸 裸体 パンティ パンティー コンドーム ゴムをする フェラ クンニ 童貞 処女 肉体関係 体の関係 ラブホテル ラブホ 相姦 獣姦 露出狂 緊縛 中出し ちんこ チンコ ちんぽ チンポ ちんちん チンチン まんこ マンコ
金玉 キンタマ きんたま ペニス ヴァギナ クリトリス ビッチ ヤリマン あばずれ 阿婆擦れ バイアグラ ストリップ ストリッパー 欲情 情欲 発情 愛撫 前戯 夜這い 夜の営み 濡れ場 下ネタ 寝取 セフレ 盗撮 獣欲 肉欲 色情 情事 オーガズム 媚薬 デリヘル ソープランド スカートの中 尻を触 胸を触 胸を揉 服を脱いで 服脱いで 服を脱げ パンツを脱 パンツ脱 パンツ見 パンツが見 ディルド アナル 犯してやる 抱いてほしい 抱いてよ 裸 下着 ブラジャー 股間 尻 乳房 オカマ おかま ホモ レズ 変態 愛人 妾 不倫 接吻`.split(/\s+/);
const ROUGH = `死ね 氏ね くたばれ くたばっちまえ 糞 クソ くそったれ くそっ くそくらえ くそ野郎 ブス デブ キチガイ きちがい 気違い 気ちがい 気狂い 基地外 白痴 知恵遅れ 池沼 めくら つんぼ びっこ 土人 黒んぼ くろんぼ ニガー ニグロ 支那人 シナ人 チャンコロ チョン公 毛唐 ジャップ 穢多 馬鹿野郎 バカ野郎 ばかやろう バカヤロー ばか野郎 バカ女 馬鹿女 くず野郎 クズ野郎 ファック fuck Fuck FUCK shit Shit 劣等人種 劣等民族 てめえ てめぇ テメエ テメー 売国奴 非国民 乞食 低能
ぶっ殺 ぶち殺 ぶっころ 殺して 殺し 殺す 殺され 殺した 殺害 殺人 惨殺 射殺 刺殺 絞殺 毒殺 自殺 首を吊 首吊り 首つり 死体 遺体 屍 死刑 処刑 斬首 虐殺 虐待 拷問 リストカット 手首を切 血まみれ 血だらけ 血みどろ 人肉 食人 ホロコースト ガス室 麻薬 覚醒剤 覚せい剤 コカイン ヘロイン 大麻 アヘン 中絶 堕胎`.split(/\s+/);
// Never taken, for any word: anything sexual about children or teenagers.
const NEVER = `小児性愛 小児愛 ペドフィリア ペドフィリ 児童ポルノ 児童買春 ロリコン ショタコン ロリ ショタ 援助交際 援交 女子高生と寝 性的虐待`.split(/\s+/);
const CHILD = /男子|女子|子供|子ども|こども|コドモ|少女|少年|児童|幼女|幼児|幼い|小学|中学|高校|女子高|男子高|女子校|男子校|生徒|教え子|学生|未成年|赤ちゃん|赤ん坊|娘|息子|女の子|男の子|制服|十代|10代|１０代|妹|弟|孫|園児|坊や|坊主|お嬢|[0-9０-９一二三四五六七八九十]+[歳才]/;
const NOT = { めくら: /めくら[なずせれ]/, 裸: /裸眼|裸足|裸子|裸電球/, 尻: /尻尾|尻込|尻もち|尻拭|尻目|目尻|言葉尻|帳尻/, 尻を触: /^$/ };

const alone = (text, i, w) => {
  const a = text[i - 1] || '', b = text[i + w.length] || '';
  if (isKata(w[0]) && isKata(w[w.length - 1])) return !(isKata(a) || isKata(b));
  if (isLatin(w[0])) return !(isLatin(a) || isLatin(b));
  return true;
};
const hit = (text, w) => {
  for (let i = text.indexOf(w); i >= 0; i = text.indexOf(w, i + 1)) if (alone(text, i, w) && !(NOT[w] && NOT[w].test(text.slice(Math.max(0, i - 2), i + w.length + 2)))) return true;
  return false;
};
export const never = (text) => NEVER.some((w) => hit(text, w)) || (CHILD.test(text) && SEXUAL.some((w) => hit(text, w)));
export const adultWord = (text) => SEXUAL.find((w) => hit(text, w)) || ROUGH.find((w) => hit(text, w)) || '';

// ---------------------------------------------------------------- 2. the words of a sentence

// Verbs that only help another verb when they follow its て-form: 食べて いる, 見て ください
const HELPERS = new Set('いる 居る ある 有る おく 置く しまう 仕舞う くる 来る いく 行く みる 見る くれる 呉れる もらう 貰う あげる 上げる くださる 下さる いただく 頂く やる いらっしゃる ほしい 欲しい ください おる まいる 参る みせる 見せる ちょうだい'.split(' '));
const SENTENCE_END = new Set('か よ ね な ぞ ぜ わ さ の もん もの かな かしら っけ とも ってば じゃん や い けど けれど から のに が し って なあ ねえ よね かい だい'.split(' '));
const FINITE = new Set([F.END, F.TA, F.POL, F.NEG, F.VOL]);
const NOMINAL = new Set([K.N, K.VS, K.NA, K.SUF, K.PRE, K.CTR, K.UKATA, K.UKANJI, K.NAME, K.ADV]);
const TOPIC = 2028920, SUBJECT = 2028930, ALSO = 2028940, COPULA = new Set([2089020, 1628500]);
export const isDeck = (r) => r.src === 'eggrolls' || r.src === 'kaishi';

export const joinKana = (furi) => { const out = []; for (const [a, b] of furi) { const l = out[out.length - 1]; if (l && !l[1] && !b) l[0] += a; else out.push([a, b]); } return out; };
const sameKata = (a, b) => /^[ァ-ヺー・]+$/.test(a) && a.replace(/[ー・]/g, '') === b.replace(/[ー・]/g, ''); // カテゴリ and カテゴリー

// token as kept from the analyser: [start, end, entry, form id, class, ending, reading, disputed, stem length, loose, merged]
export class Pool {
  constructor({ lex, an, al, words, kd, surnames, isPersonOrPlace = () => false }) {
    Object.assign(this, { lex, an, al, words, kd, surnames, isPersonOrPlace });
    this.bySeq = new Map(); this.bySurf = new Map(); this.byId = new Map(); this.memo = new Map();
    words.forEach((w, i) => {
      w.seq = +w.id.split('|')[0]; w.idx = i;
      this.bySeq.set(w.seq, w); if (!w.added || !this.bySurf.has(w.w)) this.bySurf.set(w.w, w); // 人間 is にんげん, not じんかん
      this.byId.set(w.id, w);
      w.okRead = new Set([w.r, ...w.rs].map(hira));
      w.kanji = new Set([...w.w].filter(isKanji));
      w.kata = /^[ァ-ヺー・]+$/.test(w.w);
    });
    this.fitDifficulty();
    this.findRivals();
  }

  // Rough difficulty of words outside the pool, from signs that b is built on as well; least squares on the pool itself.
  signs(lx) {
    const form = this.lex.form[lx];
    let g = 0, n = 0;
    for (const c of form) if (isKanji(c)) { n++; const k = this.kd.get(c); const v = k ? (k.grade >= 1 && k.grade <= 6 ? k.grade * 0.35 : k.grade === 8 ? 3 : 4.5) : 5; if (v > g) g = v; }
    return [1, this.an.base[lx], g, n > 0 ? 1 : 0, Math.min(4, n)];
  }
  fitDifficulty() {
    const X = [], y = [];
    for (const w of this.words) { const f = (this.lex.bySeq.get(w.seq) || []).find((i) => this.lex.form[i] === w.w && hira(this.lex.read[i]) === hira(w.r)) ?? (this.lex.bySeq.get(w.seq) || []).find((i) => this.lex.form[i] === w.w); if (f === undefined) continue; w.lx = f; X.push(this.signs(f)); y.push(w.b); }
    const m = 5, A = Array.from({ length: m }, () => new Array(m + 1).fill(0));
    X.forEach((x, i) => { for (let a = 0; a < m; a++) { for (let b = 0; b < m; b++) A[a][b] += x[a] * x[b]; A[a][m] += x[a] * y[i]; } });
    for (let a = 0; a < m; a++) A[a][a] += 1e-6;
    for (let a = 0; a < m; a++) { let p = a; for (let r = a + 1; r < m; r++) if (Math.abs(A[r][a]) > Math.abs(A[p][a])) p = r; [A[a], A[p]] = [A[p], A[a]]; for (let r = 0; r < m; r++) if (r !== a) { const f = A[r][a] / A[a][a]; for (let c = a; c <= m; c++) A[r][c] -= f * A[a][c]; } }
    this.beta = A.map((r, i) => r[m] / r[i]);
    let se = 0; X.forEach((x, i) => { se += (x.reduce((s, v, k) => s + v * this.beta[k], 0) - y[i]) ** 2; });
    this.bSd = Math.sqrt(se / X.length);
    this.bMemo = new Map();
  }
  bOf(lx) {
    if (!this.bMemo.has(lx)) this.bMemo.set(lx, Math.max(-6, Math.min(4.5, this.signs(lx).reduce((s, v, k) => s + v * this.beta[k], 0))));
    return this.bMemo.get(lx);
  }

  // Other words that look exactly like a pool word on the page: 辛い からい/つらい, ドラッグ drug/drag
  findRivals() {
    const L = this.lex;
    // JMdict marks the readings found in newspapers and basic word lists: 猿 is さる, ましら only in old verse
    const common = (seq, read) => { const e = L.entry.get(seq); return !!e && e.r.some((y) => hira(y.t) === hira(read) && y.pri.length > 0); };
    for (const w of this.words) {
      w.otherReading = w.otherWord = false;
      if (w.lx === undefined) continue;
      for (const id of L.map.get(w.w) || []) {
        const x = L.stemLex[id], gap = this.an.base[x] - this.an.base[w.lx];
        if (L.seq[x] === w.seq || L.form[x] !== w.w || L.flags[x] & (G.OLD | G.SEARCH | G.RARE)) continue;
        if (!w.okRead.has(hira(L.read[x]))) { if (gap > -6.5 && (common(L.seq[x], L.read[x]) || (gap > -2 && !common(w.seq, w.r)))) w.otherReading = true; } else if (gap > -4.5) w.otherWord = true;
      }
    }
  }

  // A listed expression outside the pool, taken apart: 遊びに行く -> 遊び に 行く. null when it is more than its parts.
  parts(surface, seq, read) {
    const key = `${surface}|${seq}|${read}`;
    if (this.memo.has(key)) return this.memo.get(key);
    let out = null;
    const n = surface.length;
    if (n >= 2 && read && this.al.split(surface, read)) {
      const by = this.an.edges(surface);
      for (const b of by) for (let i = b.length - 1; i >= 0; i--) { const e = b[i]; if (e.seq === seq || (e.s === 0 && e.e === n && !this.bySeq.has(e.seq))) b.splice(i, 1); }
      const p = this.an.decode(surface, { by, bonus: (e) => (this.bySeq.has(e.seq) ? 1.5 : 0) - (e.cat === K.UKANJI || e.cat === K.UHIRA ? 30 : 0) });
      const fine = (t) => this.bySeq.has(t.seq) || t.cat === K.PRT || t.cat === K.AUX || t.cat === K.NUM || t.cat === K.SUF || t.cat === K.PRE;
      if (p && p.tokens.length > 1 && p.tokens.every(fine) && p.tokens.map((t) => hira(t.read || '?')).join('') === hira(read)) out = p.tokens;
    }
    this.memo.set(key, out);
    return out;
  }

  isName(lx) {
    const e = this.lex.entry.get(this.lex.seq[lx]);
    if (!e) return false;
    const g = e.s[0].gloss[0] || '';
    return e.s[0].misc.some((m) => ['place', 'person', 'surname', 'given', 'organization', 'company', 'product', 'work', 'char', 'fem', 'masc', 'unclass', 'group'].includes(m))
      || (/^[A-Z][a-z]/.test(g) && e.s[0].pos.includes('n') && !/ (?:language|person|people|style|food|cuisine)\b|day$|^(?:January|February|March|April|May|June|July|August|September|October|November|December|I|Internet|Mr|Mrs)\b/.test(g));
  }

  // Neighbouring tokens that together are one pool word become that word: お|手数 -> お手数, 中古|品 -> 中古品
  merge(r) {
    const T = r.toks, out = [];
    for (let i = 0; i < T.length; i++) {
      let one = null;
      for (let j = NOMINAL.has(T[i][4]) ? Math.min(T.length - 1, i + 3) : i; j > i && !one; j--) {
        if (!T.slice(i, j + 1).every((t) => NOMINAL.has(t[4]))) continue;
        const s = T[i][0], e = T[j][1], surf = r.text.slice(s, e), w = this.bySurf.get(surf);
        if (!w || w.lx === undefined || (surf.length < 3 && w.kanji.size !== 2)) continue;
        const read = T.slice(i, j + 1).map((t) => hira(t[6] || '?')).join(''), agrees = w.okRead.has(read);
        if (!agrees && (r.segsGiven || surf.length < 3)) continue; // the source says it is read otherwise
        one = [s, e, w.seq, w.lx, this.lex.cat[w.lx], F.NONE, agrees ? read : hira(w.r), 0, surf.length, 0, 1];
        if (!agrees) this.setFuri(r, s, e, this.al.split(surf, w.r));
        i = j;
      }
      if (!one) one = this.splitName(r, T, i);
      if (one && one[4] === K.NAME) i += one[8] - 1;
      out.push(one || T[i]);
    }
    return out;
  }

  // 鈴|木, 北|原: single kanji side by side that are a family or place name together. JMdict does not list names, so the
  // analyser takes them apart; none of the parts is meant.
  splitName(r, T, i) {
    const lone = (t) => t && t[1] - t[0] === 1 && isKanji(r.text[t[0]]) && (t[4] === K.N || t[4] === K.VS || t[4] === K.NA || t[4] === K.SUF || t[4] === K.PRE || t[4] === K.UKANJI || t[4] === K.NAME);
    let j = i;
    while (j < i + 3 && lone(T[j]) && lone(T[j + 1])) j++;
    for (; j > i; j--) { const surf = r.text.slice(T[i][0], T[j][1]); if (!this.lex.map.has(surf) && this.isPersonOrPlace(surf)) return [T[i][0], T[j][1], -7, -1, K.NAME, F.NONE, T.slice(i, j + 1).map((t) => t[6] || '').join(''), 0, j - i + 1, 0, 0]; }
    return null;
  }

  setFuri(r, s, e, segs) {
    if (!segs) return;
    const out = [];
    let p = 0;
    for (const [a, b] of r.furi) {
      const q = p + a.length;
      if (q <= s || p >= e) out.push([a, b]);
      else {
        if ((p < s || q > e) && b) return; // a reading that covers more than the word
        if (p < s) out.push([a.slice(0, s - p), '']);
        if (p <= s) out.push(...segs);
        if (q > e) out.push([a.slice(e - p), '']);
      }
      p = q;
    }
    if (out.map((x) => x[0]).join('') === r.text) r.furi = joinKana(out);
  }

  // A reading that covers more than the marked word is cut at its edges: 使用前[しようぜん] -> 使用[しよう]前[ぜん].
  // false when it cannot be, because the parts change their sound.
  cutFuri(r, x) {
    const own = this.al.split(x.surf, x.read || '');
    if (!own) return false;
    let p = 0;
    const out = [];
    for (const [a, k] of r.furi) {
      const q = p + a.length, left = p < x.s && q > x.s, right = p < x.e && q > x.e;
      if (!k || (!left && !right)) out.push([a, k]);
      else {
        const s = Math.max(p, x.s) - p, e = Math.min(q, x.e) - p, mid = own.find((o) => o[1] && o[0] === a.slice(s, e));
        if (!mid) return false;
        const at = left && !right ? k.length - mid[1].length : left ? k.indexOf(mid[1], 1) : 0;
        if (at < 0 || k.slice(at, at + mid[1].length) !== mid[1] || (left && !at) || (right && at + mid[1].length === k.length)) return false;
        if (left) out.push([a.slice(0, s), k.slice(0, at)]);
        out.push([a.slice(s, e), mid[1]]);
        if (right) out.push([a.slice(e), k.slice(at + mid[1].length)]);
      }
      p = q;
    }
    r.furi = out;
    return true;
  }

  // The page does not tell which of an entry's readings is meant (明日: あした, あす). Unless the source says, take the one
  // the pool teaches.
  mainReading(r, t, w) {
    const L = this.lex, own = L.read[t[3]], infl = L.cat[t[3]] === K.V || L.cat[t[3]] === K.ADJ;
    if (w.lx === undefined || !own || hira(own) === hira(w.r) || !w.okRead.has(hira(own)) || L.form[t[3]] !== w.w) return;
    if (infl && (own.slice(-1) !== w.r.slice(-1) || !t[6].startsWith(own.slice(0, -1)))) return;
    const read = infl ? w.r.slice(0, -1) + t[6].slice(own.length - 1) : w.r;
    const segs = this.al.split(r.text.slice(t[0], t[1]), read);
    if (!segs) return;
    this.setFuri(r, t[0], t[1], segs);
    t[6] = read; t[3] = w.lx;
  }

  // The same for words outside the pool: the reading JMdict gives first (日本: にほん), unless the source prints another.
  firstReading(r, t) {
    const L = this.lex, x = t[3];
    if (!L.ridx[x] || L.cat[x] === K.V || L.cat[x] === K.ADJ || (r.rubies || []).some(([a, b]) => a < t[1] && b > t[0])) return;
    const y = L.bySeq.get(L.seq[x]).find((i) => L.form[i] === L.form[x] && L.ridx[i] === 0);
    const segs = y !== undefined && this.al.split(r.text.slice(t[0], t[1]), L.read[y]);
    if (!segs) return;
    this.setFuri(r, t[0], t[1], segs);
    t[3] = y; t[6] = L.read[y];
  }

  // [{s, e, id, kind, b, ...}]. kind: 0 pool word; 1 pool word written with other kanji; 2 word outside the pool;
  // 3 name; 4 grammar, affix or number
  wordsOf(r) {
    const L = this.lex, out = [];
    r.segsGiven = isDeck(r);
    r.toks = this.merge(r);
    const deck = isDeck(r) && r.head && r.head.s >= 0 ? this.bySurf.get(r.head.form) : null;
    const push = (t, before, lump) => {
      let [s, e, seq, lx, cat, fin, read] = t;
      const surf = r.text.slice(s, e);
      let w = this.bySeq.get(seq);
      // a deck teaches a spelling as one word where JMdict has several entries (おばさん)
      if (!w && deck && deck.lx !== undefined && s === r.head.s && lx >= 0 && L.form[lx] === deck.w && deck.okRead.has(hira(L.read[lx]))) { w = deck; seq = deck.seq; lx = deck.lx; }
      // JMdict has several entries with one spelling and reading (猿, おばさん): the pool's word is meant by each of them
      // or two words of the pool share an entry or a sound (ひどい and 酷い, おばさん and 叔母さん): the one spelled like this is meant
      if (lx >= 0 && (!w || w.w !== L.form[lx])) {
        const y = this.bySurf.get(L.form[lx]);
        if (y && y.lx !== undefined && L.cat[y.lx] === cat && hira(L.read[lx]) === hira(y.r)) { w = y; seq = y.seq; lx = y.lx; }
      }
      // a number that is a word of the pool and stands alone (三, 一つ), not a part of a longer number
      if (!w && cat === K.NUM) {
        const y = this.bySurf.get(surf), digit = /[0-9０-９〇一二三四五六七八九十百千万億兆.,．，]/;
        if (y && y.lx !== undefined && !digit.test(r.text[s - 1] || '') && !digit.test(r.text[e] || '') && read && hira(read) === hira(y.r)) { w = y; seq = y.seq; lx = y.lx; }
      }
      const add = (kind, b, more) => out.push({ s, e, id: '', kind, b, cat, fin, surf, lx, seq, ...more });
      if (cat === K.PUNCT || cat === K.LATIN) return;
      if (cat === K.NUM && !w) { add(4, -7); return; }
      const helper = !!before && before[5] === F.TE && before[4] !== K.CONJ && lx >= 0 && HELPERS.has(L.form[lx]);
      const kj = hasKanji(surf);
      if (w && !(w.added && (cat === K.PRT || cat === K.AUX || cat === K.SUF || cat === K.PRE || cat === K.CTR))) { // です, だけ, 〜人 are grammar here
        if (!r.segsGiven && lx >= 0) { this.mainReading(r, t, w); read = t[6]; lx = t[3]; }
        const form = L.form[lx], exact = form === w.w || surf === w.w || (w.kata && sameKata(form, w.w));
        const other = !exact && kj && [...surf].some((c) => isKanji(c) && !w.kanji.has(c));
        add(other ? 1 : 0, w.b, { id: w.id, w, lx, exact, read, disputed: t[7], helper, merged: !!t[10], kana: !kj && w.kanji.size > 0 });
        return;
      }
      if (cat === K.PRT || cat === K.AUX || cat === K.SUF || cat === K.PRE || cat === K.CTR) { add(4, kj ? -3 : -7); return; }
      if (cat === K.UKATA || cat === K.NAME) { add(3, -3); return; }
      if (helper) { add(4, -7); return; }
      if (lx >= 0 && !lump) {
        const ps = this.parts(surf, seq, read);
        if (ps) { let prev = null; for (const q of ps) { const u = [s + q.s, s + q.e, q.seq, q.lex, q.cat, q.fin, q.read, t[7], q.stem, 0]; push(u, prev || before, true); prev = u; } return; }
      }
      if (!r.segsGiven && lx >= 0) this.firstReading(r, t);
      if (lx >= 0 && this.isName(lx)) { add(3, Math.min(-2.5, this.bOf(lx))); return; }
      if (lx >= 0 && !kj && (cat === K.INT || cat === K.CONJ || cat === K.EXP || cat === K.PN || cat === K.ADN)) { add(4, -4); return; }
      add(2, lx >= 0 ? this.bOf(lx) : 3);
    };
    r.toks.forEach((t, i) => push(t, i ? r.toks[i - 1] : null, false));
    return out;
  }

  // A statement, question or exclamation, or only a phrase? Tatoeba's authors end sentences with a full stop, so there it is
  // enough that a predicate closes the text. Dictionaries print 経験を積む and 風呂が沸く without saying which is which: there
  // a plain present form counts only with a topic or subject and something more.
  isSentence(r, ws) {
    const text = r.text, surf = (t) => text.slice(t[0], t[1]);
    const T = r.toks.filter((t) => t[4] !== K.PUNCT);
    if (!T.length) return false;
    const stop = /[。．！？!?…♪]["」』）)]*$/.test(text);
    let i = T.length - 1, tail = false;
    while (i > 0 && T[i][4] === K.PRT && SENTENCE_END.has(surf(T[i]))) { tail = true; i--; }
    const last = T[i], cat = last[4], fin = last[5], end = surf(last);
    const content = ws.filter((w) => w.kind <= 3 && !w.helper).length;
    const predicate = cat === K.V || cat === K.ADJ || cat === K.AUX || cat === K.EXP;
    const polite = fin === F.POL || /(?:です|ます|ました|ません|でした|ください|なさい|ましょう)$/.test(end);
    const past = fin === F.TA;
    const open = /(?:よう|ように|ために|ため|ほど|まま|とき|から|ので|けど|って|して|くて|[がにでてとをはもへや])$/.test(end); // 〜ように: something should follow
    const finite = predicate && (FINITE.has(fin) || fin === F.IMP || (cat === K.EXP && fin === F.NONE && !open));
    const copula = cat === K.AUX && COPULA.has(last[2]) && fin !== F.TE && fin !== F.NA;
    if (r.src === 'tatoeba' || r.src === 'book') {
      if (!stop) return (polite || past || copula || (finite && (tail || r.talk))) && content >= 2;
      if (finite || copula || polite || past || tail) return content >= 1 && text.length >= 4;
      if (fin === F.TE || fin === F.IMP) return content >= 2;
      if (cat === K.INT || cat === K.EXP) return true;
      // ends in a noun: a sentence only when a clause is complete before it (どうしたの、その顔。)
      return content >= 3 && r.toks.some((t, k) => (FINITE.has(t[5]) || COPULA.has(t[2])) && (t[4] === K.V || t[4] === K.ADJ || t[4] === K.AUX) && r.toks[k + 1] && (r.toks[k + 1][4] === K.PUNCT || (r.toks[k + 1][4] === K.PRT && SENTENCE_END.has(surf(r.toks[k + 1])))) && t[0] < last[0]);
    }
    if (!(finite || copula)) return tail && stop && content >= 2;
    if (content < 2 || text.length < 6) return false;
    if (polite || copula || tail) return true;
    if (past || fin === F.VOL) return text.length >= 8;
    const topic = r.toks.some((t, k) => k > 0 && t[0] < last[0] && (t[2] === TOPIC || t[2] === SUBJECT || (t[2] === ALSO && r.toks[k - 1][4] !== K.V)));
    return topic && content >= 3 && text.length >= 9;
  }
}

// ---------------------------------------------------------------- 3. how good a sentence is for a word

// Written Japanese drops most pronouns; translated sentences keep them.
const PRONOUN = { 彼ら: 0.1, 彼等: 0.1, 彼女ら: 0.12, 彼女たち: 0.06, 彼女達: 0.08, あなた: 0.06, 貴方: 0.1, 貴女: 0.12, あなた方: 0.12, あなたがた: 0.12, あなたたち: 0.1, それら: 0.12, これら: 0.05, 我々: 0.1, われわれ: 0.1, 彼: 0.03, 彼女: 0.03, 私: 0.01, 君: 0.03, きみ: 0.03, 私たち: 0.03, 私達: 0.03 };
// Book sentences by the number of signs that they lean on the one before
const LEANS = [1, 0.9, 0.7, 0.5];
// How far each source is trusted: for the word it gives the sentence for, and for its other words
const TRUST = { book: [0.86, 0.86], older: [0.74, 0.74], eggrolls: [1, 0.93], kaishi: [1, 0.95], rgko12: [0.95, 0.9], smk8: [0.9, 0.8], meikyo2: [0.9, 0.8], sankoku8: [0.9, 0.8], daijirin2: [0.85, 0.76], jawiktionary: [0.62, 0.55], tatoeba: [0.8, 0.74], subtitles: [0.66, 0.66], ted: [0.7, 0.7], web: [0.7, 0.7], wikipedia: [0.68, 0.68] };

const sigmoid = (x) => 1 / (1 + Math.exp(-x));
export function lengthFactor(n) {
  if (n < 8) return 0.5 + 0.065 * Math.max(0, n - 1);
  return n <= 35 ? 1 : Math.max(0.4, 1 - 0.022 * (n - 35));
}

// Facts about the sentence as a whole; null when it must not be used
export function sentenceFacts(r, ws, pool) {
  const t = r.text;
  if (!r.sure || never(t)) return null;
  // Remarks about words that stand among Wiktionary's examples
  if (r.src === 'jawiktionary' && /参照|に用い|用いられ|用いる|比喩的|という意|の意[。味]|を指す|の略|と(?:も)?(?:いう|言う|呼ぶ|書く)。?$/.test(t)) return null;
  if (/[（(][ぁ-ゖァ-ヴー・、]+[）)]/.test(t)) return null; // a reading in brackets
  if (/https?:|www\.|[<>{}|\\^_＿=＝*＊#＃@＠→⇒←↔※☆★◆■□●○◎△▲▽▼×÷∞♂♀♥♡~～〜]|\.{4,}|…{3,}|[○〇]{2}|××|[^0-9０-９]\/|\/[^0-9０-９]|／/.test(t)) return null;
  if (/[^\u3041-\u3096\u309d\u309e\u30a1-\u30fe\u3400-\u9fff\uf900-\ufaff々〆〇0-9A-Za-z０-９Ａ-Ｚａ-ｚ 　、。，．・：；！？!?,.:;'"’‘“”「」『』（）()〈〉《》【】…‥―─—–ー－\-‐%％&＆+＋℃°$＄¥￥/]/.test(t)) return null; // marks that are not part of a sentence: ③, ⁽ʷᵖ⁾
  if (/[a-zａ-ｚ]{3,} [a-zａ-ｚ]{2,} [a-zａ-ｚ]{2,}/i.test(t)) return null; // foreign phrases
  let open = 0;
  for (const c of t) { if ('「『（(【〈《“'.includes(c)) open++; else if ('」』）)】〉》”'.includes(c) && --open < 0) return null; }
  if (open) return null;
  const sent = pool.isSentence(r, ws);
  // A phrase must at least put the word to use: 運賃を一律に, not 一律料金
  if (!sent && (ws.filter((w) => w.kind <= 3).length < 2 || !r.toks.some((k) => k[4] === K.PRT || k[4] === K.V || k[4] === K.ADJ || k[4] === K.AUX))) return null;
  if (!sent && r.src === 'book') return null;
  const adult = adultWord(t);
  r.adult = r.adult || adult || ws.some((w) => w.w && w.w.adult) || ws.some((w) => w.lx >= 0 && ((pool.lex.entry.get(w.seq) || { s: [{ misc: [] }] }).s[0].misc.includes('vulg'))) ? 1 : 0;
  const f = { n: t.length, sent, adult, pron: 0, kana: 0, run: 0, latin: /[A-Za-zＡ-Ｚａ-ｚ]/.test(t), stops: (t.match(/[。！？!?](?!["」』）)]*$)/g) || []).length, quote: t.includes('「') };
  let run = 0;
  for (const c of t) { run = isHira(c) ? run + 1 : 0; if (run > f.run) f.run = run; }
  for (const w of ws) { f.pron += PRONOUN[w.surf] || 0; if (w.kana && !w.helper) f.kana++; }
  return f;
}

// Expected number of words this sentence hides from someone for whom the marked word is just within reach
export function unknownWords(ws, target) {
  const level = Math.max(target.b + 0.4, -4.4);
  let u = 0;
  const seen = new Set();
  for (const x of ws) {
    if (x.s === target.s || x.kind === 4 || x.helper) continue;
    const key = x.id || x.surf;
    if (seen.has(key)) continue;
    seen.add(key);
    if (x.kind === 3) { u += hasKanji(x.surf) ? 0.08 : 0.04; continue; }
    const p = 1 - sigmoid(1.1 * (level - x.b) + 0.6);
    u += x.kind === 2 ? Math.min(1, p * 1.15 + 0.08) : p;
  }
  return u;
}

// q for the word x in sentence r, as a product of factors in (0, 1]; null when the sentence is no use for this word.
// it: the word's place in Tatoeba's index line [start, end, sense, checked example, reading, entries]
export function scoreUse(r, f, ws, x, it, pool) {
  const w = x.w, t = r.text;
  const next = ws.find((y) => y.s === x.e);
  const after = r.toks.find((k) => k[0] === x.e), before = r.toks.find((k) => k[1] === x.s);
  const rest = t.slice(x.e);
  // A sentence about the word gives it away
  if (/^[」』]?(?:とは|という(?:の|意味|言葉|語|単語|漢字|字|こと)|の(?:意味|定義|語源|反対語|対義語|類義語)|は.{0,8}(?:という意味|のこと))/.test(rest)) return null;
  // ハイハイハイ: called out, not used
  if (ws.some((y) => y !== x && y.id === w.id && (y.s === x.e || y.e === x.s))) return null;
  // 川口さん, 川口太郎: a person, not the word
  if (pool.surnames.has(w.w) && (/^(?:さん|さま|様|君|くん|氏|ちゃん|先生|家の|夫妻|夫人)/.test(rest) || (next && next.kind === 3 && isKanji(rest[0] || '')))) return null;
  // 変な臭いがする: an adjective cannot stand there, so it is a noun with the same spelling
  if (x.cat === K.ADJ && x.fin === F.END && after && after[4] === K.PRT) { const p = t.slice(after[0], after[1]); if (/^[をにへも]$/.test(p) || (p === 'は' ) || (p === 'が' && t[after[1]] !== '、')) return null; }
  if (x.cat === K.ADJ && x.fin === F.END && before && (before[4] === K.ADN || before[5] === F.NA) && after && (after[4] === K.V || after[4] === K.PRT || after[4] === K.PUNCT)) return null;
  const headed = !!r.head && (r.head.s === x.s || r.head.s < 0) && (r.head.id ? r.head.id === w.id : r.head.s === x.s);
  const why = {};
  if (r.src === 'tatoeba') why.trust = 0.72 - (it ? 0 : 0.06) + (r.owner ? 0.05 : 0) + (it && it[3] ? 0.08 : 0) + (r.rec ? 0.05 : 0) - (x.disputed ? 0.2 : 0);
  else why.trust = TRUST[r.era === 'older' ? 'older' : r.src][headed ? 0 : 1];
  why.len = lengthFactor(f.n);
  // Meaning: dictionaries and Tatoeba's index number their senses, commonest first
  why.sense = 1;
  if (r.src === 'tatoeba') why.sense = !it || !it[2] ? 0.98 : it[2] === 1 ? 1 : it[2] === 2 ? 0.9 : 0.82;
  else if (headed && !isDeck(r)) why.sense = (r.sense <= 1 ? 1 : r.sense === 2 ? 0.93 : r.sense === 3 ? 0.88 : 0.82) * (r.note ? 0.6 : 1) * (r.head.nforms > 1 && r.head.spelling > 0 ? 0.75 : 1);
  x.u = unknownWords(ws, x);
  why.known = Math.exp(-0.5 * x.u);
  let nat = 1 - Math.min(0.35, f.pron);
  nat *= 1 - Math.min(0.3, 0.07 * f.kana);
  if (f.latin) nat *= 0.93;
  if (f.stops) nat *= f.stops > 1 ? 0.85 : 0.94;
  if (f.quote) nat *= 0.95;
  if (f.run > 14) nat *= 0.92;
  if (r.adult && !w.adult && !(f.adult && (w.w.includes(f.adult) || f.adult.includes(w.w)))) nat *= 0.9; // a tie-break, not a filter
  const names = ws.filter((y) => y.kind === 3 && hasKanji(y.surf)).length;
  if (r.src === 'book') nat *= Math.max(0.6, 1 - 0.12 * ws.filter((y) => y.kind === 3).length) * LEANS[r.dep || 0]; else if (names) nat *= 0.95;
  why.nat = nat;
  // The word's place in the sentence
  let place = 1;
  const touchL = isKanji(t[x.s - 1] || '') && isKanji(t[x.s]), touchR = isKanji(t[x.e] || '') && isKanji(t[x.e - 1]);
  const prev = ws.find((y) => y.e === x.s);
  for (const [touch, y] of [[touchL, prev], [touchR, next]]) if (touch) place *= w.w.length === 1 ? 0.4 : y && y.kind !== 4 ? 0.88 : 0.93;
  if (x.fin === F.MZ || x.fin === F.STEM) place *= 0.6;
  if (x.cat === K.V && x.fin === F.REN && (/^(?:[をがのはもに、。」]|だ|です|じゃ|って)/.test(rest) || touchR)) place *= 0.6; // 差し戻しを: the verb used as a noun
  let share = 0; // other words with the same kanji help to read this one, and their furigana would tell
  for (const y of ws) { if (y === x || y.kind === 4) continue; if (y.id === w.id) share += 3; else if ([...y.surf].some((c) => w.kanji.has(c))) share++; }
  place *= share >= 3 ? 0.7 : 1 - 0.07 * share;
  if (w.kanji.size && w.r.length >= 3 && hira(`${t.slice(0, x.s)}#${rest}`).includes(hira(w.r))) place *= 0.55; // its reading stands in the sentence
  if (/という意味|を意味する|と読み?ます|と読む|の反対は|の略/.test(t)) place *= 0.6;
  why.place = place;
  return { q: why.trust * why.len * why.sense * why.known * why.nat * why.place, why, headed };
}

// ---------------------------------------------------------------- 4. how sure is the analyser?

// For each token: the best path through the chosen reading (word) minus the best path that reads that place differently
// (sees another word there). Map(start -> {read, word})
export function margins(an, text, toks) {
  const p = an.decode(text, { by: an.edges(text), margins: true });
  const out = new Map();
  if (!p) return out;
  const alts = p.alt.map(([q, v]) => [q, v, hira(q.read || '\u0000')]);
  for (const [s, e, seq, , cat, , read0] of toks) {
    if (cat === K.PUNCT) continue;
    const read = hira(read0 || '');
    let ownR = -Infinity, altR = -Infinity, ownW = -Infinity, altW = -Infinity;
    for (const [q, v, r] of alts) {
      if (q.s >= e || q.e <= s) continue;
      const span = q.s === s && q.e === e;
      if (span && q.seq === seq && r === read) { if (v > ownR) ownR = v; if (v > ownW) ownW = v; continue; }
      let same;
      if (span) same = r === read;
      else if (q.s === s) same = r.startsWith(read) || read.startsWith(r);
      else if (q.s >= s && q.e <= e) same = read.includes(r);
      else if (q.s < s && q.e >= e) same = r.includes(read);
      else same = !hasKanji(text.slice(Math.max(s, q.s), Math.min(e, q.e)));
      if (same) { if (v > ownR) ownR = v; } else if (v > altR) altR = v;
      if (q.s === s && q.seq === seq) { if (v > ownW) ownW = v; } else if (v > altW) altW = v;
    }
    out.set(s, { read: Math.min(99, ownR - altR), word: Math.min(99, ownW - altW) });
  }
  return out;
}

// Share of wrong readings at a given margin, measured on 3,000 deck sentences kept out of training
// (tools/build_sentences.mjs calibrate). shared: the spelling has another reading that is not rare.
export const MISREAD = { bins: [1, 2, 4, 6, 8], plain: [0.5, 0.1, 0.014, 0.005, 0.005, 0.003], shared: [0.5, 0.14, 0.08, 0.02, 0.01, 0.002] };
export function misread(margin, shared) {
  const i = MISREAD.bins.findIndex((b) => margin < b);
  return (shared ? MISREAD.shared : MISREAD.plain)[i < 0 ? MISREAD.bins.length : i];
}

// 2: the word is what we take it for; 1: probably; 0: no. Proof is, in this order: the source shows the sentence for this
// word, its furigana, the reading in Tatoeba's index line, and the analyser's margin.
export function certainty(u, pool) {
  const { r, x, headed, it } = u, w = x.w;
  if (headed || (isDeck(r) && !w.otherWord)) return 2;
  const m = r.margin.get(x.s) || { word: 0 };
  const named = !!it && !!it[4] && (it[4][0] !== '#' || +it[4].slice(1) === w.seq); // reading or entry written in the index
  const only = !!it && it[5] === 1; // the index word belongs to one entry only
  const given = !!r.rubies && r.rubies.some(([a, b]) => a < x.e && b > x.s); // printed over this very word
  if (w.otherReading && !given && !isDeck(r)) return m.word >= (named ? 3 : 8) ? 2 : m.word >= (named ? 1.5 : 6) ? 1 : 0;
  if (w.otherWord) return m.word >= (named || only ? 1.5 : 4) ? 2 : m.word >= (named || only ? 0 : 2.5) ? 1 : 0;
  if (x.merged) return 2;
  return m.word >= (named || only ? -4 : 1.5) ? 2 : 0;
}

// Chance that some furigana of the sentence is wrong
export function furiganaRisk(r, x, pool) {
  if (isDeck(r)) return 0;
  let good = 1;
  for (const t of r.toks) {
    if (t[0] === x.s || t[4] === K.NUM || !hasKanji(r.text.slice(t[0], t[1]))) continue;
    if (r.rubies && r.rubies.length && r.rubies.some(([a, b]) => a <= t[0] && b > t[0])) continue; // printed in the source
    const it = r.idx && r.idx.find((i) => i[0] === t[0]);
    const m = r.margin.get(t[0]);
    if (!m) continue;
    let p = misread(m.read, t[3] >= 0 && pool.an.multi[t[3]] === 1);
    if (it && it[4] && it[4][0] !== '#') p *= 0.25;
    good *= 1 - p;
  }
  return 1 - good;
}

// ---------------------------------------------------------------- 5. the best few

const pairs = (t) => { const s = new Set(), u = t.replace(/[。、！？!?「」『』\s]/g, ''); for (let i = 0; i + 1 < u.length; i++) s.add(u.slice(i, i + 2)); return s; };
const alike = (a, b) => { let n = 0; for (const x of a) if (b.has(x)) n++; return (2 * n) / (a.size + b.size || 1); };

// Good sentences first, but not eight of a kind: a sentence loses for each word it shares with one already taken, and one
// book gives two at most. `have`: uses already taken, which come first in the result.
export const FLOOR = 0.2; // sentences below this are worse than a good phrase, or none
export function pick(uses, { max = 8, floor = FLOOR, have = [] } = {}) {
  const wrap = (u) => ({ u, g: pairs(u.r.text), words: new Set(u.r.ws.filter((y) => y.kind <= 2 && !y.helper && y.s !== u.x.s && y.b > -7.4).map((y) => y.id || y.surf)) });
  const left = uses.filter((u) => u.q >= floor).map(wrap);
  const books = new Map();
  const bookOf = (u) => (u.r.src === 'book' ? u.r.ref.split('#')[0] : '');
  const out = have.map(wrap);
  for (const o of out) if (bookOf(o.u)) books.set(bookOf(o.u), (books.get(bookOf(o.u)) || 0) + 1);
  while (out.length < max && left.length) {
    let best = -1, bv = 0;
    for (let i = 0; i < left.length; i++) {
      const p = left[i], book = bookOf(p.u);
      let loss = 0, twin = !!book && (books.get(book) || 0) >= 2;
      for (const o of twin ? [] : out) {
        const d = alike(p.g, o.g);
        if (d > 0.72) { twin = true; break; }
        let n = 0; for (const y of p.words) if (o.words.has(y)) n++;
        const same = p.u.x.surf === o.u.x.surf && p.u.r.text[p.u.x.e] === o.u.r.text[o.u.x.e];
        loss = Math.max(loss, 0.28 * n / Math.max(1, Math.min(p.words.size, o.words.size)) + 0.25 * Math.max(0, d - 0.35) + (same ? 0.05 : 0));
      }
      if (twin) { left.splice(i--, 1); continue; }
      const v = p.u.q * (1 - loss);
      if (v > bv) { bv = v; best = i; }
    }
    if (best < 0) break;
    const one = left.splice(best, 1)[0], book = bookOf(one.u);
    out.push(one);
    if (book) books.set(book, (books.get(book) || 0) + 1);
  }
  return out.map((o) => o.u);
}
