// Seeded random numbers. The engine never uses Math.random: every random choice
// comes from a generator made here, so a session can be replayed exactly.
//
// Generator: xoshiro128** 1.1 (Blackman & Vigna, public domain).
// Seeding: any number, string, or array of them is hashed to 128 bits, so
// createRng([seed, "fuzz", cardId, reps]) gives an independent, reproducible
// stream for each card and review.
//
// Not for cryptography.

function fmix32(h) {
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

function canonical(seed) {
  if (typeof seed === "string") return "s" + seed.length + ":" + seed;
  if (typeof seed === "number") {
    if (!Number.isFinite(seed)) throw new TypeError("rng seed must be finite");
    return "n" + (seed === 0 ? 0 : seed) + ";"; // -0 and 0 are the same seed
  }
  if (Array.isArray(seed)) return "a" + seed.length + "[" + seed.map(canonical).join("") + "]";
  throw new TypeError("rng seed must be a number, a string, or an array of them");
}

/** Hash a seed to four uint32 words, never all zero. */
export function hashSeed(seed) {
  const text = canonical(seed);
  let a = 0x9e3779b9, b = 0x243f6a88, c = 0xb7e15162, d = 0x6a09e667;
  for (let i = 0; i < text.length; i++) {
    const k = text.charCodeAt(i);
    a = Math.imul(a ^ k, 0x01000193); a = (a << 13) | (a >>> 19);
    b = Math.imul(b ^ k, 0x5bd1e995); b = (b << 11) | (b >>> 21);
    c = Math.imul(c ^ k, 0x1b873593); c = (c << 17) | (c >>> 15);
    d = Math.imul(d ^ k, 0xcc9e2d51); d = (d << 7) | (d >>> 25);
  }
  a ^= text.length;
  a = (a + b + c + d) | 0;
  b = (b + a) | 0; c = (c + a) | 0; d = (d + a) | 0;
  a = fmix32(a); b = fmix32(b); c = fmix32(c); d = fmix32(d);
  a = (a + b + c + d) >>> 0;
  b = (b + a) >>> 0; c = (c + a) >>> 0; d = (d + a) >>> 0;
  if ((a | b | c | d) === 0) a = 1;
  return [a, b, c, d];
}

function make(s0, s1, s2, s3, spareNormal) {
  let spare = spareNormal;

  function uint32() {
    const m = Math.imul(s1, 5);
    const result = Math.imul((m << 7) | (m >>> 25), 9) >>> 0;
    const t = s1 << 9;
    s2 ^= s0; s3 ^= s1; s1 ^= s2; s0 ^= s3;
    s2 ^= t;
    s3 = (s3 << 11) | (s3 >>> 21);
    return result;
  }

  /** Uniform in [0, 1) with 53 random bits. */
  function next() {
    const hi = uint32() >>> 5, lo = uint32() >>> 6;
    return (hi * 67108864 + lo) / 9007199254740992;
  }

  /** Uniform integer in 0..n-1 without modulo bias. n is 1..2^32. */
  function int(n) {
    if (!Number.isInteger(n) || n < 1 || n > 4294967296) throw new RangeError("rng.int needs an integer from 1 to 2^32");
    const limit = 4294967296 - (4294967296 % n);
    let x;
    do x = uint32(); while (x >= limit);
    return x % n;
  }

  /** Standard normal (Marsaglia polar method), or with a mean and sd. */
  function normal(mean = 0, sd = 1) {
    if (spare !== null) {
      const z = spare;
      spare = null;
      return mean + sd * z;
    }
    let u, v, q;
    do {
      u = 2 * next() - 1;
      v = 2 * next() - 1;
      q = u * u + v * v;
    } while (q >= 1 || q === 0);
    const m = Math.sqrt((-2 * Math.log(q)) / q);
    spare = v * m;
    return mean + sd * u * m;
  }

  function pick(array) {
    return array[int(array.length)];
  }

  /** Index drawn in proportion to non-negative weights. */
  function weighted(weights) {
    let total = 0;
    for (const w of weights) {
      if (!(w >= 0) || w === Infinity) throw new RangeError("rng.weighted needs finite weights >= 0");
      total += w;
    }
    if (!(total > 0)) throw new RangeError("rng.weighted needs a positive total");
    let x = next() * total, last = 0;
    for (let i = 0; i < weights.length; i++) {
      if (weights[i] === 0) continue;
      last = i;
      x -= weights[i];
      if (x < 0) return i;
    }
    return last;
  }

  /** A shuffled copy (Fisher-Yates); the input is left alone. */
  function shuffle(array) {
    const out = Array.from(array);
    for (let i = out.length - 1; i > 0; i--) {
      const j = int(i + 1);
      const t = out[i]; out[i] = out[j]; out[j] = t;
    }
    return out;
  }

  /** JSON-safe snapshot; pass it to restoreRng to continue from here. */
  function state() {
    return [s0 >>> 0, s1 >>> 0, s2 >>> 0, s3 >>> 0, spare];
  }

  return Object.freeze({ uint32, next, int, normal, pick, weighted, shuffle, state });
}

export function createRng(seed) {
  const [a, b, c, d] = hashSeed(seed);
  return make(a, b, c, d, null);
}

/** Continue from rng.state(). Also accepts four raw uint32 words. */
export function restoreRng(state) {
  const w = state.slice(0, 4);
  if (w.length !== 4 || !w.every((x) => Number.isInteger(x) && x >= 0 && x <= 4294967295) || w.every((x) => x === 0)) {
    throw new TypeError("bad rng state");
  }
  return make(w[0], w[1], w[2], w[3], state[4] ?? null);
}
