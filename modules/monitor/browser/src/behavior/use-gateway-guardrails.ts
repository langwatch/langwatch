/**
 * The gateway guardrails that name their evaluator themselves, for the evaluator page: they run a
 * new version with no online evaluation in between. Without the right to see them there are none.
 * @see modules/monitor/specs/monitor-pii-switched-on.feature
 */
import { isForbiddenAnswer } from "@langwatch/browser-host/session-version";
import { gatewayClient } from "@langwatch/gateway-client";

export function useGatewayGuardrails({
  projectId,
  enabled,
}: {
  projectId: string;
  enabled: boolean;
}) {
  const query = gatewayClient.gatewayGuardrails.list.useQuery(
    { projectId },
    { enabled, retry: false },
  );
  const isForbidden = query.isError && isForbiddenAnswer(query.error);
  return {
    guardrails: (query.data ?? [])
      .filter(({ usesMonitor }) => !usesMonitor)
      .map(({ id, evaluatorId, evaluatorLabel }) => ({
        id,
        evaluatorId,
        evaluatorLabel,
        enabled: true,
      })),
    isFailed: query.isError && !query.data && !isForbidden,
    isRead: query.isError || !!query.data,
  };
}
