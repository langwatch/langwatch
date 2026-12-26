/** An online evaluation's backfill: its state, preview from a date, start and stop (ADR-277). */
import type { OnlineEvaluationBackfill } from "@langwatch/evaluation-contract";
import { nowEpochMs } from "@langwatch/time";

import { resultsRefreshMsOf } from "../model/online-evaluation-backfill-words.ts";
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
    // Its counts are a row, not events, so no read hint names them: read on the clock, and for a
    // while after it ended, as the judge calls that were out still settle.
    refetchInterval: ({ state: { data } }) =>
      data?.backfill?.status === "running"
        ? RUNNING_REFRESH_MS
        : resultsRefreshMsOf({ backfill: data?.backfill, nowMs: nowEpochMs() }),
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

/** What a backfill from `from` would judge and cost; read each time the dialog asks for a date. */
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
      // An older answer is no price to confirm, and each one reads thousands of traces.
      gcTime: 0,
      refetchOnMount: "always",
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      retry: false,
    },
  );
}
