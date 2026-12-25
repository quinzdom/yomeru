// Writes a synthetic word list with the same contract as data/build/words.json,
// for developing the benchmark before the real list exists. Not for judging.
//   node tools/bench/synth_words.js <out.json> [count] [x]      x: also write made-up rating columns x = { t, g, kg, kf, z }
import { writeFileSync } from 'node:fs';
import { makeRng, normal } from './rng.js';

const [, , out, count = '18000', withX] = process.argv;
if (!out) { console.error('usage: synth_words.js <out.json> [count]'); process.exit(1); }
const rng = makeRng('synthetic words');
const N = Number(count);
const MORA = 'あいうえおかきくけこさしすせそたちつてとなにぬねのはひふへほまみむめもやゆよらりるれろわん'.split('');
const mora = (n) => Array.from({ length: n }, () => MORA[Math.floor(rng() * MORA.length)]).join('');
const kata = (s) => [...s].map((c) => String.fromCharCode(c.charCodeAt(0) + 0x60)).join('');
const kanji = Array.from({ length: 2600 }, (_, i) => ({
  c: String.fromCharCode(0x4e00 + i * 7), on: [kata(mora(2)), kata(mora(2))], kun: [mora(2), mora(3)],
}));
const pickKanji = () => Math.min(2599, Math.floor(2600 * rng() ** 2.6));
const seen = new Set(), raw = [];
while (raw.length < N) {
  const u = rng();
  let w, r, comps = [], segs = [], origin, kr = 0;
  if (u < 0.5) {
    const ks = Array.from({ length: rng() < 0.85 ? 2 : 3 }, pickKanji);
    segs = ks.map((k) => [kanji[k].c, (kanji[k].on[rng() < 0.85 ? 0 : 1])]);
    w = segs.map((s) => s[0]).join(''); r = segs.map((s) => s[1]).join('');
    comps = [...new Set(segs.map((s) => `${s[0]}:${s[1]}`))]; origin = 'kango'; kr = Math.max(...ks);
  } else if (u < 0.75) {
    const k = pickKanji(), rd = kanji[k].kun[rng() < 0.7 ? 0 : 1], tail = mora(1 + Math.floor(rng() * 2));
    segs = [[kanji[k].c, rd], [tail, tail]]; w = kanji[k].c + tail; r = rd + tail;
    comps = [`${kanji[k].c}:${rd}`]; origin = 'wago'; kr = k;
  } else if (u < 0.88) { r = w = mora(3 + Math.floor(rng() * 2)); segs = [[w, w]]; origin = 'wago'; }
  else { r = w = kata(mora(3 + Math.floor(rng() * 3))); segs = [[w, w]]; origin = 'gairaigo'; }
  if (seen.has(w)) continue;
  seen.add(w);
  raw.push({ w, r, comps, segs, origin, kr });
}
raw.forEach((x) => { x.s = rng() + x.kr / 6000; });
raw.sort((a, b) => a.s - b.s);
const words = raw.map((x, i) => {
  const z = 6.2 - 1.05 * Math.log10(i + 3) + 0.05 * normal(rng) - (i > N / 2 ? (i - N / 2) / N : 0);
  return { ...x, z };
}).sort((a, b) => b.z - a.z);
const bRaw = words.map((x) => -1.5 * x.z + 0.9 * (x.kr / 1000) + (x.origin === 'kango' ? 0.4 : 0));
const m = bRaw.reduce((a, c) => a + c, 0) / N;
const order = bRaw.map((v, i) => [v, i]).sort((a, c) => a[0] - c[0]);
const lv = new Array(N);
order.forEach(([, i], n) => { lv[i] = 1 + Math.min(5, Math.floor((6 * n) / N)); });
const res = words.map((x, i) => ({
  id: `${1000000 + i}|${x.w}`, w: x.w, r: x.r, rs: [], z: +x.z.toFixed(2), p: 10 ** (x.z - 9), rank: i + 1,
  origin: x.origin, segs: x.segs, comps: x.comps, b: +(bRaw[i] - m).toFixed(3), bs: 1, lv: lv[i], pos: 'n',
}));
if (withX === 'x') { // noisy views of the same difficulty, drawn after everything else so that the list itself is unchanged
  const col = (v, sd) => +(0.8 * v + sd * normal(rng)).toFixed(3);
  for (const w of res) w.x = { t: col(w.b, 0.6), g: col(w.b, 0.8), kg: col(w.b, 1), kf: col(w.b, 1), z: +(-0.8 * (w.z - 3)).toFixed(3) };
}
writeFileSync(out, JSON.stringify({ meta: { synthetic: true }, words: res }));
console.log(`${N} synthetic words -> ${out}`);
