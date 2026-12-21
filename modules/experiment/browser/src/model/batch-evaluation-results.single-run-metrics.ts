/**
 * The per-row values behind a single run's metrics strip: each evaluator's scores (or passes as
 * 1 and fails as 0 when it gives no score), each row's cost and each row's duration, with their
 * average. Spec: modules/experiment/specs/experiment-single-run-metrics.feature
 */
import { formatCurrency } from "@langwatch/design-system/format-currency";

import { rowCostOf, type RowCostCell } from "./batch-evaluation-results.row-cost.ts";
import { formatTargetOutput } from "./format-target-output.ts";

type MetricsRow = Readonly<{
  index: number;
  datasetEntry?: Readonly<Record<string, unknown>>;
  targets: Readonly<
    Record<
      string,
      RowCostCell &
        Readonly<{
          duration: number | null;
          output?: unknown;
          evaluatorResults: readonly Readonly<{
            evaluatorId: string;
            evaluatorName: string;
            status: string;
            score?: number | null;
            passed?: boolean | null;
            cost?: number | null;
          }>[];
        }>
    >
  >;
}>;

export type MetricPoint = Readonly<{ rowIndex: number; value: number }>;

export type MetricDistribution = Readonly<{
  id: string;
  name: string;
  /** "score" plots scores; "passRate" plots a pass as 1 and a fail as 0. */
  kind: "score" | "passRate" | "cost" | "duration";
  points: readonly MetricPoint[];
  average: number;
  /** The axis: 0 to 1 for scores and pass rates inside it, 0 up for cost and latency. */
  domain: readonly [number, number];
}>;

export type SingleRunMetrics = Readonly<{
  evaluators: readonly MetricDistribution[];
  cost: MetricDistribution | null;
  duration: MetricDistribution | null;
  rowSummaries: ReadonlyMap<number, MetricRowSummary>;
}>;

/** What a dot's tooltip says about its row, kept raw: it is written out only when it shows. */
export type MetricRowSummary = Readonly<{ input: unknown; output: unknown }>;

const textOf = (value: unknown): string => {
  if (value === null || value === undefined) return "";
  return typeof value === "string" ? value : JSON.stringify(value);
};

/** The dataset's "input" column when it has one, else its first column. */
const inputOf = (entry: MetricsRow["datasetEntry"]): unknown => {
  if (!entry) return undefined;
  if ("input" in entry) return entry.input;
  const [first] = Object.values(entry);
  return first;
};

/** A row's input and the target's output as the text a dot's tooltip shows. */
export const rowSummaryTextOf = (
  summary: MetricRowSummary | undefined,
): Readonly<{ input: string; output: string }> => ({
  input: textOf(summary?.input),
  output: formatTargetOutput(summary?.output),
});

const isNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

const distributionOf = ({
  id,
  name,
  kind,
  points,
}: {
  id: string;
  name: string;
  kind: MetricDistribution["kind"];
  points: MetricPoint[];
}): MetricDistribution | null => {
  if (points.length === 0) return null;
  const values = points.map((point) => point.value);
  const min = Math.min(...values);
  const max = Math.max(...values);
  return {
    id,
    name,
    kind,
    points,
    average: values.reduce((sum, value) => sum + value, 0) / values.length,
    domain: domainOf({ kind, min, max }),
  };
};

const domainOf = ({
  kind,
  min,
  max,
}: {
  kind: MetricDistribution["kind"];
  min: number;
  max: number;
}): readonly [number, number] => {
  if (kind === "passRate" || (kind === "score" && min >= 0 && max <= 1)) return [0, 1];
  if (kind === "cost" || kind === "duration") return [0, max > 0 ? max : 1];
  return min === max ? [min - 1, max + 1] : [min, max];
};

type EvaluatorAccumulator = { name: string; scores: MetricPoint[]; passes: MetricPoint[] };

type EvaluatorResult = MetricsRow["targets"][string]["evaluatorResults"][number];

