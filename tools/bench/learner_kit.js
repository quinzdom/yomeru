// Building blocks for simulated learners. Used by learners.js (public) and by the held-out set.
//
// The common idea is a "threshold" per word on a personal growth axis V, not a logistic curve:
//   Tr[i]  the V at which this person can READ word i     (whole-word memory, or every kanji reading known)
//   Tm[i]  the V at which this person knows its MEANING   (vocabulary, or a correct guess from kanji)
//   truth  = V >= max(Tr, Tm)                             (DESIGN.md: reading AND meaning)
// For most learners V is log10 of accumulated Japanese input, so a word of Zipf z is met at a rate
// proportional to 10^z and thresholds are measured in Zipf units. V is then placed so that the
// person knows a chosen share of the pool.
import { heavy, normal, uniform } from './rng.js';

const INF = Infinity;

/** Sentence classes and how often a word that is NOT known gets a 読めた because its sentence gave it away. */
export const SENTENCE_CLASSES = ['neutral', 'ordinary', 'revealing'];
const CLASS_SHARE = [0.4, 0.85, 1], CLASS_GUESS = [0.02, 0.05, 0.15];

/**
 * Latent topics; nothing in words.json reveals them. By default they are carried mostly by kanji, so topical words
 * share kanji. With byKanji = 0 a word's topic has nothing to do with its kanji.
 */
export function topics(world, rng, nTopics = 12, byKanji = 0.8) {
  const kt = Int32Array.from({ length: world.K }, () => Math.floor(rng() * nTopics));
  const t = new Int32Array(world.N);
  for (let i = 0; i < world.N; i++) {
    const ks = world.kanjiOf[i], u = rng(), v = rng();
    t[i] = ks.length && u < byKanji ? kt[ks[Math.floor(v * ks.length)]] : Math.floor(v * nTopics);
  }
  return t;
}

/** Words heard in conversation versus met in print, in Zipf units; positive = spoken. */
export function spokenness(world, rng, noise = 0.5) {
  const s = new Float64Array(world.N);
  for (let i = 0; i < world.N; i++) {
    const base = world.isKana[i] ? 0.6 : world.origin[i] === 1 ? -0.6 : 0.4;
    s[i] = base + noise * normal(rng);
  }
  return s;
}

/**
 * Learner who grows through input. All offsets and noises are in Zipf units.
 *  course      how far the person meets words in the order of b (school, courses, everyday life) rather than of
 *              frequency in text; drawn from 0..0.8 per person if not given, so that neither order is favoured
 *  wordNoise   how much luck decides which words were learnt
 *  keyNoise    luck per kanji READING; high = patchy kanji knowledge shared by all words using it
 *  kanjiNoise  luck per kanji MEANING
 *  keyOffset   extra exposure needed before a kanji reading sticks
 *  sightOffset extra exposure needed to read a word as a whole without knowing its kanji readings
 *  family      how much luck with a kanji carries over to learning the words written with it (0 = not at all)
 *  guess       share of kanji compounds whose meaning can be guessed when all kanji are known
 *  bonus(i)    personal exposure bonus per word (register, topic, ...)
 */
export function inputLearner(world, rng, o = {}) {
  const {
    wordNoise = 0.7, keyNoise = 0.5, kanjiNoise = 0.4, keyOffset = 0.5, kanjiOffset = 0.4,
    sightOffset = 0.3, guess = 0.3, join = 0.1, family = 0.4, bonus = null, readBonus = null,
    course = uniform(rng, 0, 0.8),
  } = o;
  const { N, lk, lkey, kanjiOf, keysOf, isKana, unaligned } = world;
  const z = world.z.map((v, i) => v + course * (world.taught[i] - v));
  const Tkey = lkey.map((x) => -x + keyOffset + keyNoise * normal(rng));
  const luck = Float64Array.from({ length: world.K }, () => normal(rng)); // negative = this kanji comes easily
  const Tkan = lk.map((x, k) => -x + kanjiOffset + kanjiNoise * luck[k]);
  const Tr = new Float64Array(N), Tm = new Float64Array(N), Tv = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    const n1 = heavy(rng), n2 = heavy(rng), g = rng();
    const zi = z[i] + (bonus ? bonus(i) : 0);
    const zr = z[i] + (readBonus ? readBonus(i) : bonus ? bonus(i) : 0);
    let kin = 0;
    for (const k of kanjiOf[i]) kin += (family * luck[k]) / Math.sqrt(kanjiOf[i].length); // same spread for short and long words
    Tv[i] = -zi + kin + wordNoise * n1;
    const sight = -zr + kin + sightOffset + wordNoise * (0.6 * n1 + 0.8 * n2);
    if (isKana[i]) Tr[i] = -INF;
    else if (unaligned[i]) Tr[i] = sight;
    else {
      let m = -INF;
      for (const k of keysOf[i]) m = Math.max(m, Tkey[k]);
      Tr[i] = Math.min(sight, m + join);
    }
    let km = INF;
    if (!isKana[i] && g < guess) { km = -INF; for (const k of kanjiOf[i]) km = Math.max(km, Tkan[k]); km += join; }
    Tm[i] = Math.min(Tv[i], km);
  }
  return { Tr, Tm, Tkey, Tkan, Tv };
}

