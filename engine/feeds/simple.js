// Book-keeping shared by the simple feeds: answers, FSRS cards, undo, summary and state. What to show next is a small
// rule given to defineFeed(); everything else is here. No clock, no Math.random, no Node modules.
//
//   createFeed({ words, estimator, scheduler, rng, options })
//     estimator  a module with createTest and restore (default engine/estimator.js)
//     scheduler  made by createScheduler() of engine/fsrs.js; left out, one is made from options.retention (0.85),
//                options.tzOffsetMinutes (540) and options.seed (0)
//     rng        engine/rng.js generator
//   restoreFeed(state, { words, rng, options, estimator, scheduler })   the last two only if they were given before
import * as defaultEstimator from '../estimator.js';
import { AGAIN, GOOD, DEFAULT_PARAMS, createScheduler, newCard } from '../fsrs.js';
import * as FSRS7 from '../fsrs7.js';
import { createRng, restoreRng } from '../rng.js';

export const UNSEEN = 0, KNOWN = 1, PARKED = 2, TAUGHT = 3;
const DAY = 86400000, SLIP = 0.02, GUESS = [0.02, 0.05, 0.15], MATURE = 21;
const KANJI = /[\u3400-\u9fff]/g;

/** Facts that depend only on the word list. */
const facts = new WeakMap();
export function listFacts(words) {
  let f = facts.get(words);
  if (f) return f;
  const N = words.length, index = new Map(), p = new Float64Array(N);
  let sum = 0, h = 2166136261;
  for (let i = 0; i < N; i++) {
    index.set(words[i].id, i);
    sum += p[i] = words[i].p;
    for (const c of words[i].id) h = Math.imul(h ^ c.codePointAt(0), 16777619);
  }
  for (let i = 0; i < N; i++) p[i] /= sum;
  const byCoverage = Int32Array.from({ length: N }, (_, i) => i).sort((a, b) => p[b] - p[a] || a - b);
  facts.set(words, (f = { N, p, index, byCoverage, check: `${N}:${h >>> 0}` }));
  return f;
}

/**
 * rule = {
 *   name, retention,                  default recall at which a word is due again
 *   next(feed) -> [word, purpose]     feed offers: n, day, level(), due(order), fresh(order), ahead(), any()
 *   teach(p, purpose) -> boolean      put a word missed at first sight into the reviews? default p >= 0.2
 *   defaults.memory                   'fsrs7': FSRS-7 with the numbers fitted to real learners; `today` is the recall at which
 *                                     a word comes back within the same day. Left out: FSRS-6 with fixed first steps
 *   defaults.measure, judgeBelow      the opening lasts for `measure` level cards. A word missed on one of them is not reviewed while its
 *                                     chance is under judgeBelow, and leaves the reviews if that is still so at the end
 *   real                              true: a first pass that was no surely known word is checked once, weeks later
 *                                     (options checkBelow, checkDays)
 * }
 */
export function defineFeed(rule) {
  const createFeed = (args) => make(rule, args, null);
  const restoreFeed = (state, args) => make(rule, args, state);
  return { createFeed, restoreFeed };
}

