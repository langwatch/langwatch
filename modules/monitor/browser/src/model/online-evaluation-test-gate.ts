/**
 * When Test it may run and on how many traces. Pure.
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import { TOPIC_CLUSTERING_EVALUATOR_TYPE } from "@langwatch/evaluator-contract";

import type { JudgeWrite } from "./online-evaluation-judge.ts";

/** How many traces one press of Run tests on. */
export const TEST_TRACE_LIMIT = 5;

/** Why Run cannot start yet, in words the panel shows; undefined when it can. */
export function testBlockedReason({
  isQueryConfirmed,
  hasJudgeIssues,
  write,
  savedCodeEvaluatorId,
  isCodeChanged,
}: {
  isQueryConfirmed: boolean;
  hasJudgeIssues: boolean;
  write: JudgeWrite;
  savedCodeEvaluatorId: string | undefined;
  isCodeChanged: boolean;
}): string | undefined {
  if (!isQueryConfirmed) return "Test it runs once the query parses.";
  if (hasJudgeIssues) return "Finish How to judge to test it.";
  if (write.evaluatorType === TOPIC_CLUSTERING_EVALUATOR_TYPE) {
    return "Topics are found over a whole window, so Test it cannot group a few traces. Save, and the next window groups its conversations.";
  }
  if (write.type === "code" && !savedCodeEvaluatorId) {
    return "Code runs from a saved version. Save the evaluation to test its code.";
  }
  if (write.type === "code" && isCodeChanged) {
    return "Code runs from a saved version. Save your changes to test them.";
  }
  return undefined;
}
