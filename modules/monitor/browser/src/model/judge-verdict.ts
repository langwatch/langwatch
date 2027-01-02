/** How a judge's answer reads on screen: its words, and whether it is a good one. Pure. */
import type { OnlineEvaluationTestTrace } from "@langwatch/evaluation-contract";
import { callsNoModel, type JudgeDraft } from "@langwatch/monitor-contract/draft";

import { limitLabelOf } from "./evaluation-spending-limit.ts";

/** "limit" is a run that a used-up limit stopped: nothing failed, and somebody can lift it. */
export type VerdictTone = "good" | "bad" | "neutral" | "limit";
export type Verdict = Readonly<{ text: string; tone: VerdictTone }>;

/** What a verdict is read from, whether its row is a trace, a dataset's or a typed one. */
type JudgedAnswer = Pick<OnlineEvaluationTestTrace, "status" | "passed" | "score" | "label"> &
  Readonly<{ details?: string | null; failureCause?: string | undefined }>;

/** How a verdict is read: the answers that fail, and whether the judge picks categories. */
export type VerdictReading = Readonly<{
  failOn: readonly string[];
  isCategory: boolean;
  /** Whether the result needs no model call, as a query result and an exact check do. */
  isDeterministic?: boolean;
}>;

export const VERDICT_PALETTE = {
  good: "green",
  bad: "red",
  neutral: "gray",
  limit: "yellow",
} as const;

/** The failing answers of the judge being edited, and whether its answers are categories. */
export function verdictReadingOf(judge: JudgeDraft): VerdictReading {
  const isJudge = judge.engine === "llm_judge" || judge.engine === "decision";
  return {
    failOn: isJudge && judge.resultType !== "score" ? judge.failOn : [],
    isCategory: isJudge && judge.resultType === "category",
    isDeterministic: callsNoModel(judge),
  };
}

function isBooleanLabel(label: string | null): boolean {
  return label === "true" || label === "false";
}

export function verdictOf({
  answer,
  reading,
}: {
  answer: JudgedAnswer;
  reading: VerdictReading;
}): Verdict {
  const limit = limitLabelOf(answer);
  if (limit !== undefined) return { text: limit.toLowerCase(), tone: "limit" };
  if (answer.status === "error") return { text: "error", tone: "bad" };
  if (answer.status === "skipped") return { text: "skipped", tone: "neutral" };
  // A pass or fail judge names its verdict true or false; a category judge may name an answer so.
  const label = reading.isCategory || !isBooleanLabel(answer.label) ? answer.label : null;
  if (label !== null) {
    const fails =
      answer.passed === false || (answer.passed === null && reading.failOn.includes(label));
    return { text: label, tone: fails ? "bad" : "neutral" };
  }
  if (answer.passed !== null) {
    return answer.passed ? { text: "pass", tone: "good" } : { text: "fail", tone: "bad" };
  }
  if (answer.score !== null) return { text: String(answer.score), tone: "neutral" };
  return { text: "no result", tone: "neutral" };
}
