/** How far either side of a caller's `scheduledAt` a run lookup reads. */
export const DEFAULT_SCHEDULED_AT_SLACK_MS = 7 * 24 * 60 * 60 * 1000;

/** How many days back a read of a trace's runs looks when the caller names none. */
export const DEFAULT_TRACE_LOOKBACK_DAYS = 7;
