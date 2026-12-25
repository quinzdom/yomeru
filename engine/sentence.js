// Which sentence to show a word in, and which of its other words need furigana.
//
// Pure functions: no storage, clock, network or global randomness. The sentences come from data/local/sentences.sqlite
// (built by tools/build_sentences.mjs). A `use` is one row of its table `use`, best joined with its row of `sent`:
//
//   select u.*, s.text, s.furi, s.chars, s.fragment, s.audio, s.src, s.ref, s.toks, s.adult
//   from use u join sent s on s.id = u.sent_id where u.word_id = ?
//
// Only sent_id, q and others are needed to choose; the other columns make the choice better when they are there.
// JSON columns may be given as text or already parsed.
//
// pKnow(id, b) -> 0..1, the chance that this person can read that word. For a word outside the list id is "" and b its
// estimated difficulty on the scale of words.json; return undefined if you cannot tell, and it is taken as unknown.

export const SENTENCE_DEFAULTS = Object.freeze({
  readable: 0.8,    // a word this likely to be known needs no furigana
  unknownCost: 0.9, // each word expected to be unknown divides a sentence's score by e^0.9 (2.5)
  easy: 0.5,        // a sentence with at most this many unknown words can be read; if there is one, no harder one is shown
  near: 0.25,       // when all are harder: only the easiest, and those within this many unknown words of it
  hard: 1,          // rather than one with more unknown words than this, the easy one shown last is shown again
  comfort: Object.freeze([8, 35]), // characters
  fragment: 0.4,    // a phrase, when a whole sentence is there as well
  reveal: "little", // which class to prefer: "little" when the card is a question, "clear" to show a missed word in use, "" for neither
  byClass: Object.freeze({ little: Object.freeze([1, 0.95, 0.75]), clear: Object.freeze([0.75, 0.92, 1]) }),
  spread: 12,       // how strongly better sentences are preferred; higher is stricter
  recent: Object.freeze([0, 0.5, 0.75, 0.9]), // the sentence shown last, the one before it, ...
});

const parse = (x, empty) => {
  if (Array.isArray(x)) return x;
  if (typeof x !== "string" || !x) return empty;
  try {
    const v = JSON.parse(x);
    return Array.isArray(v) ? v : empty;
  } catch {
    return empty;
  }
};

const clamp01 = (x) => (x > 0 ? (x < 1 ? x : 1) : 0);

function chance(pKnow, id, b) {
  if (typeof pKnow !== "function") return 0.5;
  const p = pKnow(id, b);
  return typeof p === "number" && p === p ? clamp01(p) : id ? 0.5 : 0;
}

/** The other words of a sentence: [{id, start, len, kind, b}], each word once per place. */
function otherWords(use) {
  const toks = parse(use.toks, null);
  if (!toks) return parse(use.others, []).map((id) => ({ id, start: -1, len: 0, kind: 0, b: undefined }));
  const out = [];
  for (const [start, len, id, kind, b] of toks) {
    if (start < use.start + use.len && start + len > use.start) continue; // the word itself
    if (kind === 4 || id === use.word_id) continue; // grammar and affixes; the same word again
    out.push({ id: id || "", start, len, kind, b });
  }
  return out;
}

/**
 * How well a sentence suits this person: 0..1, higher is better.
 * unknown: how many of the other words they are expected not to know.
 */
export function sentenceFit(use, pKnow, options = {}) {
  const o = { ...SENTENCE_DEFAULTS, ...options };
  const seen = new Set();
  let unknown = 0;
  for (const w of otherWords(use)) {
    const key = w.id || `${w.start}`;
    if (seen.has(key)) continue;
    seen.add(key);
    // A name hides little of the sense, whether or not it can be read.
    unknown += (1 - chance(pKnow, w.id, w.b)) * (w.kind === 3 ? 0.15 : 1);
  }
  const n = Number(use.chars) || (typeof use.text === "string" ? use.text.length : 0);
  const [lo, hi] = o.comfort;
  const length = !n ? 1 : n < lo ? 0.55 + (0.45 * n) / lo : n > hi ? Math.max(0.4, 1 - 0.022 * (n - hi)) : 1;
  const q = use.q === undefined || use.q === null ? 0.5 : clamp01(Number(use.q));
  const cls = (o.byClass[o.reveal] || [])[use.class] ?? 1; // 0 gives little away, 1 ordinary, 2 revealing
  const fit = Math.sqrt(q) * length * cls * Math.exp(-o.unknownCost * unknown) * (Number(use.fragment) ? o.fragment : 1);
  return { fit, unknown };
}

