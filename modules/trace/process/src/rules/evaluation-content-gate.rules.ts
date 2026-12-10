import { canReadCapturedContent, type Protections } from "@langwatch/trace-contract";

/** The content an evaluation carries, in the shapes the in-app reads return. */
type EvaluationContent = {
  inputs?: Record<string, unknown> | null;
  details: string | null;
  error: string | null;
  errorDetails?: string | null;
};

/**
 * Inputs, details and error text quote captured content, tool calls included, so they survive
 * only for a viewer who may read all of it; score, verdict and label always survive. On an
 * aggregate the protections are the strictest member's (ADR-177 decision 9).
 */
export function gateEvaluationContent<T extends EvaluationContent>({
  evaluation,
  protections,
}: {
  evaluation: T;
  protections: Protections;
}): T {
  // An absent tools entry reads as visible, as on span reads.
  const canSeeTools = protections.contentCategories?.tools?.canSee !== false;
  if (canReadCapturedContent(protections) && canSeeTools) return evaluation;
  return {
    ...evaluation,
    ...(evaluation.inputs != null && { inputs: null }),
    details: null,
    error: evaluation.error === null ? null : "",
    ...(evaluation.errorDetails != null && { errorDetails: null }),
  };
}
