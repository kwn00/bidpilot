import { describe, expect, it } from "vitest";
import { DEADLINE_BUSINESS_DAYS, closesOn, countPostedSince, deadlineDays, newNoticesSince } from "./brief";
import { isoLocal } from "./format";

/** An instant from a KST wall-clock time. */
const kst = (local: string) => new Date(`${local}+09:00`);

describe("newNoticesSince", () => {
  it("starts at 00:00 KST of the business day before today", () => {
    // Friday 09:48 KST: since Thursday 00:00 KST.
    expect(newNoticesSince(kst("2026-12-04T09:48:00")).toISOString()).toBe("2026-12-02T15:00:00.000Z");
    // Tuesday: since Monday.
    expect(isoLocal(newNoticesSince(kst("2026-12-08T07:10:00")))).toBe("2026-12-07");
  });

  it("reaches back to Friday on a Monday morning and over the weekend", () => {
    const friday = "2026-12-03T15:00:00.000Z"; // 2026-12-04 00:00 KST
    expect(newNoticesSince(kst("2026-12-07T07:10:00")).toISOString()).toBe(friday);
    expect(newNoticesSince(kst("2026-12-05T12:00:00")).toISOString()).toBe(friday); // Saturday
    expect(newNoticesSince(kst("2026-12-06T23:59:00")).toISOString()).toBe(friday); // Sunday
  });

  it("turns at midnight KST, not UTC", () => {
    // Tuesday 00:30 KST is still Monday in UTC: the window starts Monday 00:00 KST.
    expect(newNoticesSince(new Date("2026-12-07T15:30:00Z")).toISOString()).toBe("2026-12-06T15:00:00.000Z");
    // Monday 23:59 KST: still since Friday.
    expect(newNoticesSince(new Date("2026-12-07T14:59:00Z")).toISOString()).toBe("2026-12-03T15:00:00.000Z");
  });

  it("skips weekday public holidays", () => {
    // 2026-12-25 (Friday) is a holiday: on Monday 12-28 the window starts Thursday 12-24.
    expect(isoLocal(newNoticesSince(kst("2026-12-28T09:00:00")))).toBe("2026-12-24");
    // On the holiday itself, since the day before.
    expect(isoLocal(newNoticesSince(kst("2026-12-25T09:00:00")))).toBe("2026-12-24");
    // Without the list, Friday counts.
    expect(isoLocal(newNoticesSince(kst("2026-12-28T09:00:00"), new Set()))).toBe("2026-12-25");
  });
});

describe("countPostedSince", () => {
  it("counts notices posted at or after the start, including later today", () => {
    const since = newNoticesSince(kst("2026-12-07T07:10:00")); // Friday 00:00 KST
    const bids = [
      { postedAt: "2026-12-03T14:59:59Z" }, // Thursday 23:59:59 KST: before
      { postedAt: "2026-12-03T15:00:00Z" }, // Friday 00:00 KST: counted
      { postedAt: "2026-12-05T02:00:00Z" }, // Saturday
      { postedAt: "2026-12-06T22:10:00Z" }, // Monday 07:10 KST
      { postedAt: "" }, // unknown: not new
    ];
    expect(countPostedSince(bids, since)).toBe(3);
    expect(countPostedSince([], since)).toBe(0);
  });
});

describe("deadlineDays", () => {
  it("is the rail's five business days from today", () => {
    expect(DEADLINE_BUSINESS_DAYS).toBe(5);
    expect(deadlineDays(kst("2026-12-04T09:00:00")).map(isoLocal)).toEqual(["2026-12-04", "2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10"]);
    // A weekend starts from Monday.
    expect(deadlineDays(kst("2026-12-05T09:00:00")).map(isoLocal)).toEqual(["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11"]);
  });

  it("skips weekday public holidays", () => {
    expect(deadlineDays(kst("2026-12-23T09:00:00")).map(isoLocal)).toEqual(["2026-12-23", "2026-12-24", "2026-12-28", "2026-12-29", "2026-12-30"]);
    expect(deadlineDays(kst("2026-12-31T09:00:00")).map(isoLocal)).toEqual(["2026-12-31", "2027-01-04", "2027-01-05", "2027-01-06", "2027-01-07"]);
  });
});

describe("closesOn", () => {
  const days = deadlineDays(kst("2026-12-04T09:00:00")); // Fri 12-04 … Thu 12-10
  it("matches deadlines on the window's days by the KST calendar", () => {
    expect(closesOn(kst("2026-12-04T18:00:00").toISOString(), days)).toBe(true);
    expect(closesOn(kst("2026-12-10T23:59:00").toISOString(), days)).toBe(true);
    // 12-11 00:00 KST is still 12-10 in UTC.
    expect(closesOn("2026-12-10T15:00:00Z", days)).toBe(false);
    // A weekend has no cell in the rail, so it is not counted either.
    expect(closesOn(kst("2026-12-05T10:00:00").toISOString(), days)).toBe(false);
  });
});
