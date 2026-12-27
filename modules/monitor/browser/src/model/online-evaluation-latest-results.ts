/**
 * How one of an evaluation's latest results reads on its Results tab: its trace's name and
 * duration, else when it ran, as the title, its verdict as a badge and the details under it.
 * Spec: modules/monitor/specs/online-evaluation-results-screens.feature.
 */
import type { OnlineEvaluationLatestResult } from "@langwatch/evaluation-contract";

import { formatScore, momentOf } from "./online-evaluation-results-words.ts";
import { reasonTextOf } from "./online-evaluation-skip-words.ts";

export type LatestResultRow = {
  id: string;
  traceId: string;
  /** The trace's name and duration, the name alone, or when it ran. */
  title: string;
  when: string;
  verdict: { text: string; palette: "green" | "red" | "gray" | "blue" };
  detail: string | null;
};

const SECOND_MS = 1_000;
const MINUTE_MS = 60 * SECOND_MS;
const HOUR_MS = 60 * MINUTE_MS;

/** A duration in the largest units that fit: "840 ms", "4.2 s", "3 min 12 s", "1 h 5 min". */
export function durationWordsOf(durationMs: number): string {
  const ms = Math.max(0, Math.round(durationMs));
  if (ms < SECOND_MS) return `${ms} ms`;
  if (ms < 10 * SECOND_MS) return `${Number((ms / SECOND_MS).toFixed(1))} s`;
  if (ms < MINUTE_MS) return `${Math.floor(ms / SECOND_MS)} s`;
  if (ms < HOUR_MS) {
    const minutes = Math.floor(ms / MINUTE_MS);
    const seconds = Math.floor((ms % MINUTE_MS) / SECOND_MS);
    return seconds === 0 ? `${minutes} min` : `${minutes} min ${seconds} s`;
  }
  const hours = Math.floor(ms / HOUR_MS);
  const minutes = Math.floor((ms % HOUR_MS) / MINUTE_MS);
  return minutes === 0 ? `${hours} h` : `${hours} h ${minutes} min`;
}

function titleOf({ result, when }: { result: OnlineEvaluationLatestResult; when: string }): string {
  if (result.traceName === null) return when;
  if (result.durationMs === null) return result.traceName;
  return `${result.traceName}, ${durationWordsOf(result.durationMs)}`;
}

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
  return results.map((result) => {
    const when = momentOf({ at: result.occurredAt, timeZone });
    return {
      id: result.evaluationId,
      traceId: result.traceId,
      title: titleOf({ result, when }),
      when,
      verdict: verdictOf(result),
      detail: result.details === null ? null : reasonTextOf(result.details, result),
    };
  });
}
