// CONTROL, not a rival: knows what the learner knows, how much they still remember and which words will stick. Repeats a word
// when its true recall falls to 0.92, else teaches the best unknown word: goal "words" looks mostly at how well a word will
// stick, goal "text" mostly at its share of text. Plain rules, not the best possible ones: they show that the judge rewards
// knowing the learner.
export function createFeed({ options }) {
  const { knows, memory, onset, p, strength, truthAt, lastSeen, position, time } = options.inside;
  const { goal = 'words', at = 0.92 } = options, words = goal === 'words';
  const worth = p.map((v, i) => (words ? v ** 0.2 * strength[i] : v * Math.sqrt(strength[i])));
  const order = Array.from(p, (_, i) => i).sort((a, b) => worth[b] - worth[a] || a - b);
  let head = 0, weak = [], scanned = -1, last = -1;
  const touched = [];
  const ready = (i) => i !== last && position() - lastSeen[i] > 5 && onset[i] > time() && knows(i, time()) < at;
  return {
    next() {
      const t = time();
      if (t - scanned > 0.02) { // a new session: look at everything once
        weak = []; scanned = t;
        for (const i of memory.keys()) if (onset[i] > t && knows(i, t) < at) weak.push(i);
        weak.sort((a, b) => worth[a] - worth[b] || a - b);
        touched.length = 0;
      } else scanned = t;
      let word = touched.find(ready) ?? -1;
      while (word < 0 && weak.length) { const i = weak.pop(); if (ready(i)) word = i; }
      while (word < 0 && head < order.length) { const i = order[head++]; if (onset[i] > t && !memory.has(i) && i !== last) word = i; }
      if (word < 0) word = (last + 1) % p.length;
      return { word, purpose: memory.has(word) ? 'review' : 'teach', p: knows(word, t) };
    },
    answer({ word }) { last = word; touched.push(word); if (touched.length > 60) touched.shift(); },
    undo: () => null,
    summary() { const T = truthAt(time()); return { known: T.claim, lo: T.claim, hi: T.claim, coverage: T.coverage, shown: true, learning: 0, due: weak.length }; },
    state: () => ({}),
  };
}
