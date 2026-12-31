/**
 * What a judge the upgrade wrote for a retired evaluator still needs: the fields that evaluator
 * required (ADR-286), while the judge's prompt reads them on this run.
 * @see modules/evaluator/specs/retired-evaluators.feature
 */
import {
  type EvaluatorDefinition,
  type EvaluatorTypes,
  LANGUAGE_DETECTION,
  promptVariablesOf,
  RIGHT_LANGUAGE_PROMPT,
  type SingleEvaluationResult,
} from "@langwatch/evaluator-contract";

import type { JudgeTraceMedia } from "./evaluation-judge-media-scan.rules.ts";
import { hasJudgedValue, settledJudgePromptOf } from "./judge-prompt-conditions.rules.ts";

export const NO_LANGUAGE_TO_COMPARE_WITH =
  "Skipped: there is no input to compare the output with, and no expected language is set.";
const NO_INPUT_TO_COMPARE_WITH = "Skipped: there is no input to compare the output with.";
export const NO_CONVERSATION = "Skipped: the conversation is empty.";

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

/**
 * What the retired evaluator did with a run its judge has blank names for: a call without a
 * conversation reached it as an empty one, which it skipped.
 */
export function movedJudgeReadingOf({
  retiredType,
  requiredFields,
  ...reads
}: JudgeReads &
  Pick<EvaluatorDefinition<EvaluatorTypes>, "requiredFields"> &
  Readonly<{ retiredType: string }>):
  | { kind: "judged" }
  | { kind: "missing"; field: string }
  | { kind: "skipped"; result: SingleEvaluationResult } {
  const { blank, hasNoContent } = unreadJudgeNamesOf(reads);
  const field = requiredFields.find((name) => blank.includes(name));
  if (field === "conversation") return skipped(NO_CONVERSATION);
  if (field) return { kind: "missing", field };
  if (retiredType === LANGUAGE_DETECTION && blank.includes("input")) {
    const isUnedited = reads.prompt === RIGHT_LANGUAGE_PROMPT;
    return skipped(isUnedited ? NO_LANGUAGE_TO_COMPARE_WITH : NO_INPUT_TO_COMPARE_WITH);
  }
  return hasNoContent ? skipped("No content to evaluate") : { kind: "judged" };
}

function skipped(details: string): { kind: "skipped"; result: SingleEvaluationResult } {
  return { kind: "skipped", result: { status: "skipped", details } };
}
