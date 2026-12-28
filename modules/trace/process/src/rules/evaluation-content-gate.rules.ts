import {
  canReadEvaluationContent,
  canReadEvaluationInputs,
  type Evaluation,
  type Protections,
} from "@langwatch/trace-contract";

/** The content an evaluation carries, in the shapes the in-app reads return. */
type EvaluationContent = {
  inputs?: Record<string, unknown> | null;
  details: string | null;
  error: string | null;
  errorDetails?: string | null;
  lastAttemptError?: string | null;
};

/**
 * Inputs, details and error text (a retry's last error too) quote captured content, tool calls
 * included, so only a viewer who may read all of it gets them, and inputs only with no attribute
 * hidden. An aggregate is read under its strictest member's protections (ADR-177 decision 9).
 */
export function gateEvaluationContent<T extends EvaluationContent>({
  evaluation,
  protections,
}: {
  evaluation: T;
  protections: Protections;
}): T {
  if (canReadEvaluationInputs(protections)) return evaluation;
  const withoutInputs = {
    ...evaluation,
    ...(evaluation.inputs != null && { inputs: null }),
  };
  if (canReadEvaluationContent(protections)) return withoutInputs;
  return {
    ...withoutInputs,
    details: null,
    error: evaluation.error === null ? null : "",
    ...(evaluation.errorDetails != null && { errorDetails: null }),
    ...(evaluation.lastAttemptError != null && { lastAttemptError: null }),
  };
}

/** {@link gateEvaluationContent} on the legacy shape the REST, export and search reads return. */
export function gateLegacyEvaluationContent({
  evaluation,
  protections,
}: {
  evaluation: Evaluation;
  protections: Protections;
}): Evaluation {
  if (canReadEvaluationInputs(protections)) return evaluation;
  const withoutInputs = {
    ...evaluation,
    ...(evaluation.inputs != null && { inputs: null }),
  };
  if (canReadEvaluationContent(protections)) return withoutInputs;
  return {
    ...withoutInputs,
    details: null,
    ...(evaluation.last_attempt_error != null && { last_attempt_error: null }),
    error: evaluation.error
      ? { ...evaluation.error, message: "", stacktrace: [] }
      : evaluation.error,
  };
}

/** Every trace's legacy evaluations, each gated for the viewer. */
export function gateLegacyEvaluationsByTrace({
  evaluationsByTrace,
  protections,
}: {
  evaluationsByTrace: Record<string, Evaluation[]>;
  protections: Protections;
}): Record<string, Evaluation[]> {
  return Object.fromEntries(
    Object.entries(evaluationsByTrace).map(([traceId, evaluations]) => [
      traceId,
      evaluations.map((evaluation) => gateLegacyEvaluationContent({ evaluation, protections })),
    ]),
  );
}
