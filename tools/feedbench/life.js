// One simulated person and their life with a feed. A person is drawn once and meets every feed in the same condition:
// what they know, their memory, their days off and the luck of each look at each word are the same whichever feed asks.
import { createRng } from '../../engine/rng.js';
import { createScheduler } from '../../engine/fsrs.js';
import { PUBLIC_TYPES } from '../bench/learners.js';
import { makeRng, normal, uniform } from '../bench/rng.js';
import { fading, makeLaw, study, studyDay } from './memory.js';

export const DAY = 86400000, TZ = 540;
export const EPOCH = Date.UTC(2027, 0, 4) - TZ * 60000; // midnight in Japan
export const CHECKPOINTS = [20, 60, 200, 1000, 5000];
export const AFTER = 90; // days without the app after the end, for "kept"

/** Fast uniform numbers from whole numbers: the same (word, look, use) gives the same luck to every feed. */
function luck(seed) {
  return (a, b, c) => {
    let h = seed ^ Math.imul(a + 1, 0x9e3779b1);
    h = Math.imul(h ^ (h >>> 16) ^ Math.imul(b + 1, 0x85ebca6b), 0xc2b2ae35);
    h = Math.imul(h ^ (h >>> 13) ^ Math.imul(c + 1, 0x27d4eb2f), 0x165667b1);
    h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
    return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
  };
}
const bell = (u, v) => Math.sqrt(-2 * Math.log(Math.max(u, 1e-12))) * Math.cos(2 * Math.PI * v);

/** Minutes for each day; 0 = no app. screen: `days` days, two weeks away, one week back. final: `days` with breaks. */
export function calendar(stage, days, P, rng) {
  const mid = P.life.minutes * Math.exp(P.life.minutesSpread * normal(rng)), off = uniform(rng, ...P.life.dayOff);
  const total = stage === 'screen' ? days + 21 : days;
  const minutes = Float64Array.from({ length: total }, () => {
    const u = rng(), v = normal(rng);
    return u < off ? 0 : Math.min(120, Math.max(1.5, mid * Math.exp(P.life.daySpread * v)));
  });
  const breaks = [], pause = (from, n) => { for (let d = from; d < from + n; d++) minutes[d] = 0; breaks.push({ from, days: n }); };
  if (stage === 'screen') { pause(days, 14); minutes[days - 1] ||= mid; minutes[days + 14] ||= mid; }
  else {
    pause(Math.floor(uniform(rng, 0.2, 0.32) * days), 7);
    if (days >= 90) pause(Math.floor(uniform(rng, 0.45, 0.55) * days), 30);
  }
  return { minutes, breaks, typical: mid };
}

/**
 * q in 0..1 places the person in the range of their type. The words learned outside the app are the ones the same person
 * would know a little later: the kit is asked for the same person with a larger share. whole = size of the full list when
 * world is a sample of it, so that a sample gets its share of those words and not all of them.
 */
export function makePerson(world, P, { type, q, law, seed, stage, days, whole = world.N }) {
  const T = PUBLIC_TYPES[type], { N, p } = world, share = Math.max(0, T.share(q));
  const rng = makeRng(seed, 'person'), cal = calendar(stage, days, P, makeRng(seed, 'calendar'));
  const make = (s) => T.make(world, makeRng(seed, 'knowledge'), s);
  const base = make(share), total = cal.minutes.length;
  const later = P.outside.wordsPerDay > 0 ? make(Math.min(0.999, share + (P.outside.wordsPerDay * total) / Math.max(N, whole))) : base;
  const onset = new Float64Array(N).fill(Infinity); // day from which the word is known without the app
  let known = 0;
  const when = makeRng(seed, 'outside');
  for (let i = 0; i < N; i++) {
    const u = when();
    if (base.truth[i]) { onset[i] = 0; known++; } else if (later.truth[i]) onset[i] = 1 + u * total;
  }
  const edge = known ? world.b[world.byB[Math.min(N - 1, known - 1)]] : world.b[world.byB[0]];
  const strength = new Float64Array(N), hard = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    hard[i] = Math.min(3, Math.max(0, (world.b[i] - edge) / world.bSd));
    strength[i] = Math.exp(P.memory.wordSpread * normal(rng) - P.memory.hardness * (hard[i] - 1));
  }
  return {
    type, law: makeLaw(law, P, makeRng(seed, 'memory')), base, later, onset, strength, hard, known, cal, share: known / N,
    seconds: Math.exp(P.seconds.personSpread * normal(rng)), slip: type === 'sloppy' ? P.taps.sloppySlip : P.taps.slip,
    guess: type === 'guesser' ? 3.5 : 2 * rng(), quitLuck: rng(), luck: luck(Math.floor(rng() * 4294967296)), seed, p,
  };
}

