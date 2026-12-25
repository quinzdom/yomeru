// Turns the rows of run.js into tables: averages, the worst quarter of learners, paired comparisons with ranges, each memory law.
import { makeRng } from '../bench/rng.js';

const mean = (x) => (x.length ? x.reduce((a, b) => a + b, 0) / x.length : NaN);
/** Mean of the worst quarter: the lowest values, or the highest if less is better. */
export function worstQuarter(x, less = false) {
  const s = Float64Array.from(x).sort();
  if (less) s.reverse();
  return mean(Array.from(s.slice(0, Math.max(1, Math.round(s.length / 4)))));
}

/** key, heading, digits, how to read it from a life, less is better */
export const MEASURES = [
  ['words90', 'words kept', 0, (x) => x.words90],
  ['cov90', 'coverage kept', 2, (x) => x.coverage90],
  ['solid', 'solid words', 0, (x) => x.solid],
  ['words', 'words at end', 0, (x) => x.words],
  ['covHour', 'coverage/h', 2, (x) => x.covHour],
  ['quitters', 'kept, quitters', 0, (x) => x.stay * x.words90],
  ['pass', '読めた %', 0, (x) => 100 * x.pass],
  ['low', 'low runs %', 0, (x) => 100 * x.low, true],
  ['wasted', 'known cards %', 0, (x) => 100 * x.wastedKnown, true],
  ['lost', 'lost cards %', 1, (x) => 100 * x.wastedLost, true],
  ['early', 'too early %', 0, (x) => 100 * x.early, true],
  ['review', 'reviews %', 0, (x) => 100 * x.reviews],
  ['spaced', 'recall %', 0, (x) => (x.spacedPass === null ? null : 100 * x.spacedPass)],
  ['weak', 'weak after break', 0, (x) => (x.breaks.length ? Math.max(...x.breaks.map((b) => b.weak)) : null), true],
  ['due', 'feed says due', 0, (x) => (x.breaks.length ? Math.max(...x.breaks.map((b) => b.due)) : null), true],
  ['clear', 'days to clear', 1, (x) => (x.breaks.length ? mean(x.breaks.map((b) => b.clear)) : null), true],
  ['back', 'after/before', 2, (x) => { const b = x.breaks.filter((y) => y.kept !== undefined && y.had >= 5); return b.length ? mean(b.map((y) => y.kept)) : null; }],
  ['close', 'same <5 /100', 1, (x) => x.sameClose, true],
  ['alike', 'alike <5 /100', 1, (x) => x.alike, true],
];
const PRIMARY = ['words90', 'cov90'];
const width = (s) => [...s].reduce((a, c) => a + (c.codePointAt(0) > 0x2e7f ? 2 : 1), 0);
export const table = (head, rows) => {
  const all = [head, ...rows].map((r) => r.map(String)), w = head.map((_, j) => Math.max(...all.map((r) => width(r[j]))));
  return all.map((r) => r.map((c, j) => (j ? ' '.repeat(w[j] - width(c)) + c : c + ' '.repeat(w[j] - width(c)))).join('  ')).join('\n');
};
const num = (v, d) => (v === null || Number.isNaN(v) ? '-' : v.toFixed(d));

/** Ratio of totals, feed to reference, over the same learners, with a 90% range from drawing learners again. */
export function compare(a, b, seed = 'compare', draws = 2000) {
  const n = a.length, rng = makeRng(seed, n), ratio = (pick) => { let x = 0, y = 0; for (let k = 0; k < n; k++) { const i = pick(k); x += a[i]; y += b[i]; } return y > 0 ? x / y : NaN; };
  const r = Array.from({ length: draws }, () => ratio(() => Math.floor(rng() * n))).filter(Number.isFinite).sort((x, y) => x - y);
  return { ratio: ratio((k) => k), lo: r[Math.floor(0.05 * r.length)], hi: r[Math.floor(0.95 * r.length)] };
}

