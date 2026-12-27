/**
 * Whether a check other than this evaluation runs the evaluator, so a new version of it starts
 * there even while this evaluation is saved switched off.
 * @see modules/monitor/specs/monitor-pii-switched-on.feature
 */
import { gatewayClient } from "@langwatch/gateway-client";

import { monitorApi } from "./monitor-api.ts";

export function useFollowedElsewhere({
  projectId,
  monitorId,
  evaluatorId,
}: {
  projectId: string;
  monitorId: string | undefined;
  /** Undefined asks nothing: no version of a saved evaluator is about to be written. */
  evaluatorId: string | undefined;
}): boolean {
  const enabled = evaluatorId !== undefined;
  const monitors = monitorApi.monitors.getAllForProject.useQuery({ projectId }, { enabled });
  const guardrails = gatewayClient.gatewayGuardrails.list.useQuery(
    { projectId },
    { enabled, retry: false },
  );
  if (!enabled) return false;
  // Lists that are not known count as followed: the version would start there unasked.
  if (!monitors.data || !guardrails.data) return true;
  const others = [
    ...monitors.data.filter((monitor) => monitor.enabled && monitor.id !== monitorId),
    ...guardrails.data.filter(({ usesMonitor }) => !usesMonitor),
  ];
  return others.some((check) => check.evaluatorId === evaluatorId);
}
