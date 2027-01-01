/**
 * The evaluator templates the gallery lists, the project's saved evaluators a new evaluation can
 * start from, the evaluation Langy proposes from a description, and the tool span names a
 * template's span is picked from in the editor. ADR-265.
 * @see modules/monitor/specs/online-evaluation-templates.feature
 */
import {
  savedEvaluatorEntriesOf,
  type SavedEvaluatorEntry,
} from "../model/online-evaluation-templates.ts";
import { monitorApi } from "./monitor-api.ts";

export function useEvaluatorTemplates({ projectId }: { projectId: string }) {
  return monitorApi.evaluators.listTemplates.useQuery({ projectId });
}

/** The project's evaluators a new one can run, with the online evaluations running them. */
export function useSavedEvaluators({
  projectId,
  enabled = true,
}: {
  projectId: string;
  enabled?: boolean;
}): Readonly<{
  entries: readonly SavedEvaluatorEntry[] | undefined;
  isError: boolean;
  error: unknown;
  refetch: () => void;
}> {
  const evaluators = monitorApi.evaluators.getAll.useQuery({ projectId }, { enabled });
  const monitors = monitorApi.monitors.getAllForProject.useQuery({ projectId }, { enabled });
  const checks = monitorApi.evaluations.checksNotSetUp.useQuery({ projectId }, { enabled });
  const entries =
    evaluators.data && monitors.data && checks.data
      ? savedEvaluatorEntriesOf({
          evaluators: evaluators.data,
          monitors: monitors.data,
          notSetUp: checks.data,
        })
      : undefined;
  return {
    entries,
    isError: evaluators.isError || monitors.isError || checks.isError,
    error: evaluators.error ?? monitors.error ?? checks.error,
    refetch: () => {
      void evaluators.refetch();
      void monitors.refetch();
      void checks.refetch();
    },
  };
}

/** Asks Langy for an evaluation from a plain description; nothing is saved. */
export function useProposeEvaluation() {
  return monitorApi.evaluators.proposeTemplate.useMutation();
}

/** What to build an evaluator for, from the project's own traces; undefined until answered. */
export function useEvaluatorSuggestions({
  projectId,
  enabled,
}: {
  projectId: string;
  enabled: boolean;
}): readonly string[] | undefined {
  // Not asked again after a failure: each answer is paid for, and the box works without it.
  const { data } = monitorApi.monitors.evaluatorSuggestions.useQuery(
    { projectId },
    { enabled, retry: false },
  );
  return data?.suggestions;
}

/** The tool span names the project sent in the last 7 days, most sent first. */
export function useTemplateSpanNames({
  projectId,
  enabled,
}: {
  projectId: string;
  enabled: boolean;
}) {
  return monitorApi.monitors.templateSpanNames.useQuery({ projectId }, { enabled });
}
