/**
 * One saved evaluation's row of the online evaluations list's seven-day summaries (ADR-245), so
 * its own pages say what the list says; a new evaluation reads nothing.
 */
import { monitorApi } from "./monitor-api.ts";
import { refetchWhileStopped } from "./refetch-while-stopped.ts";

export function useWeekSummary({
  projectId,
  monitorId,
  enabled = true,
}: {
  projectId: string | undefined;
  monitorId: string | undefined;
  /** Off until the project may read results. */
  enabled?: boolean;
}) {
  const summaries = monitorApi.evaluations.listOnlineEvaluationSummaries.useQuery(
    { projectId: projectId ?? "" },
    { enabled: enabled && !!projectId && !!monitorId, refetchOnMount: refetchWhileStopped },
  );
  return summaries.data?.evaluations.find((evaluation) => evaluation.monitorId === monitorId);
}