/**
 * Places the learner on the axis and turns thresholds into three things:
 *  truth[i]   knows reading and meaning
 *  target[i]  what the person would say if asked about word i on a careful day (differs from truth through self-grading)
 *             and without a helpful sentence
 *  answer()   target, with lucky guesses from the sentence and an occasional wrong tap
 *
 *  claim.partial  chance of saying 読めた when only one of reading / meaning is known
 *  claim.near     chance of saying 読めた for a word that merely looks familiar
 *  claim.strict   chance of saying 読めなかった for a word known, but shakily
 *  slip           number, or function (question number) -> probability of a wrong tap
 *  guess          multiplies the chance of guessing an unknown word from its sentence (2, 5 and 15% by class);
 *                 drawn from 0..2 per person if not given. A guessed word never counts as known.
 *  guessable      optional (word) -> extra factor on that chance
 */
export function finish(world, rng, { Tr, Tm, share, V, claim = {}, slip = 0.01, guess = null, guessable = null, info = {}, drift = null }) {
  const { N, isKana } = world;
  const { partial = 0.06, near = 0.05, strict = 0.05, nearWidth = 0.25, strictWidth = 0.4 } = claim;
  const T = new Float64Array(N);
  for (let i = 0; i < N; i++) T[i] = Math.max(Tr[i], Tm[i]);
  if (V === undefined) {
    const s = Float64Array.from(T).sort();
    const k = Math.round(share * N);
    V = k <= 0 ? -INF : s[Math.min(N - 1, k - 1)];
    if (V === INF) { let j = N - 1; while (j >= 0 && s[j] === INF) j--; V = j >= 0 ? s[j] : -INF; }
  }
  const truth = new Uint8Array(N), target = new Uint8Array(N), late = drift ? new Uint8Array(N) : null;
  const slipU = new Float64Array(N), guessU = new Float64Array(N), sentence = new Uint8Array(N);
  const luck = guess ?? 2 * rng();
  for (let i = 0; i < N; i++) {
    const u = rng(), readable = V >= Tr[i], means = V >= Tm[i];
    slipU[i] = rng();
    const c = rng(), hint = 2 * rng();
    sentence[i] = c < CLASS_SHARE[0] ? 0 : c < CLASS_SHARE[1] ? 1 : 2;
    const g = Math.min(0.95, luck * CLASS_GUESS[sentence[i]] * hint * (guessable ? guessable(i) : 1));
    guessU[i] = rng() < g ? 1 : 0; // same word, same sentence, same luck for every candidate
    truth[i] = V > -INF && readable && means ? 1 : 0;
    const say = (c) => {
      if (truth[i]) return u < c.strict && V < T[i] + strictWidth ? 0 : 1;
      if (V === -INF) return 0;
      let q = V >= T[i] - nearWidth ? c.near : 0;
      if (readable !== means) q = Math.max(q, c.partial * (isKana[i] ? 0.25 : 1));
      return u < q ? 1 : 0;
    };
    target[i] = say({ partial, near, strict });
    if (late) late[i] = say({ partial, near, strict, ...drift.claim });
  }
  const rate = typeof slip === 'function' ? slip : () => slip;
  return {
    truth, target, info, sentence,
    raw: { slipU, guessU, late, after: drift?.after, rate, constant: typeof slip !== 'function' }, // for learner_store.js
    /** n = 1 for the first question. Same word, same person, same answer, whichever algorithm asks. */
    answer(i, n) {
      const a = (late && n > drift.after ? late[i] : target[i]) || guessU[i];
      return slipU[i] < rate(n) ? !a : !!a;
    },
  };
}

/** Values of x turned into 0..1 positions in sorted order. */
export function positions(x) {
  const ix = Array.from(x, (_, i) => i).sort((i, j) => x[i] - x[j] || i - j);
  const r = new Float64Array(x.length);
  ix.forEach((i, n) => { r[i] = n / x.length; });
  return r;
}

export { heavy, normal, uniform };
