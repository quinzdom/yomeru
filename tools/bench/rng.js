// Seeded randomness for the simulated learners, bootstraps and splits. Independent of
// engine/rng.js, which is what candidates receive (exactly as in the app).

/** 32-bit hash of a string (xmur3). */
function xmur3(str) {
  let h = 1779033703 ^ str.length;
  for (let i = 0; i < str.length; i++) {
    h = Math.imul(h ^ str.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  return () => {
    h = Math.imul(h ^ (h >>> 16), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return (h ^= h >>> 16) >>> 0;
  };
}

/** makeRng(...labels) -> function returning uniform numbers in [0, 1). Same labels, same stream (sfc32). */
export function makeRng(...labels) {
  const s = xmur3(labels.join('\u0001'));
  let a = s(), b = s(), c = s(), d = s();
  const f = () => {
    a |= 0; b |= 0; c |= 0; d |= 0;
    const t = (((a + b) | 0) + d) | 0;
    d = (d + 1) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    c = (c + t) | 0;
    return (t >>> 0) / 4294967296;
  };
  for (let i = 0; i < 15; i++) f();
  return f;
}

export function normal(rng) {
  let u;
  do { u = rng(); } while (u <= 1e-12);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rng());
}

/** Student t with 3 degrees of freedom, scaled to unit variance: heavy tails (words known or missed "for no reason"). */
export function heavy(rng) {
  const g = normal(rng) ** 2 + normal(rng) ** 2 + normal(rng) ** 2;
  return normal(rng) / Math.sqrt(Math.max(g, 1e-9) / 3) / Math.sqrt(3);
}

export const uniform = (rng, lo, hi) => lo + (hi - lo) * rng();

export function shuffle(arr, rng) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}
