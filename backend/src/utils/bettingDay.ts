/**
 * Myanmar betting-day helpers.
 *
 * 555Mix releases new odds at 12:00 PM Myanmar Time (MMT, UTC+6:30 / 05:30 UTC),
 * so a "betting day" runs from noon to noon instead of midnight to midnight.
 */

export const MMT_OFFSET_MINUTES = 6 * 60 + 30;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Return the most recent 12:00 PM MMT boundary at or before `at`.
 * Example: 2026-12-09 11:00 MMT -> 2026-12-08 12:00 MMT;
 *          2026-12-09 13:00 MMT -> 2026-12-09 12:00 MMT.
 */
export function bettingCycleStart(at: Date = new Date()): Date {
  const offsetMs = MMT_OFFSET_MINUTES * 60 * 1000;
  const shifted = new Date(at.getTime() + offsetMs);
  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth();
  const day = shifted.getUTCDate();

  const noonUtcMs = Date.UTC(year, month, day, 12, 0, 0, 0) - offsetMs;
  return new Date(at.getTime() >= noonUtcMs ? noonUtcMs : noonUtcMs - DAY_MS);
}

/** Return the next 12:00 PM MMT boundary strictly after `at`. */
export function nextBettingCycleStart(at: Date = new Date()): Date {
  const current = bettingCycleStart(at);
  return new Date(current.getTime() + DAY_MS);
}

/** True when `date` falls in the same noon-to-noon betting cycle as `now`. */
export function isInCurrentBettingCycle(date: Date, now: Date = new Date()): boolean {
  return date.getTime() >= bettingCycleStart(now).getTime();
}

/** Compact MMT label for a cycle start, e.g. "2026-12-09 12:00 MMT". */
export function bettingCycleLabel(at: Date = new Date()): string {
  const start = bettingCycleStart(at);
  const shifted = new Date(start.getTime() + MMT_OFFSET_MINUTES * 60 * 1000);
  return `${shifted.toISOString().slice(0, 10)} 12:00 MMT`;
}
