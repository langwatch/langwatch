/**
 * The share of a saved evaluation's judge input its runs this week read from the prompt cache,
 * from the online evaluations list's summaries (ADR-249). A new evaluation reads nothing.
 */
import { useWeekSummary } from "./use-week-summary.ts";

export function usePromptCacheShare({
  projectId,
  monitorId,
}: {
  projectId: string;
  monitorId: string | undefined;
}): number | null {
  return useWeekSummary({ projectId, monitorId })?.promptCacheShare ?? null;
}