function make(rule, { words, estimator, scheduler, rng, options = {} }, saved) {
  const est = estimator ?? defaultEstimator;
  const { N, p: share, index, byCoverage, check } = listFacts(words);
  const memory = options.memory ?? rule.defaults?.memory;
  const srs = scheduler && !memory && options.retention === undefined && (rule.retention ?? rule.defaults?.retention) === undefined ? scheduler : createScheduler({
    retention: options.retention ?? rule.retention ?? rule.defaults?.retention ?? 0.85, tzOffsetMinutes: options.tzOffsetMinutes ?? 540, seed: options.seed ?? 0,
    params: { fsrs7: FSRS7.LEARNERS, published7: FSRS7.PARAMS }[memory] ?? DEFAULT_PARAMS, soonest: options.soonest ?? rule.defaults?.soonest ?? 1, today: options.today ?? rule.defaults?.today ?? null,
  });
  const worthTeaching = rule.teach ?? ((p) => p >= 0.2), real = !!rule.real;
  const O = { checkBelow: 0.7, checkDays: 25, top: 0.9, ...rule.defaults, ...options };

  let random = rng ?? createRng(options.seed ?? 0);
  const common = words.reduce((c, w) => c + (w.far ? 0 : 1), 0); // without the obscure ones
  const status = new Uint8Array(N), belief = new Float64Array(N), parkedAt = new Float64Array(N);
  const due = new Float64Array(N).fill(Infinity), cards = new Map();
  let checks = [];      // words waiting for their check
  let taught = [];      // words with a card, in the order they were taught
  let first = [];       // [word, known 0/1, sentence class] of every first-time card: what the estimator has heard
  let test = null, n = 0, last = -1, pending = null, before = null, unseen = N, today = null, newToday = 0, sinceLevel = 0;
  const checkAt = new Float64Array(N).fill(Infinity);
  let recent = [];     // the last 5 words shown
  let queue = [], queueAge = 0, queueOrder = null; // new words chosen earlier; chosen again after patience() first-time answers

  let levels = 0, lastLevel = false;   // level cards so far; was the last card one?
  let opening = new Set();             // words missed on level cards of the opening and not reviewed since
  const chanceByLevel = (list) => (test.prior ?? test.predict)(Int32Array.from(list));

  const startTest = () => {
    test = est.createTest({ words, rng: random, options: options.estimator ?? {} });
    for (const [i, k, c] of first) test.answer(i, k === 1, { sentenceClass: c, purpose: 'level' });
  };
  const recall = (i, now) => srs.retrievability(cards.get(i), now);
  const chance = (i, now) => (status[i] === TAUGHT ? recall(i, now) : status[i] === UNSEEN ? test.predict([i])[0] : belief[i]);

  // ------------------------------------------------------------ what a rule can ask for
  const api = {
    get n() { return n; }, get newToday() { return newToday; }, get sinceLevel() { return sinceLevel; }, get levels() { return levels; }, get lastLevel() { return lastLevel; }, now: 0,
    /** The word whose answer says most about the level. Never one marked `ask: false`: it has no sentence, so the question would be unclear. */
    level() {
      for (let k = 0; unseen > 0 && k < 50; k++) { const i = test.next(); if (words[i].ask !== false) return i; }
      return -1;
    },
    /** A word due for review: learning steps first, then by order: 'due' oldest first, 'recall' weakest first, 'share' most frequent in text first, 'random'. */
    due(order = 'due') {
      let best = -1, score = Infinity, count = 0;
      const held = opening.size ? [...opening].filter((i) => due[i] <= api.now) : [], p = held.length ? chanceByLevel(held) : held;
      const waits = new Set(held.filter((_, k) => p[k] < O.judgeBelow)); // looks too hard: not before the level is known
      for (const i of taught) {
        if (due[i] > api.now || i === last || waits.has(i)) continue;
        const c = cards.get(i);
        let s;
        if (order === 'random') s = random.next();
        else if (c.dueDay === null) s = due[i] - 1e15;
        else s = order === 'recall' ? recall(i, api.now) : order === 'share' ? -share[i] : due[i];
        count++;
        if (s < score) { score = s; best = i; }
      }
      return count ? best : -1;
    },
    /** A word passed at first sight whose one later check is due, the least certain first. */
    check() {
      let best = -1;
      const end = srs.dayStart(srs.dayOf(api.now) + 1); // like the reviews: from the start of its day
      for (const i of checks) if (checkAt[i] < end && i !== last && (best < 0 || belief[i] < belief[best])) best = i;
      return best;
    },
    options: O,
    /** Any word of the list, by luck. */
    any() { const i = random.int(N); return i === last ? (i + 1) % N : i; },
    /** The word whose review comes soonest, for when there is nothing else. */
    ahead() {
      let best = -1;
      for (const i of taught) if (i !== last && (best < 0 || due[i] < due[best])) best = i;
      return best;
    },
    /**
     * A word never taught. 'coverage': most frequent in text among P 0.2 to 0.6. 'random': any with P 0.2 to 0.6.
     * 'value': text share times the chance that it is new, per second it will cost; P up to O.top.
     * 'rank': order of the list, skipping P above 0.9. 'cost': text share per second of effort, skipping P above 0.9.
     */
    fresh(order = 'coverage') {
      const open = (i) => i !== last && (status[i] === UNSEEN || (status[i] === PARKED && api.now - parkedAt[i] > 30 * DAY));
      if (queueAge >= patience() || queueOrder !== order) queue = [];
      queueOrder = order;
      while (queue.length && !open(queue[0])) queue.shift();
      if (real && queue.length > 1) { // no look-alikes close together
        const near = new Set(recent.flatMap((i) => words[i].w.match(KANJI) ?? [])), k = queue.findIndex((i) => open(i) && !(words[i].w.match(KANJI) ?? []).some((c) => near.has(c)));
        if (k > 0) queue.unshift(...queue.splice(k, 1));
      }
      if (!queue.length) { queue = pickNew(order, open); queueAge = 0; }
      return queue.length ? queue[0] : -1;
    },
  };

  /** New words are chosen again after 10 first-time answers, later more rarely: one answer in a thousand changes little. */
  const patience = () => Math.max(10, Math.floor(first.length / 20));

  /** Keeps the `size` lowest scores in `best`, a sorted list of [score, word]. */
  function keep(best, size, score, i) {
    if (best.length === size && score >= best[size - 1][0]) return;
    let at = best.length;
    while (at > 0 && best[at - 1][0] > score) at--;
    best.splice(at, 0, [score, i]);
    if (best.length > size) best.pop();
  }

  function pickNew(order, open) {
    const few = patience(), many = 2 * few;
    const out = [], near = []; // near: the words closest to the wanted range, used when too few are inside it
    const visit = (list, lo, hi, limit) => {
      const p = test.predict(list);
      for (let k = 0; k < list.length && out.length < limit; k++) {
        if (p[k] >= lo && p[k] <= hi) { out.push(list[k]); continue; }
        keep(near, few, p[k] < lo ? lo - p[k] : p[k] - hi, list[k]);
      }
    };
    if (order === 'random') {
      const list = new Set();
      for (let k = 0; k < 400; k++) { const i = random.int(N); if (open(i)) list.add(i); }
      visit(Int32Array.from(list), 0.2, 0.6, many); // the draw is already in random order
    } else if (order === 'cost') {
      const list = Int32Array.from(byCoverage.filter(open)), p = test.predict(list), best = [];
      for (let k = 0; k < list.length; k++) if (p[k] <= 0.9) keep(best, many, -share[list[k]] / (10 + 60 * (1 - p[k])), list[k]); // seconds: a guess
      for (const [, i] of best) out.push(i);
      if (!best.length) visit(list, 0, 0.9, many);
    } else if (order === 'value') {
      const list = Int32Array.from(byCoverage.filter(open)), p = test.predict(list), best = [];
      for (let k = 0; k < list.length; k++) if (p[k] <= O.top) keep(best, many, -share[list[k]] * (1 - p[k]) / (10 + 100 * (1 - p[k])), list[k]); // seconds measured on real learners
      for (const [, i] of best) out.push(i);
      if (!best.length) visit(list, 0, 0.9, many);
    } else {
      const block = [], ranked = order === 'rank';
      for (let k = 0; k < N && out.length < many; k++) {
        const i = ranked ? k : byCoverage[k];
        if (open(i)) block.push(i);
        if (block.length === 512 || k === N - 1) { visit(Int32Array.from(block), ranked ? 0 : 0.2, ranked ? 0.9 : 0.6, many); block.length = 0; }
      }
    }
    for (const [, i] of near) { if (out.length >= few) break; out.push(i); }
    return out;
  }

  /** The opening is over, the level is known: words missed in it and not reviewed since leave the reviews if they are too hard. */
  function judgeOpening(now) {
    const list = [...opening], p = chanceByLevel(list);
    before.judged = [];
    before.taught = taught;
    for (let k = 0; k < list.length; k++) {
      const i = list[k];
      if (p[k] >= O.judgeBelow) continue;
      before.judged.push([i, cards.get(i), due[i], parkedAt[i]]);
      cards.delete(i); due[i] = Infinity; status[i] = PARKED; parkedAt[i] = now;
    }
    taught = taught.filter((i) => status[i] === TAUGHT);
    opening = new Set();
  }

  // ------------------------------------------------------------ the interface
  function next({ now }) {
    const day = srs.dayOf(now);
    if (pending && pending.day === day) return { word: pending.word, purpose: pending.purpose, p: pending.p };
    if (day !== today) { today = day; newToday = 0; }
    api.now = now;
    let [word, purpose] = rule.next(api) ?? [-1, 'level'];
    if (word < 0 || word === last) [word, purpose] = [api.fresh('coverage'), 'teach'];
    if (word < 0 || word === last) [word, purpose] = [api.ahead(), 'review'];
    if (word < 0 || word === last) [word, purpose] = [(last + 1) % N, 'random']; // everything is known: any other word
    pending = { word, purpose, p: Math.min(1, Math.max(0, chance(word, now))), day };
    return { word, purpose, p: pending.p };
  }

  function answer({ word, known, now, sentenceClass = 1 }) {
    if (!Number.isInteger(word) || word < 0 || word >= N) throw new RangeError(`no word ${word}`);
    known = !!known;
    const was = status[word], purpose = pending?.word === word ? pending.purpose : 'random';
    const p = chance(word, now);
    before = {
      word, was, belief: belief[word], parkedAt: parkedAt[word], due: due[word], card: cards.get(word), n, last, pending: pending ?? { word, purpose, p, day: srs.dayOf(now) },
      today, newToday, sinceLevel, levels, lastLevel, opening: new Set(opening), rng: random.state(), queue: queue.slice(), queueAge, queueOrder,
      checkAt: checkAt[word], recent: recent.slice(), checks: checks.slice(),
    };
    const learn = () => {
      const { card } = srs.review(cards.get(word) ?? newCard(words[word].id, now), known ? GOOD : AGAIN, now);
      cards.set(word, card);
      due[word] = card.due;
    };
    const opens = purpose === 'level' && levels < (O.measure ?? 0);
    if (was === TAUGHT) { learn(); opening.delete(word); }
    else {
      if (was === UNSEEN) {
        unseen--; queueAge++;
        first.push([word, known ? 1 : 0, sentenceClass]);
        test.answer(word, known, { sentenceClass, purpose: purpose === 'teach' ? 'teach' : 'level' });
      }
      const guess = GUESS[sentenceClass] ?? 0.05;
      belief[word] = known ? (p * (1 - SLIP)) / (p * (1 - SLIP) + (1 - p) * guess) : (p * SLIP) / (p * SLIP + (1 - p) * (1 - guess));
      if (known) {
        status[word] = KNOWN;
        checkAt[word] = real && was !== KNOWN && p < O.checkBelow ? now + DAY * O.checkDays * (0.4 + 0.6 * p) : Infinity;
        if (checkAt[word] < Infinity) checks.push(word);
      }
      else if (was !== UNSEEN || opens || worthTeaching(p, purpose, O)) { status[word] = TAUGHT; taught.push(word); if (opens) opening.add(word); newToday++; learn(); }
      else { status[word] = PARKED; parkedAt[word] = now; }
    }
    if (checks.length && (was === KNOWN || !(status[word] === KNOWN))) checks = checks.filter((i) => i !== word || (checkAt[word] < Infinity && status[word] === KNOWN && was !== KNOWN));
    recent.push(word);
    if (recent.length > 5) recent.shift();
    n++;
    sinceLevel = purpose === 'level' ? 0 : was === UNSEEN || was === PARKED ? sinceLevel + 1 : sinceLevel;
    last = word;
    lastLevel = purpose === 'level';
    if (lastLevel) levels++;
    if (pending?.word === word) pending = null;
    if (opens && levels === O.measure) judgeOpening(now);
  }

  /** Takes back the last answer (one step). The same card is shown again. Returns its word, or null. */
  function undo() {
    if (!before) return null;
    const b = before;
    before = null;
    if (b.judged) {
      taught = b.taught;
      for (const [i, c, d, t] of b.judged) { status[i] = TAUGHT; cards.set(i, c); due[i] = d; parkedAt[i] = t; }
    }
    if (b.was !== TAUGHT && status[b.word] === TAUGHT) taught.pop();
    if (b.card) cards.set(b.word, b.card); else cards.delete(b.word);
    status[b.word] = b.was; belief[b.word] = b.belief; parkedAt[b.word] = b.parkedAt; due[b.word] = b.due;
    ({ n, last, pending, today, newToday, sinceLevel, levels, lastLevel, opening, queue, queueAge, queueOrder, recent, checks } = b);
    checkAt[b.word] = b.checkAt;
    random = restoreRng(b.rng);
    if (b.was === UNSEEN) { unseen++; first.pop(); }
    startTest();
    return { word: b.word };
  }

  /**
   * known     words the person can read now: P(know) of words never taught plus today's recall of taught ones
   * lo, hi    90% range; coverage 0 to 1; shown: narrow enough to put on the screen
   * learning  taught words still in their short steps or with a memory under 21 days; due: waiting now
   */
  function summary({ now }) {
    const e = test.estimate();
    const seen = Int32Array.from(first, (x) => x[0]), was = test.predict(seen);
    let known = e.known, cover = e.coverage, spread = 0, learning = 0, waiting = 0;
    for (let k = 0; k < seen.length; k++) {
      const i = seen[k];
      let q = belief[i];
      if (status[i] === TAUGHT) {
        const c = cards.get(i);
        q = recall(i, now);
        if (c.dueDay === null || srs.retrievability(c, c.last + MATURE * DAY) < 0.9) learning++;
        if (due[i] <= now) waiting++;
      }
      known += q - was[k]; cover += share[i] * (q - was[k]); spread += q * (1 - q);
    }
    const left = unseen / N, side = (d) => Math.sqrt((d * left) ** 2 + 2.7 * spread);
    known = Math.min(N, Math.max(0, known));
    const lo = Math.max(0, known - side(e.known - e.lo)), hi = Math.min(N, known + side(e.hi - e.known));
    return { known, lo, hi, coverage: Math.min(1, Math.max(0, cover)), shown: n >= 20 && hi - lo <= Math.max(0.15 * common, 300), learning, due: waiting };
  }

  function state() {
    const id = (i) => words[i].id;
    return JSON.parse(JSON.stringify({
      v: 1, feed: rule.name, list: check, rng: random.state(), test: test.state(), first: first.map(([i, k, c]) => [id(i), k, c]),
      seen: first.map(([i]) => [id(i), status[i], belief[i], parkedAt[i], checkAt[i] < Infinity ? checkAt[i] : null, due[i] < Infinity ? due[i] : null]), cards: taught.map((i) => cards.get(i)),
      n, last: last < 0 ? null : id(last), pending: pending && { ...pending, word: id(pending.word) }, today, newToday, sinceLevel, levels, lastLevel, opening: [...opening].map(id),
      queue: queue.map(id), queueAge, queueOrder, recent: recent.map(id), checks: checks.map(id),
    }));
  }

  if (saved) {
    const at = (id) => index.get(id) ?? -1; // a word may have left the list since
    random = restoreRng(saved.rng);
    first = saved.first.map(([id, k, c]) => [at(id), k, c]).filter((x) => x[0] >= 0);
    unseen = N - first.length;
    const dues = new Map();
    for (const [id, s, b, t, c, u] of saved.seen) { const i = at(id); if (i >= 0) { status[i] = s; belief[i] = b; parkedAt[i] = t; checkAt[i] = c ?? Infinity; if (u) dues.set(i, u); } }
    for (const c of saved.cards) { const i = at(c.id); if (i >= 0) { cards.set(i, Object.freeze(c)); due[i] = dues.get(i) ?? c.due; taught.push(i); } }
    ({ n, today, newToday, sinceLevel, queueAge, queueOrder = null } = saved);
    recent = (saved.recent ?? []).map(at).filter((i) => i >= 0);
    checks = (saved.checks ?? []).map(at).filter((i) => i >= 0);
    ({ levels = 0, lastLevel = false } = saved);
    opening = new Set((saved.opening ?? []).map(at).filter((i) => i >= 0));
    last = saved.last === null ? -1 : at(saved.last);
    queue = saved.queue.map(at).filter((i) => i >= 0);
    pending = saved.pending && at(saved.pending.word) >= 0 ? { ...saved.pending, word: at(saved.pending.word) } : null;
    if (saved.list === check) test = est.restore(saved.test, { words, rng: random, options: options.estimator ?? {} });
    else startTest();
  } else startTest();

  return { next, answer, undo, summary, state };
}
