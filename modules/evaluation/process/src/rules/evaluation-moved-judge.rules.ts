/**
 * What a judge the upgrade wrote for a retired evaluator still needs: the fields that evaluator
 * required (ADR-286), while the judge's prompt reads them on this run.
 * @see modules/evaluator/specs/retired-evaluators.feature
 */
import {
  type EvaluatorDefinition,
  type EvaluatorTypes,
  promptVariablesOf,
  RIGHT_LANGUAGE_PROMPT,
  type SingleEvaluationResult,
} from "@langwatch/evaluator-contract";

import type { JudgeTraceMedia } from "./evaluation-judge-media-scan.rules.ts";
import { hasJudgedValue, settledJudgePromptOf } from "./judge-prompt-conditions.rules.ts";

export const NO_LANGUAGE_TO_COMPARE_WITH =
  "Skipped: there is no input to compare the output with, and no expected language is set.";

type JudgeReads = Readonly<{
  prompt: string;
  data: Readonly<Record<string, unknown>>;
  traceMedia?: JudgeTraceMedia | undefined;
}>;

/** The names a prompt reads that this run has no value for. */
export function unreadJudgeNamesOf({ prompt, data, traceMedia }: JudgeReads): {
  /** Those it reads whatever else is there. */
  blank: string[];
  hasNoContent: boolean;
} {
  const isBlank = (name: string) => !hasJudgedValue({ name, data, traceMedia });
  const named = promptVariablesOf(prompt);
  const blank = promptVariablesOf(settledJudgePromptOf({ prompt, data, traceMedia })).filter(
    isBlank,
  );
  return { blank, hasNoContent: named.length > 0 && named.every(isBlank) };
}

/** What the retired evaluator did with a run its judge has blank names for. */
export function movedJudgeReadingOf({
  requiredFields,
  ...reads
}: JudgeReads & Pick<EvaluatorDefinition<EvaluatorTypes>, "requiredFields">):
  | { kind: "judged" }
  | { kind: "missing"; field: string }
  | { kind: "skipped"; result: SingleEvaluationResult } {
  const { blank, hasNoContent } = unreadJudgeNamesOf(reads);
  const field = requiredFields.find((name) => blank.includes(name));
  if (field) return { kind: "missing", field };
  if (reads.prompt === RIGHT_LANGUAGE_PROMPT && blank.includes("input")) {
    return { kind: "skipped", result: { status: "skipped", details: NO_LANGUAGE_TO_COMPARE_WITH } };
  }
  if (!hasNoContent) return { kind: "judged" };
  return { kind: "skipped", result: { status: "skipped", details: "No content to evaluate" } };
}
