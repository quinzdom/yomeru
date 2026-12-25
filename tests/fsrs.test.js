import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  AGAIN, HARD, GOOD, EASY, DAY_MS, DEFAULT_PARAMS, PARAM_BOUNDS, PARAM_SPREAD, S_MIN, S_MAX,
  checkParams, recallProbability, idealInterval, initialMemory, nextMemory, fuzzBounds, passFloor,
  newCard, createScheduler, replay, simulateRetention, groupReviews, evaluateParams, fitObjective, fitParams,
  optimise, paceNewCards,
} from "../engine/fsrs.js";
import { createRng } from "../engine/rng.js";
import { compare } from "../tools/fsrs_check/compare.mjs";
import { run, summary, LEARNERS } from "../tools/fsrs_check/pace_sim.mjs";

const JST = 540;
const srs = createScheduler({ tzOffsetMinutes: JST, seed: 1 });
const T0 = Date.UTC(2026, 0, 10, 3); // noon in Japan
const near = (a, b, tol, note) => assert.ok(Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)), `${note ?? ""} ${a} vs ${b}`);

/** A review card with a given memory, last answered `ago` days before T0. */
const reviewCard = (s, d, ivl, ago, id = "x") => ({
  ...newCard(id, T0 - ago * DAY_MS), state: "review", s, d, reps: 3, ivl,
  last: T0 - ago * DAY_MS, lastDay: srs.dayOf(T0) - ago, dueDay: srs.dayOf(T0) - ago + ivl, due: srs.dayStart(srs.dayOf(T0) - ago + ivl),
});

function randomLog(rng, length, id = "r") {
  let card = newCard(id, T0), now = T0;
  const log = [], cards = [card];
  for (let i = 0; i < length; i++) {
    const step = srs.review(card, 1 + rng.int(4), now);
    card = step.card; log.push(step.log); cards.push(card);
    now = rng.next() < 0.3 ? now + rng.int(7200000) : Math.max(now, card.due) + Math.floor(rng.next() * 5 * DAY_MS);
  }
  return { log, cards, now };
}

// ------------------------------------------------------------ against Anki

for (const version of ["25.09.4", "26.09.2"]) {
  test(`same results as the FSRS backend of Anki ${version}`, () => {
    const file = new URL(`../tools/fsrs_check/reference-anki-${version}.json`, import.meta.url);
    const r = compare(JSON.parse(readFileSync(file, "utf8")));
    assert.ok(r.memory.n >= 370 && r.next.n >= 1850 && r.next.intervals >= 410 && r.steps.n >= 30);
    // The backend works in 32-bit floats, hence 1e-5 and not 1e-12.
    for (const x of [r.memory.s, r.memory.d, r.next.s, r.next.d]) assert.ok(x < 1e-5, String(x));
    assert.equal(r.next.outside, 0, "every interval triple is one that our fuzz can give");
    assert.equal(r.steps.wrong, 0);
    for (const f of r.fuzz) {
      assert.equal(f.notOurs, 0);
      if (f.s <= 20) assert.equal(f.theirs, f.ours, "and the other way round where 600 draws can show all");
    }
  });
}

// ------------------------------------------------------------ memory model

test("forgetting curve: 1 at once, 90% at S, always falling; interval is its inverse", () => {
  for (const decay of [0.1, 0.1542, 0.5, 0.8]) {
    const w = [...DEFAULT_PARAMS.slice(0, 20), decay];
    for (const s of [0.05, 1, 12.5, 4000]) {
      assert.equal(recallProbability(0, s, w), 1);
      near(recallProbability(s, s, w), 0.9, 1e-12);
      let last = 1;
      for (const t of [1, 2, 10, 100, 5000]) { const r = recallProbability(t, s, w); assert.ok(r < last && r > 0); last = r; }
      for (const r of [0.7, 0.85, 0.9, 0.97]) near(recallProbability(idealInterval(s, r, w), s, w), r, 1e-12);
      near(idealInterval(s, 0.9, w), s, 1e-12);
    }
  }
});

