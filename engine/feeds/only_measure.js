// Rival: only level cards, nothing is ever taught or reviewed. Shows how good the live count can be.
import { defineFeed } from './simple.js';
export const { createFeed, restoreFeed } = defineFeed({ name: 'only_measure', teach: () => false, next: (f) => [f.level(), 'level'] });
