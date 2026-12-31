/** How a judge's answer reads on screen: its words, and whether it is a good one. Pure. */
import type { OnlineEvaluationTestTrace } from "@langwatch/evaluation-contract";
import { asksJudgeModel } from "@langwatch/evaluator-contract";
import { callsNoModel, savedRunTypeOf, type JudgeDraft } from "@langwatch/monitor-contract/draft";

export type Verdict = Readonly<{ text: string; tone: "good" | "bad" | "neutral" }>;

/** What a verdict is read from, whether its row is a trace, a dataset's or a typed one. */
type JudgedAnswer = Pick<OnlineEvaluationTestTrace, "status" | "passed" | "score" | "label">;

/** How a verdict is read: the answers that fail, and whether the judge picks categories. */
export type VerdictReading = Readonly<{
  failOn: readonly string[];
  isCategory: boolean;
  /** Whether the result needs no model call, as a query result and an exact check do. */
  isDeterministic?: boolean;
  /** Whether a judge model answers, so a verdict without a cost has one that is not known. */
  asksJudge?: boolean;
}>;

export const VERDICT_PALETTE = { good: "green", bad: "red", neutral: "gray" } as const;

/** Whether a model answers; a saved evaluator shown as it is tells by the type it runs. */
function asksJudgeOf({ engine, saved }: JudgeDraft): boolean {
  if (engine === "specialised") return saved !== null && asksJudgeModel(savedRunTypeOf(saved));
  return engine === "llm_judge" || engine === "decision" || engine === "topics";
}

/** The failing answers of the judge being edited, and whether its answers are categories. */
export function verdictReadingOf(judge: JudgeDraft): VerdictReading {
  const isJudge = judge.engine === "llm_judge" || judge.engine === "decision";
  return {
    failOn: isJudge && judge.resultType !== "score" ? judge.failOn : [],
    isCategory: isJudge && judge.resultType === "category",
    isDeterministic: callsNoModel(judge),
    asksJudge: asksJudgeOf(judge),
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