test("memory update keeps its promises over the whole state space", () => {
  const rng = createRng("space");
  for (let i = 0; i < 20000; i++) {
    const m = { s: Math.exp(rng.next() * 17 - 6.9), d: 1 + 9 * rng.next() };
    const days = rng.next() < 0.2 ? 0 : 1 + rng.int(2000);
    const after = [1, 2, 3, 4].map((g) => nextMemory(m, g, days));
    for (const a of after) assert.ok(a.s >= S_MIN && a.s <= S_MAX && a.d >= 1 && a.d <= 10);
    const [again, hard, good, easy] = after;
    const s = Math.min(S_MAX, Math.max(S_MIN, m.s));
    assert.ok(again.s <= s * 1.0000001 || s === S_MIN, "a lapse never makes memory stronger");
    assert.ok(hard.s >= s * 0.9999999 && hard.s <= good.s && good.s <= easy.s, "a recall never makes it weaker; better grades help more");
    assert.ok(again.d >= hard.d && hard.d >= good.d && good.d >= easy.d);
  }
});

test("the longer the wait before a success, the bigger the gain", () => {
  let last = 0;
  for (const days of [1, 5, 10, 20, 60]) { const { s } = nextMemory({ s: 10, d: 5 }, GOOD, days); assert.ok(s > last); last = s; }
});

test("difficulty stays inside 1..10 and rises less when already high", () => {
  const rise = (d) => nextMemory({ s: 5, d }, AGAIN, 5).d - d;
  assert.ok(rise(2) > rise(5) && rise(5) > rise(9) && rise(9) >= 0);
  let m = initialMemory(AGAIN);
  for (let i = 0; i < 200; i++) m = nextMemory(m, AGAIN, 1);
  assert.ok(m.d <= 10 && m.s >= S_MIN);
});

// ---------------------------------------------------------------- scheduling

test("a new word: steps of 1 and 10 minutes, then days", () => {
  const card = newCard("x", T0), p = srs.preview(card, T0);
  assert.deepEqual([1, 2, 3].map((g) => (p[g].due - T0) / 60000), [1, 5.5, 10]);
  assert.equal(p[EASY].state, "review");
  const step2 = srs.review(p[GOOD], GOOD, p[GOOD].due).card;
  assert.equal(step2.state, "review");
  assert.equal(step2.ivl, 2);
  assert.equal(srs.review(p[GOOD], AGAIN, p[GOOD].due).card.step, 0);
  assert.equal(srs.review(p[GOOD], HARD, p[GOOD].due).card.due - p[GOOD].due, 600000);
});

test("a lapse goes through a relearning step and is counted once", () => {
  const card = reviewCard(20, 5, 20, 20);
  const lapse = srs.review(card, AGAIN, T0).card;
  assert.equal(lapse.state, "relearning");
  assert.equal(lapse.lapses, 1);
  assert.equal(lapse.due, T0 + 600000);
  assert.ok(lapse.s < card.s);
  const again = srs.review(lapse, AGAIN, lapse.due).card;
  assert.equal(again.lapses, 1);
  const back = srs.review(lapse, GOOD, lapse.due).card;
  assert.equal(back.state, "review");
  assert.ok(back.ivl >= 1 && back.ivl < 20);
});

test("without steps every grade is scheduled in whole days", () => {
  const plain = createScheduler({ tzOffsetMinutes: JST, learningSteps: [], relearningSteps: [] });
  const p = plain.preview(newCard("x", T0), T0);
  assert.ok([1, 2, 3, 4].every((g) => p[g].state === "review" && p[g].ivl >= 1));
  assert.ok(p[2].ivl < p[3].ivl && p[3].ivl < p[4].ivl);
  const lapse = plain.review(reviewCard(20, 5, 20, 20), AGAIN, T0).card;
  assert.equal(lapse.state, "review");
  assert.equal(lapse.lapses, 1);
});

