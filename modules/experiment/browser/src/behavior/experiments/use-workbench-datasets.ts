import type { WorkbenchDatasets } from "../../model/experiments/experiment-list-row.ts";
import { experimentApi } from "../experiment-api.ts";
import { RUNS_CACHE_MS } from "./use-experiment-list-runs.ts";

/**
 * The datasets a workbench experiment is set up with, read only while `enabled` (a row is open
 * and the list named none). Cached five minutes, so a closed row keeps the name it learned.
 */
export function useWorkbenchDatasets({
  projectId,
  experimentSlug,
  enabled,
}: {
  projectId: string;
  experimentSlug: string;
  enabled: boolean;
}): WorkbenchDatasets | undefined {
  const query = experimentApi.experiments.getEvaluationsV3BySlug.useQuery(
    { projectId, experimentSlug },
    {
      enabled,
      refetchOnWindowFocus: false,
      staleTime: RUNS_CACHE_MS,
      gcTime: RUNS_CACHE_MS,
      retry: false,
    },
  );
  return query.data?.workbenchState ?? undefined;
}
