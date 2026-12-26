/**
 * The gateway guardrails that name their evaluator themselves: they run a new version of it with no
 * online evaluation in between.
 * @see modules/monitor/specs/monitor-pii-switched-on.feature
 */
import { gatewayClient } from "@langwatch/gateway-client";

import { startsPiiIn } from "../model/evaluator-uses.ts";

type NewVersion = Omit<Parameters<typeof startsPiiIn>[0], "monitors">;

export function useGatewayGuardrails({
  projectId,
  enabled,
}: {
  projectId: string;
  enabled: boolean;
}) {
  const { data } = gatewayClient.gatewayGuardrails.list.useQuery(
    { projectId },
    { enabled, retry: false },
  );
  return {
    /** Whether a new version may start PII detection in one; assumed while they are not known. */
    mayStartPii: (version: NewVersion): boolean => {
      if (!data) return version.isPii && !version.wasPii;
      const guardrails = data
        .filter(({ usesMonitor }) => !usesMonitor)
        .map(({ id, evaluatorId, evaluatorLabel }) => ({
          id,
          evaluatorId,
          evaluatorLabel,
          enabled: true,
        }));
      return startsPiiIn({ ...version, monitors: guardrails }).length > 0;
    },
  };
}
