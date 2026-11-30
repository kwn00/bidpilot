// Query windows for the collector, on the KST clock.
//
// inqryBgnDt / inqryEndDt are YYYYMMDDHHMM in Korean time (spec.ts [S2]).
// Since 2026-11-10 the calendar-day difference between them may be at most
// MAX_SPAN_DAYS (6) or the API answers resultCode 07 (spec.ts [S4][S5]).
// Every window built here passes `assertWindow`, so a bug here fails loudly
// in our code instead of burning a request.

import { kstDayNumber, kstDayStart, kstParts } from "../domain/format";
import { INQRY_DIV, MAX_SPAN_DAYS } from "./spec";

export type Track = "registered" | "changed";

export const TRACK_INQRY_DIV: { [K in Track]: string } = {
  registered: INQRY_DIV.registered,
  changed: INQRY_DIV.changed,
};

export interface QueryWindow {
  track: Track;
  inqryDiv: string;
  from: Date;
  to: Date;
  /** inqryBgnDt, YYYYMMDDHHMM KST */
  bgn: string;
  /** inqryEndDt, YYYYMMDDHHMM KST */
  end: string;
}

/** Default lookback: 48 hours, so one or two missed runs are absorbed by the overlap. */
export const DEFAULT_LOOKBACK_HOURS = 48;

const MINUTE = 60_000;
const pad = (n: number) => String(n).padStart(2, "0");

/** YYYYMMDDHHMM on the KST clock (seconds dropped). */
export function formatKstMinute(d: Date): string {
  const p = kstParts(d);
  return `${p.year}${pad(p.month)}${pad(p.day)}${pad(p.hours)}${pad(p.minutes)}`;
}

/** Calendar days between two instants on the KST calendar (to − from). */
export function kstDaySpan(from: Date, to: Date): number {
  return kstDayNumber(to) - kstDayNumber(from);
}

/** Throws when a window would be rejected by the API (or makes no sense). */
export function assertWindow(from: Date, to: Date, maxSpanDays = MAX_SPAN_DAYS): void {
  if (!(from.getTime() <= to.getTime())) throw new RangeError(`window start after end: ${from.toISOString()} > ${to.toISOString()}`);
  const span = kstDaySpan(from, to);
  if (span > maxSpanDays) throw new RangeError(`window spans ${span} KST days (max ${maxSpanDays})`);
}

/**
 * Split [from, to] into consecutive windows that each respect the API limit.
 * A chunk runs from its start to 23:59 KST of (start day + maxSpanDays), the
 * last accepted end minute; the next chunk starts at 00:00 of the following day.
 */
export function splitRange(from: Date, to: Date, maxSpanDays = MAX_SPAN_DAYS): { from: Date; to: Date }[] {
  if (from.getTime() > to.getTime()) return [];
  const out: { from: Date; to: Date }[] = [];
  let start = from;
  while (start.getTime() <= to.getTime()) {
    const lastDay = kstDayNumber(start) + maxSpanDays;
    const chunkEndLimit = new Date(kstDayStart(lastDay + 1).getTime() - MINUTE); // 23:59 of lastDay
    const end = to.getTime() <= chunkEndLimit.getTime() ? to : chunkEndLimit;
    assertWindow(start, end, maxSpanDays);
    out.push({ from: start, to: end });
    if (end === to) break;
    start = kstDayStart(lastDay + 1);
  }
  return out;
}

/** Windows for one track over the last `hours` hours ending at `now`. */
export function trackWindows(track: Track, now: Date, hours = DEFAULT_LOOKBACK_HOURS): QueryWindow[] {
  const h = Number.isFinite(hours) && hours > 0 ? hours : DEFAULT_LOOKBACK_HOURS;
  const to = new Date(Math.floor(now.getTime() / MINUTE) * MINUTE);
  const from = new Date(to.getTime() - h * 3_600_000);
  return splitRange(from, to).map((w) => ({
    track,
    inqryDiv: TRACK_INQRY_DIV[track],
    from: w.from,
    to: w.to,
    bgn: formatKstMinute(w.from),
    end: formatKstMinute(w.to),
  }));
}

/** Query parameters of a window. */
export function windowParams(w: Pick<QueryWindow, "inqryDiv" | "bgn" | "end">): { inqryDiv: string; inqryBgnDt: string; inqryEndDt: string } {
  return { inqryDiv: w.inqryDiv, inqryBgnDt: w.bgn, inqryEndDt: w.end };
}

// ---- business hours -----------------------------------------------------------------

/**
 * Korean public holidays that fall on a weekday (KST, YYYY-MM-DD), including
 * substitute holidays and election days. Best effort, used only to decide
 * whether "no notices registered" is suspicious; extend it each year.
 */
export const KR_WEEKDAY_HOLIDAYS: ReadonlySet<string> = new Set([
  // 2026
  "2026-01-01", "2026-02-16", "2026-02-17", "2026-02-18", "2026-03-02", "2026-05-05", "2026-05-25",
  "2026-06-03", "2026-08-17", "2026-09-24", "2026-09-25", "2026-10-05", "2026-10-09", "2026-12-25",
  // 2027
  "2027-01-01", "2027-02-05", "2027-02-08", "2027-03-01", "2027-05-05", "2027-05-13", "2027-08-16",
  "2027-09-14", "2027-09-15", "2027-09-16", "2027-10-04", "2027-10-11", "2027-12-27",
]);

/** 나라장터 notices are registered mostly 09:00–18:00 KST on business days. */
const BUSINESS_START_HOUR = 9;
const BUSINESS_END_HOUR = 18;

/** Minutes of [from, to] that fall within 09:00–18:00 KST on a weekday that is not a public holiday. */
export function businessMinutesBetween(from: Date, to: Date, holidays: ReadonlySet<string> = KR_WEEKDAY_HOLIDAYS): number {
  if (!(from.getTime() < to.getTime())) return 0;
  let minutes = 0;
  for (let day = kstDayNumber(from); day <= kstDayNumber(to); day++) {
    const start = kstDayStart(day, BUSINESS_START_HOUR);
    const p = kstParts(start);
    if (p.weekday === 0 || p.weekday === 6) continue;
    const iso = `${p.year}-${pad(p.month)}-${pad(p.day)}`;
    if (holidays.has(iso)) continue;
    const end = kstDayStart(day, BUSINESS_END_HOUR);
    const overlap = Math.min(end.getTime(), to.getTime()) - Math.max(start.getTime(), from.getTime());
    if (overlap > 0) minutes += overlap / MINUTE;
  }
  return Math.floor(minutes);
}
