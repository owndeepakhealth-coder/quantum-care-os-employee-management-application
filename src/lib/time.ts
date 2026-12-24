/**
 * Time-zone aware helpers. All scheduling uses the organisation time zone
 * (Asia/Kolkata by default) regardless of the server's own TZ.
 */
import { TZDate } from "@date-fns/tz";
import { format } from "date-fns";

export const DEFAULT_TZ = process.env.APP_TIMEZONE || process.env.NEXT_PUBLIC_APP_TIMEZONE || "Asia/Kolkata";

export type WorkingHours = { days: number[]; start: string; end: string };

const pad = (n: number) => String(n).padStart(2, "0");

export function inTz(d: Date | number, tz = DEFAULT_TZ): TZDate {
  return new TZDate(typeof d === "number" ? d : d.getTime(), tz);
}

/** yyyy-MM-dd of the instant in the given time zone. */
export function dateStr(d: Date | number, tz = DEFAULT_TZ): string {
  const z = inTz(d, tz);
  return `${z.getFullYear()}-${pad(z.getMonth() + 1)}-${pad(z.getDate())}`;
}

export function todayStr(now = new Date(), tz = DEFAULT_TZ): string {
  return dateStr(now, tz);
}

/** Instant for a local wall-clock date + time in the time zone. */
export function zoned(dateString: string, time = "00:00", tz = DEFAULT_TZ): Date {
  const [y, m, d] = dateString.split("-").map(Number);
  const [hh, mm] = time.split(":").map(Number);
  return new Date(new TZDate(y, m - 1, d, hh || 0, mm || 0, 0, tz).getTime());
}

export function addDaysStr(dateString: string, days: number): string {
  const [y, m, d] = dateString.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}

export function addMonthsStr(dateString: string, months: number): string {
  const [y, m, d] = dateString.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1 + months, d));
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}

export function diffDaysStr(a: string, b: string): number {
  const [y1, m1, d1] = a.split("-").map(Number);
  const [y2, m2, d2] = b.split("-").map(Number);
  return Math.round((Date.UTC(y1, m1 - 1, d1) - Date.UTC(y2, m2 - 1, d2)) / 86400000);
}

export function startOfDay(now = new Date(), tz = DEFAULT_TZ): Date {
  return zoned(dateStr(now, tz), "00:00", tz);
}
export function endOfDay(now = new Date(), tz = DEFAULT_TZ): Date {
  return new Date(zoned(addDaysStr(dateStr(now, tz), 1), "00:00", tz).getTime() - 1);
}
/** Monday 00:00 of the current week in tz. */
export function startOfWeek(now = new Date(), tz = DEFAULT_TZ): Date {
  const z = inTz(now, tz);
  const dow = (z.getDay() + 6) % 7; // 0 = Monday
  return zoned(addDaysStr(dateStr(now, tz), -dow), "00:00", tz);
}
export function startOfMonth(now = new Date(), tz = DEFAULT_TZ): Date {
  const z = inTz(now, tz);
  return zoned(`${z.getFullYear()}-${pad(z.getMonth() + 1)}-01`, "00:00", tz);
}

export function hhmm(d: Date, tz = DEFAULT_TZ): string {
  const z = inTz(d, tz);
  return `${pad(z.getHours())}:${pad(z.getMinutes())}`;
}

function minutesOf(t: string) {
  const [h, m] = t.split(":").map(Number);
  return h * 60 + (m || 0);
}

export function isWorkingTime(d: Date, wh: WorkingHours, tz = DEFAULT_TZ): boolean {
  const z = inTz(d, tz);
  if (!wh.days.includes(z.getDay())) return false;
  const mins = z.getHours() * 60 + z.getMinutes();
  return mins >= minutesOf(wh.start) && mins < minutesOf(wh.end);
}

/** Next instant (>= d) that falls inside working hours. */
export function nextWorkingStart(d: Date, wh: WorkingHours, tz = DEFAULT_TZ): Date {
  if (isWorkingTime(d, wh, tz)) return d;
  let day = dateStr(d, tz);
  for (let i = 0; i < 14; i++) {
    const candidateStart = zoned(day, wh.start, tz);
    const dow = inTz(candidateStart, tz).getDay();
    if (wh.days.includes(dow)) {
      if (candidateStart.getTime() >= d.getTime()) return candidateStart;
      const end = zoned(day, wh.end, tz);
      if (d.getTime() < end.getTime()) return d;
    }
    day = addDaysStr(day, 1);
  }
  return d;
}

/** Adds working hours (e.g. "4 working hours" SLA) respecting days and daily window. */
export function addWorkingHours(start: Date, hours: number, wh: WorkingHours, tz = DEFAULT_TZ): Date {
  let remaining = hours * 60;
  let cursor = nextWorkingStart(start, wh, tz);
  for (let guard = 0; guard < 60 && remaining > 0; guard++) {
    const day = dateStr(cursor, tz);
    const end = zoned(day, wh.end, tz);
    const available = Math.max(0, (end.getTime() - cursor.getTime()) / 60000);
    if (remaining <= available) return new Date(cursor.getTime() + remaining * 60000);
    remaining -= available;
    cursor = nextWorkingStart(new Date(end.getTime() + 60000), wh, tz);
  }
  return cursor;
}

export function fmtDate(d: Date | string | null | undefined, tz = DEFAULT_TZ): string {
  if (!d) return "—";
  if (typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d)) {
    return format(new Date(`${d}T12:00:00Z`), "d MMM yyyy");
  }
  return format(inTz(new Date(d), tz), "d MMM yyyy");
}
export function fmtDateTime(d: Date | string | null | undefined, tz = DEFAULT_TZ): string {
  if (!d) return "—";
  return format(inTz(new Date(d), tz), "d MMM yyyy, h:mm a");
}
export function fmtTime(d: Date | string | null | undefined, tz = DEFAULT_TZ): string {
  if (!d) return "—";
  return format(inTz(new Date(d), tz), "h:mm a");
}
export function fmtRelative(d: Date | string | null | undefined, now = new Date()): string {
  if (!d) return "never";
  const diff = new Date(d).getTime() - now.getTime();
  const abs = Math.abs(diff);
  const mins = Math.round(abs / 60000);
  const label = mins < 60 ? `${mins}m` : mins < 1440 ? `${Math.round(mins / 60)}h` : `${Math.round(mins / 1440)}d`;
  if (mins < 1) return "just now";
  return diff >= 0 ? `in ${label}` : `${label} ago`;
}
/** Value for <input type="datetime-local"> in the org time zone. */
export function toLocalInput(d: Date | null | undefined, tz = DEFAULT_TZ): string {
  if (!d) return "";
  return format(inTz(d, tz), "yyyy-MM-dd'T'HH:mm");
}
/** Parses a datetime-local value as org-time-zone wall clock. */
export function fromLocalInput(v: string, tz = DEFAULT_TZ): Date | null {
  if (!v) return null;
  const [date, time] = v.split("T");
  if (!date || !time) return null;
  return zoned(date, time.slice(0, 5), tz);
}

/** datetime-local value for "now + N hours" in the org time zone (used for server-rendered form defaults). */
export function localInputFromNow(hoursAhead = 0, tz = DEFAULT_TZ): string {
  return toLocalInput(new Date(Date.now() + hoursAhead * 3600_000), tz);
}
