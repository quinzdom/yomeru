import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { chooseSentence, furiganaFor, layoutFor, sentenceFit, SENTENCE_DEFAULTS } from "../engine/sentence.js";
import { createRng } from "../engine/rng.js";

const use = (sent_id, others, more = {}) => ({ word_id: "1|傘", sent_id, start: 0, len: 1, form: "傘", q: 0.8, others: JSON.stringify(others), chars: 15, fragment: 0, ...more });
const knows = (...ids) => (id) => (ids.includes(id) ? 0.97 : 0.05);

// ------------------------------------------------------------ choosing

test("nothing to choose from gives null, one sentence gives that one", () => {
  assert.equal(chooseSentence({ uses: [] }), null);
  assert.equal(chooseSentence({}), null);
  assert.equal(chooseSentence(), null);
  const only = use(7, ["2|雨"]);
  assert.equal(chooseSentence({ uses: [only], pKnow: knows(), shown: [7], rng: createRng(1) }), only, "shown last, but there is no other");
});

test("the sentence whose other words the person can read wins", () => {
  const easy = use(1, ["2|雨", "3|日"]), hard = use(2, ["4|暴風", "5|警報"]), better = use(3, ["4|暴風"], { q: 0.95 });
  assert.equal(chooseSentence({ uses: [hard, better, easy], pKnow: knows("2|雨", "3|日") }), easy);
  // someone else knows other words
  assert.equal(chooseSentence({ uses: [hard, better, easy], pKnow: knows("4|暴風", "5|警報") }).sent_id, 3);
  const { unknown } = sentenceFit(hard, knows("4|暴風"));
  assert.ok(Math.abs(unknown - 0.98) < 1e-9, `expected about one unknown word, got ${unknown}`);
});

test("among readable sentences quality, length and wholeness decide", () => {
  const p = knows("2|雨");
  const pick = (...uses) => chooseSentence({ uses, pKnow: p }).sent_id;
  assert.equal(pick(use(1, ["2|雨"], { q: 0.4 }), use(2, ["2|雨"], { q: 0.9 })), 2);
  assert.equal(pick(use(1, ["2|雨"], { chars: 58 }), use(2, ["2|雨"], { chars: 20 })), 2);
  assert.equal(pick(use(1, ["2|雨"], { chars: 3 }), use(2, ["2|雨"], { chars: 12 })), 2);
  assert.equal(pick(use(1, ["2|雨"], { fragment: 1, q: 1 }), use(2, ["2|雨"], { q: 0.6 })), 2);
  assert.equal(pick(use(1, ["2|雨"], { fragment: 1 })), 1, "a phrase is better than nothing");
});

test("questions prefer sentences that give little away, answers prefer clear ones", () => {
  const uses = [use(1, ["2|雨"], { class: 0 }), use(2, ["2|雨"], { class: 1 }), use(3, ["2|雨"], { class: 2 })], pKnow = knows("2|雨");
  assert.equal(chooseSentence({ uses, pKnow }).sent_id, 1);
  assert.equal(chooseSentence({ uses, pKnow, options: { reveal: "clear" } }).sent_id, 3);
  assert.equal(sentenceFit(uses[0], pKnow, { reveal: "" }).fit, sentenceFit(uses[2], pKnow, { reveal: "" }).fit);
  const hard = use(4, ["9|鬱", "8|解"], { class: 0 });
  assert.equal(chooseSentence({ uses: [hard, uses[2]], pKnow }).sent_id, 3, "being readable matters more");
});

test("the sentence shown last is not shown again while there is another", () => {
  const uses = [use(1, []), use(2, [], { q: 0.3 }), use(3, ["9|鬱"], { q: 0.3 })];
  const rng = createRng("again");
  for (let i = 0; i < 300; i++) assert.notEqual(chooseSentence({ uses, pKnow: knows(), shown: [3, 1], rng }).sent_id, 1);
  assert.equal(chooseSentence({ uses, pKnow: knows(), shown: 1 }).sent_id, 2, "one id instead of a list");
  assert.equal(chooseSentence({ uses, pKnow: knows(), shown: ["2", "1"] }).sent_id, 2, "ids as text; the other sentence hides a word");
  assert.equal(chooseSentence({ uses, pKnow: knows(), shown: null }).sent_id, 1);
});

