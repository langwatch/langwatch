/**
 * What an evaluator reads when it is edited on its own page, with no query before it: the
 * variables its prompt or its code names, and what stops it from saving. Pure.
 * @see modules/monitor/specs/evaluator-editor.feature
 */
import { promptVariablesOf } from "@langwatch/evaluator-contract";
import {
  codeInputsOf,
  codeParametersOf,
  type EngineTile,
  exactCheckReadsOf,
  isCallFollowed,
  isExactCheck,
  type JudgeBase,
  type JudgeDraft,
  type JudgeIssue,
  judgeIssuesOf,
  judgePromptText,
  takesAnyVariable,
} from "@langwatch/monitor-contract/draft";

/** The tiles that judge one row by itself; topics reads a whole window. */
export const EVALUATOR_PAGE_ENGINES: readonly EngineTile[] = [
  "llm_judge",
  "decision",
  "code",
  "exact_checks",
  "pii",
  "specialised",
];

const DEFAULT_VARIABLES = ["input", "output"];

/**
 * The variables a judge reads, in the order it names them. A prompt that names none is still sent
 * the input and the output. Code whose entry cannot be followed, or takes `**kwargs`, keeps the
 * inputs it was saved with.
 */
export function variablesReadBy({
  judge,
  base,
}: {
  judge: JudgeDraft;
  base?: JudgeBase | undefined;
}): string[] {
  if (judge.engine === "code") {
    const parameters = codeParametersOf(judge.code);
    const isClosed = isCallFollowed(judge.code) && !takesAnyVariable(judge.code);
    return isClosed ? parameters : [...new Set([...parameters, ...codeInputsOf(base)])];
  }
  if (isExactCheck(judge.engine)) {
    return [...exactCheckReadsOf({ check: judge.engine, checks: judge.exact })];
  }
  if (judge.engine !== "llm_judge" && judge.engine !== "decision") return DEFAULT_VARIABLES;
  const named = [...new Set(promptVariablesOf(judgePromptText(judge)))];
  return named.length > 0 ? named : DEFAULT_VARIABLES;
}

/** What stops the evaluator from saving or running. */
export function evaluatorIssuesOf({
  judge,
  variables,
  piiUnavailableReason,
}: {
  judge: JudgeDraft;
  variables: readonly string[];
  piiUnavailableReason?: string | undefined;
}): JudgeIssue[] {
  if (judge.engine === "code" && judge.code.trim() !== "" && variables.length === 0) {
    return [{ field: "code", message: "Give __call__ at least one variable to read." }];
  }
  return judgeIssuesOf({ judge, variables, piiUnavailableReason, isBatch: false });
}
