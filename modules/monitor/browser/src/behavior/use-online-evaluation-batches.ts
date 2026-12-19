/** A batch-level evaluation's windows for the Results tab, newest first (ADR-261). */

import type { OnlineEvaluationBatches } from "@langwatch/evaluation-contract";

import { monitorApi } from "./monitor-api.ts";

/** How often a window still judging is read again. */
const RUNNING_REFRESH_MS = 15_000;

function isJudging(data: OnlineEvaluationBatches | undefined): boolean {
  return data?.batches.some((batch) => batch.status === "running") === true;
}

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
      refetchInterval: (query) => (isJudging(query.state.data) ? RUNNING_REFRESH_MS : false),
    },
  );
}
