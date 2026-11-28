/**
 * The engine's days. The engine buckets turns by UTC day, so these stay in UTC where cubeui's
 * `@/lib/day` counts the reader's local calendar days.
 */

/** Characters in an ISO timestamp up to and including the day: `2025-03-14`. */
const ISO_DAY_LENGTH = 10;

/**
 * A UTC calendar date, `2025-03-14`: what the engine means by a day.
 *
 * @param ms - The moment, in epoch milliseconds.
 * @returns The UTC day the moment falls on.
 */
export function formatUtcDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, ISO_DAY_LENGTH);
}

/**
 * A `[start, end)` period as its first and last UTC day, or the one day it is.
 *
 * @param window - The period, in epoch milliseconds, its end excluded.
 * @returns `2025-03-14 – 2025-03-20`, or `2025-03-14` for a single day.
 */
export function formatUtcWindow(window: { start: number; end: number }): string {
  const first = formatUtcDay(window.start);
  const last = formatUtcDay(window.end - 1);
  return first === last ? first : `${first} – ${last}`;
}
