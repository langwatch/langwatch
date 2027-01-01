/**
 * Whether an online evaluation that is on or a gateway guardrail follows one of these labels, so
 * moving the label changes what it runs.
 * @see modules/monitor/specs/monitor-pii-switched-on.feature
 */
import { gatewayClient } from "@langwatch/gateway-client";

import { monitorApi } from "./monitor-api.ts";

/** Read again each time: an earlier copy of either list may miss the newest one. */
const FRESH = { retry: false, refetchOnMount: "always" } as const;

export function useLabelFollowers({
  projectId,
  evaluatorId,
  labels,
}: {
  projectId: string;
  evaluatorId: string;
  labels: readonly string[];
}): "loading" | "some" | "none" | "unknown" {
  const monitors = monitorApi.monitors.getAllForProject.useQuery({ projectId }, FRESH);
  const guardrails = gatewayClient.gatewayGuardrails.list.useQuery({ projectId }, FRESH);

  if (monitors.isError || guardrails.isError) return "unknown";
  if (!monitors.isFetchedAfterMount || !guardrails.isFetchedAfterMount) return "loading";
  const followers = [
    ...(monitors.data ?? []).filter(({ enabled }) => enabled),
    // One that uses an online evaluation is counted by that evaluation.
    ...(guardrails.data ?? []).filter(({ usesMonitor }) => !usesMonitor),
  ];
  const isFollowed = followers.some(
    (follower) =>
      follower.evaluatorId === evaluatorId &&
      !!follower.evaluatorLabel &&
      labels.includes(follower.evaluatorLabel),
  );
  return isFollowed ? "some" : "none";
}