test("days turn over at 4 a.m. local time, not at midnight and not after 24 hours", () => {
  const at = (h, day = 10) => Date.UTC(2026, 0, day, h - 9); // hour in Japan
  assert.equal(srs.dayOf(at(3)), srs.dayOf(at(5)) - 1);
  assert.equal(srs.dayOf(at(23)), srs.dayOf(at(27)));
  // Studied at 23:00 with an interval of 1 day: due at 4 a.m., 5 hours later.
  const card = srs.review(srs.review(newCard("x", at(23)), HARD, at(23)).card, GOOD, at(23)).card;
  const next = srs.review(card, GOOD, at(23)).card;
  assert.equal(next.state, "review");
  assert.equal(next.due, at(4, 10 + next.ivl));
  assert.ok(!srs.isDue(next, next.due - 1) && srs.isDue(next, next.due));
  const newYork = createScheduler({ tzOffsetMinutes: -300 });
  assert.notEqual(newYork.dayOf(at(5)), srs.dayOf(at(5)));
  assert.throws(() => createScheduler({}), /tzOffsetMinutes/);
});

test("better grades always wait longer, and success never sends a card backwards by luck", () => {
  const rng = createRng("order");
  for (let i = 0; i < 20000; i++) {
    const s = Math.exp(rng.next() * 7 - 0.7), ivl = Math.max(1, Math.round(s * (0.6 + rng.next())));
    const card = reviewCard(s, 1 + 9 * rng.next(), ivl, 1 + rng.int(2 * ivl), "c" + i), p = srs.preview(card, T0);
    assert.ok(p[HARD].ivl >= 1 && p[HARD].ivl < p[GOOD].ivl && p[GOOD].ivl < p[EASY].ivl);
    for (const g of [HARD, GOOD, EASY]) if (Math.round(idealInterval(p[g].s, 0.9)) > ivl) assert.ok(p[g].ivl > ivl);
  }
});

test("fuzz bounds", () => {
  assert.deepEqual(fuzzBounds(2.4, 1, 36500), [2, 2]);
  assert.deepEqual(fuzzBounds(37, 1, 36500), [33, 41]);
  assert.deepEqual(fuzzBounds(2, 3, 36500), [3, 4]); // never a single value above 2
  assert.deepEqual(fuzzBounds(3, 3, 3), [3, 3]);
  assert.deepEqual(fuzzBounds(500, 1, 100), [93, 100]);
  for (let x = 2.5; x < 3000; x *= 1.03) {
    const [lo, hi] = fuzzBounds(x, 1, 36500);
    assert.ok(lo <= Math.round(x) && hi >= Math.round(x));
    assert.ok(Math.max(hi - x, x - lo) <= 1.5 + 0.15 * x); // half a day of it is rounding
  }
  assert.equal(passFloor(30, 20, 36500), 21);
  assert.equal(passFloor(19, 20, 36500), 20);
  assert.equal(passFloor(10, 20, 36500), 0);
});

test("the maximum interval holds, also with fuzz and for every grade", () => {
  const capped = createScheduler({ tzOffsetMinutes: JST, maxInterval: 60 });
  for (let i = 0; i < 300; i++) {
    const p = capped.preview(reviewCard(3000, 3, 58, 58, "m" + i), T0);
    for (const g of [HARD, GOOD, EASY]) assert.ok(p[g].ivl <= 60 && p[g].ivl >= 1);
  }
  assert.ok(srs.preview(reviewCard(36500, 1, 36500, 36500), T0)[EASY].ivl <= 36500);
});

test("higher wanted retention gives shorter intervals", () => {
  const ivl = (retention) => createScheduler({ tzOffsetMinutes: JST, retention, fuzz: false }).preview(reviewCard(50, 5, 10, 10), T0)[GOOD].ivl;
  assert.ok(ivl(0.8) > ivl(0.9) && ivl(0.9) > ivl(0.95));
});

