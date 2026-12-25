// Checks data/build/words.json, data/build/defs.sqlite and, when it exists,
// data/local/defs.sqlite against the data contract in DESIGN.md.
// Run: node --test tests/data.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const dir = fileURLToPath(new URL('../data/build/', import.meta.url));
const localFile = fileURLToPath(new URL('../data/local/defs.sqlite', import.meta.url));
const built = existsSync(dir + 'words.json') && existsSync(dir + 'defs.sqlite');
const skip = built ? false : 'data not built: run python3 -I tools/build_words.py';
const local = built && existsSync(localFile) ? false : 'no local definitions: run python3 -I tools/build_local_defs.py';
// The filtered 40,000 words; the words that tools/add_sankoku.py adds to them have their own checks in sankoku.test.js
const list = existsSync(dir + 'words.base.json') ? 'words.base.json' : 'words.json';
const { meta, words } = built ? JSON.parse(readFileSync(dir + list, 'utf8')) : { meta: {}, words: [] };
const byForm = new Map(words.map((w) => [w.w, w]));
const ids = new Set(words.map((w) => w.id));

const hira = (s) => s.replace(/[\u30a1-\u30f6]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
const KANJI = /[\u3400-\u9fff々]/;
const KANA = /^[\u3041-\u3096\u30a1-\u30fa\u30fc]+$/;
const bad = (test) => words.filter(test).slice(0, 5).map((w) => w.id);
const read = (file, sql) => {
  const db = new DatabaseSync(file, { readOnly: true });
  try { return db.prepare(sql).all(); } finally { db.close(); }
};

test('size and order', { skip }, () => {
  assert.ok(words.length >= 38000 && words.length <= 50000, `${words.length} words`);
  assert.equal(meta.counts.words, words.length);
  words.forEach((w, i) => assert.equal(w.rank, i + 1));
  for (let i = 1; i < words.length; i++) assert.ok(words[i].p <= words[i - 1].p + 1e-12, `p rises at ${words[i].id}`);
});

test('every field has the right type and range', { skip }, () => {
  for (const w of words) {
    assert.match(w.id, /^\d{7}\|.+$/);
    assert.equal(w.id.split('|')[1], w.w);
    assert.ok(typeof w.r === 'string' && KANA.test(w.r), `reading of ${w.id}: ${w.r}`);
    assert.ok(Array.isArray(w.rs) && w.rs.every((r) => KANA.test(r)), w.id);
    assert.ok(!w.rs.map(hira).includes(hira(w.r)), `main reading repeated in ${w.id}`);
    assert.ok(w.z >= 0.5 && w.z < 8 && w.p > 0 && w.p < 0.1, w.id);
    assert.ok(['wago', 'kango', 'gairaigo', 'mixed'].includes(w.origin));
    assert.ok(Number.isFinite(w.b) && Math.abs(w.b) < 12);
    assert.ok(w.bs >= 0.5 && w.bs <= 1.5);
    assert.ok(Number.isInteger(w.lv) && w.lv >= 1 && w.lv <= 6);
    assert.ok(typeof w.pos === 'string' && w.pos.length > 0);
  }
});

test('ids and written forms are unique', { skip }, () => {
  assert.equal(ids.size, words.length);
  assert.equal(byForm.size, words.length);
});

test('no single kana, digits, Latin letters or symbols', { skip }, () => {
  assert.deepEqual(bad((w) => [...w.w].length === 1 && KANA.test(w.w)), []);
  assert.deepEqual(bad((w) => !/^[\u3041-\u3096\u30a1-\u30fa\u30fc\u3400-\u9fff々〆]+$/.test(w.w)), []);
});

test('segments rebuild the word and its reading', { skip }, () => {
  for (const w of words) {
    assert.equal(w.segs.map((s) => s[0]).join(''), w.w, w.id);
    assert.equal(hira(w.segs.map((s) => s[1]).join('')), hira(w.r), w.id);
    for (const [text, reading] of w.segs) {
      if (!KANJI.test(text) && !/[ヶヵケ]/.test(text)) assert.equal(hira(text), hira(reading), w.id);
    }
  }
});

test('components name every kanji of the word and nothing else', { skip }, () => {
  for (const w of words) {
    const inWord = new Set([...w.w].filter((c) => KANJI.test(c) && c !== '々'));
    const inComps = new Set(w.comps.map((c) => c.split(':')[0]));
    assert.deepEqual([...inComps].sort(), [...inWord].sort(), w.id);
    assert.ok(w.comps.every((c) => c.split(':')[1].length > 0));
  }
});

test('difficulty: centred, spread out, and bands follow b', { skip }, () => {
  const b = words.map((w) => w.b).sort((x, y) => x - y);
  assert.ok(Math.abs(b[b.length >> 1]) < 0.05, 'median is not 0');
  const max = [], min = [];
  for (const w of words) {
    max[w.lv] = Math.max(max[w.lv] ?? -99, w.b);
    min[w.lv] = Math.min(min[w.lv] ?? 99, w.b);
  }
  for (let lv = 1; lv < 6; lv++) assert.ok(max[lv] <= min[lv + 1] + 1e-9, `bands ${lv} and ${lv + 1} overlap`);
});

test('known alignments and readings', { skip }, () => {
  const seg = (w) => byForm.get(w)?.segs;
  assert.deepEqual(seg('発生'), [['発', 'はっ'], ['生', 'せい']]);
  assert.deepEqual(byForm.get('発生').comps, ['発:ハツ', '生:セイ']);
  assert.deepEqual(seg('食べる'), [['食', 'た'], ['べる', 'べる']]);
  assert.deepEqual(seg('今日'), [['今日', 'きょう']]);          // 熟字訓 stays whole
  assert.deepEqual(seg('手紙'), [['手', 'て'], ['紙', 'がみ']]);  // rendaku
  assert.deepEqual(seg('人々'), [['人', 'ひと'], ['々', 'びと']]);
  for (const [w, r] of [['人気', 'にんき'], ['市場', 'しじょう'], ['上手', 'じょうず'], ['下手', 'へた'], ['大人', 'おとな'],
    ['博士', 'はかせ'], ['入る', 'はいる'], ['一日', 'いちにち'], ['部屋', 'へや'], ['土産', 'みやげ'], ['人', 'ひと'], ['何', 'なに'],
    ['前', 'まえ'], ['後', 'あと'], ['経緯', 'けいい'], ['その後', 'そのご'], ['日本', 'にほん']]) {
    assert.equal(byForm.get(w)?.r, r, w);
  }
});

test('very common words are there', { skip }, () => {
  const want = `以下 以外 以上 以前 数 王 蚊 カレー もう一度 生き方 直後 といった 何 感 件 自体 副 次第 そんなに どんなに 役に立つ あっという間に
    高校生 駐車場 誕生日 休み時間 保健室 四角形 はじめまして ございます いけない お願い`.split(/\s+/);
  const kana = new Map(words.map((w) => [hira(w.r), w]));
  assert.deepEqual(want.filter((w) => !byForm.has(w) && !kana.has(hira(w))), []);
});

test('basic numbers, countries, continents and languages', { skip }, () => {
  for (const [w, r] of [['一', 'いち'], ['二', 'に'], ['三', 'さん'], ['四', 'よん'], ['五', 'ご'], ['六', 'ろく'], ['七', 'なな'], ['八', 'はち'],
    ['九', 'きゅう'], ['十', 'じゅう'], ['百', 'ひゃく'], ['千', 'せん'], ['万', 'まん'], ['億', 'おく'], ['兆', 'ちょう']]) {
    assert.equal(byForm.get(w)?.r, r, w);
  }
  const want = `日本 アメリカ 中国 韓国 北朝鮮 台湾 インド ロシア イギリス フランス ドイツ イタリア スペイン ブラジル カナダ オーストラリア エジプト タイ ベトナム
    アジア ヨーロッパ アフリカ 北米 南米 南極 太平洋 大西洋 英語 日本語 中国語 韓国語 フランス語 ドイツ語 スペイン語 ロシア語 アラビア語`.split(/\s+/);
  assert.deepEqual(want.filter((w) => !byForm.has(w)), []);
});

test('names, particles, affixes and inflected forms stay out', { skip }, () => {
  const out = `田中 鈴木 佐藤 山本 太郎 新宿 渋谷 池袋 です ます という について によって において 員 系 師 化 ちゃん さん 大きく 雨が降る ようにする`.split(/\s+/);
  assert.deepEqual(out.filter((w) => byForm.has(w)), []);
});

test('basic words are easier than advanced ones', { skip }, () => {
  const easy = ['食べる', '学校', '水', '大きい', '犬', '電車'];
  const hard = ['脆弱', '払拭', '凌駕', '揶揄', '斡旋', '顕著'];
  for (const e of easy) for (const h of hard) assert.ok(byForm.get(e).b < byForm.get(h).b, `${e} / ${h}`);
  assert.ok(easy.every((w) => byForm.get(w).lv <= 2));
  assert.ok(hard.every((w) => byForm.get(w).lv >= 5));
});

test('coverage shares add up', { skip }, () => {
  const c = meta.coverage;
  assert.ok(Math.abs(c.grammar + c.pool + c.outside - 1) < 0.01);
  assert.ok(c.boundKanji > 0 && c.boundKanji < c.outside);
  assert.ok(Math.abs(words.reduce((s, w) => s + w.p, 0) - c.pool) < 0.001);
  for (let i = 1; i < meta.coverageCurve.length; i++) assert.ok(meta.coverageCurve[i][1] >= meta.coverageCurve[i - 1][1]);
});

test('open definitions are clean and belong to words of the pool', { skip }, () => {
  for (const row of read(dir + 'defs.sqlite', 'select word_id, src, kind, text, ord from defs')) {
    assert.ok(ids.has(row.word_id), `definition for unknown word ${row.word_id}`);
    assert.ok(['easy', 'standard'].includes(row.kind));
    assert.ok(['yomeru', 'jawiktionary', 'wnja'].includes(row.src));
    assert.ok(Number.isInteger(row.ord));
    const t = row.text;
    assert.ok(t.trim() === t && t.length > 1, row.word_id);
    assert.match(t, /[\u3041-\u3096\u30a1-\u30fa\u3400-\u9fff]/, row.word_id);
    assert.doesNotMatch(t, /\n|<[a-z]|\{\{|\[\[|https?:/i, row.word_id);
    assert.doesNotMatch(t, /[A-Za-z]{4,} [A-Za-z]{3,}/, `English in ${row.word_id}: ${t}`);
  }
});

test('every word has a Japanese definition, open or local', { skip: skip || local }, () => {
  const have = new Set();
  for (const f of [dir + 'defs.sqlite', localFile]) for (const r of read(f, 'select distinct word_id from defs')) have.add(r.word_id);
  assert.deepEqual(bad((w) => !have.has(w.id)), []);
});

test('local definitions: clean text, furigana that rebuilds it, at most five senses a dictionary', { skip: skip || local }, () => {
  const src = { easy: ['rgko12'], standard: ['sankoku8', 'smk8', 'meikyo2', 'daijirin2'] };
  const ids = new Set(JSON.parse(readFileSync(dir + 'words.json', 'utf8')).words.map((w) => w.id)), n = new Map(), next = new Map();
  for (const row of read(localFile, 'select word_id, src, kind, text, furi, ord from defs order by word_id, kind, ord')) {
    const where = `${row.word_id} ${row.src}: ${row.text}`;
    assert.ok(ids.has(row.word_id), `definition for unknown word ${where}`);
    assert.ok(src[row.kind]?.includes(row.src), where);
    const k = `${row.word_id} ${row.kind}`;
    assert.equal(row.ord, next.get(k) ?? 0, where);
    next.set(k, row.ord + 1);
    n.set(`${k} ${row.src}`, (n.get(`${k} ${row.src}`) ?? 0) + 1);
    const furi = JSON.parse(row.furi);
    assert.equal(furi.map((s) => s[0]).join(''), row.text, where);
    for (const [text, reading] of furi) assert.ok(reading === '' || (KANA.test(reading) && (/\p{Script=Han}/u.test(text) || /^([A-Za-zＡ-Ｚａ-ｚ]+|[ケヶノπ＝])$/.test(text))), where);
    assert.ok(row.text.trim() === row.text && row.text.length > 1, where);
    assert.match(row.text, /[。！？]$/, where);
    assert.doesNotMatch(row.text.replace(/「[△▽▼▲◆◇]」/g, ''), /[\n\t━⇨☞→⇒↔⇔➡①-⑳㊀-㊉❶-❿〘〙《》〔〕【】△▽▼▲◆◇]|https?:/, where);
    assert.equal(row.text.split('（').length, row.text.split('）').length, where);
    assert.equal(row.text.split('「').length, row.text.split('」').length, where);
  }
  for (const [k, c] of n) assert.ok(c <= 5, k);
});

test('READY names the files as they are', { skip: skip || (existsSync(dir + 'READY') ? false : 'no READY file') }, () => {
  const ready = JSON.parse(readFileSync(dir + 'READY', 'utf8'));
  assert.equal(ready.words, words.length);
  for (const [name, sha] of Object.entries(ready.sha256_16).map(([n, s]) => [n === 'words.json' ? list : n, s])) {
    const file = fileURLToPath(new URL(name.includes('/') ? `../${name}` : `../data/build/${name}`, import.meta.url));
    assert.equal(createHash('sha256').update(readFileSync(file)).digest('hex').slice(0, 16), sha, name);
  }
});

test('our own easy definitions belong to common words and carry clean furigana', { skip }, () => {
  const level = new Map(JSON.parse(readFileSync(dir + 'words.json', 'utf8')).words.map((w) => [w.id, w.lv])), seen = new Set();
  for (const line of readFileSync(new URL('../tools/easy_defs.tsv', import.meta.url), 'utf8').trim().split('\n')) {
    if (line.startsWith('#')) continue;
    const [id, text, ...more] = line.split('\t');
    assert.ok(more.length === 0 && text && !seen.has(id), line);
    seen.add(id);
    assert.ok(level.has(id), `${id} is not in the list`);
    assert.equal(text.replace(/「[^」]*」/g, '').indexOf('。'), text.replace(/「[^」]*」/g, '').length - 1, `one sentence: ${line}`);
    assert.doesNotMatch(text.replace(/\{\p{Script=Han}[\p{Script=Han}々ぁ-ん]*\|[ぁ-ん]+\}/gu, ''), /[{}|]/, line);
  }
  assert.ok(seen.size > 200);
});
