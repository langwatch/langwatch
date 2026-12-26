/** The team's corrections of an evaluator's results, newest first, to add as examples (ADR-283). */
import type { JudgeExample } from "@langwatch/evaluator-contract";

import { useMonitorHost } from "../model/monitor-host.ts";
import { monitorApi } from "./monitor-api.ts";

export type EvaluatorCorrections = Readonly<{
  corrections: readonly JudgeExample[];
  /** Set when they could not be read. */
  retry: (() => void) | undefined;
}>;

/** Read only for a saved evaluator, by a person who may change it and read what was judged. */
export function useEvaluatorCorrections({
  projectId,
  evaluatorId,
}: {
  projectId: string;
  evaluatorId: string | undefined;
}): EvaluatorCorrections {
  const host = useMonitorHost();
  const canAdd = host.hasPermission("evaluations:update") && host.hasPermission("traces:view");
  const read = monitorApi.evaluationReviews.getCorrections.useQuery(
    { projectId, evaluatorId: evaluatorId ?? "" },
    { enabled: canAdd && evaluatorId !== undefined },
  );
  return {
    corrections: read.data?.examples ?? [],
    retry: read.isError && !read.data ? () => void read.refetch() : undefined,
  };
}
