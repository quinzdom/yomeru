// Checks the difficulty ratings that tools/rate_words.py adds to words.json.
// Run: node --test tests/ratings.test.js
// RATINGS_FULL=1 also repeats the whole rating twice (needs the private sources, a few minutes).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = fileURLToPath(new URL('../data/build/', import.meta.url));
const tool = fileURLToPath(new URL('../tools/rate_words.py', import.meta.url));
const rated = existsSync(dir + 'RATED') && existsSync(dir + 'words.json');
const skip = rated ? false : 'not rated: run python3 -I tools/rate_words.py';
const list = existsSync(dir + 'words.base.json') ? 'words.base.json' : 'words.json'; // before tools/add_sankoku.py
const raw = rated ? readFileSync(dir + list) : Buffer.from('{"meta":{},"words":[]}');
const { meta, words } = JSON.parse(raw);
const mark = rated ? JSON.parse(readFileSync(dir + 'RATED', 'utf8')) : {};
const by = new Map(words.map((w) => [w.w, w]));
const sha = (buf) => createHash('sha256').update(buf).digest('hex').slice(0, 16);
const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
const COLS = ['t', 'g', 'kg', 'kf', 'z'];
const level = (w) => (w.x.t === 0 ? null : Math.round(w.x.t * meta.ratings.columns.t.sd + meta.ratings.columns.t.mean));

test('RATED belongs to this words.json and names its sources', { skip }, () => {
  assert.equal(mark['words.json'], sha(raw));
  assert.equal(mark.version, meta.version);
  assert.ok(meta.version >= 2);
  assert.equal(meta.ratings.personal, true);
  for (const s of ['日本語教育語彙表', '例解学習国語', '三省堂国語辞典', '新明解国語辞典']) assert.ok(meta.sources.some((x) => x.includes(s)), s);
  for (const s of meta.sources) assert.ok(meta.licences[s], `no licence note for ${s}`);
});

test('undo gives back the unrated file byte for byte, so nothing else was changed', { skip }, () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ratings-'));
  try {
    copyFileSync(dir + list, join(tmp, 'words.json'));
    copyFileSync(dir + 'RATED', join(tmp, 'RATED'));
    const run = spawnSync('python3', ['-I', tool, '--words', join(tmp, 'words.json'), '--undo'], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(sha(readFileSync(join(tmp, 'words.json'))), mark.input);
    assert.ok(!existsSync(join(tmp, 'RATED')));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('b, bs and lv keep the data contract', { skip }, () => {
  const b = words.map((w) => w.b).sort((x, y) => x - y);
  assert.ok(Math.abs(b[b.length >> 1]) < 0.05);
  for (const w of words) {
    assert.ok(Number.isFinite(w.b) && Math.abs(w.b) < 12, w.id);
    assert.ok(w.bs >= 0.5 && w.bs <= 1.5, w.id);
    const cut = meta.ratings.bandCuts;
    assert.equal(w.lv, 1 + cut.filter((c) => w.b > c).length, w.id);
  }
  for (let k = 1; k <= 6; k++) assert.equal(meta.counts.bands[k], words.filter((w) => w.lv === k).length);
  const n = Object.values(meta.counts.bands);
  assert.ok(n[0] >= 150 && n[0] < n[1] && n[1] < n[2] && n[2] < n[3], `band sizes ${n}`);
});

test('x: five standardised columns, 0 where unknown', { skip }, () => {
  for (const w of words) {
    assert.deepEqual(Object.keys(w.x), COLS, w.id);
    for (const k of COLS) assert.ok(Number.isFinite(w.x[k]) && Math.abs(w.x[k]) < 8, `${w.id} ${k}`);
  }
  for (const k of COLS) {
    const { known } = meta.ratings.columns[k];
    const v = words.map((w) => w.x[k]);
    const sum = v.reduce((s, x) => s + x, 0), sq = v.reduce((s, x) => s + x * x, 0);
    assert.ok(Math.abs(sum / known) < 0.01, `${k}: mean ${sum / known}`);
    assert.ok(Math.abs(sq / known - 1) < 0.01, `${k}: variance ${sq / known}`);
    assert.ok(v.filter((x) => x === 0).length >= words.length - known, k);
  }
  assert.ok(meta.ratings.columns.t.known > 0.3 * words.length);
});

test('higher always means harder', { skip }, () => {
  for (const k of COLS) {
    const lo = words.filter((w) => w.x[k] < 0), hi = words.filter((w) => w.x[k] > 0);
    assert.ok(mean(hi.map((w) => w.b)) > mean(lo.map((w) => w.b)) + 0.3, k);
  }
  const m = [1, 2, 3, 4, 5, 6].map((l) => mean(words.filter((w) => level(w) === l).map((w) => w.b)));
  for (let i = 1; i < 6; i++) assert.ok(m[i] > m[i - 1] + 0.5, `teachers' level ${i} and ${i + 1}: ${m}`);
});

test('bands line up with the teachers, elementary words stay elementary', { skip }, () => {
  const known = words.filter((w) => level(w));
  assert.ok(mean(known.map((w) => +(Math.abs(w.lv - level(w)) <= 1))) > 0.95);
  assert.ok(mean(known.map((w) => +(w.lv === level(w)))) > 0.5);
  // 4, not 3: teachers write いす and あめ, and real learners often miss 椅子 and 飴
  assert.deepEqual(known.filter((w) => level(w) === 1 && w.lv > 4).map((w) => w.w), []);
  for (const w of ['三月', '一年', '紅茶', '誕生日', '郵便局']) if (by.has(w)) assert.ok(by.get(w).lv <= 2, w);
  assert.ok(by.get('切符').lv <= 3); // 60 real learners found it 1.2 harder than the teachers' lists say
});

test('words that teachers list in kana keep the difficulty of their kanji', { skip }, () => {
  // all four are first-course words; teachers write いす and あめ
  assert.ok(by.get('椅子').b > by.get('切符').b + 1);
  assert.ok(by.get('飴').b > by.get('傘').b + 1);
});

test('bs is small where sources agree, larger where they disagree or are missing', { skip }, () => {
  assert.ok(by.get('食べる').bs < by.get('紅茶').bs - 0.3);     // all agree / only the teachers call it easy
  const plain = words.filter((w) => w.origin === 'kango' && w.w.length === 2 && !w.est);
  const known = plain.filter((w) => w.x.t !== 0), not = plain.filter((w) => w.x.t === 0);
  assert.ok(mean(known.map((w) => w.bs)) < mean(not.map((w) => w.bs)) - 0.1);
});

test('the whole rating repeats exactly', { skip: skip || (process.env.RATINGS_FULL ? false : 'set RATINGS_FULL=1') }, () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ratings-'));
  try {
    for (let n = 0; n < 2; n++) {                              // once over the rated file, once more over its result
      if (!n) { copyFileSync(dir + list, join(tmp, 'words.json')); copyFileSync(dir + 'RATED', join(tmp, 'RATED')); }
      const run = spawnSync('python3', ['-I', tool, '--words', join(tmp, 'words.json')], { encoding: 'utf8' });
      assert.equal(run.status, 0, run.stderr);
      assert.equal(sha(readFileSync(join(tmp, 'words.json'))), sha(raw));
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
