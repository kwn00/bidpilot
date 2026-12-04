// Formatting helpers in Korean procurement conventions.
//
// Dates: users are in Korea and servers run in UTC, so every calendar
// computation here uses Asia/Seoul (KST, UTC+9, no daylight saving) explicitly
// and never the host's local time zone. Helpers accept a Date or an ISO string.

const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"];

const DAY_MS = 86_400_000;
const KST_OFFSET_MS = 9 * 3_600_000;

export type DateInput = Date | string;

function toDate(d: DateInput): Date {
  return d instanceof Date ? d : new Date(d);
}

// ---- money ------------------------------------------------------------------

/** 2억 4,000만원 · 9,800만원 · 1,250만원 (rounded to 만원). `-` when unknown. */
export function formatWon(won: number | null | undefined): string {
  if (won === null || won === undefined || !Number.isFinite(won)) return "-";
  const n = Math.round(won);
  const sign = n < 0 ? "-" : "";
  const abs = Math.abs(n);
  if (abs < 5_000) return `${abs === 0 ? "" : sign}${abs.toLocaleString("ko-KR")}원`;
  const totalMan = Math.round(abs / 10_000);
  const eok = Math.floor(totalMan / 10_000);
  const man = totalMan % 10_000;
  if (eok > 0 && man > 0) return `${sign}${eok.toLocaleString("ko-KR")}억 ${man.toLocaleString("ko-KR")}만원`;
  if (eok > 0) return `${sign}${eok.toLocaleString("ko-KR")}억원`;
  return `${sign}${man.toLocaleString("ko-KR")}만원`;
}

/** 240,000,000원. `-` when unknown. */
export function formatWonExact(won: number | null | undefined): string {
  if (won === null || won === undefined || !Number.isFinite(won)) return "-";
  return `${Math.round(won).toLocaleString("ko-KR")}원`;
}

// ---- KST calendar -----------------------------------------------------------

/** Days since 1970-01-01 on the KST calendar. Two instants share a KST day iff equal. */
export function kstDayNumber(d: DateInput): number {
  return Math.floor((toDate(d).getTime() + KST_OFFSET_MS) / DAY_MS);
}

/** The instant a KST calendar day starts (00:00 KST), optionally plus a KST wall-clock time. */
export function kstDayStart(day: number, hours = 0, minutes = 0): Date {
  return new Date(day * DAY_MS - KST_OFFSET_MS + (hours * 60 + minutes) * 60_000);
}

/** Calendar fields of an instant as seen in Korea. `weekday`: 0 = 일요일. */
export function kstParts(d: DateInput): {
  year: number;
  month: number;
  day: number;
  weekday: number;
  hours: number;
  minutes: number;
} {
  const k = new Date(toDate(d).getTime() + KST_OFFSET_MS);
  return {
    year: k.getUTCFullYear(),
    month: k.getUTCMonth() + 1,
    day: k.getUTCDate(),
    weekday: k.getUTCDay(),
    hours: k.getUTCHours(),
    minutes: k.getUTCMinutes(),
  };
}

const pad = (n: number) => String(n).padStart(2, "0");