/**
 * Pick the sentence for one word.
 *   uses   rows for that word
 *   pKnow  see above; without it every other word counts as half known
 *   shown  sentence ids already shown for this word, oldest first (or one id); the last is avoided if there is another
 *   rng    generator from rng.js (or a function giving 0..1); without it the best sentence is always taken
 *   options  see SENTENCE_DEFAULTS; { reveal: "clear" } for showing a missed word with its answer
 * Returns a row of `uses`, or null when there is none.
 */
export function chooseSentence({ uses: all, pKnow, shown = [], rng = null, options = {} } = {}) {
  if (!Array.isArray(all) || !all.length) return null;
  const o = { ...SENTENCE_DEFAULTS, ...options };
  const past = Array.isArray(shown) ? shown : shown === null || shown === undefined ? [] : [shown];
  const back = new Map(); // sentence -> how many showings ago, 0 = last time
  for (let i = past.length - 1; i >= 0; i--) if (!back.has(String(past[i]))) back.set(String(past[i]), past.length - 1 - i);
  // The dictionary's own examples of the word (own) come first; once each was shown, all sentences take turns.
  const first = all.filter((u) => u.own && !back.has(String(u.sent_id))), uses = first.length ? first : all;
  const last = past.length ? String(past[past.length - 1]) : null;
  const fresh = uses.filter((u) => String(u.sent_id) !== last);
  const unknown = new Map(uses.map((u) => [u, sentenceFit(u, pKnow, o).unknown]));
  const again = uses.filter((u) => String(u.sent_id) === last);
  const least = (list) => Math.min(...list.map((u) => unknown.get(u)));
  const repeat = !fresh.length || (again.length > 0 && least(fresh) > o.hard && least(again) <= o.easy);
  const from = repeat ? again : fresh, limit = Math.max(o.easy, least(from) + o.near);
  const pool = from.filter((u) => unknown.get(u) <= limit);
  const score = pool.map((u) => {
    const ago = back.get(String(u.sent_id));
    const tired = ago === undefined || repeat ? 1 : o.recent[Math.min(ago, o.recent.length - 1)];
    return sentenceFit(u, pKnow, o).fit * tired;
  });
  let best = 0;
  for (let i = 1; i < pool.length; i++) if (score[i] > score[best]) best = i;
  if (!rng || !(score[best] > 0)) return pool[best];
  // Near-equal sentences take turns; clearly worse ones almost never appear.
  const weights = score.map((s) => (s > 0 ? Math.exp(o.spread * (s / score[best] - 1)) : 0));
  const total = weights.reduce((a, b) => a + b, 0);
  let x = (typeof rng === "function" ? rng() : rng.next()) * total;
  for (let i = 0; i < pool.length; i++) {
    x -= weights[i];
    if (x < 0) return pool[i];
  }
  return pool[best];
}

/**
 * Which other words of the sentence need furigana for this person: their ids, in the order they appear.
 * The word being tested is never among them.
 */
export function furiganaFor(use, pKnow, options = {}) {
  const o = { ...SENTENCE_DEFAULTS, ...options };
  const out = [];
  for (const w of otherWords(use)) {
    if (!w.id || w.id === use.word_id || out.includes(w.id)) continue;
    if (w.kind === 1 || chance(pKnow, w.id, w.b) < o.readable) out.push(w.id); // kind 1: written with other kanji than the list has
  }
  return out;
}

/**
 * The sentence ready to draw: [{text, ruby, target}], where ruby is "" when no furigana is to be shown.
 * Needs `text`, `furi` and `toks` of the sentence. Words outside the list get furigana unless pKnow says otherwise.
 * Kanji shared with the word being tested stay without furigana, since they would give its reading away.
 */
export function layoutFor(use, pKnow, options = {}) {
  const o = { ...SENTENCE_DEFAULTS, ...options };
  const furi = parse(use.furi, [[use.text ?? "", ""]]);
  const text = furi.map((x) => x[0]).join("");
  const end = use.start + use.len, own = text.slice(use.start, end);
  const help = new Map(); // place -> does this person need furigana there?
  for (const [start, len, id, kind, b] of parse(use.toks, [])) {
    const need = kind === 1 || chance(pKnow, id || "", b) < o.readable;
    for (let i = start; i < start + len; i++) help.set(i, need);
  }
  const out = [];
  let p = 0;
  for (const [surface, reading] of furi) {
    const a = p, b = p + surface.length;
    p = b;
    // cut kana segments at the edges of the marked word
    const cuts = reading ? [a, b] : [...new Set([a, Math.min(Math.max(use.start, a), b), Math.min(Math.max(end, a), b), b])];
    for (let i = 0; i + 1 < cuts.length; i++) {
      const s = cuts[i], e = cuts[i + 1], target = s < end && e > use.start;
      let ruby = "";
      if (reading && !target) {
        const leaks = own.includes(surface);
        if (!leaks && help.get(s) !== false) ruby = reading;
      }
      out.push({ text: text.slice(s, e), ruby, target });
    }
  }
  return out;
}
