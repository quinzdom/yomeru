// Rival: the obvious two-phase app. 60 questions, then the list from the top (skipping P above 0.9), 10 new words a day,
// FSRS at 0.9, every due review first. When the day's 10 words are in, it reviews ahead. Misses in the test are not taught.
import { defineFeed } from './simple.js';
export const { createFeed, restoreFeed } = defineFeed({
  name: 'two_phase', retention: 0.9,
  teach: (p, purpose) => purpose !== 'level',
  next(f) {
    if (f.n < 60) return [f.level(), 'level'];
    const due = f.due('due');
    if (due >= 0) return [due, 'review'];
    if (f.newToday < 10) return [f.fresh('rank'), 'teach'];
    return [f.ahead(), 'review'];
  },
});
