import {
  type BatchEvaluationResult,
  batchEvaluationResultSchema,
} from "@langwatch/evaluator-contract";

import type { ModelCallContext } from "../rules/pii-redaction-model.rules.ts";

/** One batch for the PII model; the signal bounds it. */
export type PiiRedactionModelRequest = Readonly<{
  /** The tenant the texts belong to; absent, the batch is never staged. */
  projectId?: string | undefined;
  texts: readonly string[];
  /** Entity names, any case; each is sent lowercased and switched on. */
  entities: readonly string[];
  /** The confidence a finding needs to count; 0.5 when absent. */
  minThreshold?: number | undefined;
  signal: AbortSignal;
}>;

/**
 * `detected` carries one result per text, in order. `not_configured`: this
 * deployment names no PII model, so nothing was sent.
 */
export type PiiRedactionModelOutcome =
  | Readonly<{ kind: "detected"; results: BatchEvaluationResult }>
  | Readonly<{ kind: "not_configured" }>;

/** A batch the PII model answered with a non-2xx or not one result per text. */
export class PiiRedactionModelError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PiiRedactionModelError";
  }
}

/**
 * The PII model, as this module reaches it: one batch per call, each naming whether it is a whole
 * batch or a piece of a split text (ADR-207). An empty batch sends nothing and answers whether
 * the deployment names a model at all.
 */
export interface PiiModelChannel {
  detect(
    input: PiiRedactionModelRequest,
    options?: { context: ModelCallContext },
  ): Promise<PiiRedactionModelOutcome>;
}

/** One result per text, in order, or a refusal: a short answer never passes as a clean one. */
export function readPiiModelDetectionAnswer({
  answer,
  expected,
}: {
  answer: unknown;
  expected: number;
}): BatchEvaluationResult {
  const parsed = batchEvaluationResultSchema.safeParse(answer);
  if (!parsed.success || parsed.data.length !== expected) {
    throw new PiiRedactionModelError(
      `Unexpected batch response: expected ${expected} results, got ${
        Array.isArray(answer) ? answer.length : "non-array"
      }`,
    );
  }

  return parsed.data;
}
