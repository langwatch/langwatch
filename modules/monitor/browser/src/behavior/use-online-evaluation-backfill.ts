/** An online evaluation's backfill: its state, preview from a date, start and stop (ADR-277). */
import type { OnlineEvaluationBackfill } from "@langwatch/evaluation-contract";

import { monitorApi } from "./monitor-api.ts";

/** How often a running backfill is read. */
const RUNNING_REFRESH_MS = 5_000;

export function useOnlineEvaluationBackfill({
  projectId,
  monitorId,
  enabled,
  onStopFailed,
}: {
  projectId: string;
  monitorId: string;
  enabled: boolean;
  onStopFailed: (error: unknown) => void;
}) {
  const utils = monitorApi.useUtils();
  const key = { projectId, monitorId };
  const hold = (backfill: OnlineEvaluationBackfill) =>
    utils.evaluations.getOnlineEvaluationBackfill.setData(key, (state) => ({
      refusal: state?.refusal ?? null,
      backfill,
    }));
  const state = monitorApi.evaluations.getOnlineEvaluationBackfill.useQuery(key, {
    enabled,
    // Its counts are a row, not events, so no read hint names them: read on the clock.
    refetchInterval: (query) =>
      query.state.data?.backfill?.status === "running" ? RUNNING_REFRESH_MS : false,
  });
  const start = monitorApi.evaluations.startOnlineEvaluationBackfill.useMutation({
    onSuccess: hold,
  });
  const stop = monitorApi.evaluations.stopOnlineEvaluationBackfill.useMutation({
    onSuccess: hold,
    onError: onStopFailed,
  });
  return { state, start, stop };
}

/** What a backfill from `from` would judge and cost; read once per date. */
export function useOnlineEvaluationBackfillPreview({
  projectId,
  monitorId,
  from,
}: {
  projectId: string;
  monitorId: string;
  from: number | undefined;
}) {
  return monitorApi.evaluations.previewOnlineEvaluationBackfill.useQuery(
    { projectId, monitorId, from: from ?? 0 },
    {
      enabled: from !== undefined,
      // It reads thousands of traces, so it is asked again only for another date or by a retry.
      staleTime: Number.POSITIVE_INFINITY,
      refetchOnWindowFocus: false,
      retry: false,
    },
  );
}
