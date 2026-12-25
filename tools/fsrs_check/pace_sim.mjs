// How paceNewCards() behaves over a year for different kinds of learner,
// compared with a fixed number of new words. Averages over simulated learners.
// Usage: node pace_sim.mjs [seeds=20] [firstSeed=1001]
// (the thresholds were settled with seeds 1-20)
import { AGAIN, HARD, DEFAULT_PARAMS, createScheduler, newCard, initialMemory, nextMemory, recallProbability, paceNewCards, DAY_MS } from "../../engine/fsrs.js";
import { createRng } from "../../engine/rng.js";

const scale = (k) => DEFAULT_PARAMS.map((x, i) => (i < 4 ? Math.max(0.001, x * k) : i === 8 ? x + Math.log(k) * 0.5 : x));

export function run({ paced, days = 365, base = 10, limit = Infinity, away = () => false, truth = DEFAULT_PARAMS, seed = 1 }) {
  const srs = createScheduler({ tzOffsetMinutes: 0, rolloverHour: 0, seed });
  const rng = createRng(["pace", seed]);
  let items = [], made = 0, prev = null, log = [];
  const trace = [];
  for (let day = 0; day < days; day++) {
    if (away(day, rng)) { trace.push({ day, away: true }); continue; }
    let now = day * DAY_MS + 9 * 3600000;
    const due = items.filter((x) => srs.isDue(x.card, now)).sort((a, b) => a.card.due - b.card.due);
    const pace = paceNewCards({ recentReviews: log.slice(-3000), backlog: due.length, base, prev, day });
    prev = pace.state;
    const count = paced ? pace.count : base;
    let done = 0, passed = 0;
    const study = (x) => {
      do {
        const gap = day - x.day;
        const pass = x.mem === null || gap === 0 ? rng.next() < 0.8 : rng.next() < recallProbability(gap, x.mem.s, truth);
        const grade = pass ? HARD + rng.weighted([0.2, 0.65, 0.15]) : AGAIN;
        if (gap > 0 && x.mem) { done++; if (pass) passed++; }
        x.mem = x.mem ? nextMemory(x.mem, grade, gap, truth) : initialMemory(grade, truth);
        const r = srs.review(x.card, grade, now);
        x.card = r.card; x.day = day; log.push(r.log); now += 5000;
      } while (x.card.dueDay === null);
    };
    for (const x of due.slice(0, limit)) study(x);
    for (let i = 0; i < count; i++) { const x = { card: newCard("p" + made++, now), mem: null, day }; items.push(x); study(x); }
    trace.push({ day, backlog: due.length, count, reason: pace.reason, done, passed });
  }
  return { trace, words: made };
}

export function summary(trace) {
  const on = trace.filter((t) => !t.away);
  let changes = 0, reversals = 0, lastDirection = 0, lastChange = -99;
  for (let i = 1; i < on.length; i++) {
    const step = Math.sign(on[i].count - on[i - 1].count);
    if (!step) continue;
    changes++;
    if (step === -lastDirection && on[i].day - lastChange <= 7) reversals++; // up and down within a week
    lastDirection = step; lastChange = on[i].day;
  }
  const sum = (k, a = on) => a.reduce((x, t) => x + t[k], 0), late = on.slice(-60);
  return {
    newWords: sum("count"), changes, "flips within 7 days": reversals,
    "max backlog": Math.max(...on.map((t) => t.backlog)), "backlog, last 60 days": Math.round(sum("backlog", late) / late.length),
    "reviews/day, last 60": Math.round(sum("done", late) / late.length), retention: +(sum("passed") / sum("done")).toFixed(3),
  };
}

export const LEARNERS = {
  "enough time": {},
  "time for 50 reviews a day": { limit: 50 },
  "time for 20 reviews a day": { limit: 20 },
  "14 days away at day 100": { away: (d) => d >= 100 && d < 114 },
  "studies 4 days in 7": { away: (d, rng) => rng.next() > 4 / 7 },
  "forgets faster (stability x 0.5)": { truth: scale(0.5) },
  "forgets much faster (x 0.25)": { truth: scale(0.25) },
  "50 a day, 25 new words wanted": { limit: 50, base: 25 },
};

if (process.argv[1]?.endsWith("pace_sim.mjs")) {
  const seeds = Number(process.argv[2] ?? 20), first = Number(process.argv[3] ?? 1001), rows = {};
  for (const [name, o] of Object.entries(LEARNERS)) {
    for (const paced of [false, true]) {
      const all = Array.from({ length: seeds }, (_, i) => summary(run({ ...o, paced, seed: first + i }).trace));
      const row = {};
      for (const key of Object.keys(all[0])) {
        const values = all.map((x) => x[key]);
        row[key] = +(values.reduce((a, b) => a + b, 0) / seeds).toFixed(key === "retention" ? 3 : 1);
        if (key.startsWith("flips")) row["most flips"] = Math.max(...values);
      }
      rows[`${name} | ${paced ? "paced" : "fixed"}`] = row;
    }
  }
  console.table(rows);
}
