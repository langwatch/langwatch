/**
 * When an evaluation last ran, whatever window its page shows: its last run of this week from the
 * list's summaries, or of the last year when it has none this week. Undefined until that is known.
 * @see modules/monitor/specs/online-evaluation-results-screens.feature
 */
import { nowEpochMs } from "@langwatch/time";
import { useState } from "react";

import { windowBoundsOf } from "../model/online-evaluation-results-words.ts";
import { monitorApi } from "./monitor-api.ts";
import { useWeekSummary } from "./use-week-summary.ts";

export function useLastRunAt({
  projectId,
  monitorId,
  timeZone,
  enabled,
}: {
  projectId: string | undefined;
  monitorId: string | undefined;
  timeZone: string;
  enabled: boolean;
}): number | null | undefined {
  const week = useWeekSummary({ projectId, monitorId, enabled });
  // The bounds are fixed once, so a re-render never asks for a new key.
  const [year] = useState(() => windowBoundsOf({ window: "365d", now: nowEpochMs() }));
  const hasNoneThisWeek = week !== undefined && !week.lastRunAt;
  const older = monitorApi.evaluations.getOnlineEvaluationResults.useQuery(
    { projectId: projectId ?? "", monitorId: monitorId ?? "", ...year, timeZone },
    { enabled: enabled && !!projectId && !!monitorId && hasNoneThisWeek },
  );
  if (week?.lastRunAt) return week.lastRunAt;
  if (!hasNoneThisWeek || !older.data) return undefined;
  const runs = older.data.versions.map((version) => version.lastRunAt);
  return runs.length > 0 ? Math.max(...runs) : null;
}
