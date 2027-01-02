/** The project's evaluators, read for the workflow ones How to judge lists. */
import {
  type SavedEvaluatorRow,
  workflowEvaluatorsOf,
} from "../model/online-evaluation-evaluator-picker.ts";
import { monitorApi } from "./monitor-api.ts";

export type ProjectEvaluators = Readonly<{
  rows: readonly SavedEvaluatorRow[] | undefined;
  /** Undefined until they are read. */
  workflows: readonly SavedEvaluatorRow[] | undefined;
  /** They could not be read, and none was read before. */
  isFailed: boolean;
  retry: () => void;
}>;

export function useWorkflowEvaluators({
  projectId,
  enabled,
  isPicking,
}: {
  projectId: string;
  /** Off on an evaluator's own page, which runs no other evaluator. */
  enabled: boolean;
  /** Read again on coming back from another tab, where the picked evaluator is edited. */
  isPicking: boolean;
}): ProjectEvaluators {
  const { data, isError, refetch } = monitorApi.evaluators.getAll.useQuery(
    { projectId },
    { enabled, refetchOnWindowFocus: isPicking },
  );
  return {
    rows: data,
    workflows: data && workflowEvaluatorsOf(data),
    isFailed: isError && !data,
    retry: () => void refetch(),
  };
}
