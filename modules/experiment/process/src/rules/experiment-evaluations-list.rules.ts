import {
  EXPERIMENT_LIST_TASK_LABELS,
  EXPERIMENT_LIST_TYPE_LABELS,
  type Experiment,
  type ExperimentEvaluationsListRow,
  type ExperimentListKind,
  type ExperimentListRunStatus,
  type ExperimentRunListingSummary,
} from "@langwatch/experiment-contract";
import { studioWorkflowSchema } from "@langwatch/workflow-contract";

/** The dataset a workflow's entry node draws from, when it names one. */
export const extractDatasetId = (dsl: unknown): string | undefined => {
  const parsed = studioWorkflowSchema.safeParse(dsl);
  if (!parsed.success) return undefined;
  const entry = parsed.data.nodes.find((node) => node.type === "entry");

  return (entry?.data as { dataset?: { id?: string } } | undefined)?.dataset?.id;
};

/** How the list names an experiment's kind: its task when it has a known one, else its type. */
export const experimentListKindOf = (
  experiment: Pick<Experiment, "type" | "workbenchState">,
): ExperimentListKind => {
  const state = experiment.workbenchState;
  const task =
    state && typeof state === "object" && !Array.isArray(state)
      ? (state as { task?: unknown }).task
      : undefined;
  if (task !== undefined && Object.hasOwn(EXPERIMENT_LIST_TASK_LABELS, task as PropertyKey)) {
    return EXPERIMENT_LIST_TASK_LABELS[task as string]!;
  }
  return EXPERIMENT_LIST_TYPE_LABELS[experiment.type];
};

/** Whether an experiment's name, slug or kind label contains the search text, ignoring case. */
export const matchesExperimentListSearch = (
  experiment: Pick<Experiment, "name" | "slug" | "type" | "workbenchState">,
  search: string,
): boolean => {
  const needle = search.trim().toLowerCase();
  if (needle === "") return true;
  return [experiment.name ?? "", experiment.slug, experimentListKindOf(experiment)].some((text) =>
    text.toLowerCase().includes(needle),
  );
};

/** An unfinished run untouched for this long is read as stopped, as the browser does. */
export const RUN_STATUS_RUNNING_WINDOW_MS = 5 * 60 * 1000;

/** What the latest run's timestamps say, from the run summary the server reads. */
export const experimentListRunStatusOf = ({
  summary,
  nowMs,
}: {
  summary: ExperimentRunListingSummary | undefined;
  nowMs: number;
}): ExperimentListRunStatus | "none" => {
  const timestamps = summary?.latestRun?.timestamps;
  if (timestamps?.finishedAt) return "completed";
  if (timestamps?.stoppedAt) return "stopped";
  if (!summary || summary.runsCount === 0) return "none";
  const touchedAt = timestamps?.updatedAt;
  if (!touchedAt) return "completed";
  return nowMs - touchedAt < RUN_STATUS_RUNNING_WINDOW_MS ? "running" : "stopped";
};

/** The most recently created run in a list, or undefined for an empty list. */
export function pickLatestRun<T extends { timestamps: { createdAt: number } }>(
  runs: readonly T[],
): T | undefined {
  return runs.slice().toSorted((a, b) => b.timestamps.createdAt - a.timestamps.createdAt)[0];
}

type ListedEvaluation = { name: string; averagePassed?: number | undefined };

/**
 * The evaluations a list row can lead with, best first. They come from the latest run that has
 * ended (the latest run when none has, so a live run with some evaluators does not flip it),
 * pass/fail first, then by name and id, whatever order they are stored in.
 */
export function leadingEvaluationsOf<
  Evaluation extends ListedEvaluation,
  Run extends {
    timestamps: { createdAt: number; finishedAt?: number | null; stoppedAt?: number | null };
    summary: { evaluations: Record<string, Evaluation> };
  },
>(runs: readonly Run[]): Evaluation[] {
  const ended = runs.filter(
    ({ timestamps }) => timestamps.finishedAt != null || timestamps.stoppedAt != null,
  );
  const basis = pickLatestRun(ended) ?? pickLatestRun(runs);
  if (!basis) return [];
  const passFirst = (evaluation: Evaluation) => (evaluation.averagePassed === undefined ? 1 : 0);
  return Object.entries(basis.summary.evaluations)
    .toSorted(
      ([idA, a], [idB, b]) =>
        passFirst(a) - passFirst(b) || a.name.localeCompare(b.name) || idA.localeCompare(idB),
    )
    .map(([, evaluation]) => evaluation);
}

/** The fields of an experiment the evaluations list draws; its saved state shrinks to the task. */
export const evaluationsListRowOf = (
  experiment: Experiment,
): Omit<ExperimentEvaluationsListRow, "runsSummary" | "dataset" | "updatedAt"> => ({
  id: experiment.id,
  name: experiment.name,
  type: experiment.type,
  slug: experiment.slug,
  projectId: experiment.projectId,
  workflowId: experiment.workflowId,
  createdAt: experiment.createdAt,
  archivedAt: experiment.archivedAt,
  workbenchState: workbenchTaskOf(experiment.workbenchState),
});

/** A saved workbench state reduced to its task; null when the state is empty or falsy. */
const workbenchTaskOf = (
  state: Experiment["workbenchState"],
): ExperimentEvaluationsListRow["workbenchState"] => {
  if (!state) return null;
  if (typeof state !== "object" || Array.isArray(state)) return {};
  return typeof state.task === "string" ? { task: state.task } : {};
};
