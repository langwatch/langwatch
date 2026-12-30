/**
 * Maps the platform `/runs/{runId}/results` response into per-row results,
 * mirroring the python SDK's `_build_df_from_platform`: dataset entries
 * become base rows, and evaluations join on `(index, targetId)`.
 */

import type {
  ExperimentResultFeedback,
  ExperimentRunResultsResponse,
} from "./experiments-api.service";
import type { ExperimentRowResult } from "./platformTypes";

const matchesRow = ({
  row,
  index,
  targetId,
}: {
  row: ExperimentRowResult;
  index: number;
  targetId?: string | null;
}): boolean => {
  if (row.index !== index) return false;
  // Only constrain on target when the evaluation carries one and the rows are
  // multi-target (rows carry a `target`). Single-target rows have no `target`,
  // so an evaluation targetId should not exclude them.
  if (targetId && row.target !== undefined) {
    return row.target === targetId;
  }
  return true;
};

type DatasetEntry = NonNullable<ExperimentRunResultsResponse["dataset"]>[number];
type RunEvaluation = NonNullable<ExperimentRunResultsResponse["evaluations"]>[number];

const toRow = (entry: DatasetEntry): ExperimentRowResult => {
  const entryData = entry.entry && typeof entry.entry === "object" ? entry.entry : {};

  const predicted = entry.predicted;
  const output =
    predicted && typeof predicted === "object" && "output" in predicted
      ? predicted.output
      : predicted;

  const row: ExperimentRowResult = {
    index: entry.index ?? 0,
    input: { ...entryData },
    output,
    traceId: entry.traceId ?? "",
    evaluations: {},
    feedback: [],
  };

  if (entry.cost != null) row.cost = entry.cost;
  if (entry.duration != null) row.duration = entry.duration;
  if (entry.error) row.error = entry.error;
  if (entry.targetId) row.target = entry.targetId;

  return row;
};

const recordEvaluation = ({
  evaluation,
  index,
  name,
  rows,
}: {
  evaluation: RunEvaluation;
  index: number;
  name: string;
  rows: ExperimentRowResult[];
}): void => {
  for (const row of rows) {
    if (!matchesRow({ row, index, targetId: evaluation.targetId })) continue;

    const metric = row.evaluations[name] ?? {};
    if (evaluation.score != null) metric.score = evaluation.score;
    if (evaluation.passed != null) metric.passed = evaluation.passed;
    row.evaluations[name] = metric;
  }
};

const joinEvaluations = ({
  evaluations,
  rowsByIndex,
}: {
  evaluations: RunEvaluation[];
  rowsByIndex: Map<number, ExperimentRowResult[]>;
}): void => {
  for (const evaluation of evaluations) {
    const index = evaluation.index;
    // A null, undefined, or empty name falls through to the evaluator id
    // (matching the python builder); the length check keeps the empty-string
    // case from being collapsed by nullish coalescing.
    const name =
      evaluation.name && evaluation.name.length > 0 ? evaluation.name : evaluation.evaluator;
    if (index == null || !name) continue;

    recordEvaluation({ evaluation, index, name, rows: rowsByIndex.get(index) ?? [] });
  }
};

/** A traced verdict joins the row of its target and trace; an untraced one its target and row. */
const joinFeedback = ({
  feedback,
  rows,
}: {
  feedback: ExperimentResultFeedback[];
  rows: ExperimentRowResult[];
}): void => {
  for (const verdict of feedback) {
    const ofTarget = rows.filter((row) => (row.target ?? verdict.targetId) === verdict.targetId);
    const matching = verdict.traceId
      ? ofTarget.filter((row) => row.traceId === verdict.traceId)
      : ofTarget.filter((row) => !row.traceId && row.index === verdict.rowIndex);
    // Rows that share a trace keep their own verdicts, told apart by row.
    const row = matching.find((r) => r.index === verdict.rowIndex) ?? matching[0];
    row?.feedback.push(verdict);
  }
};

export const mapRunResultsToRows = (
  response: ExperimentRunResultsResponse,
  feedback: ExperimentResultFeedback[] = [],
): ExperimentRowResult[] => {
  const datasetEntries = response.dataset ?? [];
  const evaluations = response.evaluations ?? [];

  const rows: ExperimentRowResult[] = datasetEntries.map(toRow);

  // Index rows by their dataset index so each evaluation joins against just the
  // rows for that index (one per target) instead of scanning every row, which
  // would be O(evaluations x rows) on large result sets.
  const rowsByIndex = new Map<number, ExperimentRowResult[]>();
  for (const row of rows) {
    const bucket = rowsByIndex.get(row.index);
    if (bucket) bucket.push(row);
    else rowsByIndex.set(row.index, [row]);
  }

  joinEvaluations({ evaluations, rowsByIndex });
  joinFeedback({ feedback, rows });

  return rows;
};
