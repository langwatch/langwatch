/**
 * Pure day arithmetic for the PII redaction outcome tally: UTC day starts and the days a range
 * touches. Spec: modules/data-privacy/specs/pii-redaction-outcome-tally.feature
 */
const DAY_MS = 24 * 60 * 60 * 1000;

/** The start of the UTC day `ms` falls in, epoch ms. */
export function utcDayStartOf(ms: number): number {
  return Math.floor(ms / DAY_MS) * DAY_MS;
}

/** The first and last UTC day a non-empty half-open range touches. */
export function utcDaysOf({ since, until }: { since: number; until: number }): {
  firstDay: number;
  lastDay: number;
} {
  return { firstDay: utcDayStartOf(since), lastDay: utcDayStartOf(Math.max(since, until - 1)) };
}
