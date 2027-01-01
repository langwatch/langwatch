import type { Named } from "@langwatch/module";
/**
 * One PII redaction model call priced, on the organization's aggregate (ADR-201). Gateway writes
 * it as one `gateway_spend` row keyed by its request id, which billing's meter reads.
 */
import { z } from "zod";

export const PII_REDACTION_SPEND_PIPELINE_NAME = "data_privacy_pii_redaction_spend" as const;
export const PII_REDACTION_SPEND_AGGREGATE_TYPE = "pii_redaction_spend" as const;
export const PII_REDACTION_SPEND_PRICED_EVENT_TYPE =
  "lw.data_privacy.pii_redaction_spend_priced" as const;
export const PII_REDACTION_SPEND_EVENT_VERSION = "2026-11-11" as const;

/** The request type every PII redaction row carries on `gateway_spend`, the one the meter sums. */
export const PII_REDACTION_REQUEST_TYPE = "pii_redaction";

/**
 * The model the ledger names for a PII redaction call: the public id it is listed under. Earlier
 * rows keep `pii-redaction-model`; no backfill.
 */
export const PII_REDACTION_SPEND_MODEL = "langwatch/pii-redaction-1";

/**
 * The most characters a batch's texts (one span's) hold together to go to the model in one call. A
 * longer one is split across calls, or goes to Presidio where splitting is off (ADR-207): the
 * process routes by it and the settings page names it.
 */
export const PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS = 8_000;

/** The published price: 0.00005 dollars per 100 characters sent to the model. */
export const PII_REDACTION_NANO_USD_PER_CHARACTER = 500;

/** The same price in dollars per million characters, the unit the pages quote it in. */
export const PII_REDACTION_USD_PER_MILLION_CHARACTERS =
  (PII_REDACTION_NANO_USD_PER_CHARACTER * 1_000_000) / 1_000_000_000;

/** A free organisation's priced Strict spend that is free, lifetime: $1.00 (ADR 002). */
export const PII_STRICT_FREE_ALLOWANCE_NANO_USD = 1_000_000_000;

/** The rate identity a priced call carries, so a replay is told from a re-rating. */
export const PII_REDACTION_RATE_VERSION = `pii_redaction@${PII_REDACTION_NANO_USD_PER_CHARACTER}nano_per_char`;

export const PII_CHECKS_MAXIMUM_NOTICED_EVENT_TYPE =
  "lw.data_privacy.pii_checks_maximum_noticed" as const;

/**
 * An organization's PII checks neared their monthly maximum, or reached it and paused. Recorded
 * once per UTC month, alert, maximum and payer. Spec: pii-checks-monthly-maximum.feature
 */
const piiChecksMaximumNoticedEventDataSchemaDefinition = z.object({
  /** The organization, which the aggregate and its tenant are. */
  tenantId: z.string().min(1),
  occurredAt: z.number().int().nonnegative(),
  organizationId: z.string().min(1),
  /** `warning` at 80 percent, while checks run; `maximum` once they paused. */
  alert: z.enum(["warning", "maximum"]),
  /** The UTC month, as `2026-12`. */
  month: z.string().regex(/^\d{4}-\d{2}$/),
  usedNanoUsd: z.number().int().nonnegative(),
  maximumNanoUsd: z.number().int().positive(),
  /** Whether a price is accepted or set for its checks, also while staff keep its model free. */
  charged: z.boolean(),
  /** Whether a PII guardrail ran this month: while paused, its texts pass unchecked. */
  guardrails: z.boolean(),
  /** When paused checks run again: the next UTC month's start, epoch ms. */
  resumesAt: z.number().int().nonnegative(),
});
export interface PiiChecksMaximumNoticedEventDataSchema extends Named<
  typeof piiChecksMaximumNoticedEventDataSchemaDefinition
> {}
export const piiChecksMaximumNoticedEventDataSchema: PiiChecksMaximumNoticedEventDataSchema =
  piiChecksMaximumNoticedEventDataSchemaDefinition;
export type PiiChecksMaximumNoticedEventData = z.infer<
  typeof piiChecksMaximumNoticedEventDataSchema
>;

const piiRedactionSpendPricedEventDataSchemaDefinition = z.object({
  /** The organization, which the aggregate and its tenant are. */
  tenantId: z.string().min(1),
  occurredAt: z.number().int().nonnegative(),
  organizationId: z.string().min(1),
  projectId: z.string().min(1),
  /** Derived from the batch, so a retried ingestion gives the same id. */
  requestId: z.string().min(1),
  model: z.string().min(1),
  rateVersion: z.string().min(1),
  characters: z.number().int().nonnegative(),
  texts: z.number().int().nonnegative(),
  /** The customer price in integer nano-USD; zero for an organization on the free list. */
  priceNanoUsd: z.number().int().nonnegative(),
  /** Our own estimated cost in integer nano-USD, for margin reports only. */
  costNanoUsd: z.number().int().nonnegative(),
  /** The online evaluation a check was made for (ADR-275); trace redaction names none. */
  onlineEvaluation: z
    .object({ id: z.string().min(1), name: z.string(), backfillId: z.string().optional() })
    .optional(),
});
export interface PiiRedactionSpendPricedEventDataSchema extends Named<
  typeof piiRedactionSpendPricedEventDataSchemaDefinition
> {}
export const piiRedactionSpendPricedEventDataSchema: PiiRedactionSpendPricedEventDataSchema =
  piiRedactionSpendPricedEventDataSchemaDefinition;
export type PiiRedactionSpendPricedEventData = z.infer<
  typeof piiRedactionSpendPricedEventDataSchema
>;
