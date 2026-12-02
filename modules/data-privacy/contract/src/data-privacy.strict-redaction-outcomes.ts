/**
 * How Strict batches routed to the PII redaction model ended, tallied per UTC day, organization
 * and outcome: "ok", "held", or the reason it fell back to Presidio. Counts only.
 * Spec: modules/data-privacy/specs/pii-redaction-outcome-tally.feature
 */
import type { Named } from "@langwatch/module";
import { z } from "zod";

/** The UTC days that start in `[since, until)`, plus the day `since` falls in; epoch ms. */
const piiRedactionOutcomeQuerySchemaDefinition = z.object({
  since: z.number().int(),
  until: z.number().int(),
});
export interface PiiRedactionOutcomeQuerySchema extends Named<
  typeof piiRedactionOutcomeQuerySchemaDefinition
> {}
export const piiRedactionOutcomeQuerySchema: PiiRedactionOutcomeQuerySchema =
  piiRedactionOutcomeQuerySchemaDefinition;
export type PiiRedactionOutcomeQuery = z.infer<typeof piiRedactionOutcomeQuerySchema>;

/** One organization's batches with one outcome on one UTC day (`day` is its start, epoch ms). */
const piiRedactionOutcomeCountSchemaDefinition = z.object({
  day: z.number().int(),
  organizationId: z.string(),
  outcome: z.string(),
  batches: z.number().int().nonnegative(),
});
export interface PiiRedactionOutcomeCountSchema extends Named<
  typeof piiRedactionOutcomeCountSchemaDefinition
> {}
export const piiRedactionOutcomeCountSchema: PiiRedactionOutcomeCountSchema =
  piiRedactionOutcomeCountSchemaDefinition;
export type PiiRedactionOutcomeCount = z.infer<typeof piiRedactionOutcomeCountSchema>;

/** The outcomes of a batch the model answered; every other outcome is a fallback reason. */
export const PII_REDACTION_MODEL_ANSWERED_OUTCOMES: readonly string[] = ["ok", "held"];
