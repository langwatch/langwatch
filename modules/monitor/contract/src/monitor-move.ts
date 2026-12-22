/**
 * The every-trace query the upgrade writes for a trace-level online evaluation whose
 * preconditions hold for every trace, and whether a monitor's query is exactly that mapping.
 * @see modules/monitor/specs/monitor-query.feature
 */
import type { Monitor } from "./monitor.ts";

/**
 * The statement the editor prints for "every trace" with no variables: its plan streams, has no
 * condition and keeps the monitor's own mappings, so it judges what empty preconditions judge.
 */
export const MONITOR_MOVED_QUERY = "SELECT TraceId\nFROM traces";

function holdsForEveryTrace(preconditions: unknown): boolean {
  if (preconditions === null || preconditions === undefined) return true;
  return Array.isArray(preconditions) && preconditions.length === 0;
}

/**
 * Whether a monitor's query is the move's mapping of its own preconditions, with no daily cap,
 * end rule or schedule, so the preconditions judge exactly what the query does. It runs on its
 * preconditions while release_online_evaluations_editor is off, and never waits for the editor.
 */
export function queryRunsAsPreconditions(
  monitor: Pick<Monitor, "level" | "executionMode" | "preconditions"> &
    Partial<Pick<Monitor, "query" | "dailyCapUsd" | "endRule" | "schedule">>,
): boolean {
  if (monitor.query !== MONITOR_MOVED_QUERY) return false;
  if ([monitor.dailyCapUsd, monitor.endRule, monitor.schedule].some((value) => value != null)) {
    return false;
  }
  return (
    monitor.executionMode === "ON_MESSAGE" &&
    monitor.level === "trace" &&
    holdsForEveryTrace(monitor.preconditions)
  );
}
