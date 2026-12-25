import { evaluatorClient } from "@langwatch/evaluator-client";
import { useState } from "react";

import { useEvaluatorVersions } from "./use-evaluator-versions.ts";

/** An evaluator's versions, labels and activity, and whether its deploy dialog is open. */
export function useEvaluatorHistory({
  projectId,
  evaluatorId,
}: {
  projectId: string | undefined;
  evaluatorId: string;
}) {
  const activity = evaluatorClient.evaluators.getHistory.useQuery(
    { evaluatorId, projectId: projectId ?? "" },
    { enabled: !!projectId && !!evaluatorId },
  );
  const versions = useEvaluatorVersions({ projectId: projectId ?? "", evaluatorId });
  const [isDeployOpen, setIsDeployOpen] = useState(false);
  return {
    activity,
    versions,
    hasVersions: versions.versions.length > 0,
    isDeployOpen,
    setIsDeployOpen,
  };
}

export type EvaluatorHistory = ReturnType<typeof useEvaluatorHistory>;
