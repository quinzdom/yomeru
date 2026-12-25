// PUBLIC simulated learners. Competitors may read this file and tune on it.
// None of the scored types follows a logistic curve in the prior difficulty b.
import { finish, inputLearner, positions, spokenness, topics, heavy, normal, uniform } from './learner_kit.js';

/** Seed prefix of the tuning set. Any other prefix gives fresh learners of the same types. */
export const TUNING_SEED = 'tuning-1';

const logitSpace = (lo, hi) => (q) => {
  const f = (x) => Math.log(x / (1 - x)), v = f(lo) + (f(hi) - f(lo)) * q;
  return 1 / (1 + Math.exp(-v));
};

function general(world, rng, share, over = {}, extra = {}) {
  const sp = spokenness(world, rng);
  const reg = uniform(rng, -0.4, 0.6);
  const th = inputLearner(world, rng, {
    wordNoise: uniform(rng, 0.5, 0.9), keyNoise: uniform(rng, 0.3, 0.7), keyOffset: uniform(rng, 0.2, 0.9),
    guess: uniform(rng, 0.15, 0.45), family: uniform(rng, 0.1, 0.6), bonus: (i) => reg * sp[i], ...over,
  });
  return finish(world, rng, { ...th, share, ...extra });
}

function textbookThresholds(world, rng) {
  // Follows a course in order: nearly everything before the current lesson, almost nothing after it.
  const { N, b, z, zSd, bSd, zMean } = world;
  const L = new Float64Array(N);
  for (let i = 0; i < N; i++) L[i] = 0.6 * (b[i] / bSd) - 0.4 * ((z[i] - zMean) / zSd) + 0.2 * normal(rng);
  const pos = positions(L), miss = uniform(rng, 0.03, 0.12), leak = uniform(rng, 0.03, 0.15);
  const Tr = new Float64Array(N), Tm = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    const u = rng(), v = rng();
    Tr[i] = Tm[i] = u < miss ? 2 + pos[i] : v < leak * Math.exp(-6 * pos[i]) ? 0 : pos[i];
    if (v > 0.5) Tm[i] = Math.min(Tm[i], pos[i]); // a missed word is sometimes only half missed
  }
  return { Tr, Tm };
}

/**
 * name -> { share: q in 0..1 -> share of the pool known, make(world, rng, share), note, kanji }
 * kanji: true if knowledge is partly built from kanji and their readings, so that words sharing kanji go together
 * by construction. Results are reported separately for the two groups, because a model with kanji links is
 * rewarded in the first group simply for matching the simulator.
 * No learner is built from the `x` ratings or from `lv`; difficulty comes from z, from kanji use counted in the
 * pool, or (biased, skewed, textbook) from b.
 */
