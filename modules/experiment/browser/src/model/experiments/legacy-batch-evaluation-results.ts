/**
 * How the legacy dataset evaluation page reads one evaluator's rows. A missing score
 * or verdict (null, or left out by an older server) shows empty, and an average
 * leaves it out instead of counting it as 0 or as failed.
 */
import type { BatchEvaluation } from "../prisma-types.ts";

export type LegacyBatchMetric = "passed" | "score";

type ResultFields = Pick<BatchEvaluation, "score" | "passed">;

/**
 * Score when a processed row carries one, verdict otherwise. Older rows stored 0 for
 * a missing score beside their verdict, so a 0 next to a verdict does not pick the
 * score; a 0 with no verdict is a genuine score.
 */
export function legacyBatchMetricOf({
  processed,
}: {
  processed: ResultFields[];
}): LegacyBatchMetric {
  const scored = processed.some(
    (evaluation) =>
      typeof evaluation.score === "number" &&
      (evaluation.score !== 0 || typeof evaluation.passed !== "boolean"),
  );
  return scored ? "score" : "passed";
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
      typeof evaluation.score === "number" ? [evaluation.score] : [],
    );
    return scores.length === 0
      ? null
      : scores.reduce((sum, score) => sum + score, 0) / scores.length;
  }
  const verdicts = processed.flatMap((evaluation) =>
    typeof evaluation.passed === "boolean" ? [evaluation.passed] : [],
  );
  return verdicts.length === 0 ? null : verdicts.filter(Boolean).length / verdicts.length;
}

/** The colour token of a value: muted when there is none, red below 0.5, green otherwise. */
export function legacyBatchValueColor({ value }: { value: number | null }): string {
  if (typeof value !== "number") return "fg.muted";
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
  if (typeof evaluation.passed !== "boolean") return "fg.muted";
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
  if (metric === "score") {
    return typeof evaluation.score === "number" ? evaluation.score.toFixed(2) : "-";
  }
  return legacyBatchVerdictText({ passed: evaluation.passed });
}

/** A verdict as the page and its CSV write it; an absent verdict is "-" on the page. */
export function legacyBatchVerdictText({ passed }: { passed: boolean | null }): string {
  if (typeof passed !== "boolean") return "-";
  return passed ? "True" : "False";
}

/** The CSV cells for verdict and score: empty when absent, never False or 0. */
export function legacyBatchCsvResultCells({ score, passed }: ResultFields): {
  passed: string;
  score: number | "";
} {
  const verdict = typeof passed === "boolean" ? legacyBatchVerdictText({ passed }) : "";
  return { passed: verdict, score: typeof score === "number" ? score : "" };
}
