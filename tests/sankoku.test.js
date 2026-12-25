// Checks the full word list: the filtered words, every other word of 三省堂国語辞典 (tools/add_sankoku.py) and, once built,
// the words and names of the other dictionaries (tools/add_more.py).
// Run: node --test tests/sankoku.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const dir = fileURLToPath(new URL('../data/', import.meta.url));
const need = ['build/words.json', 'build/words.base.json', 'build/sankoku.json', 'local/defs.sqlite'];
const skip = need.every((f) => existsSync(dir + f)) ? false : 'not built: run tools/add_sankoku.py and tools/build_local_defs.py';
const json = (f) => skip ? { meta: {}, words: [] } : JSON.parse(readFileSync(dir + f, 'utf8'));
const { meta, words } = json('build/words.json'), base = json('build/words.base.json').words, added = json('build/sankoku.json');
const more = !skip && existsSync(dir + 'build/more.json') && meta.more ? JSON.parse(readFileSync(dir + 'build/more.json', 'utf8')) : {};
const by = new Map(words.map((w) => [w.id, w]));
const bad = (list, test) => list.filter(test).slice(0, 5).map((w) => w.id);
const fresh = words.filter((w) => added[w.id] || more[w.id]);

test('the old words are all there with their difficulty, frequency and reading', { skip }, () => {
  assert.equal(words.length, base.length + fresh.length);
  assert.equal(Object.keys(added).length + Object.keys(more).length, fresh.length);
  assert.deepEqual(bad(base, (w) => { const n = by.get(w.id); return !n || n.b !== w.b || n.bs !== w.bs || n.z !== w.z || n.p !== w.p || n.r !== w.r || n.lv !== w.lv; }), []);
});

// sorted by z; within one step of z, p may differ by its rounding
test('order, unique ids and the bands', { skip }, () => {
  assert.equal(by.size, words.length);
  assert.equal(meta.counts.words, words.length);
  assert.deepEqual(bad(words, (w, i) => w.rank !== i + 1 || (i && (w.z > words[i - 1].z || w.p > words[i - 1].p * 1.03))), []);
  assert.deepEqual(bad(words, (w) => !Number.isInteger(w.lv) || w.lv < 1 || w.lv > 6), []);
});

test('added words: fields, readings and segments', { skip }, () => {
  assert.deepEqual(bad(fresh, (w) => !/^\d{7,13}\|.+$/.test(w.id) || w.id.slice(w.id.indexOf('|') + 1) !== w.w), []);
  assert.deepEqual(bad(fresh, (w) => !/^[ぁ-ゖァ-ヺー・、]+$/.test(w.r)), []);
  assert.deepEqual(bad(fresh, (w) => w.segs.map((s) => s[0]).join('') !== w.w), []);
  assert.deepEqual(bad(fresh, (w) => !Number.isFinite(w.b) || Math.abs(w.b) > 14 || !(w.bs >= 0.5 && w.bs <= 1.5) || !(w.p > 0) || !['wago', 'kango', 'gairaigo', 'mixed'].includes(w.origin)), []);
});

test('every word has a definition, and nearly every added word the one of 三省堂', { skip }, () => {
  const db = new DatabaseSync(dir + 'local/defs.sqlite', { readOnly: true });
  const any = new Set(db.prepare('select distinct word_id from defs').all().map((r) => r.word_id));
  const own = new Set(db.prepare("select distinct word_id from defs where src = 'sankoku8'").all().map((r) => r.word_id));
  db.close();
  const open = new DatabaseSync(dir + 'build/defs.sqlite', { readOnly: true });
  for (const r of open.prepare('select distinct word_id from defs').all()) any.add(r.word_id);
  open.close();
  const without = words.filter((w) => added[w.id] && !own.has(w.id));
  assert.ok(without.length < 30, `${without.length} without`);
  // second readings (好き ずき) take the meaning of the first in ios/tools/pack.py; two have one of ours
  for (const l of readFileSync(new URL('../tools/easy_defs.tsv', import.meta.url), 'utf8').split('\n')) any.add(l.split('\t')[0]);
  for (const id in more) if ('names' in more[id]) any.add(id); // explained in data/local/names.tsv
  const spelled = new Set(words.filter((w) => any.has(w.id)).map((w) => w.w));
  assert.deepEqual(bad(words, (w) => !spelled.has(w.w)), []);
});

test('words too rare to look for sentences are hard ones, and come after the known ones', { skip: skip || !meta.more }, () => {
  const far = words.filter((w) => w.far), near = words.filter((w) => more[w.id] && !w.far);
  const mid = (l) => l.map((w) => w.b).sort((a, b) => a - b)[l.length >> 1];
  assert.ok(far.length && near.length && mid(far) > mid(near) + 1, `${mid(far)} and ${mid(near)}`);
  assert.deepEqual(bad(far, (w) => !more[w.id]), []);
});
