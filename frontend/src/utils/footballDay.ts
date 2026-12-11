const MMT_OFFSET_MINUTES = 6 * 60 + 30;
const MMT_OFFSET_MS = MMT_OFFSET_MINUTES * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

function formatMmtDate(value: Date): string {
  const shifted = new Date(value.getTime() + MMT_OFFSET_MS);
  return `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(
    shifted.getUTCDate()
  )}`;
}

/** Start of the Myanmar Football Day (12:00 PM MMT) containing `now`. */
export function footballDayStart(now: Date = new Date()): Date {
  const shifted = new Date(now.getTime() + MMT_OFFSET_MS);
  const noonUtcMs =
    Date.UTC(
      shifted.getUTCFullYear(),
      shifted.getUTCMonth(),
      shifted.getUTCDate(),
      12,
      0,
      0,
      0
    ) - MMT_OFFSET_MS;
  return new Date(now.getTime() >= noonUtcMs ? noonUtcMs : noonUtcMs - DAY_MS);
}

/** End of the Myanmar Football Day (11:59 AM MMT next day). */
export function footballDayEnd(now: Date = new Date()): Date {
  return new Date(footballDayStart(now).getTime() + DAY_MS - 1);
}

/** Human label for a 12:00 PM -> 11:59 AM MMT window. */
export function formatFootballDayWindow(start?: string, end?: string): string {
  const startDate = start ? new Date(start) : footballDayStart();
  const endDate = end ? new Date(end) : footballDayEnd();
  if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) return '';
  return `${formatMmtDate(startDate)} 12:00 PM – ${formatMmtDate(endDate)} 11:59 AM MMT`;
}

/** Label for the Football Day containing `now`. */
export function currentFootballDayWindowLabel(now: Date = new Date()): string {
  return formatFootballDayWindow(
    footballDayStart(now).toISOString(),
    footballDayEnd(now).toISOString()
  );
}
