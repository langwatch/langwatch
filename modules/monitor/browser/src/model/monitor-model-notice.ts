import {
  isCustomModelOf,
  type SavedModelNotice,
  savedModelNoticeOf,
} from "@langwatch/model-provider-contract";
import { type MonitorModelSettings, savedModelOfMonitor } from "@langwatch/monitor-contract";

type StoredProviders = Parameters<typeof isCustomModelOf>[0]["providers"];

export const isOnShuttingDownModel = (monitor: MonitorModelSettings): boolean =>
  savedModelNoticeOf({ modelId: savedModelOfMonitor(monitor) }).isDue;

/** What a row says about its model's shutdown: nothing for a model an admin added as custom. */
export function monitorModelNoticeOf({
  monitor,
  providers,
}: {
  monitor: MonitorModelSettings;
  providers: StoredProviders;
}): SavedModelNotice {
  const modelId = savedModelOfMonitor(monitor);
  return isCustomModelOf({ modelId, providers })
    ? { isDue: false }
    : savedModelNoticeOf({ modelId });
}
