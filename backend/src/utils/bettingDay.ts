/**
 * Myanmar Football Day helpers.
 *
 * 555Mix releases new odds at 12:00 PM Myanmar Time (MMT, UTC+6:30 / 05:30 UTC),
 * so a "football day" runs from noon to noon instead of midnight to midnight:
 *   12:00 PM MMT today  ->  11:59 AM MMT tomorrow
 *
 * This keeps European and late-night fixtures (21:00-04:00 MMT) visible on the
 * Home feed through the night and morning instead of disappearing at midnight.
 */

export const MMT_OFFSET_MINUTES = 6 * 60 + 30;
/** Football Day starts at 12:00 PM MMT (05:30 UTC). */
export const FOOTBALL_DAY_START_HOUR_MMT = 12;
const DAY_MS = 24 * 60 * 60 * 1000;
const MMT_OFFSET_MS = MMT_OFFSET_MINUTES * 60 * 1000;

/**
 * Return the most recent 12:00 PM MMT Football Day start at or before `at`.
 * Example: 2026-12-09 11:00 MMT -> 2026-12-08 12:00 MMT;
 *          2026-12-09 13:00 MMT -> 2026-12-09 12:00 MMT.
 */
export function footballDayStart(at: Date = new Date()): Date {
  const shifted = new Date(at.getTime() + MMT_OFFSET_MS);
  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth();
  const day = shifted.getUTCDate();

  const noonUtcMs =
    Date.UTC(year, month, day, FOOTBALL_DAY_START_HOUR_MMT, 0, 0, 0) - MMT_OFFSET_MS;
  return new Date(at.getTime() >= noonUtcMs ? noonUtcMs : noonUtcMs - DAY_MS);
}

/**
 * End of the current Football Day: 11:59:59.999 AM MMT the next day.
 * Matches at 12:00 PM MMT already belong to the next Football Day.
 */
export function footballDayEnd(at: Date = new Date()): Date {
  return new Date(footballDayStart(at).getTime() + DAY_MS - 1);
}

/** Return the next 12:00 PM MMT Football Day start strictly after `at`. */
export function nextFootballDayStart(at: Date = new Date()): Date {
  return new Date(footballDayStart(at).getTime() + DAY_MS);
}

/** True when `date` falls inside the 12:00 PM -> 11:59 AM MMT Football Day of `now`. */
export function isInFootballDay(date: Date, now: Date = new Date()): boolean {
  const start = footballDayStart(now).getTime();
  const end = footballDayEnd(now).getTime();
  return date.getTime() >= start && date.getTime() <= end;
}

/** @deprecated Use {@link footballDayStart}; kept for existing call sites. */
export function bettingCycleStart(at: Date = new Date()): Date {
  return footballDayStart(at);
}

/** @deprecated Use {@link nextFootballDayStart}; kept for existing call sites. */
export function nextBettingCycleStart(at: Date = new Date()): Date {
  return nextFootballDayStart(at);
}

/** @deprecated Use {@link isInFootballDay}; kept for existing call sites. */
export function isInCurrentBettingCycle(date: Date, now: Date = new Date()): boolean {
  return isInFootballDay(date, now);
}

/** Compact MMT label for a Football Day start, e.g. "2026-12-09 12:00 MMT". */
export function bettingCycleLabel(at: Date = new Date()): string {
  const start = footballDayStart(at);
  const shifted = new Date(start.getTime() + MMT_OFFSET_MS);
  return `${shifted.toISOString().slice(0, 10)} 12:00 MMT`;
}

/** Compact MMT label for the full Football Day window, e.g. "2026-12-09 12:00 -> 2026-12-10 11:59 MMT". */
export function footballDayWindowLabel(at: Date = new Date()): string {
  const start = new Date(footballDayStart(at).getTime() + MMT_OFFSET_MS)
    .toISOString()
    .slice(0, 10);
  const end = new Date(footballDayEnd(at).getTime() + MMT_OFFSET_MS)
    .toISOString()
    .slice(0, 10);
  return `${start} 12:00 -> ${end} 11:59 MMT`;
}
