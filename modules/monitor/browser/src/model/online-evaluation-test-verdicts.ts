/**
 * The verdicts of a run on Your traces, pure: how they fell, how many agree with the version saved
 * now, and what a changed one was.
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import type { OnlineEvaluationTestTrace } from "@langwatch/evaluation-contract";

import { verdictOf, type VerdictReading } from "./judge-verdict.ts";

type Judged = Pick<
  OnlineEvaluationTestTrace,
  "status" | "passed" | "score" | "label" | "previous" | "agrees"
>;

/**
 * How the verdicts fell, most frequent first: "pass 12, fail 3, skipped 1". Scores are counted as
 * their spread instead: "scores 0.2 to 0.9, skipped 4".
 */
export function verdictTallyLineOf({
  traces,
  reading,
}: {
  traces: readonly Judged[];
  reading: VerdictReading;
}): string {
  const scores: number[] = [];
  const counts = new Map<string, number>();
  for (const trace of traces) {
    const isScore = trace.status === "processed" && trace.passed === null && trace.label === null;
    if (isScore && trace.score !== null) {
      scores.push(trace.score);
      continue;
    }
    const words = verdictOf({ answer: trace, reading }).text;
    counts.set(words, (counts.get(words) ?? 0) + 1);
  }
  const parts = [...counts]
    .toSorted(([, a], [, b]) => b - a)
    .map(([words, count]) => `${words} ${count}`);
  if (scores.length === 0) return parts.join(", ");
  const spread = `scores ${Math.min(...scores)} to ${Math.max(...scores)}`;
  return [spread, ...parts].join(", ");
}

/** "12 of 15 agree with the current version", or "" when no verdict could be compared. */
export function versionAgreementLineOf(traces: readonly Judged[]): string {
  const compared = traces.filter(({ agrees }) => typeof agrees === "boolean");
  if (compared.length === 0) return "";
  const matched = compared.filter(({ agrees }) => agrees === true);
  return `${matched.length} of ${compared.length} agree with the current version`;
}

/** The stored verdict a changed trace shows as "was fail"; undefined when it did not change. */
export function changedFromWordsOf({
  trace,
  reading,
}: {
  trace: Judged;
  reading: VerdictReading;
}): string | undefined {
  if (trace.agrees !== false || !trace.previous) return undefined;
  return `was ${verdictOf({ answer: trace.previous, reading }).text}`;
}
