// A second calculation of the main measures. From the card log of ten lives with two feeds it works out again, with formulas
// written separately from memory.js, life.js and engine/fsrs.js, what is kept 90 days after stopping, the time used, the runs
// of misses and the cards on known words. Only the drawing of the person (makePerson) and their luck are shared.
//   node --test tools/feedbench/recompute.test.js        a few seconds
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { makeRng, normal } from '../bench/rng.js';
import { buildWorld } from '../bench/world.js';
import * as fast from './ability_fast.js';
import { EPOCH, live, makePerson } from './life.js';
import { loadParams, loadPool, plan } from './run.js';

const P = loadParams(), words = loadPool(fileURLToPath(new URL('../../data/build/words.json', import.meta.url)), 4000), world = buildWorld(words), M = P.memory, clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const psum = words.reduce((a, w) => a + w.p, 0);
// FSRS-6 written from the published formulas
const frec = (t, S, w) => { const d = -w[20], f = 0.9 ** (1 / d) - 1; return (1 + f * t / S) ** d; };
const D0 = (g, w) => w[4] - Math.exp(w[5] * (g - 1)) + 1;
const fnext = (S, D, ok, n, w) => {
  const g = ok ? 3 : 1, nd = clamp(w[7] * D0(4, w) + (1 - w[7]) * (D + (-w[6] * (g - 3)) * (10 - D) / 9), 1, 10);
  if (n === 0) { let inc = Math.exp(w[17] * (g - 3 + w[18])) * S ** -w[19]; if (ok) inc = Math.max(1, inc); return [Math.max(0.001, S * inc), nd]; }
  const r = frec(n, S, w);
  if (ok) return [S * (1 + Math.exp(w[8]) * (11 - D) * S ** -w[9] * (Math.exp(w[10] * (1 - r)) - 1)), nd];
  return [Math.max(0.001, Math.min(w[11] * D ** -w[12] * ((S + 1) ** w[13] - 1) * Math.exp(w[14] * (1 - r)), S / Math.exp(w[17] * w[18]))), nd];
};
for (const name of ['placeholder', 'two_phase']) test(`ten lives with ${name}, calculated twice`, async () => {
  const feed = await import(`../../engine/feeds/${name}.js`);
for (const who of plan({ learners: 10, seed: 'recompute' })) {
  const x = makePerson(world, P, { ...who, stage: 'final', days: 90 }), o = live(feed, world, x, P, { estimator: fast, keepLog: true });
  const g = makeRng(x.seed, 'memory'), person = Math.exp(M.personSpread * normal(g)), grow = Math.exp(M.growthSpread * normal(g)), speed = Math.exp(M.powerSpeedSpread * normal(g));
  const law = who.law, w = x.law.w, a = Math.min(1.5, M.powerSpeed * speed), U = x.luck, on = x.onset.slice(), alone = x.onset, kin = new Map(), mem = new Map(), n = new Map(), gifts = [];
  const rec = (m, t) => { const lag = t - m.at, night = Math.floor(t - 1 / 6) > Math.floor(m.at - 1 / 6);
    const base = law === 'fsrs' ? frec(lag, m.S, w) : law === 'halflife' ? 0.5 ** (lag / m.S) : (1 + lag / m.S) ** -a;
    return base * (m.stuck ? 1 : M.notTaken) * (m.nights ? 1 : (night ? 1 - M.firstNightLoss : 1) * 0.5 ** (lag / (m.rec ? M.learnedHalfLife : M.freshHalfLife))); };
  let start = EPOCH, secs = 0, knew = 0, k = 0;
  for (const [i, says, , end] of o.log) {
    k++; const look = n.get(i) ?? 0; n.set(i, look + 1);
    const mid = !says ? P.seconds.miss : look ? P.seconds.reviewPass : P.seconds.firstPass, z = Math.sqrt(-2 * Math.log(U(i, look, 5))) * Math.cos(2 * Math.PI * U(i, look, 6));
    const sec = Math.min(90, x.seconds * mid * Math.exp(P.seconds.spread * z)); secs += sec; const t = (end - sec * 1000 - EPOCH) / 86400000;
    if (on[i] <= t) { if (k > 20) knew++; continue; }
    let m = mem.get(i);
    if (!m) { const s = x.strength[i] * Math.exp(P.outside.kinBoost * Math.min(3, kin.get(i) ?? 0));
      m = law === 'fsrs' ? { S: w[0] * person * s, D: clamp(clamp(D0(1, w), 1, 10) + x.hard[i], 1, 10) } : law === 'halflife' ? { S: Math.max(0.02, M.halfLife * person * s) } : { S: Math.max(0.01, M.powerScale * person * s) };
      Object.assign(m, { at: t, stuck: U(i, look, 3) >= M.stepMiss, nights: 0, rec: false, top: m.S * M.sameDayMax }); mem.set(i, m); continue; }
    const ok = U(i, look, 4) < rec(m, t), nights = Math.floor(t - 1 / 6) - Math.floor(m.at - 1 / 6), lag = t - m.at, old = m.S;
    if (law === 'fsrs') [m.S, m.D] = fnext(m.S, m.D, ok, nights, w);
    else if (law === 'halflife') m.S = ok ? m.S * (1 + M.halfLifeGrowth * grow * Math.min(1.6, Math.sqrt((1 - 0.5 ** (lag / m.S)) / 0.15))) : Math.max(0.02, Math.min(m.S, Math.sqrt(m.S)));
    else m.S = ok ? m.S * (1 + M.powerGrowth * grow * Math.min(2, (lag / m.S) ** 0.4)) : Math.max(0.01, 0.35 * m.S);
    if (law === 'halflife') m.S = Math.min(3650, m.S);
    if (nights || !ok) m.top = m.S * M.sameDayMax; else m.S = Math.max(old, Math.min(m.S, m.top));
    m.stuck = ok || U(i, look, 3) >= (m.nights ? M.stepMissRelearn : M.stepMiss); m.rec = ok; m.at = t;
    if (ok && nights && ++m.nights === 1) { const ks = world.keysOf[i], rel = (q) => { const l = []; for (let j = 0; j < 4000; j++) if (world.keysOf[j].includes(q)) l.push(j); return l; };
      for (const q of ks) { const l = rel(q); if (l.length <= 200) for (const j of l) if (j !== i) kin.set(j, (kin.get(j) ?? 0) + 1); }
      if (ks.length && U(i, 0, 7) < P.outside.transfer) { const l = rel(ks[Math.floor(U(i, 0, 8) * ks.length)]), j = l[Math.floor(U(i, 0, 9) * l.length)]; if (j !== i && on[j] > t) { on[j] = t; gifts.push(j); } } }
  }
  let kept = 0, cov = 0; for (const [i, m] of mem) if (on[i] > 90) { const r = rec(m, 180); kept += r; cov += r * words[i].p / psum; } for (const j of gifts) if (alone[j] > 90) { kept++; cov += words[j].p / psum; }
  const y = o.log.map((v) => v[1]); let low = 0, c = 0; for (let e = 34; e < y.length; e++) { c++; if (y.slice(e - 19, e + 1).filter(Boolean).length < 12) low++; }
  const mine = { words90: kept, coverage90: 100 * cov, low: c ? low / c : 0, hours: secs / 3600, wastedKnown: knew / k };
  for (const [key, v] of Object.entries(mine)) assert.ok(Math.abs(v - o[key]) < 1e-6, `${who.type}, ${law}, ${key}: ${v} against ${o[key]}`);
} });
