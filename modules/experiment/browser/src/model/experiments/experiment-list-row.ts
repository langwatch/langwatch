import {
  experimentRunEvaluationSummarySchema,
  experimentRunTimestampsSchema,
  type ExperimentEvaluationsListRow,
  type ExperimentRun,
} from "@langwatch/experiment-contract";
import type { TimeInput } from "@langwatch/time";
import type { z } from "zod";

import type { ExperimentType } from "../prisma-types.ts";
import { NARROWED_PAGE_SIZE } from "./experiment-list-pages.ts";

export type ExperimentListRow = ExperimentEvaluationsListRow;
type ExperimentRunEvaluationSummary = z.infer<typeof experimentRunEvaluationSummarySchema>;
type ExperimentRunTimestamps = z.infer<typeof experimentRunTimestampsSchema>;

/** What the list says about an experiment's runs, with the loosely typed fields narrowed. */
export type ListedRunsSummary = {
  count: number;
  primaryMetric?: ExperimentRunEvaluationSummary;
  latestRun?: { timestamps?: ExperimentRunTimestamps };
};

/** The row's runs summary: the unknown-typed metric and timestamps parsed, never cast. */
export function listedSummaryOf(experiment: ExperimentListRow): ListedRunsSummary {
  const { count, primaryMetric, latestRun } = experiment.runsSummary;
  const metric = experimentRunEvaluationSummarySchema.safeParse(primaryMetric);
  const timestamps = experimentRunTimestampsSchema.safeParse(latestRun.timestamps);
  return {
    count,
    primaryMetric: metric.success ? metric.data : undefined,
    latestRun: { timestamps: timestamps.success ? timestamps.data : undefined },
  };
}

/** The most runs the server reads for one list call, across all the experiments it lists. */
export const SERVER_RUN_READ_LIMIT = 10_000;

/** A page of the list, which the server reads on its own, has run counts adding up to the limit. */
export function runsMayBeCut({ rows }: { rows: ExperimentListRow[] }): boolean {
  for (let start = 0; start < rows.length; start += NARROWED_PAGE_SIZE) {
    const total = rows
      .slice(start, start + NARROWED_PAGE_SIZE)
      .reduce((sum, row) => sum + row.runsSummary.count, 0);
    if (total >= SERVER_RUN_READ_LIMIT) return true;
  }
  return false;
}

export const TASK_TYPE_LABELS: Record<string, string> = {
  real_time: "Legacy live workflow",
  llm_app: "LLM app experiment",
  prompt_creation: "Prompt experiment",
  custom_evaluator: "Evaluator experiment",
  scan: "Vulnerability scan",
};

export const EXPERIMENT_TYPE_LABELS: Record<ExperimentType, string> = {
  BATCH_EVALUATION_V2: "SDK",
  BATCH_EVALUATION: "Batch experiment",
  DSPY: "DSPy optimization",
  EVALUATIONS_V3: "Workbench",
};

export function experimentTypeLabel(experiment: ExperimentListRow): string {
  const task = experiment.workbenchState?.task;
  return task !== undefined && Object.hasOwn(TASK_TYPE_LABELS, task)
    ? TASK_TYPE_LABELS[task]!
    : EXPERIMENT_TYPE_LABELS[experiment.type];
}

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

export type WorkbenchDatasets = {
  activeDatasetId?: string;
  datasets: { id: string; name: string }[];
};

/**
 * The dataset an experiment is set up with: the one the list names (a workflow's), else the
 * workbench's active one once it is loaded. SDK rows record none, and nothing is guessed for them.
 */
export function datasetNameOf({
  row,
  workbench,
}: {
  row: ExperimentListRow;
  workbench?: WorkbenchDatasets | null;
}): string | undefined {
  if (row.dataset?.name) return row.dataset.name;
  const datasets = workbench?.datasets ?? [];
  const active = datasets.find((dataset) => dataset.id === workbench?.activeDatasetId);
  return active?.name || undefined;
}

export type RunStatus = "completed" | "stopped" | "running" | "none";

export const RUN_STATUS_LABELS: Record<Exclude<RunStatus, "none">, string> = {
  completed: "Finished",
  stopped: "Stopped",
  running: "Running",
};

/** How many targets the latest run recorded; undefined when it recorded none. */
export function targetCountOfRun({ run }: { run: ExperimentRun | undefined }): number | undefined {
  const count = run?.targets?.length ?? 0;
  return count > 0 ? count : undefined;
}

const RUNNING_WINDOW_MS = 5 * 60 * 1000;

/**
 * What the latest run's timestamps say: unfinished and recently touched means running; one
 * untouched for five minutes was cut off, which the experiment page calls Stopped.
 */
export function runStatusOf({
  runsSummary,
  nowMs,
}: {
  runsSummary: ListedRunsSummary;
  nowMs: number;
}): RunStatus {
  const timestamps = runsSummary.latestRun?.timestamps;
  if (timestamps?.finishedAt) return "completed";
  if (timestamps?.stoppedAt) return "stopped";
  if (runsSummary.count === 0) return "none";
  const touchedAt = timestamps?.updatedAt;
  if (!touchedAt) return "completed";
  return nowMs - touchedAt < RUNNING_WINDOW_MS ? "running" : "stopped";
}

/** When the latest run started; the experiment's own update time for one that never ran. */
export function lastRunStartedOf(experiment: ExperimentListRow): TimeInput {
  return listedSummaryOf(experiment).latestRun?.timestamps?.createdAt ?? experiment.updatedAt;
}

const dayWithoutYear = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });
const dayWithYear = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
});
const yearOf = new Intl.DateTimeFormat("en-US", { year: "numeric" });

/** "Sep 25", with the year once it is not the current one. */
export function shortDay({ epochMs, nowMs }: { epochMs: number; nowMs: number }): string {
  const thisYear = yearOf.format(epochMs) === yearOf.format(nowMs);
  return (thisYear ? dayWithoutYear : dayWithYear).format(epochMs);
}
