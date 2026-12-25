import test from "node:test";
import assert from "node:assert/strict";
import { createRng, restoreRng, hashSeed } from "../engine/rng.js";

test("xoshiro128** gives the same sequence as the C reference code", () => {
  // Values printed by Blackman & Vigna's algorithm compiled with clang, state 1,2,3,4.
  const rng = restoreRng([1, 2, 3, 4]);
  const got = Array.from({ length: 10 }, () => rng.uint32());
  assert.deepEqual(got, [11520, 0, 5927040, 70819200, 2031721883, 1637235492, 1287239034, 3734860849, 3729100597, 4258142804]);
  for (let i = 10; i < 999999; i++) rng.uint32();
  assert.equal(rng.uint32(), 3457443141, "one-millionth value");
});

test("the same seed repeats, different seeds differ", () => {
  const take = (seed) => { const r = createRng(seed); return [r.next(), r.next(), r.next()]; };
  assert.deepEqual(take(["a", 1]), take(["a", 1]));
  const seeds = [1, "1", 2, 1.5, -1, "", "a", ["a"], ["a", 1], ["a", "1"], ["a1"], ["a", 1, 0], [["a"], 1], "猫", "描"];
  const keys = new Set(seeds.map((s) => hashSeed(s).join()));
  assert.equal(keys.size, seeds.length);
  assert.deepEqual(hashSeed(0), hashSeed(-0));
  for (const bad of [NaN, Infinity, null, undefined, {}, [null]]) assert.throws(() => createRng(bad), TypeError);
});

test("first value is uniform over neighbouring seeds (used for fuzz)", () => {
  // Seeds like the ones fsrs.js uses, differing only in id or review number.
  const bins = new Array(20).fill(0);
  let serial = 0, last = null, n = 0;
  for (let card = 0; card < 4000; card++) {
    for (let reps = 1; reps <= 10; reps++) {
      const x = createRng([7, "fuzz", `${1000 + card}|猫`, reps]).next();
      bins[Math.floor(x * 20)]++;
      if (last !== null) serial += (x - 0.5) * (last - 0.5);
      last = x; n++;
    }
  }
  const chi = bins.reduce((a, c) => a + (c - n / 20) ** 2 / (n / 20), 0);
  assert.ok(chi < 43.8, `chi-square ${chi}`); // 19 degrees of freedom, p = 0.001
  assert.ok(Math.abs((serial / n) * 12) < 4 / Math.sqrt(n), `serial correlation ${(serial / n) * 12}`);
});

test("changing one character flips about half of the seed bits", () => {
  let flips = 0, bits = 0;
  for (let i = 0; i < 2000; i++) {
    const a = hashSeed("word" + i), b = hashSeed("word" + (i + 1));
    for (let k = 0; k < 4; k++) for (let x = (a[k] ^ b[k]) >>> 0; x; x &= x - 1) flips++;
    bits += 128;
  }
  assert.ok(Math.abs(flips / bits - 0.5) < 0.005, String(flips / bits));
});

test("next, int, normal, pick and weighted have the right distributions", () => {
  const rng = createRng("distributions"), n = 200000;
  let sum = 0, sq = 0, lo = 1, hi = 0;
  for (let i = 0; i < n; i++) { const x = rng.next(); sum += x; sq += x * x; lo = Math.min(lo, x); hi = Math.max(hi, x); }
  assert.ok(Math.abs(sum / n - 0.5) < 4 * Math.sqrt(1 / 12 / n));
  assert.ok(Math.abs(sq / n - 1 / 3) < 0.003);
  assert.ok(lo >= 0 && hi < 1);

  const faces = new Array(6).fill(0);
  for (let i = 0; i < n; i++) faces[rng.int(6)]++;
  assert.ok(faces.reduce((a, c) => a + (c - n / 6) ** 2 / (n / 6), 0) < 20.5); // p = 0.001

  let m = 0, v = 0, k4 = 0;
  for (let i = 0; i < n; i++) { const z = rng.normal(); m += z; v += z * z; k4 += z ** 4; }
  assert.ok(Math.abs(m / n) < 4 / Math.sqrt(n));
  assert.ok(Math.abs(v / n - 1) < 0.015);
  assert.ok(Math.abs(k4 / n - 3) < 0.12);

  const w = [0, 1, 3, 0, 6], c = [0, 0, 0, 0, 0];
  for (let i = 0; i < n; i++) c[rng.weighted(w)]++;
  assert.equal(c[0] + c[3], 0);
  [1, 2, 4].forEach((i) => assert.ok(Math.abs(c[i] / n - w[i] / 10) < 0.006));
  assert.ok(["a", "b"].includes(rng.pick(["a", "b"])));
});

test("shuffle is unbiased and leaves its input alone", () => {
  const rng = createRng(3), input = Object.freeze([0, 1, 2]), seen = {};
  for (let i = 0; i < 60000; i++) { const k = rng.shuffle(input).join(""); seen[k] = (seen[k] ?? 0) + 1; }
  assert.equal(Object.keys(seen).length, 6);
  assert.ok(Object.values(seen).reduce((a, c) => a + (c - 10000) ** 2 / 10000, 0) < 20.5);
});

test("a saved state continues the same sequence, also through JSON", () => {
  for (const warm of [0, 1, 2, 7]) {
    const a = createRng("save");
    for (let i = 0; i < warm; i++) a.normal(); // odd counts leave a spare value
    const b = restoreRng(JSON.parse(JSON.stringify(a.state())));
    for (let i = 0; i < 20; i++) assert.equal(a.normal(), b.normal());
    assert.equal(a.uint32(), b.uint32());
  }
  assert.throws(() => restoreRng([0, 0, 0, 0]), TypeError);
  assert.throws(() => restoreRng([1, 2, 3]), TypeError);
});

test("bad arguments are refused", () => {
  const rng = createRng(1);
  for (const n of [0, -1, 1.5, NaN]) assert.throws(() => rng.int(n), RangeError);
  for (const w of [[], [0, 0], [-1, 2], [NaN], [Infinity]]) assert.throws(() => rng.weighted(w), RangeError);
});
