/** The team's corrections of an evaluator's results, newest first, to add as examples (ADR-283). */
import type { JudgeExample } from "@langwatch/evaluator-contract";

import { useMonitorHost } from "../model/monitor-host.ts";
import { monitorApi } from "./monitor-api.ts";

export type EvaluatorCorrections = Readonly<{
  corrections: readonly JudgeExample[];
  /** Whether older corrections were left out. */
  hasMore: boolean;
  /** Set when they could not be read. */
  retry: (() => void) | undefined;
}>;

/** What the list needs: to change the evaluator, and to read what was judged and noted. */
const NEEDED = ["evaluations:update", "traces:view", "annotations:view"] as const;

/** Read only for a saved evaluator, by a person who may add what it lists. */
export function useEvaluatorCorrections({
  projectId,
  evaluatorId,
}: {
  projectId: string;
  evaluatorId: string | undefined;
}): EvaluatorCorrections {
  const host = useMonitorHost();
  const canAdd = NEEDED.every((permission) => host.hasPermission(permission));
  const isRead = canAdd && evaluatorId !== undefined;
  const read = monitorApi.evaluationReviews.getCorrections.useQuery(
    { projectId, evaluatorId: evaluatorId ?? "" },
    { enabled: isRead },
  );
  // A permission lost since leaves the last answer in the cache.
  if (!isRead) return { corrections: [], hasMore: false, retry: undefined };
  return {
    corrections: read.data?.examples ?? [],
    hasMore: read.data?.hasMore ?? false,
    retry: read.isError && !read.data ? () => void read.refetch() : undefined,
  };
}
