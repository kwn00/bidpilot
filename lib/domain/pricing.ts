// Price math, kept deterministic and explainable.
//
// Negotiation (협상에 의한 계약): only the band where every bid is at least
// 80% of 추정가격 is modelled. There the price score is
//   배점 × (최저입찰가격 ÷ 해당입찰가격).
// Below 80% a different formula applies; the UI says so instead of guessing.
//
// Qualification (적격심사): 예정가격 is the mean of 4 of the 15 복수예비가격
// drawn within 기초금액 ±2% (national) or ±3% (local government). The lowest
// valid bid is 예정가격 × 낙찰하한율, so the bid floor is a band, and where a
// bid lands in that band is a matter of the draw.
//
// Pure functions on numbers. Live notices may lack 추정가격 or 기초금액, so
// callers resolve those first (see `assumedBasePrice`) and hide the tools
// when nothing is known.

import { median } from "./format";
import type { Bid } from "./types";

/** Default 낙찰하한율 (%) when a qualification notice does not state one. */
export const DEFAULT_LOWER_RATE = 89.995;

/**
 * 기초금액 for the calculator: the published one, else 추정가격 × 1.1
 * (부가세 포함 추정, flagged `assumed`), else null when neither is known.
 */
export function assumedBasePrice(bid: Pick<Bid, "basePrice" | "estPrice">): { value: number; assumed: boolean } | null {
  if (bid.basePrice !== undefined && Number.isFinite(bid.basePrice) && bid.basePrice > 0) {
    return { value: bid.basePrice, assumed: false };
  }
  if (bid.estPrice !== null && Number.isFinite(bid.estPrice) && bid.estPrice > 0) {
    return { value: bid.estPrice * 1.1, assumed: true };
  }
  return null;
}

/**
 * The calculator's starting 투찰금액: 기초금액 × (past 사정률 median, else 100%) ×
 * 낙찰하한율, rounded up to 1,000원. The low end of where a bid stays valid.
 */
export function suggestedQualificationAmount(basePrice: number, lowerRatePct: number, history: readonly number[]): number {
  const med = history.length ? median([...history]) : 100;
  return Math.ceil((basePrice * (med / 100) * (lowerRatePct / 100)) / 1000) * 1000;
}

/** The negotiation simulator's starting 우리 투찰률 (%, of 추정가격). */
export const DEFAULT_OUR_RATE = 92;

export function negotiationPriceScore(maxPoints: number, myRate: number, lowestRate: number): number {
  const lowest = Math.min(myRate, lowestRate);
  return maxPoints * (lowest / myRate);
}

export interface QualBand {
  spread: number; // 0.02 or 0.03
  plannedMin: number;
  plannedMax: number;
  floorMin: number;
  floorMax: number;
}

export function qualificationBand(basePrice: number, lowerRatePct: number, localGov: boolean): QualBand {
  const spread = localGov ? 0.03 : 0.02;
  const l = lowerRatePct / 100;
  return {
    spread,
    plannedMin: basePrice * (1 - spread),
    plannedMax: basePrice * (1 + spread),
    floorMin: basePrice * (1 - spread) * l,
    floorMax: basePrice * (1 + spread) * l,
  };
}

// Seeded PRNG so the model gives the same numbers on every load.
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const sampleCache = new Map<number, Float64Array>();

/** Simulated 사정률 (as a ratio, e.g. 0.9987), sorted ascending. */
export function simulatedAssessRates(spread: number, n = 20000): Float64Array {
  const key = spread * 1000 + n;
  const hit = sampleCache.get(key);
  if (hit) return hit;
  const rand = mulberry32(20261130 + Math.round(spread * 1000));
  const out = new Float64Array(n);
  const prices = new Float64Array(15);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < 15; j++) prices[j] = 1 - spread + rand() * 2 * spread;
    // Pick 4 distinct of the 15 (partial Fisher-Yates).
    const idx = Array.from({ length: 15 }, (_, k) => k);
    let sum = 0;
    for (let j = 0; j < 4; j++) {
      const r = j + Math.floor(rand() * (15 - j));
      [idx[j], idx[r]] = [idx[r], idx[j]];
      sum += prices[idx[j]];
    }
    out[i] = sum / 4;
  }
  out.sort();
  sampleCache.set(key, out);
  return out;
}

/** Share of sorted values that are <= x. */
function shareAtOrBelow(sorted: ArrayLike<number>, x: number): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] <= x) lo = mid + 1;
    else hi = mid;
  }
  return lo / sorted.length;
}

/**
 * Probability that a bid is at or above the floor (예정가격 × 하한율),
 * i.e. that it is not thrown out for being too low.
 */
export function qualificationValidity(
  bidAmount: number,
  basePrice: number,
  lowerRatePct: number,
  localGov: boolean,
  history: number[] = [],
): { model: number; history: number | null } {
  const threshold = bidAmount / (basePrice * (lowerRatePct / 100)); // max 사정률 for which bid is valid
  const model = shareAtOrBelow(simulatedAssessRates(localGov ? 0.03 : 0.02), threshold);
  const hist = history.length
    ? shareAtOrBelow([...history].map((h) => h / 100).sort((a, b) => a - b), threshold)
    : null;
  return { model, history: hist };
}

/** Histogram bins over [min, max]. */
export function histogram(values: number[], min: number, max: number, bins: number): number[] {
  const counts = new Array(bins).fill(0);
  const w = (max - min) / bins;
  for (const v of values) {
    const i = Math.min(bins - 1, Math.max(0, Math.floor((v - min) / w)));
    counts[i]++;
  }
  return counts;
}