test("preview equals review, for all grades and states", () => {
  const { cards } = randomLog(createRng("pv"), 60);
  for (const card of cards) for (const g of [1, 2, 3, 4]) assert.deepEqual(srs.preview(card, T0 * 1.01)[g], srs.review(card, g, T0 * 1.01).card);
});

test("cards are frozen; undo by going back gives the same future", () => {
  const rng = createRng("undo");
  for (let i = 0; i < 50; i++) {
    const { log, cards, now } = randomLog(rng, 12, "u" + i), card = cards.at(-1), before = JSON.stringify(card);
    const first = srs.review(card, GOOD, now);
    srs.review(card, AGAIN, now); // a mistaken tap, then undone
    assert.equal(JSON.stringify(card), before);
    assert.deepEqual(srs.review(card, GOOD, now), first);
    assert.ok(Object.isFrozen(card) && Object.isFrozen(first.card) && Object.isFrozen(first.log));
    assert.deepEqual(srs.replay(log.slice(0, -1)), cards.at(-2));
  }
});

test("replay rebuilds the exact card, through JSON and from another time zone", () => {
  const rng = createRng("replay"), elsewhere = createScheduler({ tzOffsetMinutes: -480, seed: 1 });
  for (let i = 0; i < 100; i++) {
    const { log, cards } = randomLog(rng, 1 + rng.int(25), "r" + i), stored = JSON.parse(JSON.stringify(log));
    assert.deepEqual(srs.replay(stored), cards.at(-1));
    assert.deepEqual(replay(stored, { tzOffsetMinutes: JST, seed: 1 }), cards.at(-1));
    const moved = elsewhere.replay(stored);
    assert.equal(moved.s, cards.at(-1).s);
    assert.equal(moved.dueDay, cards.at(-1).dueDay);
  }
  assert.equal(srs.replay([], { id: "n", created: T0 }).state, "new");
  assert.throws(() => srs.replay([{ id: "a", ts: T0, grade: 3 }, { id: "b", ts: T0, grade: 3 }]), RangeError);
});

test("replay with new parameters can keep the due date", () => {
  const { log, cards } = randomLog(createRng("keep"), 9, "k"), old = cards.at(-1);
  const w = DEFAULT_PARAMS.map((x, i) => (i === 8 ? x + 0.3 : x));
  const kept = createScheduler({ tzOffsetMinutes: JST, seed: 1, params: w }).replay(log, { keepDue: true });
  assert.notEqual(kept.s, old.s);
  assert.deepEqual([kept.due, kept.dueDay, kept.ivl], [old.due, old.dueDay, old.ivl]);
});

test("a clock set backwards is harmless", () => {
  const card = reviewCard(20, 5, 20, 20), early = T0 - 400 * DAY_MS;
  assert.equal(srs.retrievability(card, early), 1);
  const { card: next, log } = srs.review(card, GOOD, early);
  assert.equal(log.elapsed, 0);
  assert.equal(log.clockBack, true);
  assert.ok(Number.isFinite(next.s) && next.s >= card.s);
  assert.ok(next.due > early && next.last === early);
  // and once the clock is right again the card carries on normally
  const later = srs.review(next, GOOD, T0);
  assert.equal(later.log.elapsed, 400);
  assert.equal(later.log.clockBack, undefined);
  assert.deepEqual(srs.replay([log, later.log].map((e, i) => (i ? e : { ...e }))).reps, 2);
});

test("log entries carry what the optimiser and the pace rule need", () => {
  const { log } = srs.review(reviewCard(20, 5, 20, 25), GOOD, T0);
  assert.equal(log.elapsed, 25);
  assert.equal(log.day, srs.dayOf(T0));
  near(log.r, recallProbability(25, 20), 1e-12);
  assert.equal(srs.review(newCard("x", T0), GOOD, T0).log.r, null);
});

