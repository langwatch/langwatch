import { WIDGET_COLUMNS_REPLAY_HOURS } from "./trace-widget-columns.rules.ts";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** How far before an evaluation its trace is first looked for; past it, one read of the reach. */
export const TRACE_LOOKBACK_MS = 35 * DAY_MS;

/** The furthest an anchor is looked for: the stock widgets' reach, past which no row is read. */
export const TRACE_REACH_MS = WIDGET_COLUMNS_REPLAY_HOURS * HOUR_MS;

/** How far after the evaluation: a trace's anchor never follows its evaluation by more. */
export const TRACE_LOOKAHEAD_MS = DAY_MS;

/**
 * Whether a trace's OccurredAt lies in the range an evaluation at `nearMs` looks it up in, on its
 * own: from the reach before it to the lookahead after it.
 */
export function isWithinTraceAnchorReach({
  occurredAtMs,
  nearMs,
}: {
  occurredAtMs: number;
  nearMs: number;
}): boolean {
  return occurredAtMs >= nearMs - TRACE_REACH_MS && occurredAtMs <= nearMs + TRACE_LOOKAHEAD_MS;
}
