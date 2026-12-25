// The simple rule of DESIGN.md: 20 level cards; then reviews that are due (recall at or below 0.85); then new words by
// text coverage among those with P 0.2 to 0.6. Every fourth first-time card is a level card. A level word that is missed
// is taught if P was at least 0.2, else it is parked for 30 days.
import { defineFeed } from './simple.js';
export const { createFeed, restoreFeed } = defineFeed({
  name: 'placeholder',
  next(f) {
    if (f.n < 20) return [f.level(), 'level'];
    const due = f.due('due');
    if (due >= 0) return [due, 'review'];
    if (f.sinceLevel >= 3) return [f.level(), 'level'];
    return [f.fresh('coverage'), 'teach'];
  },
});
