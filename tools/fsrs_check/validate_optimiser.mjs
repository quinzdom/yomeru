// Does optimise() help learners whose true memory parameters are known?
//
// Each simulated learner gets their own true parameters, studies for a while
// under the default schedule, and is then fitted. Judged on NEW cards of the
// same learner by comparing predicted with true recall probabilities, so luck
// in the answers does not blur the result.
//
// Usage: node validate_optimiser.mjs [learners=40] [salt=report] [days=14,21,30,45,90,365] [exportDir]
// `salt` picks another set of simulated learners. With exportDir, the logs are
// written to items.json for anki_fit.py, and if its results are there as
// fitted-<version>.json they are judged in the same way.
import { writeFileSync, readFileSync, existsSync } from "node:fs";
import { DEFAULT_PARAMS, PARAM_BOUNDS, PARAM_SPREAD, simulateRetention, optimise, OPTIMISE_DEFAULTS, fitParams, predictRecall } from "../../engine/fsrs.js";
import { createRng } from "../../engine/rng.js";

const learners = Number(process.argv[2] ?? 40), salt = process.argv[3] ?? "report";
const spans = (process.argv[4] ?? "14,21,30,45,90,365").split(",").map(Number), dir = process.argv[5];

/** True parameters: the defaults plus person-to-person spread times `scale`. */
export function drawParams(rng, scale) {
  const w = DEFAULT_PARAMS.map((x, i) => {
    const [lo, hi] = PARAM_BOUNDS[i];
    for (;;) {
      const z = scale * PARAM_SPREAD[i] * rng.normal();
      const v = i < 4 ? x * Math.exp(z) : x + z;
      if (v >= lo && v <= hi) return v;
      if (scale === 0) return x;
    }
  });
  const first = w.slice(0, 4).sort((a, b) => a - b);
  return [...first, ...w.slice(4)];
}

// Worlds. "misfit": every card has a hidden strength of its own and 3% of
// answers are slips, so no FSRS parameters are right.
const WORLDS = [
  { name: "typical spread", scale: 1 },
  { name: "half spread", scale: 0.5 },
  { name: "exactly default", scale: 0 },
  { name: "misfit", scale: 0.5, misfit: true },
];
const LENGTHS = spans.map((days) => ({ days, newPerDay: 10 }));

const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
const median = (a) => a.slice().sort((x, y) => x - y)[a.length >> 1];
const cross = (p, q) => -(p * Math.log(q) + (1 - p) * Math.log(1 - q));

/** Error of `params` against true recall on the learner's own new cards. */
function judge(test, truthP, params) {
  let se = 0, excess = 0;
  predictRecall(test, params).forEach(({ p }, i) => {
    const t = truthP[i];
    se += (p - t) ** 2;
    excess += cross(t, Math.min(1 - 1e-6, Math.max(1e-6, p))) - cross(t, t);
  });
  return { rmse: Math.sqrt(se / truthP.length), excess: excess / truthP.length };
}