test("a sentence that can be read is never passed over for a harder one", () => {
  const p = { a: 0.95, b: 0.3, c: 0.1 }, pKnow = (id) => p[id];
  const uses = [["1", ["a"], 0.3], ["2", ["b"], 1], ["3", ["b", "c"], 1], ["4", ["a"], 0.3]].map(([sent_id, others, q]) => ({ sent_id, word_id: "w", others, q, chars: 15 }));
  const rng = createRng("read");
  for (let i = 0; i < 300; i++) assert.ok(["1", "4"].includes(chooseSentence({ uses, pKnow, rng }).sent_id));
  // the readable one was shown last: a slightly harder one may follow, a much harder one may not
  assert.equal(chooseSentence({ uses: uses.slice(0, 2), pKnow, shown: ["1"], rng }).sent_id, "2");
  assert.equal(chooseSentence({ uses: [uses[0], uses[2]], pKnow, shown: ["1"], rng }).sent_id, "1");
});

test("over many reviews the sentences take turns", () => {
  const uses = [1, 2, 3, 4, 5].map((i) => use(i, ["2|雨"], { q: 0.8 - 0.01 * i }));
  uses.push(use(6, ["7|難", "8|解", "9|鬱"], { q: 0.9 }));
  const rng = createRng(["turns", 1]), shown = [], count = {};
  for (let i = 0; i < 1000; i++) { const u = chooseSentence({ uses, pKnow: knows("2|雨"), shown: shown.slice(-6), rng }); shown.push(u.sent_id); count[u.sent_id] = (count[u.sent_id] || 0) + 1; }
  for (let i = 1; i < shown.length; i++) assert.notEqual(shown[i], shown[i - 1]);
  for (const i of [1, 2, 3, 4, 5]) assert.ok(count[i] > 120, `sentence ${i} came ${count[i]} times`);
  assert.ok((count[6] || 0) < 10, `the unreadable one came ${count[6]} times`);
});

test("the same seed gives the same choice, and the input is left alone", () => {
  const uses = [1, 2, 3, 4].map((i) => use(i, ["2|雨"]));
  const before = JSON.stringify(uses);
  const run = () => { const rng = createRng(42); return Array.from({ length: 50 }, () => chooseSentence({ uses, pKnow: knows("2|雨"), rng }).sent_id); };
  assert.deepEqual(run(), run());
  assert.equal(JSON.stringify(uses), before);
  assert.ok(new Set(run()).size > 1);
});

test("odd input is taken calmly", () => {
  const bad = [{ sent_id: 1 }, { sent_id: 2, others: "not json", q: null }, { sent_id: 3, others: null, q: NaN, chars: "20" }, { sent_id: 4, others: ["2|雨"], q: 5 }];
  for (const pKnow of [undefined, () => NaN, () => undefined, () => 7, () => -1]) {
    const u = chooseSentence({ uses: bad, pKnow, rng: createRng(1) });
    assert.ok(bad.includes(u));
    for (const x of bad) { const { fit } = sentenceFit(x, pKnow); assert.ok(fit >= 0 && fit <= 1, String(fit)); }
  }
  assert.ok(chooseSentence({ uses: [use(1, []), use(2, [])], pKnow: knows(), rng: () => 0.999999 }));
});

// ------------------------------------------------------------ furigana

