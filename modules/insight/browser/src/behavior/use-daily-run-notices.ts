/**
 * The inbox's notices of daily runs that filed nothing because they failed or never finished.
 * Read beside the inbox under the same rule; a read that fails shows no notice, never an error.
 * @see modules/insight/specs/insight-daily-run-hardening.feature
 */

import { nowInstant } from "@langwatch/time";
import { useMemo } from "react";

import { type DailyRunNotice, dailyRunNotices } from "../model/daily-run-notice.ts";
import { useInsightHost } from "../model/insight-host.ts";
import { insightApi } from "./insight-api.ts";
import { useInsightsUnavailable } from "./use-insights-shown.ts";

export function useDailyRunNotices(): readonly DailyRunNotice[] {
  const host = useInsightHost();
  const project = host.project();
  const available = useInsightsUnavailable() === undefined;
  const query = insightApi.insights.getDailyRuns.useQuery(
    { projectId: project?.id ?? "" },
    { enabled: available },
  );
  return useMemo(
    () =>
      available && query.data
        ? dailyRunNotices({ runs: query.data, now: nowInstant().epochMilliseconds })
        : [],
    [available, query.data],
  );
}
