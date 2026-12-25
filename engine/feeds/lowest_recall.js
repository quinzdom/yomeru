// Rival: 20 level cards; then the weakest memory among due words (recall at or below 0.9); else the new word with the most
// text share per second of effort. No further level cards.
import { defineFeed } from './simple.js';
export const { createFeed, restoreFeed } = defineFeed({
  name: 'lowest_recall', retention: 0.9,
  next(f) {
    if (f.n < 20) return [f.level(), 'level'];
    const due = f.due('recall');
    if (due >= 0) return [due, 'review'];
    return [f.fresh('cost'), 'teach'];
  },
});
