import { describe, expect, it } from "vitest";
import {
  assumedBasePrice,
  histogram,
  negotiationPriceScore,
  suggestedQualificationAmount,
  qualificationBand,
  qualificationValidity,
  simulatedAssessRates,
} from "./pricing";

describe("negotiationPriceScore", () => {
  it("gives full points to the lowest bid", () => {
    expect(negotiationPriceScore(10, 88, 92)).toBe(10);
    expect(negotiationPriceScore(10, 90, 90)).toBe(10);
  });

  it("scales by lowest ÷ own price", () => {
    expect(negotiationPriceScore(10, 92, 88)).toBeCloseTo((10 * 88) / 92, 10);
    expect(negotiationPriceScore(20, 100, 80)).toBeCloseTo(16, 10);
  });
});

describe("qualificationBand", () => {
  it("uses ±2% for national contracts", () => {
    const band = qualificationBand(100_000_000, 89.995, false);
    expect(band.spread).toBe(0.02);
    expect(band.plannedMin).toBeCloseTo(98_000_000, 6);
    expect(band.plannedMax).toBeCloseTo(102_000_000, 6);
    expect(band.floorMin).toBeCloseTo(98_000_000 * 0.89995, 4);
    expect(band.floorMax).toBeCloseTo(102_000_000 * 0.89995, 4);
  });

  it("uses ±3% for local government", () => {
    const band = qualificationBand(100_000_000, 89.745, true);
    expect(band.spread).toBe(0.03);
    expect(band.plannedMin).toBeCloseTo(97_000_000, 6);
    expect(band.floorMax).toBeCloseTo(103_000_000 * 0.89745, 4);
  });
});

describe("simulatedAssessRates", () => {
  it("is deterministic, sorted and inside the band", () => {
    const a = simulatedAssessRates(0.02, 5000);
    const b = simulatedAssessRates(0.02, 5000);
    expect(b).toBe(a); // cached
    for (let i = 1; i < a.length; i++) expect(a[i]).toBeGreaterThanOrEqual(a[i - 1]);
    expect(a[0]).toBeGreaterThanOrEqual(0.98);
    expect(a[a.length - 1]).toBeLessThanOrEqual(1.02);
    const avg = a.reduce((s, x) => s + x, 0) / a.length;
    expect(avg).toBeGreaterThan(0.995);
    expect(avg).toBeLessThan(1.005);
  });
});

describe("qualificationValidity", () => {
  const base = 107_800_000;
  const rate = 89.995;
  const band = qualificationBand(base, rate, false);

  it("is 0 below the lowest possible floor and 1 at the highest", () => {
    expect(qualificationValidity(band.floorMin * 0.999, base, rate, false).model).toBe(0);
    expect(qualificationValidity(band.floorMax, base, rate, false).model).toBe(1);
  });

  it("grows with the bid amount", () => {
    const lo = qualificationValidity(base * 0.8975, base, rate, false).model;
    const hi = qualificationValidity(base * 0.9025, base, rate, false).model;
    expect(hi).toBeGreaterThan(lo);
  });

  it("reports the agency history share when history is given", () => {
    const history = [99.5, 100, 100.5];
    // Valid while 사정률 ≤ 100.0% → 2 of 3 past draws.
    const r = qualificationValidity(base * (rate / 100), base, rate, false, history);
    expect(r.history).toBeCloseTo(2 / 3, 10);
    expect(qualificationValidity(base, base, rate, false).history).toBeNull();
  });
});

describe("histogram", () => {
  it("counts every value and clamps the ends", () => {
    const counts = histogram([0, 0.5, 1, 1.5, 2, -5, 9], 0, 2, 4);
    expect(counts).toEqual([2, 1, 1, 3]);
    expect(counts.reduce((a, b) => a + b, 0)).toBe(7);
  });
});

describe("assumedBasePrice", () => {
  it("prefers the published 기초금액", () => {
    expect(assumedBasePrice({ basePrice: 107_800_000, estPrice: 98_000_000 })).toEqual({ value: 107_800_000, assumed: false });
  });
  it("falls back to 추정가격 × 1.1, flagged as assumed", () => {
    const r = assumedBasePrice({ estPrice: 100_000_000 });
    expect(r?.assumed).toBe(true);
    expect(r?.value).toBeCloseTo(110_000_000, 6);
  });
  it("is null when neither is known", () => {
    expect(assumedBasePrice({ estPrice: null })).toBeNull();
  });
});

describe("suggestedQualificationAmount", () => {
  it("starts at 기초금액 × 100% × 낙찰하한율 without history, rounded up to 1,000원", () => {
    expect(suggestedQualificationAmount(100_000_000, 87.745, [])).toBe(87_745_000);
    expect(suggestedQualificationAmount(123_456_789, 89.995, [])).toBe(111_105_000);
  });

  it("uses the median past 사정률 when there is history", () => {
    expect(suggestedQualificationAmount(100_000_000, 90, [99, 101, 100.5])).toBe(90_450_000);
  });
});
