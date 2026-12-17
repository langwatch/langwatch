/** The columns the results table's "+ Filter" button offers, in table order. */
import {
  evaluatorsOfTarget,
  type ResultColumn,
  type ViewRow,
} from "./batch-evaluation-results.row-view.ts";

export type FilterColumnEvaluator = { evaluatorId: string; name: string; labels: string[] };

export type FilterableColumn = {
  key: string;
  /** What the picker calls it, such as "input" or "gpt-5 / Faithfulness". */
  label: string;
  /** The section of the picker it sits in. */
  group: "Dataset" | "Outputs" | "Checks";
  column: ResultColumn;
  /** Set on an evaluator's entry: the evaluator its form filters. */
  evaluator?: FilterColumnEvaluator;
  /** On an output's entry: whether its form also filters people's thumbs. */
  rated?: boolean;
};

export const filterableColumnsOf = ({
  datasetColumns,
  targets,
  rows,
  rated,
}: {
  datasetColumns: readonly string[];
  targets: readonly { id: string; name: string }[];
  rows: ViewRow[];
  rated: boolean;
}): FilterableColumn[] => {
  const named = (target: { name: string }, what: string) =>
    targets.length > 1 ? `${target.name} / ${what}` : what;
  const dataset = datasetColumns.map((column): FilterableColumn => ({
    key: `dataset:${column}`,
    label: column,
    group: "Dataset",
    column: { kind: "dataset", column },
  }));
  const outputs = targets.map((target): FilterableColumn => ({
    key: `target:${target.id}`,
    label: targets.length > 1 ? `${target.name} output` : "Output",
    group: "Outputs",
    column: { kind: "target", targetId: target.id },
    rated,
  }));
  const checks = targets.flatMap((target) =>
    evaluatorsOfTarget({ rows, targetId: target.id }).map((evaluator): FilterableColumn => ({
      key: `evaluator:${target.id}:${evaluator.evaluatorId}`,
      label: named(target, evaluator.name),
      group: "Checks",
      column: { kind: "evaluator", targetId: target.id, evaluatorId: evaluator.evaluatorId },
      evaluator,
    })),
  );
  return [...dataset, ...outputs, ...checks];
};
