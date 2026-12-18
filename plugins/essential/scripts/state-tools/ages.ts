/**
 * the ages at which a stream asks for attention: its overview row going stale, and its directory archiving
 * @module
 */

/** days a landed stream rests in `works/` before it may archive; `directions/retirement.md` gives the reason */
export const ARCHIVE_DAYS = 3;

/** days a stream may go without a journal `status` event before an overview write names it stale, as one whose update may have been forgotten, such as a pull request merged without the stream being told: the span matches `ARCHIVE_DAYS`, so a landing nobody recorded is noticed by the time a recorded one would archive */
export const STALE_DAYS = 3;

/** milliseconds in a day */
const DAY_MS = 86_400_000;

/**
 * tells whether a stream row's last progress is more than `STALE_DAYS` calendar days before now
 * @param lastProgress the row's `lastProgress`, a `YYYY-MM-DD` date
 * @param now the time of the write
 * @returns true when the row is stale
 */
export function isStale(lastProgress: string, now: Date): boolean {
  return (Date.parse(progressDate(now)) - Date.parse(lastProgress)) / DAY_MS > STALE_DAYS;
}

/**
 * writes the date a stream progressed, as a row's `lastProgress` holds it
 * @param now the time of the status event
 * @returns its UTC calendar date, `YYYY-MM-DD`
 */
export function progressDate(now: Date): string {
  return now.toISOString().slice(0, 10);
}
