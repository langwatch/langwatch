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
}: {
  projectId: string | undefined;
  monitorId: string | undefined;
  start: number;
  end: number;
  enabled: boolean;
}) {
  return monitorApi.evaluations.listOnlineEvaluationLatestResults.useQuery(
    {
      projectId: projectId ?? "",
      monitorId: monitorId ?? "",
      start,
      end,
      limit: LATEST_RESULTS_SHOWN,
    },
    { enabled: !!projectId && !!monitorId && enabled },
  );
}
