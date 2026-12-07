import { keccak256, stringToHex } from "viem";

/** JSON.stringify with object keys sorted recursively and no whitespace. Matches docs/API.md. */
export function canonicalJson(value) {
  const walk = (v) => {
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") {
      return Object.fromEntries(Object.keys(v).sort().map((k) => [k, walk(v[k])]));
    }
    return v;
  };
  return JSON.stringify(walk(value));
}

export const hashText = (s) => keccak256(stringToHex(String(s)));
export const hashJson = (v) => hashText(canonicalJson(v));

const ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";
export function newId(prefix = "d_", n = 8) {
  const bytes = crypto.getRandomValues(new Uint8Array(n));
  return prefix + Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]).join("");
}

export const nowIso = (ms = Date.now()) => new Date(ms).toISOString();

/** "0.25" -> 250000n (6 decimals). Throws on garbage. */
export function parseUsdg(s) {
  const m = /^(\d{1,9})(?:\.(\d{1,6}))?$/.exec(String(s).trim());
  if (!m) throw new Error(`bad amount: ${s}`);
  return BigInt(m[1]) * 1_000_000n + BigInt((m[2] || "").padEnd(6, "0"));
}

/** 250000n -> "0.25", 1000000n -> "1.00" (at least two decimals, trailing zeros trimmed down to two). */
export function formatUsdg(raw) {
  const v = BigInt(raw);
  const whole = v / 1_000_000n;
  let frac = (v % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  if (frac.length < 2) frac = frac.padEnd(2, "0");
  return `${whole}.${frac}`;
}

export const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const short = (s, n = 240) => String(s ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);

/** Mulberry32 seeded PRNG so task data can be regenerated from a stored seed. */
export function rng(seedStr) {
  let h = 1779033703 ^ seedStr.length;
  for (let i = 0; i < seedStr.length; i++) {
    h = Math.imul(h ^ seedStr.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  let a = h >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const pick = (rand, arr) => arr[Math.floor(rand() * arr.length)];