export const PUBLIC_TYPES = {
  general: {
    kanji: true,
    note: 'Learns from mixed input: words by frequency and luck, kanji readings one by one.',
    share: logitSpace(0.01, 0.95),
    make: (w, rng, s) => general(w, rng, s),
  },
  biased: {
    kanji: false,
    note: 'True difficulty is the prior b, distorted: shifted per word origin and for kana, heavy-tailed noise.',
    share: logitSpace(0.02, 0.92),
    make(world, rng, share) {
      const { N, b, bSd, origin, isKana } = world;
      const off = [0, 1, 2, 3].map(() => 0.8 * normal(rng)), kana = 0.6 * normal(rng), noise = uniform(rng, 0.6, 1.2);
      const T = new Float64Array(N);
      for (let i = 0; i < N; i++) T[i] = b[i] / bSd + off[origin[i]] + (isKana[i] ? kana : 0) + noise * heavy(rng);
      return finish(world, rng, { Tr: T, Tm: T, share });
    },
  },
  kanjiMosaic: {
    kanji: true,
    note: 'Knows some kanji and some of their readings; words follow from the parts (all parts needed).',
    share: logitSpace(0.03, 0.85),
    make: (w, rng, s) => general(w, rng, s, {
      keyNoise: uniform(rng, 1.0, 1.6), kanjiNoise: uniform(rng, 0.8, 1.3), sightOffset: 1.8, keyOffset: 0.9,
      guess: 0.7, wordNoise: 0.5,
    }),
  },
  textbook: {
    kanji: false,
    note: 'Followed a course: sharp cutoff, few gaps before it, little beyond it.',
    share: logitSpace(0.01, 0.6),
    make: (w, rng, s) => finish(w, rng, { ...textbookThresholds(w, rng), share: s, claim: { near: 0.02, strict: 0.03, strictWidth: 0.02, nearWidth: 0.02 } }),
  },
  kanjiList: {
    kanji: true,
    note: 'Memorised a kanji list (meanings, some main readings) ahead of vocabulary.',
    share: logitSpace(0.02, 0.45),
    make(world, rng, share) {
      const { K, R, keyKanji, keyShare, kanjiRankOrder } = world;
      const cut = uniform(rng, 0.15, 0.8) * K, on = uniform(rng, 0.15, 0.55);
      const known = new Uint8Array(K);
      for (let k = 0; k < K; k++) known[k] = kanjiRankOrder[k] + 0.1 * K * normal(rng) < cut && rng() < 0.93 ? 1 : 0;
      const sp = spokenness(world, rng);
      const th = inputLearner(world, rng, { guess: 0.55, keyNoise: 0.5, keyOffset: 0.6, bonus: (i) => 0.3 * sp[i] });
      const keyKnown = new Uint8Array(R);
      for (let r = 0; r < R; r++) keyKnown[r] = keyKanji[r] >= 0 && known[keyKanji[r]] && rng() < on * Math.min(1, 1.6 * keyShare[r]) ? 1 : 0;
      for (let i = 0; i < world.N; i++) {
        if (world.isKana[i]) continue;
        if (!world.unaligned[i] && world.keysOf[i].every((r) => keyKnown[r])) th.Tr[i] = -20;
        if (rng() < 0.55 && world.kanjiOf[i].every((k) => known[k])) th.Tm[i] = -20;
      }
      return finish(world, rng, { ...th, share, claim: { partial: uniform(rng, 0.05, 0.3) } });
    },
  },
  chinese: {
    kanji: true,
    note: 'Reads Chinese: kanji meanings are free, Japanese readings are not. Some call meaning-only words 読めた.',
    share: logitSpace(0.02, 0.9),
    make(world, rng, share) {
      const sp = spokenness(world, rng);
      const th = inputLearner(world, rng, { keyNoise: 0.6, keyOffset: 0.4, sightOffset: 0.2, bonus: (i) => 0.3 * sp[i] });
      const strange = Uint8Array.from({ length: world.K }, () => (rng() < 0.05 ? 1 : 0));
      for (let i = 0; i < world.N; i++) {
        const u = rng();
        if (world.isKana[i] || world.kanjiOf[i].some((k) => strange[k])) continue;
        if (u < (world.origin[i] === 1 ? 0.85 : 0.6)) th.Tm[i] = -20;
      }
      const q = uniform(rng, 0, 0.8);
      return finish(world, rng, { ...th, share, claim: { partial: q }, info: { partialClaim: q } });
    },
  },
  heritage: {
    kanji: true,
    note: 'Grew up hearing Japanese: common spoken words known, kanji weak.',
    share: logitSpace(0.03, 0.6),
    make(world, rng, share) {
      const sp = spokenness(world, rng, 0.4), off = uniform(rng, 1.2, 2.4);
      const th = inputLearner(world, rng, {
        wordNoise: 0.5, bonus: (i) => 0.9 * sp[i], readBonus: () => 0,
        keyOffset: 0.4 + off, sightOffset: off, kanjiOffset: 0.4 + off, guess: 0.2, keyNoise: 0.5,
      });
      return finish(world, rng, { ...th, share, claim: { partial: uniform(rng, 0, 0.3) } });
    },
  },
  genre: {
    kanji: true,
    note: 'One or two favourite subjects (games, medicine, ...): rare words known there, gaps elsewhere.',
    share: logitSpace(0.03, 0.85),
    make(world, rng, share) {
      const t = topics(world, rng), nT = 12, boost = Float64Array.from({ length: nT }, () => uniform(rng, -0.5, 0.1));
      boost[Math.floor(rng() * nT)] = uniform(rng, 1.0, 2.0);
      if (rng() < 0.5) boost[Math.floor(rng() * nT)] = uniform(rng, 0.8, 1.6);
      return general(world, rng, share, { bonus: (i) => boost[t[i]] });
    },
  },
  overclaim: {
    kanji: true,
    note: 'Says 読めた for half-known and familiar-looking words.',
    share: logitSpace(0.02, 0.8),
    make: (w, rng, s) => general(w, rng, s, {}, { claim: { partial: uniform(rng, 0.5, 0.9), near: uniform(rng, 0.3, 0.7), strict: 0 } }),
  },
  strict: {
    kanji: true,
    note: 'Says 読めなかった whenever unsure.',
    share: logitSpace(0.03, 0.95),
    make: (w, rng, s) => general(w, rng, s, {}, { claim: { partial: 0, near: 0, strict: uniform(rng, 0.4, 0.8) } }),
  },
  sloppy: {
    kanji: true,
    note: 'Taps the wrong button 6 to 12% of the time.',
    share: logitSpace(0.02, 0.95),
    make: (w, rng, s) => general(w, rng, s, {}, { slip: uniform(rng, 0.06, 0.12) }),
  },
  beginner: {
    kanji: true,
    note: 'From nothing at all to about 600 words; half follow a course, half picked words up.',
    share: (q) => (q < 0.12 ? 0 : 0.0008 * (0.04 / 0.0008) ** ((q - 0.12) / 0.88)),
    make: (w, rng, s) => (rng() < 0.5
      ? finish(w, rng, { ...textbookThresholds(w, rng), share: s, claim: { near: 0.02, strict: 0.03, strictWidth: 0.002, nearWidth: 0.005 } })
      : general(w, rng, s)),
  },
  quirky: {
    kanji: false,
    note: 'Frequency, plus likes and gaps that have nothing to do with kanji: random per word and by subject.',
    share: logitSpace(0.02, 0.92),
    make(world, rng, share) {
      const t = topics(world, rng, 20, 0), like = Float64Array.from({ length: 20 }, () => 0.6 * normal(rng)), noise = uniform(rng, 0.6, 1.0);
      const T = Float64Array.from(world.z, (z, i) => -z - like[t[i]] + noise * heavy(rng));
      return finish(world, rng, { Tr: T, Tm: T, share });
    },
  },
  ownMix: {
    kanji: false,
    note: 'What makes a word hard differs per person: own weights on rarity, rarest kanji, number of kanji, kana, loanwords, length.',
    share: logitSpace(0.02, 0.92),
    make(world, rng, share) {
      const { N, z, zMean, zSd, lk, kanjiOf, isKana, isKata, origin, words } = world;
      const w = [uniform(rng, 0.2, 1.2), uniform(rng, 0, 1.2), 0.3 * normal(rng), 0.6 * normal(rng), 0.6 * normal(rng), 0.6 * normal(rng), 0.2 * normal(rng)];
      const mk = lk.reduce((a, v) => a + v, 0) / lk.length, noise = uniform(rng, 0.4, 0.8), T = new Float64Array(N);
      for (let i = 0; i < N; i++) {
        let rare = 0;
        for (const k of kanjiOf[i]) rare = Math.max(rare, mk + 1.5 - lk[k]);
        T[i] = (w[0] * (zMean - z[i])) / zSd + w[1] * rare + w[2] * kanjiOf[i].length + w[3] * isKana[i] + w[4] * isKata[i] + w[5] * (origin[i] === 1 ? 1 : 0)
          + w[6] * ([...words[i].r].length - 4) + noise * heavy(rng);
      }
      return finish(world, rng, { Tr: T, Tm: T, share });
    },
  },
  skewed: {
    kanji: false,
    note: 'Knowledge falls off faster on one side of the frontier than on the other (either side).',
    share: logitSpace(0.03, 0.9),
    make(world, rng, share) {
      const side = rng() < 0.5 ? 1 : -1, width = uniform(rng, 0.5, 0.9), T = new Float64Array(world.N);
      for (let i = 0; i < world.N; i++) T[i] = world.b[i] / world.bSd - side * width * Math.log(-Math.log(Math.min(1 - 1e-12, Math.max(1e-12, rng())))) + 0.3 * normal(rng);
      return finish(world, rng, { Tr: T, Tm: T, share });
    },
  },
  guesser: {
    kanji: true,
    note: 'Often guesses unknown words from the sentence: about 10 to 25% of them get a 読めた that does not count as known.',
    share: logitSpace(0.02, 0.85),
    make: (w, rng, s) => general(w, rng, s, {}, { guess: uniform(rng, 2, 5) }),
  },
  nearNative: {
    kanji: true,
    note: 'Knows 93 to 99.5% of the pool; the holes are rare kanji and rare readings.',
    share: logitSpace(0.93, 0.995),
    make: (w, rng, s) => general(w, rng, s, { keyNoise: 0.7 }),
  },
};

/** Not scored. The one learner a well-built logistic model describes correctly; used to check the benchmark itself. */
export const CONTROL_TYPES = {
  control: {
    note: 'P(know) = sigmoid(theta - b - N(0, bs)). Not scored.',
    share: logitSpace(0.03, 0.95),
    make(world, rng, share) {
      const T = new Float64Array(world.N);
      for (let i = 0; i < world.N; i++) {
        const u = Math.min(1 - 1e-12, Math.max(1e-12, rng()));
        T[i] = world.b[i] + world.bs[i] * normal(rng) + Math.log(u / (1 - u));
      }
      return finish(world, rng, { Tr: T, Tm: T, share, claim: { partial: 0, near: 0, strict: 0 }, slip: 0, guess: 0 });
    },
  },
};
