import { evaluatorClient } from "@langwatch/evaluator-client";
import { gatewayClient } from "@langwatch/gateway-client";
import { monitorClient } from "@langwatch/monitor-client";

import {
  labelledEvaluatorIdsOf,
  type PublishImpact,
  workflowPublishImpactOf,
} from "../model/workflow-publish-impact.ts";

/**
 * The online evaluations and guardrails a publish of this workflow changes, each read from its
 * owner: evaluators and their versions from evaluator, monitors from monitor and gateway
 * guardrails from gateway. A guardrail read that fails or is forbidden leaves guardrails out.
 */
export function useWorkflowPublishImpact({
  workflowId,
  projectId,
  workflowVersions,
}: {
  workflowId: string | undefined;
  projectId: string | undefined;
  workflowVersions: readonly { id: string; version: string }[];
}): { data: PublishImpact | undefined; isLoading: boolean } {
  const enabled = !!workflowId && !!projectId;
  const scope = { workflowId: workflowId ?? "", projectId: projectId ?? "" };
  const evaluators = evaluatorClient.evaluators.listByWorkflow.useQuery(scope, { enabled });
  const monitors = monitorClient.monitors.getAllForProject.useQuery(
    { projectId: scope.projectId },
    { enabled },
  );
  const guardrails = gatewayClient.gatewayGuardrails.list.useQuery(
    { projectId: scope.projectId },
    { enabled, retry: false },
  );
  const labelledIds = labelledEvaluatorIdsOf({
    evaluators: evaluators.data ?? [],
    monitors: monitors.data ?? [],
  });
  const versions = evaluatorClient.useQueries((t) =>
    labelledIds.map((evaluatorId) =>
      t.evaluators.listVersions({ projectId: scope.projectId, evaluatorId }, { enabled }),
    ),
  );

  const isLoading =
    evaluators.isLoading ||
    monitors.isLoading ||
    guardrails.isLoading ||
    versions.some((version) => version.isLoading);
  if (!workflowId || !evaluators.data || !monitors.data || isLoading) {
    return { data: undefined, isLoading };
  }
  const versionsByEvaluator = Object.fromEntries(
    labelledIds.map((evaluatorId, index) => [evaluatorId, versions[index]?.data?.versions]),
  );
  return {
    data: workflowPublishImpactOf({
      workflowId,
      evaluators: evaluators.data,
      monitors: monitors.data,
      versionsByEvaluator,
      gatewayGuardrails: guardrails.data ?? [],
      workflowVersions,
    }),
    isLoading: false,
  };
}