const rainy = {
  word_id: "1|傘", sent_id: 1, start: 6, len: 1, form: "傘", q: 0.9, others: JSON.stringify(["2|雨", "3|降る", "4|差す"]),
  text: "雨が降ったら傘を差す。", furi: JSON.stringify([["雨", "あめ"], ["が", ""], ["降", "ふ"], ["ったら", ""], ["傘", "かさ"], ["を", ""], ["差", "さ"], ["す。", ""]]),
  toks: JSON.stringify([[0, 1, "2|雨", 0], [2, 4, "3|降る", 0], [6, 1, "1|傘", 0], [8, 2, "4|差す", 1]]),
};

test("only words the person probably cannot read get furigana, never the marked one", () => {
  assert.deepEqual(furiganaFor(rainy, knows("2|雨", "3|降る")), ["4|差す"], "written with other kanji than the list has: always");
  assert.deepEqual(furiganaFor(rainy, knows()), ["2|雨", "3|降る", "4|差す"]);
  assert.deepEqual(furiganaFor(rainy, () => 1), ["4|差す"]);
  assert.deepEqual(furiganaFor(use(1, ["2|雨", "1|傘"]), knows()), ["2|雨"], "without toks the list of ids is enough");
  assert.ok(!furiganaFor(rainy, () => 0).includes("1|傘"));
});

test("the sentence is laid out with the word marked and without its reading", () => {
  const cells = layoutFor(rainy, knows("2|雨"));
  assert.equal(cells.map((c) => c.text).join(""), rainy.text);
  assert.deepEqual(cells.filter((c) => c.target), [{ text: "傘", ruby: "", target: true }]);
  assert.deepEqual(cells.filter((c) => c.ruby).map((c) => [c.text, c.ruby]), [["降", "ふ"], ["差", "さ"]]);
});

test("an inflected word is marked whole, and its kanji elsewhere stay bare", () => {
  const u = {
    word_id: "1|食べる", sent_id: 1, start: 4, len: 4, form: "食べたい", q: 1, others: '["2|物"]', text: "食べ物を食べたいね",
    furi: [["食", "た"], ["べ", ""], ["物", "もの"], ["を", ""], ["食", "た"], ["べたいね", ""]], toks: [[0, 3, "2|物", 0], [4, 4, "1|食べる", 0]],
  };
  const cells = layoutFor(u, knows());
  assert.equal(cells.filter((c) => c.target).map((c) => c.text).join(""), "食べたい");
  assert.equal(cells.map((c) => c.text).join(""), u.text);
  assert.deepEqual(cells.filter((c) => c.ruby).map((c) => c.text), ["物"], "食[た] would give the answer away");
});

test("words outside the list keep their furigana unless pKnow can judge them by difficulty", () => {
  const u = { ...rainy, toks: JSON.stringify([[0, 1, "", 2, -5.5], [2, 4, "", 2, 3.1], [6, 1, "1|傘", 0]]) };
  const ruby = (p) => layoutFor(u, p).filter((c) => c.ruby).map((c) => c.text);
  assert.deepEqual(ruby(knows()), ["雨", "降", "差"]);
  assert.deepEqual(ruby((id, b) => (id ? 0.9 : b < 0 ? 0.95 : 0.1)), ["降", "差"]);
});

// ------------------------------------------------------------ ground rules

