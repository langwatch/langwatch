/** What uses each evaluator of the list, read once for the whole list. */
import { type EvaluatorUseCount, evaluatorUseCountsOf } from "../model/evaluator-card-facts.ts";
import { evaluatorApi } from "./evaluator-api.ts";

export function useEvaluatorUses({
  projectId,
  isEnabled,
}: {
  projectId: string | undefined;
  /** Whether the list draws uses; off, every evaluator answers undefined. */
  isEnabled: boolean;
}): (evaluatorId: string) => EvaluatorUseCount[] | undefined {
  const monitors = evaluatorApi.monitors.getAllForProject.useQuery(
    { projectId: projectId ?? "" },
    { enabled: isEnabled && !!projectId },
  );
  return (evaluatorId) =>
    isEnabled ? evaluatorUseCountsOf({ monitors: monitors.data ?? [], evaluatorId }) : undefined;
}
