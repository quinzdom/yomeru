// ============================================================================
//  HELD-OUT SET. FOR THE JUDGE ONLY.
//
//  If you are building or tuning a test algorithm (a "competitor"): STOP HERE.
//  Do not read this file, do not run it, do not import it, and do not ask for
//  its numbers while you can still change your code. Reading it makes the final
//  comparison worthless for everyone. Use the public learners in learners.js.
//  Every held-out run is written to heldout_runs.log with the candidate's hash.
// ============================================================================
import { finish, inputLearner, positions, spokenness, topics, heavy, normal, uniform } from './learner_kit.js';

/** Learners here never share random numbers with the tuning set. */
export const HELDOUT_SEED = 'heldout-7f3a91c2';

const logitSpace = (lo, hi) => (q) => {
  const f = (x) => Math.log(x / (1 - x)), v = f(lo) + (f(hi) - f(lo)) * q;
  return 1 / (1 + Math.exp(-v));
};

export const NOVEL_TYPES = {
  korean: {
    kanji: true,
    note: 'Speaks Korean: Sino-Japanese words are close to cognates in meaning and partly in reading; native words are not.',
    share: logitSpace(0.04, 0.85),
    make(world, rng, share) {
      const sp = spokenness(world, rng), help = uniform(rng, 0.8, 1.6), ear = uniform(rng, 0.4, 1.0);
      const th = inputLearner(world, rng, { bonus: (i) => 0.4 * sp[i] + (world.origin[i] === 1 ? help : 0), readBonus: (i) => (world.origin[i] === 1 ? ear : 0), keyOffset: 0.3, guess: 0.2 });
      return finish(world, rng, { ...th, share });
    },
  },
  lapsed: {
    kanji: true,
    note: 'Was good years ago; has forgotten at random, common words less often. Knowledge falls off slowly with difficulty.',
    share: logitSpace(0.04, 0.7),
    make(world, rng, share) {
      const sp = spokenness(world, rng);
      const th = inputLearner(world, rng, { wordNoise: 0.7, bonus: (i) => 0.3 * sp[i] });
      const lose = uniform(rng, 0.3, 0.6);
      for (let i = 0; i < world.N; i++) {
        const keep = 1 - lose * (1 - Math.min(1, Math.max(0, (world.z[i] - 2) / 3.5)) * 0.8);
        const forgotten = rng() > keep;
        // forgotten words mostly fail on the reading, sometimes on the meaning
        if (forgotten) { if (world.isKana[i] || rng() < 0.4) th.Tm[i] = 50 + rng(); else th.Tr[i] = 50 + rng(); }
      }
      return finish(world, rng, { ...th, share, claim: { partial: 0.25, near: 0.05, strict: 0.1 } });
    },
  },
  nativeChild: {
    kanji: true,
    note: 'Native speaker in primary or lower secondary school: speaks everything common, reads kanji strictly in school order.',
    share: logitSpace(0.12, 0.8),
    make(world, rng, share) {
      const sp = spokenness(world, rng, 0.4), order = positions(Float64Array.from(world.kanjiRankOrder, (r) => r + 0.12 * world.K * normal(rng)));
      const th = inputLearner(world, rng, { wordNoise: 0.45, bonus: (i) => 0.5 * sp[i] + 1.2, guess: 0.1 });
      for (let i = 0; i < world.N; i++) {
        if (world.isKana[i]) continue;
        let m = 0;
        for (const k of world.kanjiOf[i]) m = Math.max(m, order[k]);
        // whole grades of kanji arrive together; readings come with them because the words are already spoken
        th.Tr[i] = -5.5 + 5.5 * Math.ceil(m * 9) / 9 + (rng() < 0.08 ? 1.5 : 0) + 0.15 * normal(rng);
      }
      return finish(world, rng, { ...th, share, claim: { partial: 0.1, near: 0.1, strict: 0.02 } });
    },
  },
  examGap: {
    kanji: false,
    note: 'Crammed lists: beginner list and an advanced list, with a hole in the middle. Knowledge is not monotone in difficulty.',
    share: logitSpace(0.06, 0.55),
    make(world, rng, share) {
      const { N, lv } = world, T = new Float64Array(N);
      const hole = 3 + Math.floor(rng() * 2), depth = uniform(rng, 1.0, 2.2);
      for (let i = 0; i < N; i++) T[i] = lv[i] + (lv[i] === hole ? depth : 0) + (lv[i] === hole - 1 ? 0.4 * depth : 0) + 0.9 * heavy(rng) + rng();
      return finish(world, rng, { Tr: T, Tm: T, share, claim: { near: 0.05, strict: 0.05 } });
    },
  },
  loanwords: {
    kanji: true,
    note: 'English speaker in tech: understands nearly every katakana word, otherwise a beginner to intermediate.',
    share: logitSpace(0.05, 0.5),
    make(world, rng, share) {
      const q = uniform(rng, 0.7, 0.95), sp = spokenness(world, rng);
      const th = inputLearner(world, rng, { bonus: (i) => 0.3 * sp[i] });
      for (let i = 0; i < world.N; i++) if (world.isKata[i] && rng() < q) th.Tm[i] = -20;
      return finish(world, rng, { ...th, share });
    },
  },
  noLoanwords: {
    kanji: true,
    note: 'Knows no European language and avoids katakana: loanwords are the hardest words.',
    share: logitSpace(0.04, 0.85),
    make(world, rng, share) {
      const pen = uniform(rng, 1.0, 2.0), sp = spokenness(world, rng);
      const th = inputLearner(world, rng, { bonus: (i) => 0.3 * sp[i] - (world.isKata[i] ? pen : 0) });
      return finish(world, rng, { ...th, share });
    },
  },
  tiring: {
    kanji: true,
    note: 'Starts carefully, then gets careless and generous: slips rise from 1% to 20%, half-known words become 読めた.',
    share: logitSpace(0.04, 0.9),
    make(world, rng, share) {
      const sp = spokenness(world, rng), reg = uniform(rng, -0.3, 0.6);
      const th = inputLearner(world, rng, { bonus: (i) => reg * sp[i] });
      return finish(world, rng, { ...th, share, slip: (n) => 0.01 + 0.19 * Math.min(1, Math.max(0, (n - 15) / 45)), drift: { after: 25, claim: { partial: 0.6, near: 0.4, strict: 0 } } });
    },
  },
  chineseGenerous: {
    kanji: true,
    note: 'Reads Chinese, calls most meaning-only words 読めた, and taps carelessly.',
    share: logitSpace(0.02, 0.6),
    make(world, rng, share) {
      const th = inputLearner(world, rng, { keyNoise: 0.6, keyOffset: 0.5, sightOffset: 0.4 });
      for (let i = 0; i < world.N; i++) if (!world.isKana[i] && rng() < (world.origin[i] === 1 ? 0.9 : 0.65)) th.Tm[i] = -20;
      return finish(world, rng, { ...th, share, claim: { partial: uniform(rng, 0.75, 0.95), near: 0.1, strict: 0 }, slip: 0.05 });
    },
  },
  poorPrior: {
    kanji: false,
    note: 'The prior difficulty is badly wrong for this person: b shrunk, large shifts by origin, very noisy.',
    share: logitSpace(0.04, 0.9),
    make(world, rng, share) {
      const { N, b, bSd, origin, isKana } = world;
      const off = [0, 1, 2, 3].map(() => 1.5 * normal(rng)), kana = 1.2 * normal(rng), scale = uniform(rng, 0.3, 0.8), T = new Float64Array(N);
      for (let i = 0; i < N; i++) T[i] = (scale * b[i]) / bSd + off[origin[i]] + (isKana[i] ? kana : 0) + 1.2 * heavy(rng);
      return finish(world, rng, { Tr: T, Tm: T, share });
    },
  },
  novelReader: {
    kanji: true,
    note: 'Reads novels, hardly talks: literary and written words strong, conversation, katakana and one or two subjects weak.',
    share: logitSpace(0.1, 0.93),
    make(world, rng, share) {
      const sp = spokenness(world, rng, 0.7), t = topics(world, rng), weak = Math.floor(rng() * 12), strong = Math.floor(rng() * 12);
      const th = inputLearner(world, rng, {
        wordNoise: 0.7, keyOffset: 0.1, sightOffset: 0, guess: 0.5,
        bonus: (i) => -0.6 * sp[i] - (world.isKata[i] ? 0.7 : 0) + (t[i] === strong ? 0.9 : 0) - (t[i] === weak ? 1.0 : 0),
      });
      return finish(world, rng, { ...th, share, claim: { partial: 0.35, near: 0.2, strict: 0 } });
    },
  },
  contextGuesser: {
    kanji: true,
    note: 'Clever with context: guesses mostly words that are nearly known or whose kanji are familiar, hardly ever remote ones.',
    share: logitSpace(0.03, 0.85),
    make(world, rng, share) {
      const sp = spokenness(world, rng), th = inputLearner(world, rng, { bonus: (i) => 0.3 * sp[i], family: 0.4 });
      const T = Float64Array.from(th.Tr, (r, i) => Math.max(r, th.Tm[i])), s = Float64Array.from(T).sort();
      const V = s[Math.max(0, Math.round(share * world.N) - 1)], reach = uniform(rng, 0.6, 1.2);
      return finish(world, rng, { ...th, V, guess: uniform(rng, 2.5, 5), guessable: (i) => 2.2 * Math.exp(-Math.max(0, T[i] - V) / reach) });
    },
  },
  shape: {
    kanji: false,
    note: 'Difficulty follows frequency plus things the ratings do not hold: part of speech and length in kana, with personal sign and size.',
    share: logitSpace(0.03, 0.9),
    make(world, rng, share) {
      const byPos = new Map(), len = 0.35 * normal(rng), noise = uniform(rng, 0.5, 0.9), T = new Float64Array(world.N);
      for (let i = 0; i < world.N; i++) {
        const w = world.words[i];
        if (!byPos.has(w.pos)) byPos.set(w.pos, 0.6 * normal(rng));
        T[i] = -world.z[i] + byPos.get(w.pos) + len * Math.max(-2, Math.min(4, [...w.r].length - 4)) + noise * heavy(rng);
      }
      return finish(world, rng, { Tr: T, Tm: T, share });
    },
  },
};
