// Three true memories, unlike each other. Nothing here is visible to a feed.
//   fsrs      FSRS-6 with the person's own 21 parameters: difficulty per word, strength grows most just before forgetting
//   halflife  recall halves every h days; a pass multiplies h, a miss takes its square root; no difficulty
//   power     (1 + t/T)^-a with the person's own forgetting speed a; growth depends on the lag, a miss keeps a third
//   fsrs7     FSRS-7 fitted to real learners' missed words, minutes and first nights included, with a personal pace: used when
//             asked for (--laws fsrs7). It needs none of the additions below (law.whole).
// A memory is a small object; the law owns s (and d). Times are in days; nights = study days passed since the last look.
// Repeating a word over and over on one day would multiply its strength without end in every law, so study() limits what one
// day can add. fading() is the extra loss of a word that has not yet been recalled after a night, the same in every law.
import { DEFAULT_PARAMS, PARAM_BOUNDS, PARAM_SPREAD, AGAIN, GOOD, nextMemory, recallProbability, initialMemory } from '../../engine/fsrs.js';
import * as FSRS7 from '../../engine/fsrs7.js';
import { normal } from '../bench/rng.js';

export const LAWS = ['fsrs', 'halflife', 'power'];
/** Number of the study day; a new one begins at 4 in the morning, as in engine/fsrs.js. */
export const studyDay = (t) => Math.floor(t - 4 / 24);

/** One look at a word at time t: the law changes the strength, but repeats within one day add at most P.memory.sameDayMax. */
export function study(law, m, t, passed, P) {
  if (law.whole) { law.update(m, Math.max(0, t - m.at), passed); m.at = t; return; }
  const nights = studyDay(t) - studyDay(m.at), before = m.s;
  if (nights > 0) m.cap = Infinity;
  else m.cap ??= before * P.memory.sameDayMax;
  law.update(m, Math.max(0, t - m.at), passed, nights);
  if (nights > 0 || !passed) m.cap = m.s * P.memory.sameDayMax;
  else m.s = Math.max(before, Math.min(m.s, m.cap));
  m.at = t;
}

/** Share left of a word not yet recalled after a night, on top of the law: less if its answer was only seen, never recalled. */
export function fading(m, t, P) {
  if (m.spaced) return 1;
  const half = (m.recalled ? P.memory.learnedHalfLife : P.memory.freshHalfLife) || Infinity;
  return (studyDay(t) > studyDay(m.at) ? 1 - P.memory.firstNightLoss : 1) * Math.pow(2, -Math.max(0, t - m.at) / half);
}

export function makeLaw(name, P, rng) {
  const person = Math.exp(P.memory.personSpread * normal(rng)), grow = Math.exp(P.memory.growthSpread * normal(rng));
  const speed = Math.exp(P.memory.powerSpeedSpread * normal(rng));
  if (name === 'fsrs') {
    const w = DEFAULT_PARAMS.map((v, i) => {
      const [lo, hi] = PARAM_BOUNDS[i], d = P.memory.fsrsSpread * PARAM_SPREAD[i] * normal(rng);
      return i < 4 ? v : Math.min(hi, Math.max(lo, v + d)); // first strengths come from person and word below
    });
    return {
      name, w,
      start: (strength, hard) => ({ s: w[0] * person * strength, d: Math.min(10, Math.max(1, initialMemory(AGAIN, w).d + hard)), at: 0 }),
      recall: (m, t) => recallProbability(t, m.s, w),
      update(m, t, passed, nights = Math.round(t)) { const x = nextMemory(m, passed ? GOOD : AGAIN, nights, w); m.s = x.s; m.d = x.d; },
    };
  }
  if (name === 'fsrs7') {
    const w = FSRS7.LEARNERS.map((v, i) => { const [lo, hi] = FSRS7.BOUNDS[i], d = P.memory.fsrsSpread * (i < 4 ? 0 : FSRS7.SIGMA[i]) * normal(rng); return Math.min(hi, Math.max(lo, v + d)); });
    const day = (t) => t / person; // a person's own pace
    return {
      name, w, whole: true,
      start: (strength, hard) => { const m = FSRS7.first(AGAIN, w); return { s: m.s * strength, ss: m.ss * strength, d: Math.min(10, Math.max(1, m.d + hard)), at: 0 }; },
      recall: (m, t) => FSRS7.recall(day(t), m, w),
      update(m, t, passed) { Object.assign(m, FSRS7.next(m, passed ? GOOD : AGAIN, day(t), w)); },
    };
  }
  if (name === 'halflife') {
    const h0 = P.memory.halfLife * person, G = P.memory.halfLifeGrowth * grow;
    return {
      name,
      start: (strength) => ({ s: Math.max(0.02, h0 * strength), at: 0 }),
      recall: (m, t) => Math.pow(2, -t / m.s),
      update(m, t, passed) {
        const lost = 1 - Math.pow(2, -t / m.s);
        m.s = passed ? Math.max(m.s, Math.min(3650, m.s * (1 + G * Math.min(1.6, Math.sqrt(lost / 0.15))))) : Math.max(0.02, Math.min(m.s, Math.sqrt(m.s)));
      },
    };
  }
  if (name === 'power') {
    const T0 = P.memory.powerScale * person, a = Math.min(1.5, P.memory.powerSpeed * speed), A = P.memory.powerGrowth * grow;
    return {
      name,
      start: (strength) => ({ s: Math.max(0.01, T0 * strength), at: 0 }),
      recall: (m, t) => Math.pow(1 + t / m.s, -a),
      update(m, t, passed) { m.s = passed ? Math.max(m.s, Math.min(36500, m.s * (1 + A * Math.min(2, Math.pow(t / m.s, 0.4))))) : Math.max(0.01, m.s * 0.35); },
    };
  }
  throw new Error(`no memory law ${name}`);
}
