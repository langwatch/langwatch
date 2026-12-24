import type { DatasetPage, DatasetPageInput } from "@langwatch/dataset-contract";
import type { OnlineEvaluationTestTrace } from "@langwatch/evaluation-contract";

import type { EvaluationBacktestRunRow } from "../../rules/evaluation-backtest-run.rules.ts";

/** A judged row of a background backtest that agrees with its expected answer. */
export function backtestRowOf(
  overrides: Partial<EvaluationBacktestRunRow> & { position: number },
): EvaluationBacktestRunRow {
  return {
    rowId: overrides.traceId ?? `row-${overrides.position}`,
    traceId: null,
    conversationId: null,
    status: "processed",
    passed: true,
    score: 1,
    label: null,
    details: "The refund was given.",
    excerpt: "Can I get a refund?",
    expected: "yes",
    previous: null,
    agrees: true,
    costUsd: 0.01,
    ...overrides,
  };
}

/** One page of a dataset with a question and a label column, as its owner answers it. */
export function datasetPageOf({
  input: { projectId, page = 1, limit = 50 },
  datasetId,
  rows,
}: {
  input: DatasetPageInput;
  datasetId: string;
  rows: readonly Record<string, unknown>[];
}): DatasetPage {
  const start = (page - 1) * limit;
  return {
    id: datasetId,
    name: "Refund QA",
    columnTypes: ["question", "label"].map((name) => ({ name, type: "string" })),
    datasetRecords: rows.slice(start, start + limit).map((entry, at) => ({
      id: `row-${start + at + 1}`,
      datasetId,
      projectId,
      entry,
      createdAt: new Date(0),
      updatedAt: new Date(0),
    })),
    count: rows.length,
    page,
    limit,
    totalPages: Math.ceil(rows.length / limit),
  };
}

/** `count` dataset rows; `labelOf` gives each one's expected answer, from row 1. */
export function datasetRowsOf(
  count: number,
  labelOf: (row: number) => string = () => "yes",
): Record<string, unknown>[] {
  return Array.from({ length: count }, (_, at) => ({
    question: `Can I get a refund for order ${at + 1}?`,
    label: labelOf(at + 1),
  }));
}

/** A judged trace as a test answers it. */
export function judgedTraceOf(traceId: string): OnlineEvaluationTestTrace {
  return {
    traceId,
    variables: { input: `What the customer said in ${traceId}` },
    status: "processed",
    passed: true,
    score: null,
    label: null,
    details: null,
    costUsd: 0.25,
  };
}
