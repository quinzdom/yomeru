// The feed of the app: the winner of the contest (DESIGN.md, "Settled by real learners").
// The opening: 10 level cards, then every second card is one until there were 25; words missed on them wait while they look
// too hard (P under judgeBelow) and are set aside if they still do at the end. Between and after: reviews that are due, the most frequent words first; then the one later check of words passed at
// first sight without being surely known; then new words by what they are worth per second. Every 20th first-time card is a
// level card, which keeps the estimate honest. Reviews: FSRS-7, no fixed steps; a word comes back the same day when its
// recall falls to `today`, later when it falls to `retention`. Tried and dropped, because nothing got better: a daily limit, easy cards
// after misses, more level cards, other orders, rarer words worth more, a personal memory pace, giving up on hard words.
import { defineFeed } from './simple.js';
export const { createFeed, restoreFeed } = defineFeed({
  name: 'main', real: true,
  defaults: { memory: 'fsrs7', today: 0.75, retention: 0.85, top: 0.9, teachFrom: 0.2, checkBelow: 0.7, checkDays: 25, start: 10, measure: 25, levelEvery: 20, judgeBelow: 0.3 },
  teach: (p, purpose, o) => purpose === 'teach' || p >= o.teachFrom,
  next(f) {
    const o = f.options;
    if (f.n < o.start || (f.levels < o.measure && !f.lastLevel)) return [f.level(), 'level'];
    const due = f.due('share');
    if (due >= 0) return [due, 'review'];
    const check = f.check();
    if (check >= 0) return [check, 'review'];
    if (f.sinceLevel >= o.levelEvery - 1) return [f.level(), 'level'];
    return [f.fresh('value'), 'teach'];
  },
});
