// The today page's time windows (components/TodayView.tsx), in one place so
// the brief and the deadline rail always agree.
//
// Both count business days on the KST calendar: weekends and the weekday
// public holidays in KR_WEEKDAY_HOLIDAYS are skipped.

import type { Bid } from "./types";
import { KR_WEEKDAY_HOLIDAYS, businessDayNumber, kstDayNumber, kstDayStart, nextBusinessDays } from "./format";

/** Length of the page's deadline window, in business days. */
export const DEADLINE_BUSINESS_DAYS = 5;

/**
 * The days of the deadline window (00:00 KST each): today, or the next
 * business day when today is not one, and the business days after it.
 */
export function deadlineDays(now: Date, holidays: ReadonlySet<string> = KR_WEEKDAY_HOLIDAYS): Date[] {
  return nextBusinessDays(DEADLINE_BUSINESS_DAYS, now, holidays);
}

/** Whether a deadline falls on one of `days` (KST calendar), as the rail's day cells count it. */
export function closesOn(closeAt: Bid["closeAt"], days: readonly Date[]): boolean {
  const day = kstDayNumber(closeAt);
  return days.some((d) => kstDayNumber(d) === day);
}

/**
 * Start of the "new notices" window: 00:00 KST of the last business day
 * before today. On a Monday that is Friday, so the brief's count covers the
 * weekend and a morning collection run that found nothing yet today.
 */
export function newNoticesSince(now: Date, holidays: ReadonlySet<string> = KR_WEEKDAY_HOLIDAYS): Date {
  return kstDayStart(businessDayNumber(-1, now, holidays));
}

/** How many of the notices were posted at or after `since`. */
export function countPostedSince(bids: readonly Pick<Bid, "postedAt">[], since: Date): number {
  const from = since.getTime();
  return bids.filter((b) => Date.parse(b.postedAt) >= from).length;
}
