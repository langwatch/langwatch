/**
 * How an evaluator's check on the PII redaction model is read and keyed (ADR-213).
 * Spec: modules/evaluation/specs/pii-evaluator-on-model.feature
 */
import type { PiiModelFinding } from "@langwatch/data-privacy-contract";
import { z } from "zod";

import { maskedEvaluationText } from "./pii-redaction-split.rules.ts";

const findingSchema = z.object({
  entity_type: z.string().min(1),
  score: z.number(),
  start: z.number().int().nonnegative(),
  end: z.number().int().nonnegative(),
});

/** No list is no answer: a check never reads a missing list as a clean text. */
const findingsSchema = z.array(findingSchema);

/** Whether the model sent a readable list of findings, an empty one included. */
export function isPiiModelFindings(raw: unknown): boolean {
  return findingsSchema.safeParse(raw).success;
}

/** The model's findings for one text; throws when the answer holds no list of them. */
export function piiModelFindingsOf(raw: unknown): PiiModelFinding[] {
  const parsed = findingsSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error("the model answered an evaluator check without a list of findings");
  }
  return parsed.data;
}

/** The model's masked text, or the text masked from its findings when it sent none. */
export function piiModelAnonymizedOf({
  raw,
  text,
  findings,
}: {
  raw: unknown;
  text: string;
  findings: readonly PiiModelFinding[];
}): string {
  return typeof raw === "string" ? raw : maskedEvaluationText({ text, findings });
}

/**
 * The record key an evaluator check is billed under. Prefixed, so it never equals a span's or a
 * log record's key; the caller's key makes a retried evaluation one call.
 */
export function piiEvaluationRecordKey(requestKey: string): string {
  return `evaluation:${requestKey}`;
}
