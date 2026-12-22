/**
 * How one of an evaluation's latest results reads on its Results tab: when it ran, its verdict as
 * a badge and the details under it.
 * Spec: modules/monitor/specs/online-evaluation-results-screens.feature.
 */
import type { OnlineEvaluationLatestResult } from "@langwatch/evaluation-contract";

import { formatScore, momentOf } from "./online-evaluation-results-words.ts";
import { reasonTextOf } from "./online-evaluation-skip-words.ts";

export type LatestResultRow = {
  id: string;
  traceId: string;
  when: string;
  verdict: { text: string; palette: "green" | "red" | "gray" | "blue" };
  detail: string | null;
};

function verdictOf(result: OnlineEvaluationLatestResult): LatestResultRow["verdict"] {
  if (result.status === "error") return { text: "Error", palette: "red" };
  if (result.status === "skipped") return { text: "Skipped", palette: "gray" };
  if (result.passed !== null) {
    return result.passed ? { text: "Pass", palette: "green" } : { text: "Fail", palette: "red" };
  }
  if (result.label !== null) return { text: result.label, palette: "gray" };
  if (result.score !== null) return { text: formatScore(result.score), palette: "blue" };
  return { text: "Judged", palette: "gray" };
}

/** One row per result, newest first as the read gives them. */
export function latestResultRowsOf({
  results,
  timeZone,
}: {
  results: readonly OnlineEvaluationLatestResult[];
  timeZone: string;
}): LatestResultRow[] {
  return results.map((result) => ({
    id: result.evaluationId,
    traceId: result.traceId,
    when: momentOf({ at: result.occurredAt, timeZone }),
    verdict: verdictOf(result),
    detail: result.details === null ? null : reasonTextOf(result.details),
  }));
}
