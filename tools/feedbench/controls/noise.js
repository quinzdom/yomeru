// CONTROL, not a rival: any word of the list, with no thought at all. Must lose to everything that teaches.
import { defineFeed } from '../../../engine/feeds/simple.js';
export const { createFeed, restoreFeed } = defineFeed({ name: 'noise', teach: () => false, next: (f) => [f.any(), 'random'] });
