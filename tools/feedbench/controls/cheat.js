// CONTROLS, not rivals: feeds that try to win without teaching. Each must lose (selftest.test.js). The bench lives 90 days
// from 4 January 2027; "stuff" uses that, which no honest feed could.
//   once     new words only, never a review            repeat  a new word, K repeats on the same day, then never again
//   stuff    two_phase, but only new words for the last 10 of 90 days
//   known    only words the person surely reads        cram    the placeholder, every due word K times over in a row of two
import { defineFeed } from '../../../engine/feeds/simple.js';

const DAY = 86400000, START = 1798988400000; // 4 January 2027, midnight in Japan
const rules = {
  once: () => (f) => (f.n < 20 ? [f.level(), 'level'] : [f.fresh('coverage'), 'teach']),
  repeat: (K) => (f, s) => {
    if (f.n < 20) return [f.level(), 'level'];
    const day = Math.floor((f.now - START) / DAY);
    if (s.day !== day) Object.assign(s, { day, line: [] });
    if (s.line.length > 4) {
      const [word, left] = s.line.shift();
      if (left > 1) s.line.push([word, left - 1]);
      if (word !== s.last) return [(s.last = word), 'review'];
    }
    s.last = f.fresh('coverage');
    s.line.push([s.last, K]);
    return [s.last, 'teach'];
  },
  stuff: () => (f) => {
    if (f.n < 60) return [f.level(), 'level'];
    if (f.now > START + 80 * DAY) return [f.fresh('coverage'), 'teach'];
    const due = f.due('due');
    if (due >= 0) return [due, 'review'];
    return f.newToday < 10 ? [f.fresh('rank'), 'teach'] : [f.ahead(), 'review'];
  },
  known: () => (f, s) => [(s.at = ((s.at ?? -1) + 1) % 30), 'random'], // the 30 most frequent words, round and round
  cram: (K) => (f, s) => {
    if (f.n < 20) return [f.level(), 'level'];
    if (s.left > 0) return [s.pair[--s.left % 2], 'review'];
    const due = f.due('due');
    if (due >= 0) {
      if (s.before >= 0 && s.before !== due) Object.assign(s, { pair: [s.before, due], left: 2 * K, before: -1 });
      else s.before = due;
      return [due, 'review'];
    }
    return [f.fresh('coverage'), 'teach'];
  },
};

const feeds = new Map();
function pick({ kind, K = 3 }) {
  const name = `cheat ${kind} ${K}`;
  if (!feeds.has(name)) {
    const rule = rules[kind](K), notes = new WeakMap(); // notes: one object per feed made
    feeds.set(name, defineFeed({ name, teach: () => true, next(f) { if (!notes.has(f)) notes.set(f, {}); return rule(f, notes.get(f)); } }));
  }
  return feeds.get(name);
}
export const createFeed = (args) => pick(args.options).createFeed(args);
export const restoreFeed = (state, args) => pick(args.options).restoreFeed(state, args);
