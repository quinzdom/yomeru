import { ece, longestRun, mean, quantile, BINS } from './metrics.js';
import { EST_AT, FEED_AT, PRED_AT, SCORE_AT } from './harness.js';
import { COMPONENTS, composite } from './score.js';

const f = (x, d = 2) => (Number.isFinite(x) ? x.toFixed(d) : '-');
export function table(head, rows) {
  const w = head.map((h, i) => Math.max(h.length, ...rows.map((r) => String(r[i]).length)));
  const line = (r) => r.map((c, i) => (i ? String(c).padStart(w[i]) : String(c).padEnd(w[i]))).join('  ');
  return [line(head), ...rows.map(line)].join('\n');
}
const abs = (rows, g) => mean(rows.map((r) => Math.abs(g(r))));
export function pooledBins(rows, n, key) {
  const out = Array.from({ length: BINS }, () => [0, 0, 0]);
  for (const r of rows) {
    const b = r.pred[n][key], t = b.reduce((s, x) => s + x[0], 0) || 1;
    b.forEach((x, i) => { for (let k = 0; k < 3; k++) out[i][k] += x[k] / t; });
  }
  return out;
}
/** Smallest checkpoint from which on at least 80% of the learners are within `tol` points of the pool. */
export function questionsTo(rows, tol, share = 0.8) {
  let best = null;
  for (const n of [...EST_AT].reverse()) {
    if (mean(rows.map((r) => (Math.abs(r.est[n].err) <= tol ? 1 : 0))) >= share) best = n; else break;
  }
  return best === null ? '>60' : String(best);
}

