/**
 * The share of a saved evaluation's judge input its runs this week read from the prompt cache,
 * from the online evaluations list's summaries (ADR-249). A new evaluation reads nothing.
 */
import { monitorApi } from "./monitor-api.ts";

export function usePromptCacheShare({
  projectId,
  monitorId,
}: {
  projectId: string;
  monitorId: string | undefined;
}): number | null {
  const summaries = monitorApi.evaluations.listOnlineEvaluationSummaries.useQuery(
    { projectId },
    { enabled: !!monitorId },
  );
  const summary = summaries.data?.evaluations.find(
    (evaluation) => evaluation.monitorId === monitorId,
  );
  return summary?.promptCacheShare ?? null;
}
