/**
 * How the legacy dataset evaluation page reads one evaluator's rows. A row with no
 * score or no verdict was never scored or judged: it shows empty, and an average
 * leaves it out instead of counting it as 0 or as failed.
 */
import type { BatchEvaluation } from "../prisma-types.ts";

export type LegacyBatchMetric = "passed" | "score";

type ResultFields = Pick<BatchEvaluation, "score" | "passed">;

/** Score when any processed row carries one, a genuine 0 included; verdict otherwise. */
export function legacyBatchMetricOf({
  processed,
}: {
  processed: ResultFields[];
}): LegacyBatchMetric {
  return processed.some((evaluation) => evaluation.score !== null) ? "score" : "passed";
}

/** The mean score or the pass rate over the rows that have one; null when none has. */
export function legacyBatchAverageOf({
  processed,
  metric,
}: {
  processed: ResultFields[];
  metric: LegacyBatchMetric;
}): number | null {
  if (metric === "score") {
    const scores = processed.flatMap((evaluation) =>
      evaluation.score === null ? [] : [evaluation.score],
    );
    return scores.length === 0
      ? null
      : scores.reduce((sum, score) => sum + score, 0) / scores.length;
  }
  const verdicts = processed.flatMap((evaluation) =>
    evaluation.passed === null ? [] : [evaluation.passed],
  );
  return verdicts.length === 0 ? null : verdicts.filter(Boolean).length / verdicts.length;
}

/** The colour token of a value: muted when there is none, red below 0.5, green otherwise. */
export function legacyBatchValueColor({ value }: { value: number | null }): string {
  if (value === null) return "fg.muted";
  return value < 0.5 ? "red.fg" : "green.fg";
}

/** The colour token of one row's result under the group's metric. */
export function legacyBatchResultColor({
  metric,
  evaluation,
}: {
  metric: LegacyBatchMetric;
  evaluation: ResultFields;
}): string {
  if (metric === "score") return legacyBatchValueColor({ value: evaluation.score });
  if (evaluation.passed === null) return "fg.muted";
  return evaluation.passed ? "green.fg" : "red.fg";
}

/** One row's result as text: the score, True or False, or "-" when there is none. */
export function legacyBatchResultLabel({
  metric,
  evaluation,
}: {
  metric: LegacyBatchMetric;
  evaluation: ResultFields;
}): string {
  if (metric === "score") return evaluation.score === null ? "-" : evaluation.score.toFixed(2);
  return legacyBatchVerdictText({ passed: evaluation.passed });
}

/** A verdict as the page and its CSV write it; an absent verdict is "-" on the page. */
export function legacyBatchVerdictText({ passed }: { passed: boolean | null }): string {
  if (passed === null) return "-";
  return passed ? "True" : "False";
}

/** The CSV cells for verdict and score: empty when absent, never False or 0. */
export function legacyBatchCsvResultCells({ score, passed }: ResultFields): {
  passed: string;
  score: number | "";
} {
  const verdict = passed === null ? "" : legacyBatchVerdictText({ passed });
  return { passed: verdict, score: score ?? "" };
}
