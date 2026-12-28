/** One evaluation's latest results on the Results tab, read while the editor is on (ADR-245). */

import { monitorApi } from "./monitor-api.ts";

/** How many of the newest results the Results tab lists. */
const LATEST_RESULTS_SHOWN = 10;

/** The evaluation's newest results in the window, newest first. */
export function useOnlineEvaluationLatestResults({
  projectId,
  monitorId,
  start,
  end,
  enabled,
  refreshMs,
}: {
  projectId: string | undefined;
  monitorId: string | undefined;
  start: number;
  end: number;
  enabled: boolean;
  /** How often they are read again while results still arrive; `false` once they do not. */
  refreshMs: () => number | false;
}) {
  return monitorApi.evaluations.listOnlineEvaluationLatestResults.useQuery(
    {
      projectId: projectId ?? "",
      monitorId: monitorId ?? "",
      start,
      end,
      limit: LATEST_RESULTS_SHOWN,
    },
    { enabled: !!projectId && !!monitorId && enabled, refetchInterval: refreshMs },
  );
}
