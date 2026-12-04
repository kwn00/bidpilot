import { describe, expect, it } from "vitest";
import {
  KR_WEEKDAY_HOLIDAYS,
  businessDayNumber,
  dDayLabel,
  daysUntil,
  formatWon,
  fullDate,
  fullDateTime,
  isoLocal,
  kstDayStart,
  longToday,
  nextBusinessDays,
  shortDate,
  startOfToday,
  weekdayName,
} from "./format";

describe("formatWon", () => {
  it("uses 억 and 만원, kept together by a no-break space", () => {
    expect(formatWon(240_000_000)).toBe("2억\u00a04,000만원");
    expect(formatWon(98_000_000)).toBe("9,800만원");
    expect(formatWon(300_000_000)).toBe("3억원");
    expect(formatWon(1_200)).toBe("1,200원");
  });
  it("shows a dash when unknown", () => {
    expect(formatWon(null)).toBe("-");
    expect(formatWon(undefined)).toBe("-");
    expect(formatWon(Number.NaN)).toBe("-");
  });
});

describe("KST calendar", () => {
  // 2026-11-30 15:30 UTC = 2026-12-01 00:30 KST (Tuesday).
  const lateUtc = new Date("2026-11-30T15:30:00Z");

  it("formats in Seoul time regardless of the server time zone", () => {
    expect(isoLocal(lateUtc)).toBe("2026-12-01");
    expect(fullDate(lateUtc)).toBe("2026.12.01");
    expect(shortDate(lateUtc)).toBe("12.01(화)");
    expect(weekdayName(lateUtc)).toBe("화");
    expect(longToday(lateUtc)).toBe("12월 1일 화요일");
    expect(fullDateTime("2026-12-04T01:00:00Z")).toBe("2026.12.04 10:00");
  });

  it("counts days between KST calendar days", () => {
    const now = new Date("2026-12-01T14:59:00Z"); // 23:59 KST, Dec 1
    expect(daysUntil("2026-12-01T15:00:00Z", now)).toBe(1); // 00:00 KST, Dec 2
    expect(daysUntil("2026-11-30T15:00:00Z", now)).toBe(0); // 00:00 KST, Dec 1
    expect(dDayLabel("2026-12-04T01:00:00Z", now)).toBe("D-3");
    expect(dDayLabel("2026-11-30T01:00:00Z", now)).toBe("D+1");
    expect(dDayLabel("2026-12-01T01:00:00Z", now)).toBe("D-day");
  });

  it("starts the day at 00:00 KST", () => {
    expect(startOfToday(lateUtc).toISOString()).toBe("2026-11-30T15:00:00.000Z");
  });
});

describe("business days", () => {
  it("skips weekends forward and back", () => {
    const friday = new Date("2026-12-04T03:00:00Z"); // Fri 12:00 KST
    const day = (offset: number, now: Date) => isoLocal(kstDayStart(businessDayNumber(offset, now)));
    expect(day(0, friday)).toBe("2026-12-04");
    expect(day(1, friday)).toBe("2026-12-07");
    expect(day(-1, friday)).toBe("2026-12-03");
    const saturday = new Date("2026-12-05T03:00:00Z");
    expect(day(0, saturday)).toBe("2026-12-07"); // a weekend today counts from Monday
    expect(nextBusinessDays(3, friday).map(isoLocal)).toEqual(["2026-12-04", "2026-12-07", "2026-12-08"]);
  });

  it("skips listed public holidays only when asked", () => {
    // 2026-12-25 is a Friday holiday.
    const thursday = new Date("2026-12-24T03:00:00Z");
    const monday = new Date("2026-12-28T03:00:00Z");
    const day = (offset: number, now: Date, holidays?: ReadonlySet<string>) => isoLocal(kstDayStart(businessDayNumber(offset, now, holidays)));
    expect(day(1, thursday)).toBe("2026-12-25");
    expect(day(1, thursday, KR_WEEKDAY_HOLIDAYS)).toBe("2026-12-28");
    expect(day(-1, monday, KR_WEEKDAY_HOLIDAYS)).toBe("2026-12-24");
    expect(day(0, new Date("2026-12-25T03:00:00Z"), KR_WEEKDAY_HOLIDAYS)).toBe("2026-12-28");
    expect(nextBusinessDays(3, thursday, KR_WEEKDAY_HOLIDAYS).map(isoLocal)).toEqual(["2026-12-24", "2026-12-28", "2026-12-29"]);
  });
});