test("the module is pure: no imports, clock, randomness or output", () => {
  const code = readFileSync(new URL("../engine/sentence.js", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, "");
  assert.doesNotMatch(code, /\bimport\b|\brequire\b|Math\.random|\bDate\b|\bfetch\b|\bconsole\b|\bprocess\b|\bdocument\b|\bwindow\b/);
  assert.ok(Object.isFrozen(SENTENCE_DEFAULTS));
});

// ------------------------------------------------------------ the bank itself (built locally, not part of a public copy)

const bank = new URL("../data/local/sentences.sqlite", import.meta.url), list = new URL("../data/build/words.json", import.meta.url);

test("every row of the bank keeps the contract", { skip: !existsSync(bank) && "data/local/sentences.sqlite has not been built" }, async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(bank, { readOnly: true });
  const sent = new Map(db.prepare("select * from sent").all().map((s) => [s.id, s]));
  const kanji = /[\u3400-\u9fff々〆〇]/;
  for (const s of sent.values()) {
    const furi = JSON.parse(s.furi);
    assert.equal(furi.map((x) => x[0]).join(""), s.text);
    for (const [a, r] of furi) { assert.ok(!kanji.test(a) || /^[ぁ-ゖァ-ヺー]+$/.test(r), `${a} has no reading in ${s.text}`); }
    assert.equal(s.chars, s.text.length);
    assert.ok(s.chars <= 60 && (s.fragment === 0 || s.fragment === 1) && (s.adult === 0 || s.adult === 1) && s.src && s.ref);
    assert.ok(s.audio === null || /^[0-9a-f]{20}\.(mp3|ogg|wav|m4a)$/.test(s.audio), `unsafe file name ${s.audio}`);
    for (const [start, len, id, kind] of JSON.parse(s.toks)) assert.ok(start >= 0 && len > 0 && start + len <= s.chars && typeof id === "string" && kind >= 0 && kind <= 4);
  }
  const books = new Set(db.prepare("select id from book").all().map((b) => b.id));
  const byWord = new Map();
  for (const u of db.prepare("select * from use").all()) {
    const s = sent.get(u.sent_id);
    assert.ok(s, "a use without its sentence");
    assert.equal(s.text.substr(u.start, u.len), u.form);
    assert.ok(u.len > 0 && u.q > 0 && u.q <= 1 && u.hint >= 0 && u.hint <= 1 && [0, 1, 2].includes(u.class));
    const others = JSON.parse(u.others);
    assert.ok(!others.includes(u.word_id));
    assert.equal(new Set(others).size, others.length);
    if (!byWord.has(u.word_id)) byWord.set(u.word_id, []);
    byWord.get(u.word_id).push([u, s]);
  }
  for (const [id, rows] of byWord) {
    assert.ok(rows.filter(([u]) => u.own === null).length <= 8 && rows.filter(([u]) => u.own !== null).length <= 8, `${id} has ${rows.length} sentences`);
    assert.equal(new Set(rows.map(([u]) => u.sent_id)).size, rows.length, `${id} repeats a sentence`);
    assert.equal(new Set(rows.filter(([u]) => u.own === null).map(([, s]) => s.fragment)).size <= 1, true, `${id} mixes sentences and phrases`);
    const from = rows.filter(([, s]) => s.src === "book").map(([, s]) => s.ref.split("#")[0]);
    for (const b of from) assert.ok(books.has(b) && from.filter((x) => x === b).length <= 2, `${id}: more than two uses from ${b}`);
  }
  if (existsSync(list)) {
    const words = new Map(JSON.parse(readFileSync(list, "utf8")).words.map((w) => [w.id, w]));
    let strangers = 0;
    for (const id of byWord.keys()) if (!words.has(id)) strangers++;
    assert.ok(strangers < 0.02 * byWord.size, `${strangers} words of the bank are not in words.json: build it again`);
    // real people, real rows: the chooser copes with all of them
    const rng = createRng("bank");
    for (const theta of [-6, -2, 2]) {
      const pKnow = (id, b) => 1 / (1 + Math.exp(-1.2 * (theta - (id ? words.get(id)?.b ?? 0 : b))));
      let n = 0;
      for (const rows of byWord.values()) {
        if (n++ % 40) continue;
        const u = chooseSentence({ uses: rows.map(([a, b]) => ({ ...b, ...a })), pKnow, shown: [rows[0][0].sent_id], rng });
        assert.ok(u && (rows.length === 1 || u.sent_id !== rows[0][0].sent_id || sentenceFit(u, pKnow).unknown <= 0.5));
        const cells = layoutFor(u, pKnow);
        assert.equal(cells.map((c) => c.text).join(""), u.text);
        assert.equal(cells.filter((c) => c.target).map((c) => c.text).join(""), u.form);
        assert.ok(cells.every((c) => !(c.target && c.ruby)));
      }
    }
  }
  db.close();
});
