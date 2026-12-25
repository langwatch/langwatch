/**
 * How an evaluator's check on the PII redaction model is read and keyed (ADR-213).
 * Spec: modules/evaluation/specs/pii-evaluator-on-model.feature
 */
import type { PiiEvaluationOnModelInput } from "@langwatch/data-privacy-contract";
import { z } from "zod";

import type { PieceAnswerScope } from "./pii-piece-answers.rules.ts";

/** Offsets are any integers here: one outside the text still names a finding, placed later. */
const findingSchema = z.object({
  entity_type: z.string().min(1),
  score: z.number(),
  start: z.number().int(),
  end: z.number().int(),
});

/** No list is no answer: a check never reads a missing list as a clean text. */
const findingsSchema = z.array(findingSchema);

/** What a check's answer depends on, besides its text: its project and settings (ADR-213 v3). */
export function evaluationScopeOf(input: PiiEvaluationOnModelInput): PieceAnswerScope {
  return {
    projectId: input.projectId,
    piiRedactionLevel: "STRICT",
    entities: input.entities,
    minThreshold: input.minThreshold,
  };
}

/** Whether the model sent a readable list of findings, an empty one included. */
export function isPiiModelFindings(raw: unknown): boolean {
  return findingsSchema.validate(raw);
}

/** Throws when the answer holds no readable list of findings, so it counts as a failed call. */
export function assertPiiModelFindings(raw: unknown): void {
  if (!isPiiModelFindings(raw)) {
    throw new Error("the model answered an evaluator check without a list of findings");
  }
}

/**
 * The record key an evaluator check is billed under. Prefixed, so it never equals a span's or a
 * log record's key; the caller's key makes a retried evaluation one call.
 */
export function piiEvaluationRecordKey(requestKey: string): string {
  return `evaluation:${requestKey}`;
}
