// Formatting helpers in Korean procurement conventions.

const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"];

/** 2억 4,000만원 · 9,800만원 · 1,250만원 (rounded to 만원) */
export function formatWon(won: number): string {
  if (!Number.isFinite(won)) return "-";
  const n = Math.round(won);
  const sign = n < 0 ? "-" : "";
  const abs = Math.abs(n);
  if (abs < 5_000) return `${abs === 0 ? "" : sign}${abs.toLocaleString("ko-KR")}원`;
  const totalMan = Math.round(abs / 10_000);
  const eok = Math.floor(totalMan / 10_000);
  const man = totalMan % 10_000;
  if (eok > 0 && man > 0) return `${sign}${eok.toLocaleString("ko-KR")}억\u00a0${man.toLocaleString("ko-KR")}만원`;
  if (eok > 0) return `${sign}${eok.toLocaleString("ko-KR")}억원`;
  return `${sign}${man.toLocaleString("ko-KR")}만원`;
}

/** YYYY-MM-DD in local time (never toISOString, which is UTC). */
export function isoLocal(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** 240,000,000원 */
export function formatWonExact(won: number): string {
  return `${Math.round(won).toLocaleString("ko-KR")}원`;
}

export function formatPct(v: number, digits = 3): string {
  return `${v.toFixed(digits)}%`;
}

function startOfToday(): Date {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}

/**
 * Demo dates are stored as business-day offsets from the viewer's today so
 * the sample data always looks current. 0 = today (or the next weekday).
 */
export function dateFromOffset(offset: number): Date {
  const d = startOfToday();
  // Treat a weekend "today" as the coming Monday for forward offsets.
  while (offset >= 0 && (d.getDay() === 0 || d.getDay() === 6)) d.setDate(d.getDate() + 1);
  let left = Math.abs(offset);
  const step = offset >= 0 ? 1 : -1;
  while (left > 0) {
    d.setDate(d.getDate() + step);
    if (d.getDay() !== 0 && d.getDay() !== 6) left--;
  }
  return d;
}

/** Calendar days from today to the given date. */
export function daysUntil(d: Date): number {
  return Math.round((d.getTime() - startOfToday().getTime()) / 86_400_000);
}

export function dDayLabel(d: Date): string {
  const n = daysUntil(d);
  if (n === 0) return "D-day";
  return n > 0 ? `D-${n}` : `D+${-n}`;
}

/** 12.04(금) */
export function shortDate(d: Date): string {
  return `${String(d.getMonth() + 1).padStart(2, "0")}.${String(d.getDate()).padStart(2, "0")}(${WEEKDAYS[d.getDay()]})`;
}

/** 2026.12.04 */
export function fullDate(d: Date): string {
  return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, "0")}.${String(d.getDate()).padStart(2, "0")}`;
}

/** 12월 1일 화요일 */
export function longToday(): string {
  const d = startOfToday();
  return `${d.getMonth() + 1}월 ${d.getDate()}일 ${WEEKDAYS[d.getDay()]}요일`;
}

export function weekdayName(d: Date): string {
  return WEEKDAYS[d.getDay()];
}

export function median(values: number[]): number {
  if (!values.length) return NaN;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

export function mean(values: number[]): number {
  return values.reduce((a, b) => a + b, 0) / Math.max(values.length, 1);
}
