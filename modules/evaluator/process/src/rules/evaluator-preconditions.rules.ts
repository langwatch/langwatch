import { matchesPreconditions, type PreconditionTraceData } from "@langwatch/analytics-contract";
import { findEvaluatorDefinitions } from "@langwatch/evaluator-contract";
import {
  extractRAGTextualContext,
  type CheckPreconditions,
  type Span,
} from "@langwatch/trace-contract";

/** The evaluator's own required inputs (contexts, expected_output), apart from any precondition. */
export function checkEvaluatorRequiredFields({
  evaluatorType,
  spans,
  expectedOutput,
}: {
  evaluatorType: string;
  spans: readonly Span[];
  expectedOutput?: { value: string } | null;
}): boolean {
  const [evaluator] = findEvaluatorDefinitions(evaluatorType);
  const hasContexts = spans.some(
    (span) =>
      span.type === "rag" &&
      "contexts" in span &&
      extractRAGTextualContext(span.contexts).length > 0,
  );
  if (evaluator?.requiredFields.includes("contexts") && !hasContexts) return false;
  if (evaluator?.requiredFields.includes("expected_output") && !expectedOutput) return false;

  return true;
}

/** Every precondition must pass (AND), by the matcher the run on the worker uses too. */
export function evaluatePreconditions({
  traceData,
  preconditions,
}: {
  traceData: PreconditionTraceData;
  preconditions: CheckPreconditions;
}): boolean {
  return matchesPreconditions({ traceData, preconditions });
}
