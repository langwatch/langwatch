import type { ExperimentListRow } from "./experiment-list-row.ts";

export const workbenchPathOf = ({
  projectSlug,
  experiment,
}: {
  projectSlug: string;
  experiment: ExperimentListRow;
}) => `/${projectSlug}/experiments/workbench/${experiment.slug}`;

export const resultsPathOf = ({
  projectSlug,
  experiment,
}: {
  projectSlug: string;
  experiment: ExperimentListRow;
}) => `/${projectSlug}/experiments/${experiment.slug}`;

/** Workbench-backed experiments (current and legacy wizard) open in the workbench. */
export const opensInWorkbench = (experiment: ExperimentListRow) =>
  experiment.type === "EVALUATIONS_V3" || !!experiment.workbenchState;

/** Where the experiment's name leads: the workbench or the results page. */
export const experimentPathOf = ({
  projectSlug,
  experiment,
}: {
  projectSlug: string;
  experiment: ExperimentListRow;
}) =>
  opensInWorkbench(experiment)
    ? workbenchPathOf({ projectSlug, experiment })
    : resultsPathOf({ projectSlug, experiment });

/** The SDK's experiments have no workbench to edit in. */
export const isEditable = (experiment: ExperimentListRow) =>
  experiment.type === "EVALUATIONS_V3" ||
  (experiment.type !== "BATCH_EVALUATION_V2" && !!experiment.workbenchState);
