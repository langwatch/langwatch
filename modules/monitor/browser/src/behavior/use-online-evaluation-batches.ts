/** A batch-level evaluation's windows for the Results tab, newest first (ADR-261). */

import { batchesRefreshMsOf } from "../model/online-evaluation-batch.ts";
import { monitorApi } from "./monitor-api.ts";

export function useOnlineEvaluationBatches({
  projectId,
  monitorId,
  enabled,
}: {
  projectId: string;
  monitorId: string;
  enabled: boolean;
}) {
  return monitorApi.evaluations.listOnlineEvaluationBatches.useQuery(
    { projectId, monitorId, limit: 50 },
    {
      enabled,
      // Windows and tallies record no events, so no read hint names them: read on the clock.
      refetchInterval: (query) => batchesRefreshMsOf(query.state.data?.batches),
    },
  );
}