test("bad input is refused", () => {
  const card = newCard("x", T0);
  for (const g of [0, 5, 2.5, "3", null, undefined]) assert.throws(() => srs.review(card, g, T0), RangeError);
  for (const now of [NaN, undefined, "today"]) assert.throws(() => srs.review(card, 3, now), TypeError);
  assert.throws(() => srs.review({ ...card, state: "review" }, 3, T0), /damaged/);
  assert.throws(() => srs.review({}, 3, T0), TypeError);
  assert.throws(() => newCard("", T0), TypeError);
  assert.throws(() => checkParams(DEFAULT_PARAMS.slice(0, 19)), RangeError);
  assert.throws(() => checkParams(DEFAULT_PARAMS.map((x, i) => (i === 20 ? 0 : x))), /w20/);
  assert.throws(() => checkParams(DEFAULT_PARAMS.map(() => NaN)), RangeError);
  for (const bad of [{ retention: 1 }, { retention: 0.5 }, { maxInterval: 0 }, { learningSteps: [0] }, { learningSteps: [2000] }, { rolloverHour: 24 }]) {
    assert.throws(() => createScheduler({ tzOffsetMinutes: 0, ...bad }), RangeError);
  }
});

// ------------------------------------------------------------ simulated learner

test("simulated recall matches the prediction when the model is right", () => {
  for (const retention of [0.8, 0.9, 0.95]) {
    const r = simulateRetention({ retention, days: 365, seed: 11 });
    assert.ok(r.reviews > 10000);
    near(r.trueRecall, r.predicted, 1e-9);
    assert.ok(Math.abs(r.retention - r.predicted) < 4 * Math.sqrt(0.2 / r.reviews), `${r.retention} ${r.predicted}`);
    // Lower than wanted because fragile cards still wait at least one day.
    assert.ok(r.retention < retention && r.retention > retention - 0.045, String(r.retention));
    for (const b of r.calibration) if (b.n > 200) assert.ok(Math.abs(b.recalled - b.predicted) < 4.5 * Math.sqrt((b.predicted * (1 - b.predicted)) / b.n));
  }
  assert.deepEqual(simulateRetention({ days: 60, seed: 5 }), simulateRetention({ days: 60, seed: 5 }));
});

// ------------------------------------------------------------ fitting

/** A learner unlike the average: weaker start, faster forgetting. */
const UNUSUAL = checkParams(DEFAULT_PARAMS.map((x, i) => ({ 0: 0.1, 1: 0.5, 2: 0.9, 3: 3, 8: 1.4, 11: 1.1, 20: 0.35 })[i] ?? x));

test("exact gradient agrees with finite differences, away from the kinks", () => {
  const { log } = simulateRetention({ days: 100, newPerDay: 6, seed: 3, keepLog: true });
  const rng = createRng("gradient");
  for (let rep = 0; rep < 4; rep++) {
    const w = DEFAULT_PARAMS.map((x, i) => {
      const [lo, hi] = PARAM_BOUNDS[i], z = 0.3 * rng.normal();
      return Math.min(hi * 0.98, Math.max(lo * 1.02 + 1e-3, i < 4 ? x * Math.exp(z) : x + z * PARAM_SPREAD[i]));
    });
    for (let i = 1; i < 4; i++) w[i] = Math.max(w[i], w[i - 1] * 1.1);
    const { gradient, u, toParams } = fitObjective(log, w);
    for (let i = 0; i < 21; i++) {
      const h = 1e-5 * Math.max(0.05, Math.abs(u[i]));
      const at = (sign) => { const v = Float64Array.from(u); v[i] += sign * h; return fitObjective(log, Array.from(toParams(v)), false).loss; };
      near(gradient[i], (at(1) - at(-1)) / (2 * h), 1e-4, `w${i}`);
    }
  }
});

