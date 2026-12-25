// Compare engine/fsrs.js with reference values made by Anki's own FSRS backend.
// Usage: node compare.mjs [reference.json ...]   (default: both saved files)
import { readFileSync } from "node:fs";
import { createScheduler, newCard, initialMemory, nextMemory, idealInterval, fuzzBounds, passFloor } from "../../engine/fsrs.js";

const rel = (a, b) => Math.abs(a - b) / Math.max(1e-9, Math.abs(b));

/** Interval triple for one fuzz value, by the same rules as the engine. */
function triple(memory, grades, w, retention, ivl, fuzz, oldRule) {
  const x = grades.map((g) => idealInterval(memory[g].s, retention, w));
  const pick = (v, min) => { const [lo, hi] = fuzzBounds(v, min, 36500); return Math.floor(lo + fuzz * (1 + hi - lo)); };
  // Anki 25.09 only had the first half of passFloor().
  const longer = (v) => (oldRule ? (Math.round(v) > ivl ? ivl + 1 : 0) : passFloor(v, ivl, 36500));
  const hard = pick(x[0], Math.max(1, longer(x[0])));
  const good = pick(x[1], Math.max(hard + 1, longer(x[1])));
  return [hard, good, pick(x[2], Math.max(good + 1, longer(x[2])))];
}

export function compare(ref) {
  // fsrs-rs before 6 let "hard" on the same day lower stability. The published
  // formula, py-fsrs and fsrs-rs 6 do not, so those cases are set apart.
  const oldHardRule = // also marks the older interval floor
     ref.source.includes("25.09");
  const out = { source: ref.source, memory: { n: 0, s: 0, d: 0 }, next: { n: 0, s: 0, d: 0, intervals: 0, outside: 0 }, fuzz: [], steps: { n: 0, wrong: 0 }, skipped: 0 };
  const touches = (h) => h.some(([g, gap], i) => i > 0 && gap === 0 && g === 2);

  for (const [p, history, s, d] of ref.memory) {
    if (oldHardRule && touches(history)) { out.skipped++; continue; }
    const { w } = ref.params[p];
    let m = null;
    for (const [grade, gap] of history) m = m ? nextMemory(m, grade, gap, w) : initialMemory(grade, w);
    out.memory.n++;
    out.memory.s = Math.max(out.memory.s, rel(m.s, s));
    out.memory.d = Math.max(out.memory.d, rel(m.d, d));
  }

  for (const [p, s, d, ivl, elapsed, rows] of ref.next) {
    const { w, retention } = ref.params[p];
    const memory = {};
    rows.forEach((row, i) => {
      memory[i + 1] = nextMemory({ s, d }, i + 1, elapsed, w);
      if (oldHardRule && elapsed === 0 && i === 1) { out.skipped++; return; }
      out.next.n++;
      out.next.s = Math.max(out.next.s, rel(memory[i + 1].s, row[0]));
      out.next.d = Math.max(out.next.d, rel(memory[i + 1].d, row[1]));
    });
    if (oldHardRule && elapsed === 0) continue;
    // Anki's fuzz seed is its own, so ask: is its triple one that ours can give?
    const got = rows.slice(1).map((r) => r[2]).join("/");
    let found = false;
    for (let k = 0; k < 4000 && !found; k++) found = triple(memory, [2, 3, 4], w, retention, ivl, k / 4000, oldHardRule).join("/") === got;
    out.next.intervals++;
    if (!found) { out.next.outside++; (out.next.examples ??= []).push({ p, s, d, ivl, elapsed, got, ideal: [2, 3, 4].map((g) => idealInterval(memory[g].s, retention, w)) }); }
  }

  // Same state, 600 card ids: the set of triples must be the same set as ours.
  for (const [s, d, ivl, elapsed, seen] of ref.fuzz) {
    const { w } = ref.params[0], memory = {};
    for (const g of [2, 3, 4]) memory[g] = nextMemory({ s, d }, g, elapsed, w);
    const ours = new Set();
    for (let k = 0; k < 20000; k++) ours.add(triple(memory, [2, 3, 4], w, 0.9, ivl, k / 20000, oldHardRule).join("/"));
    const theirs = Object.keys(seen);
    out.fuzz.push({ s, elapsed, theirs: theirs.length, ours: ours.size, notOurs: theirs.filter((t) => !ours.has(t)).length });
  }

  // Learning steps: which state, how many minutes, and the memory after it.
  const now = Date.UTC(2026, 0, 10, 12);
  for (const [steps, remaining, rows] of ref.learning) {
    if (steps.length === 0) continue; // without steps Anki uses hours; we use whole days
    const srs = createScheduler({ learningSteps: steps, tzOffsetMinutes: 0 });
    let card = newCard("x", now);
    if (remaining !== null) card = { ...card, state: "learning", step: steps.length - remaining, s: 2.3065, d: 2.1181, reps: 1, last: now - 60000, lastDay: srs.dayOf(now) };
    const ours = srs.preview(card, now);
    rows.forEach(([kind, amount, left, s, d], i) => {
      const g = i + 1, mine = ours[g];
      if (oldHardRule && g === 2 && remaining !== null) { out.skipped++; return; }
      out.steps.n++;
      const min = g === 4 ? Math.max(1, Math.round(srs.options.retention && idealInterval(ours[3].s, 0.9)) + 1) : 1;
      const [lo, hi] = fuzzBounds(idealInterval(mine.s, 0.9), min, 36500);
      const same = mine.state === kind && rel(mine.s, s) < 1e-5 && rel(mine.d, d) < 1e-5 &&
        (kind === "learning" ? (mine.due - now) / 1000 === amount && steps.length - mine.step === left : amount >= lo && amount <= hi && mine.ivl >= lo && mine.ivl <= hi);
      if (!same) { out.steps.wrong++; (out.steps.examples ??= []).push({ steps, remaining, g, kind, amount, left, s, d, mine }); }
    });
  }
  return out;
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop())) {
  const files = process.argv.slice(2);
  if (!files.length) for (const v of ["25.09.4", "26.09.2"]) files.push(new URL(`reference-anki-${v}.json`, import.meta.url));
  for (const f of files) console.log(JSON.stringify(compare(JSON.parse(readFileSync(f, "utf8")))));
}