export function summarise(rows, labels, ref = labels[0]) {
  // A feed that fails for one learner is not judged at all: leaving out only that learner would reward failing at the right moment.
  const failed = rows.flatMap((r) => labels.filter((l) => r.feeds[l].failed).map((l) => `${l}: ${r.feeds[l].failed}`)), ok = rows, asked = ref;
  labels = labels.filter((l) => rows.every((r) => !r.feeds[l].failed));
  if (!labels.length) return { n: rows.length, failed, ref, laws: [], feeds: {}, labels };
  if (!labels.includes(ref)) ref = labels[0];
  const get = (l, f, rs = ok) => rs.map((r) => f(r.feeds[l]));
  const feeds = {}, laws = [...new Set(ok.map((r) => r.law))].sort();
  const cell = (key) => MEASURES.find((m) => m[0] === key)[3];
  for (const l of labels) {
    const F = (feeds[l] = { mean: {}, worst: {}, versus: {}, law: {}, count: [], ms: mean(get(l, (x) => x.ms)) });
    for (const [k, , , f, less] of MEASURES) { const v = get(l, f).filter((x) => x !== null); F.mean[k] = v.length ? mean(v) : null; F.worst[k] = v.length ? worstQuarter(v, less) : null; }
    for (const k of PRIMARY) {
      const a = get(l, cell(k)), b = get(ref, cell(k));
      F.versus[k] = { ...compare(a, b), won: mean(a.map((v, i) => (v > b[i] ? 1 : v === b[i] ? 0.5 : 0))), worst: Math.exp(worstQuarter(a.map((v, i) => Math.log((v + 1e-2 * (k === 'words90' ? 100 : 1)) / (b[i] + 1e-2 * (k === 'words90' ? 100 : 1)))))) };
    }
    for (const at of [20, 60, 200, 1000, 5000]) {
      const c = ok.map((r) => r.feeds[l].checkpoints.find((x) => x.at === at)).filter(Boolean);
      if (c.length) F.count.push({ at, n: c.length, off: mean(c.map((x) => Math.abs(x.err))), bias: mean(c.map((x) => x.err)), rel: mean(c.map((x) => Math.abs(x.logErr))), hit: mean(c.map((x) => x.hit)), width: mean(c.map((x) => x.width)), score: mean(c.map((x) => x.score)), truth: mean(c.map((x) => x.truthErr)), cov: mean(c.map((x) => Math.abs(x.covErr))), worst: worstQuarter(c.map((x) => Math.abs(x.err)), true) });
    }
  }
  // per memory law: share of what the best feed of this run (controls left out) reaches; a feed is as good as its worst law
  const fair = labels.filter((l) => !l.startsWith('control:'));
  for (const k of PRIMARY) for (const law of laws) {
    const rs = ok.filter((r) => r.law === law), m = Object.fromEntries(labels.map((l) => [l, mean(get(l, cell(k), rs))]));
    const best = Math.max(...(fair.length ? fair : labels).map((l) => m[l]));
    for (const l of labels) (feeds[l].law[k] ??= {})[law] = m[l] / best;
  }
  for (const l of labels) feeds[l].worstLaw = Object.fromEntries(PRIMARY.map((k) => [k, Math.min(...Object.values(feeds[l].law[k]))]));
  return { n: ok.length, failed, ref, ...(ref === asked ? {} : { refFailed: asked }), laws, feeds, labels };
}

export function print(s, stage) {
  const { labels, feeds, laws, ref } = s, out = [], L = (l) => l.replace('control:', '* ');
  const push = (title, head, rows) => out.push('', title, table(head, rows));
  if (s.failed.length) out.push(`FAILED LIVES (${s.failed.length}). A feed that fails once is not judged:`, ...s.failed.slice(0, 5).map((x) => '  ' + x));
  if (s.refFailed) out.push(`${s.refFailed} failed, so ${ref} is the reference`);
  if (!labels.length) return out.join('\n');
  const block = (from, to) => [['', ...MEASURES.slice(from, to).map((m) => m[1])], labels.map((l) => [L(l), ...MEASURES.slice(from, to).map(([k, , d]) => `${num(feeds[l].mean[k], d)} (${num(feeds[l].worst[k], d)})`)])];
  push(`${s.n} learners. Average (worst quarter). Kept = still known 90 days after stopping. * = control, not a rival`, ...block(0, 9));
  push('', ...block(9, MEASURES.length));
  push(`Against ${ref}, same learners: ratio [90% range], share of learners better off, ratio for the worst quarter`,
    ['', 'words kept', 'better', 'worst 1/4', 'coverage kept', 'better', 'worst 1/4'],
    labels.filter((l) => l !== ref).map((l) => [L(l), ...PRIMARY.flatMap((k) => { const v = feeds[l].versus[k]; return [`${num(v.ratio, 2)} [${num(v.lo, 2)}, ${num(v.hi, 2)}]`, `${num(100 * v.won, 0)}%`, num(v.worst, 2)]; })]));
  push('Each memory law: share of the best rival in this run. A feed is judged by its lowest value',
    ['', ...PRIMARY.flatMap((k) => [...laws.map((x) => `${k === 'cov90' ? 'cov ' : ''}${x}`), 'lowest'])],
    labels.map((l) => [L(l), ...PRIMARY.flatMap((k) => [...laws.map((x) => num(feeds[l].law[k][x], 2)), num(feeds[l].worstLaw[k], 2)])]));
  const ats = [...new Set(labels.flatMap((l) => feeds[l].count.map((c) => c.at)))].sort((a, b) => a - b);
  push('The live count after so many cards: average miss in % of the list (signed), share of 90% ranges that held the truth / their width in %',
    ['', ...ats], labels.map((l) => [L(l), ...ats.map((at) => { const c = feeds[l].count.find((x) => x.at === at); return c ? `${num(c.off, 1)} (${c.bias >= 0 ? '+' : ''}${num(c.bias, 1)}) ${num(100 * c.hit, 0)}%/${num(c.width, 0)}` : '-'; })]));
  push('The same as one number: width of the range + 20 x the distance by which it missed (lower is better)',
    ['', ...ats], labels.map((l) => [L(l), ...ats.map((at) => { const c = feeds[l].count.find((x) => x.at === at); return c ? num(c.score, 1) : '-'; })]));
  if (stage === 'screen') {
    const drop = labels.filter((l) => l !== ref && !l.startsWith('control:') && PRIMARY.every((k) => feeds[l].versus[k].hi < 0.95));
    out.push('', `QUICK SCREEN: it may drop a feed, never choose one. Clearly behind ${ref} on both main measures: ${drop.join(', ') || 'none'}.`);
  }
  return out.join('\n');
}
