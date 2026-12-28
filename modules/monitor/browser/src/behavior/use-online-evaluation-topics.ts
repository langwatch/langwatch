/** A topic clustering evaluation's topics for the Results tab, with its outcome (ADR-262). */

import { useState } from "react";

import { monitorApi } from "./monitor-api.ts";

export function useOnlineEvaluationTopics({
  projectId,
  monitorId,
  start,
  end,
  enabled,
}: {
  projectId: string;
  monitorId: string;
  start: number;
  end: number;
  enabled: boolean;
}) {
  const [outcomeMonitorId, setOutcomeMonitorId] = useState<string | undefined>(undefined);
  const topics = monitorApi.evaluations.listOnlineEvaluationTopics.useQuery(
    {
      projectId,
      monitorId,
      start,
      end,
      ...(outcomeMonitorId ? { outcomeMonitorId } : {}),
    },
    { enabled },
  );
  return { topics, pickOutcome: setOutcomeMonitorId };
}