/** Words that share a kanji with the same reading, per word list. */
const kinCache = new WeakMap();
function kinOf(world) {
  let k = kinCache.get(world);
  if (!k) {
    k = Array.from({ length: world.R }, () => []);
    for (let i = 0; i < world.N; i++) for (const r of world.keysOf[i]) k[r].push(i);
    kinCache.set(world, k);
  }
  return k;
}

/** Share of people still there after ten cards, given the share of misses in them (published table, straight lines between). */
export const stays = (miss, P) => {
  const xs = P.quit.missShare, ys = P.quit.stay, x = Math.max(miss, xs[0]);
  let j = 1;
  while (j < xs.length - 1 && x > xs[j]) j++;
  return ys[j - 1] + ((ys[j] - ys[j - 1]) * (x - xs[j - 1])) / (xs[j] - xs[j - 1]);
};

/** Runs one feed through one life and measures it. `feed` is a module with createFeed; inside = give it the truth. */
export function live(feed, world, person, P, { estimator, options = {}, inside = false, keepLog = false }) {
  const { N, p, kanjiOf } = world, { law, base, later, cal, luck: U } = person, words = world.words;
  const alone = person.onset, onset = alone.slice(), kin = kinOf(world), kinLearned = new Map();
  // alone: day from which a word is known without the app; onset: the same, or earlier if relatives learned in the app brought it
  const memory = new Map(), gifts = new Set(); // word -> { s, d, at (day of last look), looks, stuck, recalled (last look passed), spaced (passes after a night) }
  const looks = new Uint16Array(N), lastSeen = new Int32Array(N).fill(-1000);
  let day = 0, now = EPOCH, cards = 0, secs = 0;

  const recallAt = (m, t) => law.recall(m, Math.max(0, t - m.at)) * (law.whole ? 1 : (m.stuck ? 1 : P.memory.notTaken) * fading(m, t, P));
  const knows = (i, t) => (onset[i] <= t ? 1 : memory.has(i) ? recallAt(memory.get(i), t) : 0);
  /** What the app has added by time t: words, and share of text. */
  const added = (t) => {
    let w = 0, c = 0;
    for (const [i, m] of memory) if (onset[i] > t) { const r = recallAt(m, t); w += r; c += r * p[i]; }
    for (const i of gifts) if (alone[i] > t && onset[i] <= t) { w++; c += p[i]; } // brought by relatives learned in the app
    return [w, c];
  };
  /** The true backlog: words shown by the app whose recall has fallen below 0.8, whatever the feed calls due. */
  const weakAt = (t) => { let n = 0; for (const [i, m] of memory) if (onset[i] > t && recallAt(m, t) < 0.8) n++; return n; };
  const truthAt = (t) => { // words known; and the words this person would claim on a careful day
    let k = 0, kc = 0, claim = 0, cc = 0;
    for (let i = 0; i < N; i++) {
      const m = memory.get(i), out = onset[i] <= t, v = out ? 1 : m ? recallAt(m, t) : 0;
      k += v; kc += v * p[i];
      const say = m ? v : out && onset[i] > 0 && later.truth[i] ? later.target[i] : out && onset[i] > 0 ? 1 : base.target[i];
      claim += say; cc += say * p[i];
    }
    return { known: k, coverage: kc, claim, claimCoverage: cc };
  };

  const f = feed.createFeed({
    words, estimator, rng: createRng([person.seed, 'feed']),
    scheduler: createScheduler({ retention: 0.85, tzOffsetMinutes: TZ, seed: 1 }),
    options: { tzOffsetMinutes: TZ, seed: 1, ...options, ...(inside ? { inside: { knows, memory, onset, p, truthAt, strength: person.strength, lastSeen, position: () => cards, time: () => day } } : {}) },
  });

  const out = { cards: 0, checkpoints: [], breaks: [] };
  const said = [], log = [], purposes = {};
  let sameClose = 0, alike = 0, early = 0, spacedReviews = 0, spacedPassed = 0, missesFirst10 = 0, needless = 0;
  let away = null; // the break being recovered from
  const recent = [];

  const show = () => {
    const c = f.next({ now }), i = c?.word;
    if (!Number.isInteger(i) || i < 0 || i >= N) throw new Error(`next() gave ${i}`);
    if (i === recent[0]) throw new Error('the same word twice in a row');
    const t = (now - EPOCH) / DAY, look = looks[i]++, out1 = onset[i] <= t;
    const cu = U(i, look, 1), share = P.taps.sentenceShare;
    const cls = look === 0 ? base.sentence[i] : cu < share[0] ? 0 : cu < share[0] + share[1] ? 1 : 2;
    let m = memory.get(i), says;
    const lapse = () => Math.min(0.95, person.guess * P.taps.guess[cls]);
    if (look === 0) says = (out1 && onset[i] > 0 ? (later.truth[i] ? later : null) : base)?.answer(i, cards + 1) ?? U(i, look, 2) >= person.slip;
    else if (out1) says = U(i, look, 2) >= person.slip;
    else says = null;
    if (out1 && cards >= 20) needless++;

    let passed = false;
    if (!out1) {
      const before = kinLearned.get(i) ?? 0;
      if (!m) {
        m = law.start(person.strength[i] * Math.exp(P.outside.kinBoost * Math.min(3, before)), person.hard[i]);
        Object.assign(m, { at: t, stuck: U(i, look, 3) >= P.memory.stepMiss, recalled: 0, spaced: 0, looks: 1 });
        memory.set(i, m);
      } else {
        const night = studyDay(t) > studyDay(m.at), r = recallAt(m, t);
        passed = U(i, look, 4) < r;
        if (says === null) says = passed ? U(i, look, 2) >= person.slip : U(i, look, 2) < lapse();
        if (night) { spacedReviews++; spacedPassed += passed ? 1 : 0; }
        if (r > 0.97 && m.recalled) early++;
        study(law, m, t, passed, P);
        m.stuck = passed || U(i, look, 3) >= (m.spaced ? P.memory.stepMissRelearn : P.memory.stepMiss);
        m.recalled = passed ? 1 : 0; m.looks++;
        if (passed && night && m.spaced++ === 0) learned(i, t);
      }
    }
    says = !!says;
    const mid = !says ? P.seconds.miss : look ? P.seconds.reviewPass : P.seconds.firstPass;
    const sec = Math.min(90, person.seconds * mid * Math.exp(P.seconds.spread * bell(U(i, look, 5), U(i, look, 6))));
    if (cards - lastSeen[i] < 5) sameClose++;
    for (const j of recent) if (j !== i && lookAlike(world, i, j)) { alike++; break; }
    now += sec * 1000; secs += sec; cards++;
    day = (now - EPOCH) / DAY;
    f.answer({ word: i, known: says, now, ms: Math.round(sec * 1000), sentence: `${i}:${look}`, sentenceClass: cls, seenBefore: false });
    lastSeen[i] = cards - 1;
    recent.unshift(i); if (recent.length > 5) recent.pop();
    said.push(says ? 1 : 0);
    purposes[c.purpose] = (purposes[c.purpose] ?? 0) + 1;
    if (cards <= 10 && !says) missesFirst10++;
    if (keepLog) log.push([i, says ? 1 : 0, c.purpose, now, c.p]);
    if (CHECKPOINTS.includes(cards)) check();
    return sec;
  };

  function learned(i, t) { // a word survived its first night: relatives become a little easier, rarely one comes for free
    const keys = world.keysOf[i];
    if (!keys.length) return;
    for (const r of keys) if (kin[r].length <= 200) for (const j of kin[r]) if (j !== i) kinLearned.set(j, (kinLearned.get(j) ?? 0) + 1);
    if (U(i, 0, 7) >= P.outside.transfer) return;
    const list = kin[keys[Math.floor(U(i, 0, 8) * keys.length)]], j = list[Math.floor(U(i, 0, 9) * list.length)];
    if (j !== i && onset[j] > t) { onset[j] = t; gifts.add(j); }
  }

  function check() {
    const s = f.summary({ now }), T = truthAt(day);
    for (const k of ['known', 'lo', 'hi', 'coverage']) if (!Number.isFinite(s?.[k])) throw new Error(`summary().${k} is ${s?.[k]}`);
    out.checkpoints.push({
      at: cards, err: (100 * (s.known - T.claim)) / N, logErr: Math.log((s.known + 50) / (T.claim + 50)), hit: s.lo <= T.claim && T.claim <= s.hi ? 1 : 0,
      width: (100 * (s.hi - s.lo)) / N, score: (100 * (s.hi - s.lo + 20 * Math.max(0, s.lo - T.claim, T.claim - s.hi))) / N, truthErr: (100 * (s.known - T.known)) / N, covErr: 100 * (s.coverage - T.claimCoverage), shown: s.shown ? 1 : 0,
    });
  }

  const total = cal.minutes.length;
  /** What is left at time t of the words the app had added when the break began. New words do not count. */
  const left = (b, t) => { let w = 0; for (const i of b.held) if (alone[i] > t) w += knows(i, t); return w; };
  for (let d = 0; d < total; d++) {
    const br = cal.breaks.find((b) => b.from === d);
    if (br) {
      const back = d + br.days, held = [...new Set([...memory.keys(), ...gifts])].filter((i) => alone[i] > back + 14);
      away = { days: br.days, back, held, weakBefore: weakAt(d), weak: weakAt(back), cards: 0, passed: 0, clear: null, due: 0 };
      away.had = left(away, d); away.low = left(away, back);
      out.breaks.push(away);
    }
    if (!cal.minutes[d]) continue;
    const two = U(d, 1, 10) < P.life.twoSessions, budget = cal.minutes[d] * 60;
    const hours = two ? [7 + 3 * U(d, 2, 10), 18 + 4 * U(d, 3, 10)] : [8 + 14 * U(d, 2, 10)];
    let rest = budget;
    hours.forEach((h, k) => {
      now = Math.max(now, EPOCH + d * DAY + h * 3600000);
      day = (now - EPOCH) / DAY;
      const { due } = f.summary({ now }); // asked in every session, so that it gives no hint of a coming break
      if (away && away.cards === 0) away.due = due;
      const stop = k === 0 && two ? rest / 2 : rest;
      let spent = 0;
      while (spent < stop) {
        spent += show();
        if (away && d >= away.back && away.cards < 20) { away.cards++; away.passed += said[said.length - 1]; }
      }
      rest -= spent;
      if (away && away.clear === null && weakAt(day) <= away.weakBefore + 10) away.clear = day - away.back;
    });
    for (const b of out.breaks) if (d >= b.back && d <= b.back + 13) { b.kept = b.had > 0 ? left(b, day) / b.had : 1; b.keptDay = d - b.back; }
  }

  // ------------------------------------------------------------ measures
  const end = total, [w, c] = added(end);
  let w90 = 0, c90 = 0, lost = 0, solid = 0;
  for (const [i, m] of memory) if (onset[i] > end) {
    const r = recallAt(m, end + AFTER);
    w90 += r; c90 += r * p[i];
    if (r >= 0.8) solid++;
    if (end - m.at > 7 && recallAt(m, end) < 0.3) lost += m.looks; // forgotten and not brought back
  }
  for (const i of gifts) if (alone[i] > end) { w90++; c90 += p[i]; solid++; }
  let run = 0, low = 0, windows = 0, worst = 1;
  for (let k = 0; k < said.length; k++) {
    run += said[k] - (k >= 20 ? said[k - 20] : 0);
    if (k >= 34) { windows++; if (run < 12) low++; worst = Math.min(worst, run / 20); } // after the first 15 cards
  }
  const hours = secs / 3600, passes = said.reduce((a, v) => a + v, 0);
  for (const [k, b] of out.breaks.entries()) { // not cleared: the days there were until the next break or the end
    b.cleared = b.clear !== null;
    b.clear ??= (out.breaks[k + 1] ? out.breaks[k + 1].back - out.breaks[k + 1].days : total) - b.back;
    delete b.held;
  }
  Object.assign(out, {
    cards, hours, stay: stays(missesFirst10 / Math.min(10, Math.max(1, cards)), P),
    words: w, coverage: 100 * c, words90: w90, coverage90: 100 * c90, solid, wordsHour: w90 / hours, covHour: (100 * c90) / hours,
    pass: passes / cards, low: windows ? low / windows : 0, worst, spacedPass: spacedReviews ? spacedPassed / spacedReviews : null,
    wastedKnown: needless / cards, wastedLost: lost / cards, early: early / cards, reviews: spacedReviews / cards,
    sameClose: (100 * sameClose) / cards, alike: (100 * alike) / cards, taught: memory.size, purposes,
  });
  if (keepLog) out.log = log;
  return out;
}

export function lookAlike(world, i, j) {
  for (const k of world.kanjiOf[i]) if (world.kanjiOf[j].includes(k)) return true;
  return world.words[i].r === world.words[j].r;
}
