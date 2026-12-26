/**
 * The gateway guardrails that name their evaluator themselves: they run a new version of it with no
 * online evaluation in between.
 * @see modules/monitor/specs/monitor-pii-switched-on.feature
 */
import { gatewayClient } from "@langwatch/gateway-client";

import { startsPiiIn } from "../model/evaluator-uses.ts";

type NewVersion = Omit<Parameters<typeof startsPiiIn>[0], "monitors" | "wasPii">;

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
    /** Whether a new version may start PII detection in one; asked of every use when not known. */
    mayStartPii: (version: NewVersion): boolean => {
      const monitors = data
        ? data.filter(({ usesMonitor }) => !usesMonitor).map((row) => ({ ...row, enabled: true }))
        : everyUseOf(version);
      // Versions that could not be read count as another judge: asking once too often is safe.
      return startsPiiIn({ ...version, wasPii: false, monitors }).length > 0;
    },
  };
}

/** A guardrail at the latest version and one at each label this save moves. */
function everyUseOf({ evaluatorId, movedLabels }: NewVersion) {
  return [null, ...movedLabels].map((evaluatorLabel) => ({
    id: evaluatorLabel ?? "latest",
    evaluatorId,
    evaluatorLabel,
    enabled: true,
  }));
}
