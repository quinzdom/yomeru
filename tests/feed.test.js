// Too-hard words of the opening do not come up for review; undo takes that back.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createFeed, restoreFeed } from '../engine/feed.js';
import { createRng } from '../engine/rng.js';
const words = JSON.parse(readFileSync(new URL('../data/build/words.json', import.meta.url), 'utf8')).words.filter((_, i) => i % 10 === 0);
const run = (knows, levels) => {
  const f = createFeed({ words, rng: createRng(3) }), missed = [], purposes = [];
  let now = Date.UTC(2026, 11, 24, 3), before = null;
  while (f.state().levels < levels) {
    const { word, purpose } = f.next({ now }), known = words[word].b < knows;
    if (purpose === 'level' && !known) missed.push(words[word].id);
    purposes.push(purpose);
    before = f.state();
    f.answer({ word, known, now: (now += 6000) });
  }
  return { f, missed, before, purposes, reviews: new Set(f.state().cards.map((c) => c.id)) };
};
const b = new Map(words.map((w) => [w.id, w.b]));
test('10 level cards, then every second card is one', () => {
  const { purposes } = run(-4, 25);
  assert.equal(purposes.length, 40);
  purposes.forEach((p, k) => assert.equal(p === 'level', k < 10 || k % 2 === 1, `card ${k + 1}: ${p}`));
});
test('too-hard words of the opening leave the reviews, the easiest missed ones stay', () => {
  const early = run(-4, 24), end = run(-4, 25), out = end.missed.filter((id) => !end.reviews.has(id)), stay = end.missed.filter((id) => end.reviews.has(id));
  assert.ok(early.missed.every((id) => early.reviews.has(id)));
  assert.ok(out.length > 0 && stay.length > 0, `${out.length} out, ${stay.length} stay`);
  const mean = (x) => x.reduce((s, id) => s + b.get(id), 0) / x.length;
  assert.ok(mean(out) > mean(stay) + 1);
});
test('undo of the last opening card gives everything back, and the state survives a restart', () => {
  const { f, before } = run(-4, 25), after = f.state();
  assert.deepEqual(restoreFeed(after, { words, rng: createRng(3) }).state(), after);
  f.undo();
  for (const key of ['cards', 'seen', 'opening', 'levels', 'lastLevel', 'n']) assert.deepEqual(f.state()[key], before[key], key);
});
