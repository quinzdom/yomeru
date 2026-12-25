// Rival: the placeholder without a single level card.
import { defineFeed } from './simple.js';
export const { createFeed, restoreFeed } = defineFeed({
  name: 'only_teach',
  next(f) {
    const due = f.due('due');
    return due >= 0 ? [due, 'review'] : [f.fresh('coverage'), 'teach'];
  },
});