test("the walk used for fitting predicts exactly what the scheduler logged", () => {
  const { log } = simulateRetention({ days: 80, seed: 8, keepLog: true, params: UNUSUAL });
  const spaced = log.filter((e) => e.elapsed >= 1);
  const e = evaluateParams(log, UNUSUAL);
  assert.equal(e.reviews, spaced.length);
  const direct = spaced.reduce((a, x) => a - Math.log(x.grade > 1 ? x.r : 1 - x.r), 0) / spaced.length;
  near(e.logLoss, direct, 1e-10);
});

test("the fit finds one optimum from different starting points", () => {
  const { log } = simulateRetention({ trueParams: UNUSUAL, params: DEFAULT_PARAMS, days: 90, seed: 9, keepLog: true });
  const a = fitParams(log), b = fitParams(log, { start: UNUSUAL });
  assert.ok(a.converged && b.converged);
  near(a.objective, b.objective, 1e-5);
  a.params.forEach((x, i) => assert.ok(x >= PARAM_BOUNDS[i][0] && x <= PARAM_BOUNDS[i][1]));
  assert.ok(a.params[0] <= a.params[1] && a.params[1] <= a.params[2] && a.params[2] <= a.params[3]);
});

test("optimise accepts a clearly unusual learner and predicts their new cards better", () => {
  const log = (seed, days) => simulateRetention({ trueParams: UNUSUAL, params: DEFAULT_PARAMS, days, seed, keepLog: true }).log;
  const r = optimise(log(21, 120)), test = log(22, 200);
  assert.equal(r.accepted, true);
  assert.equal(r.reason, "improved");
  const truth = evaluateParams(test, UNUSUAL).logLoss, before = evaluateParams(test, DEFAULT_PARAMS).logLoss, after = evaluateParams(test, r.params).logLoss;
  assert.ok(after - truth < 0.15 * (before - truth), `excess loss ${before - truth} -> ${after - truth}`);
});

test("optimise keeps the defaults for an average learner", () => {
  let accepted = 0;
  for (let seed = 1; seed <= 20; seed++) {
    const r = optimise(simulateRetention({ days: 60, seed: 100 + seed, keepLog: true }).log);
    if (r.accepted) accepted++;
    else { assert.equal(r.reason, "not_better"); assert.deepEqual(r.params, DEFAULT_PARAMS); }
  }
  assert.ok(accepted <= 2, `${accepted} of 20`);
});

test("optimise refuses thin or one-sided data", () => {
  assert.equal(optimise([]).reason, "not_enough_reviews");
  assert.equal(optimise(simulateRetention({ days: 12, seed: 1, keepLog: true }).log).reason, "not_enough_reviews");
  const perfect = [];
  for (let c = 0; c < 200; c++) for (let k = 0; k < 5; k++) perfect.push({ id: "p" + c, day: k * 3 + (c % 7), grade: 3 });
  const all = optimise(perfect);
  assert.equal(all.reason, "not_enough_lapses");
  assert.deepEqual(all.params, DEFAULT_PARAMS);
  const crammed = [];
  for (let c = 0; c < 600; c++) { crammed.push({ id: "q" + c, day: 0, grade: 3 }, { id: "q" + c, day: 1, grade: c % 3 ? 3 : 1 }); }
  assert.equal(optimise(crammed).reason, "not_enough_days");
});

test("optimise does not depend on how the log is grouped and survives random answers", () => {
  const { log } = simulateRetention({ days: 40, seed: 2, keepLog: true, trueParams: UNUSUAL, params: DEFAULT_PARAMS });
  const nested = [...Map.groupBy(log, (e) => e.id).values()];
  assert.deepEqual(optimise(log).params, optimise(nested).params);
  assert.equal(groupReviews(log).length, nested.length);
  const rng = createRng("noise"), noise = log.map((e) => ({ id: e.id, day: e.day, grade: 1 + rng.int(4) }));
  const r = optimise(noise);
  r.params.forEach((x, i) => assert.ok(Number.isFinite(x) && x >= PARAM_BOUNDS[i][0] && x <= PARAM_BOUNDS[i][1]));
});

