/**
 * The organization's plan, read only where a pause or a run's error may show, so one stored with
 * the free words reads right for a paying organization (ADR-174 decision 19).
 */
import type { AutoPausedPlan } from "../model/auto-paused-words.ts";
import { useMonitorHost } from "../model/monitor-host.ts";
import { monitorApi } from "./monitor-api.ts";

export function useAutoPausedPlan({ enabled }: { enabled: boolean }): AutoPausedPlan {
  const host = useMonitorHost();
  const organizationId = host.scope().organizationId;
  // `plan.getActivePlan` asks organization:view; until it answers, a free-evals pause and its
  // runs read neutral words, so no organization is told to upgrade before its plan reads free.
  const canRead = !!organizationId && host.hasPermission("organization:view");
  const plan = monitorApi.plan.getActivePlan.useQuery(
    { organizationId: organizationId ?? "" },
    { enabled: enabled && canRead },
  );
  if (!plan.data) return "unread";
  return plan.data.free ? "free" : "paid";
}
