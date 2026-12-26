import type { EvaluationExecutionResult } from "@langwatch/evaluation-contract";
import {
  moneySchema,
  type Money,
  type SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import { HandledError } from "@langwatch/handled-error";

import { resultReasonFieldOf } from "./evaluation-failure-cause.rules.ts";
import { judgeTokensFieldOf } from "./evaluation-judge-tokens.rules.ts";
import { judgedOnFieldOf } from "./evaluation-judged-on.rules.ts";

/**
 * One evaluator answer as the caller reads it: an error carries its detail as `error` and its
 * traceback as `errorDetails`, a processed one carries score, verdict and label. Any of them may
 * carry a cost.
 */
export function executionResultOf({
  result,
  evaluationThreadId,
  inputs,
}: {
  result: SingleEvaluationResult;
  evaluationThreadId: string | undefined;
  inputs: Record<string, unknown>;
}): EvaluationExecutionResult {
  const isError = result.status === "error";
  const billed = billedCostOf(result);
  const rawDetails = "details" in result ? result.details : undefined;
  const traceback =
    isError && "traceback" in result && Array.isArray(result.traceback)
      ? result.traceback.join("\n")
      : undefined;

  return {
    status: result.status,
    score: result.status === "processed" ? (result.score ?? undefined) : undefined,
    passed: result.status === "processed" ? (result.passed ?? undefined) : undefined,
    label: result.status === "processed" ? (result.label ?? undefined) : undefined,
    details: isError ? undefined : (rawDetails ?? undefined),
    ...resultReasonFieldOf(result),
    error: isError ? (rawDetails ?? "Evaluator failed") : undefined,
    errorDetails: traceback,
    cost: billed.kind === "billed" ? billed.cost : undefined,
    ...judgeTokensFieldOf(result),
    ...judgedOnFieldOf(result),
    evaluationThreadId,
    inputs,
  };
}

/** Whether a result was billed. An evaluator can be paid and still error (a judge's failed leg). */
export type BilledCost = { kind: "billed"; cost: Money } | { kind: "unbilled" };

export function billedCostOf(result: SingleEvaluationResult): BilledCost {
  if (!("cost" in result)) return { kind: "unbilled" };
  const cost = moneySchema.safeParse(result.cost);
  return cost.success ? { kind: "billed", cost: cost.data } : { kind: "unbilled" };
}

/** A re-score of a trace with no value for a field the evaluator reads answers a skip. */
export function skippedForEmptyField(error: unknown): { kind: "skipped"; details: string } {
  if (
    HandledError.isHandled(error) &&
    error.code === "evaluator_missing_field" &&
    error.meta.onTrace
  ) {
    return { kind: "skipped", details: error.message };
  }
  throw error;
}