// ------------------------------------------------------------ pace of new words

/** n reviews a day for `days` days up to yesterday (day 99), with this recall. */
function history(days, n, recall, seed = 1) {
  const rng = createRng(["pace-test", seed]), out = [];
  for (let d = 100 - days; d < 100; d++) for (let i = 0; i < n; i++) out.push({ day: d, elapsed: 5, grade: rng.next() < recall ? 3 : 1 });
  return out;
}
const pace = (o) => paceNewCards({ base: 10, day: 100, ...o });

test("pace: normal for a beginner, a healthy learner and a big setting", () => {
  assert.deepEqual([pace({}).count, pace({}).reason], [10, "normal"]);
  assert.equal(pace({ recentReviews: history(20, 60, 0.9), backlog: 70 }).reason, "normal");
  assert.equal(pace({ base: 40 }).count, 40);
  assert.equal(pace({ base: 0 }).count, 0);
  // Three wrong answers out of the first four must not slow a beginner down.
  assert.equal(pace({ recentReviews: [1, 1, 1, 3].map((grade) => ({ day: 99, elapsed: 1, grade })) }).reason, "normal");
});

test("pace: low retention and large backlog reduce new words, with the reason", () => {
  const low = pace({ recentReviews: history(10, 40, 0.74) });
  assert.deepEqual([low.count, low.reason], [5, "retention"]);
  assert.equal(pace({ recentReviews: history(10, 40, 0.6) }).count, 3);
  const steady = history(20, 50, 0.9);
  assert.deepEqual([60, 120, 180, 300].map((backlog) => pace({ recentReviews: steady, backlog }).count), [10, 5, 3, 0]);
  assert.equal(pace({ recentReviews: steady, backlog: 300 }).reason, "backlog");
  assert.equal(pace({ recentReviews: history(20, 50, 0.6), backlog: 300 }).reason, "retention_and_backlog");
  // Failing the 1- and 10-minute steps is part of learning, not forgetting.
  assert.equal(pace({ recentReviews: history(10, 40, 0.3).map((e) => ({ ...e, elapsed: 0 })) }).reason, "normal");
});

test("pace: brakes ease one level at a time, later than they were applied", () => {
  const recentReviews = history(20, 50, 0.9);
  let r = pace({ recentReviews, backlog: 300 }), day = 100;
  const next = (backlog) => { day++; r = pace({ recentReviews, backlog, prev: r.state, day }); return r.count; };
  assert.equal(next(200), 0);
  assert.equal(next(140), 3);
  assert.equal(next(110), 3);
  assert.equal(next(90), 5);
  assert.equal(next(70), 5);
  assert.equal(next(55), 10);
  // The first decision of a day stays for the whole day, and state survives JSON.
  const morning = pace({ recentReviews, backlog: 300 });
  assert.equal(pace({ recentReviews, backlog: 0, prev: JSON.parse(JSON.stringify(morning.state)) }).count, 0);
});

test("pace: over a simulated year it bounds the backlog and does not flap", () => {
  for (const [name, o] of Object.entries(LEARNERS)) {
    const seeds = [1, 2], paced = seeds.map((seed) => summary(run({ ...o, paced: true, seed, days: 240 }).trace));
    for (const p of paced) assert.ok(p["flips within 7 days"] <= 4, `${name}: ${p["flips within 7 days"]} flips`);
    if (o.limit) {
      const fixed = summary(run({ ...o, paced: false, seed: 1, days: 240 }).trace);
      assert.ok(paced[0]["backlog, last 60 days"] < 0.35 * fixed["backlog, last 60 days"], name);
      assert.ok(paced[0].retention > fixed.retention, name);
    }
  }
});
