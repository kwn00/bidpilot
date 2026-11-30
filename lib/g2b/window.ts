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