/** YYYY-MM-DD on the KST calendar (never toISOString, which is UTC). */
export function isoLocal(d: DateInput): string {
  const p = kstParts(d);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

/** Start of today (00:00 KST). */
export function startOfToday(now: Date = new Date()): Date {
  return kstDayStart(kstDayNumber(now));
}

export function sameKstDay(a: DateInput, b: DateInput): boolean {
  return kstDayNumber(a) === kstDayNumber(b);
}

/** Calendar days (KST) from today to the given date: 0 = today, negative = past. */
export function daysUntil(d: DateInput, now: Date = new Date()): number {
  return kstDayNumber(d) - kstDayNumber(now);
}

export function dDayLabel(d: DateInput, now: Date = new Date()): string {
  const n = daysUntil(d, now);
  if (n === 0) return "D-day";
  return n > 0 ? `D-${n}` : `D+${-n}`;
}

/** 12.04(금) */
export function shortDate(d: DateInput): string {
  const p = kstParts(d);
  return `${pad(p.month)}.${pad(p.day)}(${WEEKDAYS[p.weekday]})`;
}

/** 2026.12.04 */
export function fullDate(d: DateInput): string {
  const p = kstParts(d);
  return `${p.year}.${pad(p.month)}.${pad(p.day)}`;
}

/** 10:00 (KST) */
export function timeOfDay(d: DateInput): string {
  const p = kstParts(d);
  return `${pad(p.hours)}:${pad(p.minutes)}`;
}

/** 2026.12.04 10:00 (KST) */
export function fullDateTime(d: DateInput): string {
  return `${fullDate(d)} ${timeOfDay(d)}`;
}

/** 12월 1일 화요일 */
export function longToday(now: Date = new Date()): string {
  const p = kstParts(now);
  return `${p.month}월 ${p.day}일 ${WEEKDAYS[p.weekday]}요일`;
}

export function weekdayName(d: DateInput): string {
  return WEEKDAYS[kstParts(d).weekday];
}

/** Day of the month on the KST calendar (for compact calendars). */
export function dayOfMonth(d: DateInput): number {
  return kstParts(d).day;
}

// ---- business days ------------------------------------------------------------

/**
 * Korean public holidays that fall on a weekday (KST, YYYY-MM-DD), including
 * substitute holidays and election days. Best effort; extend it each year.
 * Used by the collector's "no notices registered" warning (lib/g2b/window.ts)
 * and by the today page's business-day windows. Years not listed count
 * weekends only.
 */
export const KR_WEEKDAY_HOLIDAYS: ReadonlySet<string> = new Set([
  // 2026
  "2026-01-01", "2026-02-16", "2026-02-17", "2026-02-18", "2026-03-02", "2026-05-05", "2026-05-25",
  "2026-06-03", "2026-08-17", "2026-09-24", "2026-09-25", "2026-10-05", "2026-10-09", "2026-12-25",
  // 2027
  "2027-01-01", "2027-02-05", "2027-02-08", "2027-03-01", "2027-05-05", "2027-05-13", "2027-08-16",
  "2027-09-14", "2027-09-15", "2027-09-16", "2027-10-04", "2027-10-11", "2027-12-27",
]);

const NO_HOLIDAYS: ReadonlySet<string> = new Set();

function isOffDay(day: number, holidays: ReadonlySet<string>): boolean {
  // 1970-01-01 (day 0) was a Thursday.
  const weekday = (((day + 4) % 7) + 7) % 7;
  if (weekday === 0 || weekday === 6) return true;
  return holidays.size > 0 && holidays.has(isoLocal(kstDayStart(day)));
}

/**
 * The KST day `offset` business days from today. 0 = today, or the next
 * business day when today is not one; negative offsets count back, so -1 is
 * the last business day before today. Weekends are skipped, and so are the
 * days in `holidays` (none by default; pass KR_WEEKDAY_HOLIDAYS to skip
 * public holidays). Returns a KST day number (see `kstDayStart`).
 */
export function businessDayNumber(offset: number, now: Date = new Date(), holidays: ReadonlySet<string> = NO_HOLIDAYS): number {
  let day = kstDayNumber(now);
  while (offset >= 0 && isOffDay(day, holidays)) day++;
  let left = Math.abs(offset);
  const step = offset >= 0 ? 1 : -1;
  while (left > 0) {
    day += step;
    if (!isOffDay(day, holidays)) left--;
  }
  return day;
}

/** The next `count` business days starting today (00:00 KST each), e.g. for a deadline strip. */
export function nextBusinessDays(count: number, now: Date = new Date(), holidays: ReadonlySet<string> = NO_HOLIDAYS): Date[] {
  return Array.from({ length: count }, (_, i) => kstDayStart(businessDayNumber(i, now, holidays)));
}

// ---- stats --------------------------------------------------------------------

export function median(values: number[]): number {
  if (!values.length) return NaN;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

export function mean(values: number[]): number {
  return values.reduce((a, b) => a + b, 0) / Math.max(values.length, 1);
}
