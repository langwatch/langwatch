import type { ExperimentRunWithItems } from "@langwatch/experiment-contract";

import type { ListMetric } from "./experiment-list-metrics.ts";

type EvaluatorTally = { passed: number; failed: number; scores: number[] };

/** An evaluator id is free text, so "constructor" must not find something already in the object. */
const noInheritedKeys = <Value>(): Record<string, Value> => Object.create(null);

/** One target of a run, summarised from the items the run's results call returns. */
export type TargetResult = {
  id: string;
  /** The model without its provider prefix, else the target name. */
  label: string;
  /** The full model id, for the provider mark. */
  model: string | undefined;
  items: number;
  costUsd: number | undefined;
  p50Ms: number | undefined;
  errors: number;
  firstError: string | undefined;
  evaluators: Record<string, EvaluatorTally>;
};

export const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

export function median(values: number[]): number | undefined {
  if (values.length === 0) return undefined;
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

const modelOf = (target: NonNullable<ExperimentRunWithItems["targets"]>[number]) => {
  const meta = target.metadata?.model;
  return target.model ?? (typeof meta === "string" ? meta : undefined) ?? undefined;
};

type RunTarget = NonNullable<ExperimentRunWithItems["targets"]>[number];

const THIS_RUN_ID = "this-run";
const THIS_RUN_LABEL = "This run";

function tallyEvaluators(
  evaluations: ExperimentRunWithItems["evaluations"],
): Record<string, EvaluatorTally> {
  const evaluators = noInheritedKeys<EvaluatorTally>();
  for (const result of evaluations) {
    // The list's own summary counts processed results only.
    if (result.status !== "processed") continue;
    const tally = (evaluators[result.evaluator] ??= { passed: 0, failed: 0, scores: [] });
    if (result.passed === true) tally.passed += 1;
    if (result.passed === false) tally.failed += 1;
    if (result.score !== null && result.score !== undefined) tally.scores.push(result.score);
  }
  return evaluators;
}

function summariseTarget({
  target,
  label,
  rows,
  evaluations,
}: {
  target: RunTarget;
  label: string;
  rows: ExperimentRunWithItems["dataset"];
  evaluations: ExperimentRunWithItems["evaluations"];
}): TargetResult {
  const costs = [...rows, ...evaluations].flatMap((item) =>
    item.cost === null || item.cost === undefined ? [] : [item.cost],
  );
  const failed = rows.find((row) => !!row.error);
  return {
    id: target.id,
    label,
    model: modelOf(target),
    items: new Set(rows.map((row) => row.index)).size,
    costUsd: costs.length > 0 ? sum(costs) : undefined,
    p50Ms: median(rows.flatMap((row) => (row.duration == null ? [] : [row.duration]))),
    errors: rows.filter((row) => !!row.error).length,
    firstError: failed?.error ?? undefined,
    evaluators: tallyEvaluators(evaluations),
  };
}

/** An SDK run that recorded no targets: its rows and results make up one target, "This run". */
function unnamedTargetOf(run: ExperimentRunWithItems): TargetResult[] {
  if (run.dataset.length === 0 && run.evaluations.length === 0) return [];
  const target: RunTarget = { id: THIS_RUN_ID, name: THIS_RUN_LABEL, type: "custom" };
  return [
    summariseTarget({
      target,
      label: THIS_RUN_LABEL,
      rows: run.dataset,
      evaluations: run.evaluations,
    }),
  ];
}

/**
 * Per-target numbers of one run. Rows that name no target belong to the run's only target. When two
 * targets share a model the target name tells them apart.
 */
export function targetResultsOf(run: ExperimentRunWithItems): TargetResult[] {
  const targets = run.targets ?? [];
  if (targets.length === 0) return unnamedTargetOf(run);
  const soleTarget = targets.length === 1 ? targets[0]!.id : undefined;
  const forTarget = (rowTargetId: string | null | undefined, id: string) =>
    (rowTargetId ?? soleTarget) === id;
  const models = targets.map((target) => modelOf(target)?.split("/").pop());
  return targets.map((target, index) => {
    const model = models[index];
    const shared = model !== undefined && models.filter((other) => other === model).length > 1;
    return summariseTarget({
      target,
      label: (shared ? `${model} · ${target.name}` : model) ?? target.name,
      rows: run.dataset.filter((row) => forTarget(row.targetId, target.id)),
      evaluations: run.evaluations.filter((result) => forTarget(result.targetId, target.id)),
    });
  });
}

/** A target's value for the metric: pass rate in percent, or the average score. */
export function targetValue({
  target,
  metric,
}: {
  target: TargetResult;
  metric: ListMetric;
}): number | undefined {
  const tally = target.evaluators[metric.evaluatorId];
  if (!tally) return undefined;
  if (metric.kind === "passRate") {
    const decided = tally.passed + tally.failed;
    return decided === 0 ? undefined : Math.round((tally.passed / decided) * 1000) / 10;
  }
  return tally.scores.length === 0 ? undefined : sum(tally.scores) / tally.scores.length;
}