export function report({ name, rows, refRows, failed, title, N }) {
  const out = [];
  const p = (s = '') => out.push(s);
  const types = [...new Set(rows.map((r) => r.type))];
  p(`== ${title}: ${name} | ${rows.length} learners, ${types.length} types, pool ${N}`);
  if (failed.length) p(`!! ${failed.length} runs FAILED, first: ${failed[0].type}/${failed[0].run} ${failed[0].error.split('\n').slice(0, 2).join(' ')}`);
  if (!rows.length) return out.join('\n');
  if (refRows) {
    const c = composite(rows, refRows);
    p(`\nCOMPOSITE ${f(c.score, 3)}   (Rasch baseline = 1.000, lower is better; mean of n = ${SCORE_AT.join(', ')})`);
    p(table(['component', 'weight', 'vs Rasch', 'mean of types', 'worst quarter', 'worst type'], Object.entries(COMPONENTS).map(([k, v]) =>
      [k, f(v.w), f(c.parts[k], 3), f(c.summary[k].mean, 3), f(c.summary[k].worst, 3), c.summary[k].worstType])));
  }
  p('\nBy number of questions (all learners). err, width in points of the pool or of text coverage; 90% intervals should hit 90%.');
  p(table(['n', '|err|', 'bias', '|log|', 'hit90', 'width', '|covErr|', 'covBias', 'covHit', 'covWidth', 'logloss', 'brier', 'front.ll', 'front.br', 'front.auc', 'ECE', 'front.ECE'],
    [0, 10, 20, 30, 40, 50, 60].map((n) => {
      const g = (k) => (r) => r.est[n][k], q = PRED_AT.includes(n);
      const m = (k) => (q ? f(mean(rows.map((r) => r.pred[n][k])), 3) : '');
      return [n, f(abs(rows, g('err')), 1), f(mean(rows.map(g('err'))), 1), f(abs(rows, g('logErr'))), f(100 * mean(rows.map(g('hit'))), 0), f(mean(rows.map(g('width'))), 1),
        f(abs(rows, g('covErr')), 1), f(mean(rows.map(g('covErr'))), 1), f(100 * mean(rows.map(g('covHit'))), 0), f(mean(rows.map(g('covWidth'))), 1),
        m('ll'), m('br'), m('fll'), m('fbr'), m('fauc'), q ? f(ece(pooledBins(rows, n, 'bins')), 3) : '', q ? f(ece(pooledBins(rows, n, 'fbins')), 3) : ''];
    })));
  p('\nBy learner type, after 40 questions. iso.* = best any function of b alone could do (fitted to the full truth).');
  p(table(['type', '|err|', 'bias', '|log|', 'hit90', 'width', '|covErr|', 'covBias', 'covHit', 'logloss', 'iso.ll', 'front.ll', 'iso.fll', 'front.auc', 'strictBias', 'n@5pt', 'n@3pt'],
    types.map((t) => {
      const R = rows.filter((r) => r.type === t), g = (k) => (r) => r.est[40][k], m = (k) => mean(R.map((r) => r.pred[40][k]));
      return [t, f(abs(R, g('err')), 1), f(mean(R.map(g('err'))), 1), f(abs(R, g('logErr'))), f(100 * mean(R.map(g('hit'))), 0), f(mean(R.map(g('width'))), 1),
        f(abs(R, g('covErr')), 1), f(mean(R.map(g('covErr'))), 1), f(100 * mean(R.map(g('covHit'))), 0), f(m('ll'), 3), f(mean(R.map((r) => r.iso.ll)), 3),
        f(m('fll'), 3), f(mean(R.map((r) => r.iso.fll)), 3), f(m('fauc'), 3), f(mean(R.map(g('strictErr'))), 1), questionsTo(R, 5), questionsTo(R, 3)];
    })));
  const split = [['built from kanji', rows.filter((r) => r.kanji)], ['not built from kanji', rows.filter((r) => !r.kanji)]].filter((x) => x[1].length);
  if (split.length > 1) {
    p('\nThe same, split by how the learners were made. A gain from kanji links counts only if the second line does not get worse.');
    p(table(['learners', 'n', '|err|', 'bias', 'hit90', '|covErr|', 'logloss', 'front.ll', 'front.auc'], split.map(([l, R]) => {
      const g = (k) => (r) => r.est[40][k], m = (k) => mean(R.map((r) => r.pred[40][k]));
      return [l, R.length, f(abs(R, g('err')), 1), f(mean(R.map(g('err'))), 1), f(100 * mean(R.map(g('hit'))), 0), f(abs(R, g('covErr')), 1), f(m('ll'), 3), f(m('fll'), 3), f(m('fauc'), 3)];
    })));
  }
  const late = EST_AT.filter((n) => n >= 20), always = (k) => 100 * mean(rows.map((r) => (late.every((n) => r.est[n][k]) ? 1 : 0)));
  const byType = types.map((t) => [t, 100 * mean(rows.filter((r) => r.type === t).flatMap((r) => [r.est[40].hit, r.est[60].hit]))]).sort((a, b) => a[1] - b[1]);
  p(`\nIntervals: the range holds the truth at every checkpoint from 20 to 60 for ${f(always('hit'), 0)}% of learners (count) and ${f(always('covHit'), 0)}% (coverage). Lowest hit rates by type at n=40/60: ${byType.slice(0, 4).map(([t, v]) => `${t} ${f(v, 0)}%`).join(', ')}.`);
  p(`\nQuestions until 80% of learners are within 5 points of the pool: ${questionsTo(rows, 5)}; within 3 points: ${questionsTo(rows, 3)}. Worst 10% of learners at n=40: |err| ${f(quantile(rows.map((r) => Math.abs(r.est[40].err)), 0.9), 1)}, at n=60: ${f(quantile(rows.map((r) => Math.abs(r.est[60].err)), 0.9), 1)}.`);
  const cal = (key) => pooledBins(rows, 40, key).map(([c, a, b]) => (c / rows.length < 0.0005 ? '-' : `${f(b / c)}`));
  p('\nCalibration after 40 questions, all learners weighted equally: share actually known in each predicted-probability bin.');
  p(table(['predicted', ...Array.from({ length: BINS }, (_, i) => `.${i}-${i === 9 ? '1' : '.' + (i + 1)}`)], [['all words', ...cal('bins')], ['frontier', ...cal('fbins')]]));
  const P40 = rows.map((r) => r.pred[40]);
  const n9 = P40.reduce((s, x) => s + x.n9, 0), k9 = P40.reduce((s, x) => s + x.k9, 0);
  p(`\nRecommendation proxy at n=40 (50 most useful words with predicted P 0.2-0.6): predicted ${f(mean(P40.map((x) => x.recP)))}, actually known ${f(mean(P40.map((x) => x.recY)))}, mean gap per learner ${f(mean(P40.map((x) => Math.abs(x.recP - x.recY))))}. Words called known (P > 0.9): ${f(100 * (k9 / n9), 1)}% really known.`);
  const st = rows.map((r) => r.stopAt ?? 60), never = rows.filter((r) => r.stopAt === null).length;
  p(`\nOwn stopping rule: mean ${f(mean(st), 1)} questions (min ${Math.min(...st)}, max ${Math.max(...st)}${never ? `, ${never} never stopped by 60` : ''}); at stop |err| ${f(abs(rows, (r) => r.stop.err), 1)}, |covErr| ${f(abs(rows, (r) => r.stop.covErr), 1)}, hit90 ${f(100 * mean(rows.map((r) => r.stop.hit)), 0)}, covHit ${f(100 * mean(rows.map((r) => r.stop.covHit)), 0)}.`);
  const zero = rows.filter((r) => r.T < 30), beg = rows.filter((r) => r.T >= 30 && r.share < 0.08), rest = rows.filter((r) => r.share >= 0.08);
  const fr = (R) => (R.length ? `longest run of failures mean ${f(mean(R.map((r) => r.failRun)), 1)}, worst ${Math.max(...R.map((r) => r.failRun))}; failed ${f(100 * mean(R.map((r) => r.failShare)), 0)}% of questions; first success at question ${f(mean(R.map((r) => r.firstYes ?? 60)), 1)}` : 'no learners');
  p(`\nHow it feels (up to the own stop):\n  know < 30 words (${zero.length}): ${zero.length ? `stopped after ${f(mean(zero.map((r) => r.stopAt ?? 60)), 0)} questions; estimate at stop ${f(mean(zero.map((r) => r.stop.known)), 0)} words, interval up to ${f(mean(zero.map((r) => r.stop.hi)), 0)}` : 'no learners'}\n  beginners, 30 words to 8% (${beg.length}): ${fr(beg)}\n  everyone else (${rest.length}): ${fr(rest)}\n  after a miss the next card is 読めた ${f(100 * mean(rows.map((r) => r.afterMiss)), 0)}% of the time; worst 20 cards in a row after the 15th: ${f(100 * mean(rows.map((r) => r.low20)), 0)}% 読めた on average (DESIGN.md wants 60% in the feed)`);
  const lv = rows.map((r) => [r.stop.level, r.share]);
  const g = gates(rows, failed);
  p(`\nGATES ${g.every((x) => x.ok) ? 'all passed' : 'FAILED'}: ${g.map((x) => `${x.ok ? 'ok' : 'FAIL'} ${x.label}`).join('; ')}.`);
  p(`\nLevel: rank correlation with the share known ${f(spearman(lv), 3)}; bands used ${[...new Set(rows.map((r) => r.stop.band))].sort().join('')}.`);
  const q = rows.flatMap((r) => r.qMs);
  p(`Speed (CPU time): next+answer median ${f(quantile(q, 0.5), 2)} ms, 95% ${f(quantile(q, 0.95), 2)} ms, max ${f(Math.max(...q), 1)} ms; estimate() ${f(mean(rows.map((r) => r.estMs)), 1)} ms; createTest median ${f(quantile(rows.map((r) => r.initMs), 0.5), 1)} ms, first ${f(Math.max(...rows.map((r) => r.initMs)), 0)} ms.`);
  return out.join('\n');
}

