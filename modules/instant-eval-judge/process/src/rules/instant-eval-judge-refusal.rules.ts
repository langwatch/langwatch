/**
 * The refusals a metered judge call returns rather than throws (ADR-174 decisions 8, 15).
 * @see modules/instant-eval/specs/instant-eval-judge-model.feature
 */

import type {
  InstantEvalJudgeAnswer,
  InstantEvalJudgeRefusalCode,
} from "@langwatch/instant-eval-judge-contract";

export type InstantEvalJudgeRefusal = Extract<InstantEvalJudgeAnswer, { outcome: "refused" }>;

export function instantEvalJudgeRefusalOf({
  code,
  message,
}: {
  code: InstantEvalJudgeRefusalCode;
  message: string;
}): InstantEvalJudgeRefusal {
  return { outcome: "refused", code, message };
}
