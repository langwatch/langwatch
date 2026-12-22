import { isForbiddenAnswer } from "@langwatch/browser-host/session-version";
import { gatewayClient } from "@langwatch/gateway-client";
import { monitorClient } from "@langwatch/monitor-client";

import { type PublishImpact, workflowPublishImpactOf } from "../model/workflow-publish-impact.ts";

export interface WorkflowPublishImpactRead {
  data: PublishImpact | undefined;
  isLoading: boolean;
  /** A read failed; a guardrail read the person may not make only leaves guardrails out. */
  isError: boolean;
  retry: () => void;
}

/**
 * The online evaluations and guardrails a publish of this workflow changes. Monitors come from
 * monitor with the evaluator version each runs already resolved; gateway guardrails from gateway.
 */
export function useWorkflowPublishImpact({
  workflowId,
  projectId,
  workflowVersions,
}: {
  workflowId: string | undefined;
  projectId: string | undefined;
  workflowVersions: readonly { id: string; version: string }[];
}): WorkflowPublishImpactRead {
  const enabled = !!workflowId && !!projectId;
  const monitors = monitorClient.monitors.getAllForProject.useQuery(
    { projectId: projectId ?? "" },
    { enabled },
  );
  const guardrails = gatewayClient.gatewayGuardrails.list.useQuery(
    { projectId: projectId ?? "" },
    { enabled, retry: false },
  );
  const retry = () => {
    void monitors.refetch();
    if (guardrails.isError) void guardrails.refetch();
  };
  const isLoading = enabled && (monitors.isLoading || guardrails.isLoading);
  const guardrailsForbidden = guardrails.isError && isForbiddenAnswer(guardrails.error);
  const guardrailsFailed = guardrails.isError && !guardrails.data && !guardrailsForbidden;
  const isError = enabled && ((!monitors.data && monitors.isError) || guardrailsFailed);
  if (!workflowId || !monitors.data || isLoading || isError) {
    return { data: undefined, isLoading, isError, retry };
  }
  return {
    data: workflowPublishImpactOf({
      workflowId,
      monitors: monitors.data,
      gatewayGuardrails: guardrailsForbidden ? [] : (guardrails.data ?? []),
      workflowVersions,
    }),
    isLoading: false,
    isError: false,
    retry,
  };
}