const addEvaluatorResult = ({
  byEvaluator,
  rowIndex,
  result,
}: {
  byEvaluator: Map<string, EvaluatorAccumulator>;
  rowIndex: number;
  result: EvaluatorResult;
}) => {
  const entry = byEvaluator.get(result.evaluatorId) ?? {
    name: result.evaluatorName,
    scores: [],
    passes: [],
  };
  byEvaluator.set(result.evaluatorId, entry);
  if (result.status !== "processed") return;
  if (isNumber(result.score)) entry.scores.push({ rowIndex, value: result.score });
  if (typeof result.passed === "boolean") {
    entry.passes.push({ rowIndex, value: result.passed ? 1 : 0 });
  }
};

const addEvaluatorResults = ({
  byEvaluator,
  row,
  cell,
  excludeEvaluatorIds,
}: {
  byEvaluator: Map<string, EvaluatorAccumulator>;
  row: MetricsRow;
  cell: MetricsRow["targets"][string];
  excludeEvaluatorIds: ReadonlySet<string>;
}) => {
  for (const result of cell.evaluatorResults) {
    if (excludeEvaluatorIds.has(result.evaluatorId)) continue;
    addEvaluatorResult({ byEvaluator, rowIndex: row.index, result });
  }
};

/** An errored or skipped result measured nothing, so it is left out rather than read as 0. */
export const singleRunMetricsOf = ({
  rows,
  targetId,
  excludeEvaluatorIds = new Set(),
}: {
  rows: readonly MetricsRow[];
  targetId: string;
  /** Evaluators drawn elsewhere, such as comparison verdicts. */
  excludeEvaluatorIds?: ReadonlySet<string>;
}): SingleRunMetrics => {
  const byEvaluator = new Map<string, EvaluatorAccumulator>();
  const costs: MetricPoint[] = [];
  const durations: MetricPoint[] = [];
  const rowSummaries = new Map<number, MetricRowSummary>();

  for (const row of rows) {
    const cell = row.targets[targetId];
    if (!cell) continue;
    rowSummaries.set(row.index, {
      input: inputOf(row.datasetEntry),
      output: cell.output,
    });
    const cost = rowCostOf(cell);
    if (cost) costs.push({ rowIndex: row.index, value: cost.total });
    if (isNumber(cell.duration)) durations.push({ rowIndex: row.index, value: cell.duration });
    addEvaluatorResults({ byEvaluator, row, cell, excludeEvaluatorIds });
  }

  const evaluators = [...byEvaluator.entries()].flatMap(([id, entry]) => {
    const distribution =
      entry.scores.length > 0
        ? distributionOf({ id, name: entry.name, kind: "score", points: entry.scores })
        : distributionOf({ id, name: entry.name, kind: "passRate", points: entry.passes });
    return distribution ? [distribution] : [];
  });

  return {
    evaluators,
    cost: distributionOf({ id: "cost", name: "Cost per row", kind: "cost", points: costs }),
    duration: distributionOf({
      id: "duration",
      name: "Latency per row",
      kind: "duration",
      points: durations,
    }),
    rowSummaries,
  };
};

/** Where a value sits on its metric's axis, from 0 at the bottom to 1 at the top. */
export const positionOnAxis = ({
  value,
  domain,
}: {
  value: number;
  domain: readonly [number, number];
}): number => {
  const [low, high] = domain;
  return high === low ? 0.5 : Math.min(1, Math.max(0, (value - low) / (high - low)));
};

/** Decimals that stop at the first significant digit; null once it rounds up to a dollar. */
const firstDigitDecimals = (size: number): number | null => {
  if (size >= 1) return null;
  const rounded = Number(size.toFixed(Math.ceil(-Math.log10(size))));
  return rounded >= 1 ? null : Math.ceil(-Math.log10(rounded));
};

/** Money to its first significant digit below a dollar ($0.002, $0.0003), cents from $1 up. */
export const formatRowCost = (amount: number): string => {
  if (!Number.isFinite(amount)) return "-";
  if (amount === 0) return formatCurrency({ amount, currency: "USD", precision: 0 });
  const decimals = firstDigitDecimals(Math.abs(amount));
  if (decimals !== null) return formatCurrency({ amount, currency: "USD", precision: decimals });
  const dollars = Math.abs(amount) < 1 ? Math.sign(amount) : amount;
  return formatCurrency({ amount: dollars, currency: "USD", precision: 2 });
};
