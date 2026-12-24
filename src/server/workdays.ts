/**
 * Working-day rules shared by everything that schedules work. The clinic's working
 * days come from Settings → Organisation (Monday–Saturday by default, so no task is
 * ever scheduled on a Sunday). Every system-created task goes through these helpers,
 * and manual date pickers are validated with `assertWorkingDay`.
 */
import type { Settings } from "./settings";
import { invalid } from "./errors";
import { addDaysStr, dateStr, DEFAULT_TZ, hhmm, inTz, toLocalInput, zoned } from "@/lib/time";

export const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;
const FALLBACK_DAYS = [1, 2, 3, 4, 5, 6];

const tzOf = (s: Settings) => s.org.timezone || DEFAULT_TZ;

/** Working weekdays (0 = Sunday … 6 = Saturday). Falls back to Monday–Saturday if misconfigured. */
export function workingDays(settings: Settings): number[] {
  const days = (settings.org.workingHours?.days ?? []).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6);
  return days.length ? days : FALLBACK_DAYS;
}

export function weekdayOf(day: string, settings: Settings): number {
  const tz = tzOf(settings);
  return inTz(zoned(day, "12:00", tz), tz).getDay();
}

export function isWorkingDate(day: string, settings: Settings): boolean {
  return workingDays(settings).includes(weekdayOf(day, settings));
}

/** The same date if it is a working day, otherwise the next working day. */
export function nextWorkingDate(day: string, settings: Settings): string {
  let d = day;
  for (let i = 0; i < 7 && !isWorkingDate(d, settings); i++) d = addDaysStr(d, 1);
  return d;
}

export function isOnWorkingDay(at: Date, settings: Settings): boolean {
  return isWorkingDate(dateStr(at, tzOf(settings)), settings);
}

/** Moves an instant that falls on a non-working day to the next working day, keeping the local time. */
export function onWorkingDay(at: Date, settings: Settings): Date {
  const tz = tzOf(settings);
  const day = dateStr(at, tz);
  const next = nextWorkingDate(day, settings);
  return next === day ? at : zoned(next, hhmm(at, tz), tz);
}

/**
 * Earliest slot for work that is due now: about 30 minutes from now, inside working
 * hours on a working day (after hours or on a day off it moves to the next working
 * morning).
 */
export function earliestWorkingSlot(now: Date, settings: Settings): Date {
  const tz = tzOf(settings);
  const { start, end } = settings.org.workingHours;
  const slot = new Date(Math.ceil((now.getTime() + 30 * 60_000) / (5 * 60_000)) * 5 * 60_000);
  const day = dateStr(slot, tz);
  const time = hhmm(slot, tz);
  if (isWorkingDate(day, settings)) {
    if (time < start) return zoned(day, start, tz);
    if (time < end) return slot;
    return zoned(nextWorkingDate(addDaysStr(day, 1), settings), start, tz);
  }
  return zoned(nextWorkingDate(day, settings), start, tz);
}

/** Adds whole days to an instant (local calendar), then moves it off any non-working day. */
export function addWorkingDays(at: Date, days: number, settings: Settings): Date {
  const tz = tzOf(settings);
  return onWorkingDay(zoned(addDaysStr(dateStr(at, tz), days), hhmm(at, tz), tz), settings);
}

/** Rejects a date a person picked when it falls on a day the clinic is closed. */
export function assertWorkingDay(at: Date, settings: Settings, field = "scheduledAt") {
  if (isOnWorkingDay(at, settings)) return;
  const day = DAY_NAMES[inTz(at, tzOf(settings)).getDay()];
  const open = workingDays(settings).slice().sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map((d) => DAY_NAMES[d].slice(0, 3)).join(", ");
  throw invalid(`${day} is not a working day, so no tasks can be scheduled on it. Please choose another day (working days: ${open}).`, { [field]: `${day} is not a working day` });
}

/** `now` on a working day, otherwise the next working morning (for "do this now" system tasks). */
export function nowOrNextWorkingSlot(now: Date, settings: Settings): Date {
  return isOnWorkingDay(now, settings) ? now : earliestWorkingSlot(now, settings);
}

/** The same date if it is a working day, otherwise the closest earlier working day. */
export function previousWorkingDate(day: string, settings: Settings): string {
  let d = day;
  for (let i = 0; i < 7 && !isWorkingDate(d, settings); i++) d = addDaysStr(d, -1);
  return d;
}

/** datetime-local value for "now + N hours", moved off non-working days (form defaults). */
export function workingInputFromNow(hoursAhead: number, settings: Settings): string {
  return toLocalInput(onWorkingDay(new Date(Date.now() + hoursAhead * 3600_000), settings), tzOf(settings));
}
