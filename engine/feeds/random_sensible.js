// Rival: the placeholder with luck instead of order. Due words in random order, new words drawn from all with P 0.2 to 0.6.
import { defineFeed } from './simple.js';
export const { createFeed, restoreFeed } = defineFeed({
  name: 'random_sensible',
  next(f) {
    if (f.n < 20) return [f.level(), 'level'];
    const due = f.due('random');
    if (due >= 0) return [due, 'review'];
    if (f.sinceLevel >= 3) return [f.level(), 'level'];
    return [f.fresh('random'), 'random'];
  },
});
