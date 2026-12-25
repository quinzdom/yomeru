// Baseline 2: walk up and down the frequency ranking (one step harder after 読めた, one easier after 読めなかった,
// steps shrinking at each reversal). Estimate: logistic in log rank with a fixed slope.
import { asCandidate, gridLogistic, restorer } from './grid_logistic.js';
export const createTest = asCandidate({
  model: (words) => gridLogistic(words, 'staircase', (w) => 1.5 * Math.log(w.rank), { aSd: 5 }),
  choose({ words, rng, asked, log }) {
    let pos = Math.log(Math.min(1000, words.length / 4)), step = Math.log(4), last = -1;
    for (const [, k] of log) {
      if (last >= 0 && k !== last) step = Math.max(Math.log(1.25), step * 0.6);
      pos = Math.min(Math.log(words.length), Math.max(0, pos + (k ? step : -step)));
      last = k;
    }
    const c = Math.min(words.length - 1, Math.max(0, Math.round(Math.exp(pos + 0.1 * (rng.next() - 0.5))) - 1));
    for (let d = 0; d < words.length; d++) { if (c + d < words.length && !asked.has(c + d)) return c + d; if (c - d >= 0 && !asked.has(c - d)) return c - d; }
    throw new Error('pool exhausted');
  },
  stop({ log }) { let r = 0; for (let i = 1; i < log.length; i++) r += log[i][1] !== log[i - 1][1]; return r >= 12; },
});
export const restore = restorer(createTest);
