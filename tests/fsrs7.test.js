import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as F from '../engine/fsrs7.js';
import { createScheduler, newCard } from '../engine/fsrs.js';
import { createRng } from '../engine/rng.js';

const near = (a, b, tol, note) => assert.ok(Math.abs(a - b) <= tol * Math.max(1e-6, Math.abs(b)), `${note}: ${a} vs ${b}`);

test('the same memories, recall and intervals as the official fsrs-rs 7.0.0', () => {
  const ref = JSON.parse(readFileSync(new URL('../tools/fsrs_check/reference-fsrs-rs-7.0.0.json', import.meta.url), 'utf8'));
  let n = 0;
  for (const { w, steps } of ref.cases) {
    const p = F.check(w);
    let m = null;
    for (const [g, t, r, s, ss, d, i90, i70] of steps) {
      if (m) near(F.recall(t, m, p), r, 1e-9, 'recall');
      m = m ? F.next(m, g, t, p) : F.first(g, p);
      near(m.s, s, 1e-8, 'slow'); near(m.ss, ss, 1e-8, 'fast'); near(m.d, d, 1e-9, 'difficulty');
      // the official search stops at about a thousandth, or a second
      for (const [x, y] of [[F.interval(m, 0.9, p), i90], [F.interval(m, 0.7, p), i70]]) assert.ok(Math.abs(x - y) <= 1e-3 * Math.max(0.01, y), `interval: ${x} vs ${y}`);
      n++;
    }
  }
  assert.equal(n, 60 * 14);
});

test('recall only falls with time, a pass never weakens a memory, a miss never strengthens it', () => {
  for (const s of [0.001, 0.1, 1, 10, 1000]) for (const q of [0.1, 0.8, 3]) for (const d of [1, 5, 10]) {
    const m = { s, ss: s * q, d };
    let last = 1;
    for (const t of [0, 0.0007, 0.01, 0.5, 1, 5, 50, 500]) { const r = F.recall(t, m); assert.ok(r <= last && r > 0); last = r; }
    for (const t of [0.0007, 0.5, 3, 100]) {
      const up = F.next(m, 3, t), down = F.next(m, 1, t);
      assert.ok(up.s >= s && up.ss >= m.ss && down.s <= s && down.ss <= m.ss && down.d >= up.d);
    }
    near(F.recall(F.interval(m, 0.85), m), 0.85, 1e-6, 'interval is the inverse of recall');
  }
});

test('wrong parameters are refused', () => {
  assert.throws(() => F.check(F.PARAMS.slice(1)), /34/);
  assert.throws(() => F.check(F.PARAMS.with(24, 5)), /w24/);
  assert.throws(() => F.check(F.PARAMS.with(2, 1)), /order/);
});

// ------------------------------------------------------------ the schedule

const DAY = 86400000, T0 = Date.UTC(2026, 0, 10, 3); // noon in Japan
const make = (o = {}) => createScheduler({ params: F.LEARNERS, tzOffsetMinutes: 540, seed: 1, ...o });

test('every gap is the moment recall falls to the wanted retention: minutes, hours, then days', () => {
  for (const retention of [0.8, 0.9]) {
    const srs = make({ retention, fuzz: false });
    let card = srs.review(newCard('a', T0), 1, T0).card, now = T0, sameDay = 0, last = 0;
    for (let k = 0; k < 12; k++) {
      const gap = card.due - now;
      assert.ok(gap >= 60000 && gap >= last * 0.9, `gap ${k} ${gap}`);
      if (card.dueDay === null) {
        sameDay++;
        if (gap > 60000) near(srs.retrievability(card, card.due), retention, 1e-6, 'recall when due');
      } else if (card.ivl > 3) assert.ok(Math.abs(F.interval(card, retention, F.LEARNERS) - card.ivl) <= 0.5001 || card.ivl === last, 'whole days');
      last = gap; now = card.due;
      card = srs.review(card, 3, now).card;
    }
    assert.ok(sameDay >= 1 && card.ivl > 20);
  }
});

test('a gap that would end after 4 a.m. becomes a whole day; a miss counts one lapse and starts short again', () => {
  const srs = make({ retention: 0.9 }), late = Date.UTC(2026, 0, 10, 18, 59, 30); // 3:59:30 in the night
  const card = srs.review(newCard('a', late), 1, late).card;
  assert.deepEqual([card.state, card.ivl, card.due], ['review', 1, srs.dayStart(srs.dayOf(late) + 1)]);
  let c = srs.review(newCard('b', T0), 1, T0).card;
  while (c.state !== 'review' || c.ivl < 10) c = srs.review(c, 3, c.due).card;
  const missed = srs.review(c, 1, c.due).card;
  assert.ok(missed.lapses === 1 && missed.due - c.due < (c.ivl * DAY) / 3 && missed.s < c.s);
  const again = srs.review(missed, 1, missed.due).card;
  assert.equal(again.lapses, missed.state === 'review' ? 2 : 1);
});

test('a passed review never moves backwards by luck; replay rebuilds the card', () => {
  const srs = make({ retention: 0.9 }), rng = createRng('seven');
  for (let k = 0; k < 40; k++) {
    let card = newCard(`w${k}`, T0), now = T0;
    const log = [];
    for (let j = 0; j < 15; j++) {
      const was = card, step = srs.review(card, rng.next() < 0.75 || j === 0 ? (j ? 3 : 1) : 1, now);
      card = step.card; log.push(step.log);
      assert.ok(card.s > 0 && card.ss > 0 && card.due > now && (card.dueDay === null) === (card.ivl === 0));
      if (was.state === 'review' && step.log.grade === 3 && now >= was.due) assert.ok(card.ivl >= was.ivl, `${was.ivl} -> ${card.ivl}`);
      now = Math.max(now + 1000, card.due + rng.int(3) * rng.int(DAY));
    }
    assert.deepEqual(srs.replay(JSON.parse(JSON.stringify(log)), { created: T0 }), card);
  }
});
