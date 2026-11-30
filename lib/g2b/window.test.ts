import { describe, expect, it } from "vitest";
import { assertWindow, businessMinutesBetween, formatKstMinute, kstDaySpan, splitRange, trackWindows, windowParams } from "./window";

// 2026-11-30 14:35:27 KST
const NOW = new Date("2026-11-30T05:35:27Z");

describe("formatKstMinute", () => {
  it("formats on the KST clock, seconds dropped", () => {
    expect(formatKstMinute(NOW)).toBe("202611301435");
  });

  it("crosses the date line correctly (UTC evening is next KST day)", () => {
    expect(formatKstMinute(new Date("2026-12-31T15:00:00Z"))).toBe("202701010000");
  });
});

describe("trackWindows", () => {
  it("builds a registered (1) and a changed (3) track over the last 48 hours", () => {
    const ws = [...trackWindows("registered", NOW), ...trackWindows("changed", NOW)];
    expect(ws.map((w) => [w.track, w.inqryDiv, w.bgn, w.end])).toEqual([
      ["registered", "1", "202611281435", "202611301435"],
      ["changed", "3", "202611281435", "202611301435"],
    ]);
    expect(windowParams(ws[0])).toEqual({ inqryDiv: "1", inqryBgnDt: "202611281435", inqryEndDt: "202611301435" });
  });

  it("never spans more than 6 KST calendar days per window", () => {
    for (const w of trackWindows("registered", NOW, 24 * 20)) {
      expect(kstDaySpan(w.from, w.to)).toBeLessThanOrEqual(6);
      expect(w.bgn.length).toBe(12);
    }
  });

  it("falls back to 48 hours for a nonsense lookback", () => {
    expect(trackWindows("changed", NOW, Number.NaN)[0].bgn).toBe("202611281435");
    expect(trackWindows("changed", NOW, -5)[0].bgn).toBe("202611281435");
  });
});

describe("splitRange", () => {
  it("keeps a short range whole", () => {
    const from = new Date("2026-11-28T05:35:00Z");
    expect(splitRange(from, NOW)).toEqual([{ from, to: NOW }]);
  });

  it("splits a long range at 23:59 of start day + 6, then restarts at 00:00", () => {
    // 2026-11-01 00:00 KST → 2026-11-20 12:00 KST
    const from = new Date("2026-10-31T15:00:00Z");
    const to = new Date("2026-11-20T03:00:00Z");
    const parts = splitRange(from, to).map((p) => [formatKstMinute(p.from), formatKstMinute(p.to)]);
    expect(parts).toEqual([
      ["202611010000", "202611072359"],
      ["202611080000", "202611142359"],
      ["202611150000", "202611201200"],
    ]);
  });

  it("returns nothing for an inverted range", () => {
    expect(splitRange(NOW, new Date(NOW.getTime() - 1))).toEqual([]);
  });
});

describe("assertWindow", () => {
  it("accepts 11/01 00:00 ~ 11/07 23:59 and rejects ~ 11/08 00:00 (the 07 boundary)", () => {
    const from = new Date("2026-10-31T15:00:00Z"); // 11/01 00:00 KST
    expect(() => assertWindow(from, new Date("2026-11-07T14:59:00Z"))).not.toThrow();
    expect(() => assertWindow(from, new Date("2026-11-07T15:00:00Z"))).toThrow(RangeError);
  });

  it("rejects an end before the start", () => {
    expect(() => assertWindow(NOW, new Date(NOW.getTime() - 60_000))).toThrow(RangeError);
  });
});

describe("businessMinutesBetween", () => {
  const kst = (s: string) => new Date(`${s}+09:00`);
  it("counts 09:00–18:00 KST on weekdays only", () => {
    // Tue 07:10 back 48 h: Sun 07:10 → Tue 07:10 covers all of Monday's business hours.
    expect(businessMinutesBetween(kst("2026-11-29T07:10:00"), kst("2026-12-01T07:10:00"))).toBe(9 * 60);
    // Mon 07:10 back 48 h: Sat and Sun only.
    expect(businessMinutesBetween(kst("2026-11-28T07:10:00"), kst("2026-11-30T07:10:00"))).toBe(0);
    // Partial days at both ends.
    expect(businessMinutesBetween(kst("2026-12-01T17:00:00"), kst("2026-12-02T10:30:00"))).toBe(60 + 90);
  });
  it("skips listed public holidays", () => {
    // 2026-12-25 is a Friday holiday; Thu 18:00 → Sat has none.
    expect(businessMinutesBetween(kst("2026-12-24T18:00:00"), kst("2026-12-26T12:00:00"))).toBe(0);
    expect(businessMinutesBetween(kst("2026-12-24T18:00:00"), kst("2026-12-26T12:00:00"), new Set())).toBe(9 * 60);
  });
});
