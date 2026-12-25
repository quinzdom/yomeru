// Loads a word list that follows DESIGN.md's words.json contract and derives the
// features the simulated learners are built from. Learners use frequency (z),
// kanji, readings and origin directly. Only a few of them look at the prior b.
import { readFileSync } from 'node:fs';

const KANJI = /[\u3400-\u9fff\uf900-\ufaff\u3005]|[\ud840-\ud87f][\udc00-\udfff]/gu;
const KATA = /^[\u30a0-\u30ffー・]+$/;

export const loadWords = (path) => parseWords(readFileSync(path, 'utf8'));

/** `trusted`: the same text was already checked in this process. */
export function parseWords(text, trusted = false) {
  const { words } = JSON.parse(text);
  if (trusted) return deepFreeze(words);
  const problems = checkContract(words);
  if (problems.length) throw new Error('words.json breaks the contract:\n  ' + problems.slice(0, 20).join('\n  '));
  return deepFreeze(words);
}

export function deepFreeze(words) {
  for (const w of words) {
    for (const v of Object.values(w)) if (v && typeof v === 'object') {
      for (const x of Object.values(v)) if (x && typeof x === 'object') Object.freeze(x);
      Object.freeze(v);
    }
    Object.freeze(w);
  }
  return Object.freeze(words);
}

export function checkContract(words) {
  const out = [];
  const bad = (i, m) => out.push(`word ${i}: ${m}`);
  if (!Array.isArray(words) || words.length < 100) return ['no word array'];
  const ids = new Set();
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (typeof w.id !== 'string' || ids.has(w.id)) bad(i, 'id missing or duplicate');
    ids.add(w.id);
    if (typeof w.w !== 'string' || !w.w) bad(i, 'w missing');
    if (typeof w.r !== 'string' || !w.r) bad(i, 'r missing');
    for (const k of ['z', 'p', 'b', 'bs']) if (!Number.isFinite(w[k])) bad(i, `${k} is not a finite number`);
    if (!(w.p >= 0)) bad(i, 'p < 0');
    if (!(w.bs > 0)) bad(i, 'bs <= 0');
    if (!Number.isInteger(w.lv) || w.lv < 1 || w.lv > 6) bad(i, 'lv not 1..6');
    if (!['wago', 'kango', 'gairaigo', 'mixed'].includes(w.origin)) bad(i, `origin ${w.origin}`);
    if (!Array.isArray(w.comps) || !Array.isArray(w.segs)) bad(i, 'comps/segs not arrays');
    if (w.x !== undefined) for (const [k, v] of Object.entries(w.x)) if (!Number.isFinite(v)) bad(i, `x.${k} is not a finite number`);
    if (i && !(w.rank > words[i - 1].rank)) bad(i, 'not sorted by rank');
    if (out.length > 200) break;
  }
  return out;
}

/** The same list without the separate ratings `x`, to measure what they are worth. */
export function withoutRatings(words) {
  return Object.freeze(words.map((w) => { const { x, ...rest } = w; return Object.freeze(rest); }));
}

/** The columns the harness itself needs: normalised p, the order by b, and the order by usefulness (p). */
export function buildColumns(words) {
  const N = words.length, b = Float64Array.from(words, (w) => w.b);
  let sumP = 0;
  for (const w of words) sumP += w.p;
  const p = Float64Array.from(words, (w) => w.p / sumP), ids = () => Array.from({ length: N }, (_, i) => i);
  return { N, p, byB: Int32Array.from(ids().sort((i, j) => b[i] - b[j] || i - j)), byP: Int32Array.from(ids().sort((i, j) => p[j] - p[i] || i - j)) };
}

const cache = new WeakMap();

export function buildWorld(words) {
  if (cache.has(words)) return cache.get(words);
  const N = words.length;
  const z = Float64Array.from(words, (w) => w.z);
  const b = Float64Array.from(words, (w) => w.b);
  const bs = Float64Array.from(words, (w) => w.bs);
  const lv = Uint8Array.from(words, (w) => w.lv);
  const { p, byB, byP } = buildColumns(words);

  const kanjiId = new Map(), keyId = new Map();
  const kanjiOf = new Array(N), keysOf = new Array(N);
  const isKana = new Uint8Array(N), isKata = new Uint8Array(N), unaligned = new Uint8Array(N);
  const origin = new Uint8Array(N); // 0 wago 1 kango 2 gairaigo 3 mixed
  const ORI = { wago: 0, kango: 1, gairaigo: 2, mixed: 3 };
  for (let i = 0; i < N; i++) {
    const w = words[i];
    origin[i] = ORI[w.origin];
    const ks = [...new Set((w.w.match(KANJI) || []).filter((c) => c !== '々'))];
    kanjiOf[i] = ks.map((c) => idOf(kanjiId, c));
    keysOf[i] = [...new Set(w.comps)].map((c) => idOf(keyId, c));
    isKana[i] = ks.length ? 0 : 1;
    isKata[i] = KATA.test(w.w) ? 1 : 0;
    // A kanji word whose readings do not split by kanji (熟字訓) must be learnt whole.
    unaligned[i] = ks.length && new Set(w.comps.map((c) => c.split(':')[0])).size < ks.length ? 1 : 0;
  }
  const K = kanjiId.size, R = keyId.size;
  const kanjiUse = new Float64Array(K), keyUse = new Float64Array(R);
  const keyKanji = new Int32Array(R).fill(-1);
  for (const [k, id] of keyId) keyKanji[id] = kanjiId.get([...k][0]) ?? -1;
  for (let i = 0; i < N; i++) {
    const f = 10 ** z[i];
    for (const k of kanjiOf[i]) kanjiUse[k] += f;
    for (const k of keysOf[i]) keyUse[k] += f;
  }
  const lk = kanjiUse.map((x) => Math.log10(Math.max(x, 1e-9)));
  const lkey = keyUse.map((x) => Math.log10(Math.max(x, 1e-9)));
  // share of the kanji's use that goes through this reading
  const keyShare = keyUse.map((x, r) => (keyKanji[r] >= 0 ? x / Math.max(kanjiUse[keyKanji[r]], 1e-9) : 1));

  const zMean = mean(z), zSd = sd(z), bMean = mean(b), bSd = sd(b);
  // b on the scale of z (higher = met earlier): the order a course or a teacher would bring the words in
  const taught = b.map((v) => zMean - ((v - bMean) * zSd) / bSd);
  const world = {
    taught, words, N, z, b, bs, lv, p, kanjiOf, keysOf, isKana, isKata, unaligned, origin,
    K, R, kanjiRankOrder: orderDesc(lk), lk, lkey, keyShare, keyKanji,
    byB, byP, zMean, zSd, bMean, bSd,
  };
  cache.set(words, world);
  return world;
}

function idOf(map, k) {
  let v = map.get(k);
  if (v === undefined) map.set(k, (v = map.size));
  return v;
}
function orderDesc(x) {
  const ix = Array.from(x, (_, i) => i).sort((i, j) => x[j] - x[i] || i - j);
  const r = new Int32Array(x.length);
  ix.forEach((i, n) => { r[i] = n; });
  return r;
}
export function mean(x) { let s = 0; for (const v of x) s += v; return x.length ? s / x.length : NaN; }
export function sd(x) { const m = mean(x); let s = 0; for (const v of x) s += (v - m) ** 2; return Math.sqrt(s / Math.max(1, x.length - 1)); }