const exported = [], rows = [], gates = [];
for (const world of WORLDS) {
  for (const length of LENGTHS) {
    const out = [];
    for (let k = 0; k < learners; k++) {
      const rng = createRng([salt, world.name, k]);
      const trueParams = drawParams(rng, world.scale);
      const truthP = [];
      const make = (seed, keep, days) => simulateRetention({
        ...length, days, params: DEFAULT_PARAMS, trueParams, seed, keepLog: true,
        recall: (gap, m, id) => {
          const f = 0.9 ** (-1 / trueParams[20]) - 1;
          const s = world.misfit ? m.s * Math.exp(0.6 * createRng([seed, id]).normal()) : m.s;
          const p = (1 + (f * gap) / s) ** -trueParams[20] * (world.misfit ? 0.97 : 1);
          const q = Math.min(1 - 1e-6, Math.max(1e-6, p));
          if (keep) truthP.push([id, q]);
          return q;
        },
      }).log;
      const log = make(`${salt} train${k}`, false, length.days);
      const test = make(`${salt} test${k}`, true, 180);
      // predictRecall() goes card by card; put the true values in that order.
      const per = new Map();
      for (const [id, p] of truthP) (per.get(id) ?? per.set(id, []).get(id)).push(p);
      const order = [...new Set(test.map((e) => e.id))].flatMap((id) => per.get(id) ?? []);
      const result = optimise(log, { minReviews: 50, minLapses: 5, minZ: -Infinity });
      const free = fitParams(log).params;
      const r = {
        reviews: result.reviews, lapses: result.lapses, z: result.heldOut?.z ?? -Infinity, gain: result.heldOut?.gain ?? 0,
        base: judge(test, order, DEFAULT_PARAMS), free: judge(test, order, free),
      };
      // What optimise() returns with its real settings: the fit or the defaults.
      const O = OPTIMISE_DEFAULTS;
      r.accepted = r.reviews >= O.minReviews && r.lapses >= O.minLapses && r.gain > 0 && r.z >= O.minZ;
      r.final = r.accepted ? r.free : r.base;
      const name = `${world.name}|${length.days}|${k}`.replaceAll(" ", "_");
      if (dir) {
        exported.push({ name, items: historyItems(log) });
        for (const v of ["25.09.4", "26.09.2"]) {
          const f = `${dir}/fitted-${v}.json`;
          if (existsSync(f)) { const w = JSON.parse(readFileSync(f, "utf8"))[name]; if (w) (r.anki ??= {})[v] = judge(test, order, clip(w)); }
        }
      }
      out.push(r);
    }
    const col = (f) => mean(out.map(f));
    rows.push({
      world: world.name, days: length.days, reviews: Math.round(median(out.map((r) => r.reviews))),
      accepted: `${out.filter((r) => r.accepted).length}/${learners}`,
      "rmse default": +col((r) => r.base.rmse).toFixed(4), "rmse fit": +col((r) => r.free.rmse).toFixed(4), "rmse returned": +col((r) => r.final.rmse).toFixed(4),
      "excess loss default": +col((r) => r.base.excess).toFixed(4), fit: +col((r) => r.free.excess).toFixed(4), returned: +col((r) => r.final.excess).toFixed(4),
      "worse than default": out.filter((r) => r.accepted && r.final.excess > r.base.excess).length,
      ...(out[0].anki ? Object.fromEntries(Object.keys(out[0].anki).map((v) => [`Anki ${v}`, +col((r) => r.anki[v].excess).toFixed(4)])) : {}),
      ...(out[0].anki ? Object.fromEntries(Object.keys(out[0].anki).map((v) => [`rmse ${v}`, +col((r) => r.anki[v].rmse).toFixed(4)])) : {}),
    });
    for (const z of [0, 0.5, 1, 1.28, 1.645, 2, 2.5]) {
      const ok = out.map((r) => r.gain > 0 && r.z >= z);
      gates.push({ world: world.name, days: length.days, z, accepted: ok.filter(Boolean).length, excess: +mean(out.map((r, i) => (ok[i] ? r.free : r.base).excess)).toFixed(5), harmed: out.filter((r, i) => ok[i] && r.free.excess > r.base.excess).length });
    }
    console.error(JSON.stringify(rows.at(-1)));
  }
}
console.table(rows);
// Expected excess loss if the gate were at another z, whatever the data size.
const zs = [...new Set(gates.map((g) => g.z))];
console.table(WORLDS.flatMap((w) => LENGTHS.map(({ days }) => {
  const at = gates.filter((g) => g.world === w.name && g.days === days), row = rows.find((r) => r.world === w.name && r.days === days);
  return { world: w.name, days, reviews: row.reviews, default: row["excess loss default"], always: row.fit, ...Object.fromEntries(zs.map((z) => [`z>=${z}`, `${at.find((g) => g.z === z).excess} (${at.find((g) => g.z === z).accepted}, ${at.find((g) => g.z === z).harmed} harmed)`])) };
})));
if (dir) writeFileSync(`${dir}/items.json`, JSON.stringify(exported));

function clip(w) { return w.map((x, i) => Math.min(PARAM_BOUNDS[i][1], Math.max(PARAM_BOUNDS[i][0], x))); }

/** Card histories as [[grade, gap], ...], for anki_fit.py. */
function historyItems(log) {
  const cards = new Map();
  for (const e of log) (cards.get(e.id) ?? cards.set(e.id, []).get(e.id)).push([e.grade, e.elapsed]);
  return [...cards.values()];
}
