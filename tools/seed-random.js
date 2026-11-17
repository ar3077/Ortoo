// seed-random.js — preload for tests that need repeatable runs:
//
//   ORTOO_RANDOM_SEED=<text> node -r ./tools/seed-random.js server.js
//
// Replaces Math.random with a seeded generator (mulberry32, seeded from a
// hash of the text), so Ortoo's random waits (the 1-3 s broadcast relay delay,
// the relay queue's holdoff) come out the same on every run. Without
// ORTOO_RANDOM_SEED it does nothing. Nothing in server.js knows about it.

'use strict';

const seedText = process.env.ORTOO_RANDOM_SEED;
if (seedText) {
  let a = 2166136261; // FNV-1a over the text
  for (const ch of seedText) { a ^= ch.charCodeAt(0); a = Math.imul(a, 16777619) >>> 0; }
  Math.random = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
