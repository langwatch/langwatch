/**
 * When a widget stops following the dashboard's auto-refresh. The memory limit is per query, so a
 * query refused for memory is refused again over the same period; after three refusals in a row the
 * widget waits for the member instead (specs/analytics/dashboard-widget-resilience.feature).
 */

const MEMORY_REFUSALS_BEFORE_PAUSE = 3;

const MEMORY_REFUSAL_CODE = "query_memory_exceeded";

/** Under a memory refusal's own words, which already say why. */
const REFRESH_PAUSED_NOTE = "Auto-refresh is paused for this widget.";
/** On a card whose failure says nothing of memory, or that still shows an earlier chart. */
export const REFRESH_PAUSED_STRIP =
  "Auto-refresh is paused for this widget after repeated memory errors.";

/** The paused line under a failed card: short when the failure on show is the memory refusal. */
export function refreshPausedNote({ failureCode }: { failureCode: string }): string {
  return failureCode === MEMORY_REFUSAL_CODE ? REFRESH_PAUSED_NOTE : REFRESH_PAUSED_STRIP;
}

/** One read's streak after an outcome: a memory refusal adds one; anything else starts over. */
export function nextMemoryRefusals({
  refusals,
  code,
}: {
  refusals: number;
  /** The failure's code, or null for an answer. */
  code: string | null;
}): number {
  return code === MEMORY_REFUSAL_CODE ? refusals + 1 : 0;
}

/** Whether a widget on auto-refresh stops following it: any one of its reads reached the limit. */
export function widgetRefreshPaused({
  streaks,
  refreshing,
}: {
  streaks: readonly number[];
  /** The dashboard refreshes on a schedule; with none there is nothing to pause. */
  refreshing: boolean;
}): boolean {
  return refreshing && streaks.some((streak) => streak >= MEMORY_REFUSALS_BEFORE_PAUSE);
}
