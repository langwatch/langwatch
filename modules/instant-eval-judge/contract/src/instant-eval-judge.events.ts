import type { Named } from "@langwatch/module";
/**
 * The judge's own fact: one judge call priced, on the organization's aggregate (ADR-174 decision
 * 13). The judge writes it as one spend row per request, and gateway writes the ledger row the
 * meter reads, so a repeat under the same request id is one row on each side.
 */
import { z } from "zod";

export const INSTANT_EVAL_JUDGE_SPEND_PIPELINE_NAME = "instant_eval_judge_spend" as const;
export const INSTANT_EVAL_JUDGE_SPEND_AGGREGATE_TYPE = "instant_eval_judge_spend" as const;
export const INSTANT_EVAL_JUDGE_SPEND_PRICED_EVENT_TYPE =
  "lw.instant_eval_judge.spend_priced" as const;
export const INSTANT_EVAL_JUDGE_SPEND_EVENT_VERSION = "2026-10-07" as const;

const instantEvalJudgeSpendPricedEventDataSchemaDefinition = z.object({
  /** The organization, which the aggregate and its tenant are. */
  tenantId: z.string().min(1),
  occurredAt: z.number().int().nonnegative(),
  organizationId: z.string().min(1),
  projectId: z.string().min(1),
  /** One per judged request; the same retry key gives the same id (ADR-174 decision 9). */
  requestId: z.string().min(1),
  model: z.string().min(1),
  /** The two published numbers the price came from, so a replay is told from a re-rating. */
  rateVersion: z.string().min(1),
  /**
   * Zero when a routed backend billed output alone: the cost is what is billed, so a fact with
   * no input tokens and a cost above zero is still a priced call. An unrouted call with no input
   * tokens records no fact at all (`isInstantEvalSpendBillable`).
   */
  inputTokens: z.number().int().nonnegative(),
  /** Output tokens the answer reported; recorded only, never priced here. Absent on older facts. */
  outputTokens: z.number().int().nonnegative().optional(),
  /** The customer price in integer nano-USD: what the spend row, the ledger and the meter carry. */
  priceNanoUsd: z.number().int().nonnegative(),
  /** What the classifier charged us, in integer nano-USD, kept beside the price. */
  costNanoUsd: z.number().int().nonnegative(),
  /** Classifications the tokens came from: one for a judge call, many for a run or query. */
  requests: z.number().int().positive().optional(),
  /** The run a run's spend belongs to, so the ledger row names it. */
  runId: z.string().min(1).optional(),
  /** A paid LangWatch models API call (ADR-252): a `langwatch_models` row, off the allowance. */
  billedAs: z.literal("model_call").optional(),
  /** The gateway key that made the call, so its budgets are charged (ADR-270). */
  virtualKeyId: z.string().min(1).optional(),
  /** The online evaluation the call was made for, whose day its row is charged to (ADR-275). */
  onlineEvaluation: z
    .object({ id: z.string().min(1), name: z.string(), backfillId: z.string().optional() })
    .optional(),
  /** The free budget hold standing for this spend, which its spend row releases once it counts. */
  holdId: z.string().min(1).optional(),
});
export interface InstantEvalJudgeSpendPricedEventDataSchema extends Named<
  typeof instantEvalJudgeSpendPricedEventDataSchemaDefinition
> {}
export const instantEvalJudgeSpendPricedEventDataSchema: InstantEvalJudgeSpendPricedEventDataSchema =
  instantEvalJudgeSpendPricedEventDataSchemaDefinition;
export type InstantEvalJudgeSpendPricedEventData = z.infer<
  typeof instantEvalJudgeSpendPricedEventDataSchema
>;
