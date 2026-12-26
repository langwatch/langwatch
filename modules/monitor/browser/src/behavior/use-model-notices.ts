import type { SavedModelNotice } from "@langwatch/model-provider-contract";
import type { MonitorModelSettings } from "@langwatch/monitor-contract";

import { isOnShuttingDownModel, monitorModelNoticeOf } from "../model/monitor-model-notice.ts";
import { monitorApi } from "./monitor-api.ts";

/**
 * What each monitor's row says about its model's shutdown, by monitor id. A custom model keeps
 * answering, so the providers are read first, and only when some monitor has something to say.
 */
export function useModelNotices({
  projectId,
  monitors = [],
}: {
  projectId: string | undefined;
  monitors: readonly (MonitorModelSettings & { id: string })[] | undefined;
}): ReadonlyMap<string, SavedModelNotice> {
  const noticed = monitors.filter(isOnShuttingDownModel);
  const { data: providers } = monitorApi.modelProvider.listAllForProjectForFrontend.useQuery(
    { projectId: projectId ?? "" },
    { enabled: !!projectId && noticed.length > 0 },
  );
  if (!providers) return new Map();
  return new Map(
    noticed.map((monitor) => [monitor.id, monitorModelNoticeOf({ monitor, providers })]),
  );
}
