/**
 * The process watchdog sits above the queue drain, leaving room for the rest
 * of the teardown. The chart renders both from one shutdownDrainSeconds with
 * the same slack (langwatch.shutdownEnv in charts/langwatch).
 */

/** The process teardown's share of the close slack: what no drain may eat into. */
export const TEARDOWN_RESERVE_MS = 15_000;

/** Room above the queue drain for App.close (5s) and process teardown (15s). */
export const SHUTDOWN_CLOSE_SLACK_MS = 5_000 + TEARDOWN_RESERVE_MS;

/** The deadline when neither the deadline nor the drain is configured. */
export const DEFAULT_SHUTDOWN_DEADLINE_MS = 60_000;

type DeclaredBudget = Readonly<{
  deadlineMs: number | undefined;
  queueDrainMs: number | undefined;
}>;

/** The deadline the deployment declared: explicit, else the queue drain plus the close slack. */
function declaredDeadlineMs({ deadlineMs, queueDrainMs }: DeclaredBudget): number | undefined {
  if (deadlineMs !== undefined) return deadlineMs;
  return queueDrainMs === undefined ? undefined : queueDrainMs + SHUTDOWN_CLOSE_SLACK_MS;
}

/** An explicit deadline wins; otherwise it follows the drain it must outlast. */
export function processShutdownDeadlineMs(budget: DeclaredBudget): number {
  return declaredDeadlineMs(budget) ?? DEFAULT_SHUTDOWN_DEADLINE_MS;
}

/** The http door's own phase ceiling: half the 15s process teardown (main's budget.ts). */
export const HTTP_CLOSE_PHASE_MS = 7_500;

/** What in-flight requests get with no declared budget; the ceiling keeps 2s for the teardown. */
export const HTTP_DRAIN_GRACE_MS = HTTP_CLOSE_PHASE_MS - 2_000;

/** After a cut, what a handler gets to unwind before the stores close; half the 2s above. */
export const HANDLER_UNWIND_MS = 1_000;

/**
 * What in-flight requests get before they are cut: the budget the deployment declared, less the
 * teardown's slack; a server hosted in another process, or given no budget, keeps the short grace.
 * Spec: specs/setup/server-health-door.feature
 */
export function applicationDrainGraceMs({
  ownsProcess,
  ...budget
}: DeclaredBudget & Readonly<{ ownsProcess: boolean | undefined }>): number {
  if (ownsProcess === false) return HTTP_DRAIN_GRACE_MS;
  const declared = declaredDeadlineMs(budget);
  if (declared === undefined) return HTTP_DRAIN_GRACE_MS;
  return Math.max(HTTP_DRAIN_GRACE_MS, declared - SHUTDOWN_CLOSE_SLACK_MS);
}