/** Minimum requirements, independent of the composite. Reasons in README.md. */
export function gates(rows, failed) {
  const beg = rows.filter((r) => r.T >= 30 && r.share < 0.08), q = rows.flatMap((r) => r.qMs);
  const hit = (n, k) => 100 * mean(rows.map((r) => r.est[n][k])), out = [];
  const add = (ok, label) => out.push({ ok, label });
  add(!failed.length, `${failed.length} failed runs`);
  add(quantile(q, 0.95) < 50, `95% of questions take ${f(quantile(q, 0.95), 1)} ms (< 50)`);
  for (const [k, l] of [['hit', 'count'], ['covHit', 'coverage']]) add(Math.min(hit(40, k), hit(60, k)) >= 80, `90% ${l} interval hits ${f(hit(40, k), 0)}% / ${f(hit(60, k), 0)}% at n=40/60 (>= 80)`);
  if (beg.length) add(mean(beg.map((r) => r.failRun)) <= 6, `beginners fail ${f(mean(beg.map((r) => r.failRun)), 1)} in a row (<= 6)`);
  return out;
}

/** Report for feed mode. */
export function feedReport({ name, rows, failed, cards, title }) {
  const out = [`== ${title}: ${name} | feed mode, ${cards} cards, ${rows.length} learners`];
  if (failed.length) out.push(`!! ${failed.length} runs FAILED, first: ${failed[0].type}/${failed[0].run} ${failed[0].error.split('\n').slice(0, 2).join(' ')}`);
  if (!rows.length) return out.join('\n');
  const at = FEED_AT.filter((n) => n <= cards), types = [...new Set(rows.map((r) => r.type))];
  const line = (R, n) => { const g = (k) => R.map((r) => r.est[n][k]); return [f(mean(g('err').map(Math.abs)), 1), f(mean(g('err')), 1), f(100 * mean(g('hit')), 0), f(mean(g('width')), 1), f(mean(g('covErr').map(Math.abs)), 1), f(mean(g('covErr')), 1), f(100 * mean(g('covHit')), 0), f(mean(R.map((r) => r.pred[n].ll)), 3), f(mean(R.map((r) => r.pred[n].fll)), 3)]; };
  const head = ['|err|', 'bias', 'hit90', 'width', '|covErr|', 'covBias', 'covHit', 'logloss', 'front.ll'];
  out.push(table(['cards', ...head], at.map((n) => [n, ...line(rows, n)])));
  const n = at.at(-1);
  out.push(`\nBy type after ${n} cards`, table(['type', ...head], types.map((t) => [t, ...line(rows.filter((r) => r.type === t), n)])));
  const biases = at.filter((k) => k > 20).map((k) => mean(rows.map((r) => r.est[k].err)));
  out.push(`\nFEED REQUIREMENT ${biases.every((b) => Math.abs(b) < 2) ? 'met' : 'NOT met'}: mean bias under 2 points at every checkpoint after 20 (largest ${f(biases.sort((a, b) => Math.abs(b) - Math.abs(a))[0], 1)}). 読めた ${f(100 * mean(rows.map((r) => r.yes)), 0)}% of cards. CPU time per own card at the end ${f(mean(rows.map((r) => r.msLast)), 1)} ms.`);
  return out.join('\n');
}

export function spearman(pairs) {
  const rk = (x) => { const ix = x.map((_, i) => i).sort((i, j) => x[i] - x[j]); const r = []; for (let i = 0; i < ix.length;) { let j = i; while (j < ix.length && x[ix[j]] === x[ix[i]]) j++; for (let k = i; k < j; k++) r[ix[k]] = (i + j - 1) / 2; i = j; } return r; };
  const a = rk(pairs.map((x) => x[0])), b = rk(pairs.map((x) => x[1])), ma = mean(a), mb = mean(b);
  let s = 0, sa = 0, sb = 0;
  for (let i = 0; i < a.length; i++) { s += (a[i] - ma) * (b[i] - mb); sa += (a[i] - ma) ** 2; sb += (b[i] - mb) ** 2; }
  return s / Math.sqrt(sa * sb);
}
export { longestRun };
