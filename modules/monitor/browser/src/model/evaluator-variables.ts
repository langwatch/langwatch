/**
 * What an evaluator reads when it is edited on its own page, with no query before it: the
 * variables its prompt or its code names, and what stops it from saving. Pure.
 * @see modules/monitor/specs/evaluator-editor.feature
 */
import { promptVariablesOf } from "@langwatch/evaluator-contract";

import { codeParametersOf } from "./online-evaluation-code-names.ts";
import {
  judgeIssuesOf,
  judgePromptText,
  type ENGINE_CHOICES,
  type JudgeBase,
  type JudgeDraft,
  type JudgeIssue,
} from "./online-evaluation-judge.ts";

/** The engines that judge one row by itself: Deterministic reads a query, topics a whole window. */
export const EVALUATOR_PAGE_ENGINES: readonly (typeof ENGINE_CHOICES)[number]["kind"][] = [
  "llm_judge",
  "decision",
  "code",
  "pii",
  "specialised",
];

const DEFAULT_VARIABLES = ["input", "output"];

/** The inputs a saved code evaluator declares; empty for another evaluator. */
export function codeInputsOf(base: JudgeBase | undefined): string[] {
  const inputs = base?.config.inputs;
  if (!Array.isArray(inputs)) return [];
  return inputs.flatMap((input: unknown) => {
    const identifier = (input as { identifier?: unknown } | null)?.identifier;
    return typeof identifier === "string" ? [identifier] : [];
  });
}

/**
 * The variables a judge reads, in the order it names them. A prompt that names none is still sent
 * the input and the output; code whose entry cannot be followed keeps the inputs it was saved with.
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
    return parameters.length > 0 ? parameters : codeInputsOf(base);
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
