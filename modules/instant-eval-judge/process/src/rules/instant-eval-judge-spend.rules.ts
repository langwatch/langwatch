/**
 * One judge call's spend: its request id and the priced fact the judge appends (ADR-174 decisions
 * 8, 9, 13). The customer price is what the spend row, the ledger and the meter carry.
 * Spec: modules/instant-eval/specs/instant-eval-judge-model.feature
 */

import {
  INSTANT_EVAL_JUDGE_ROUTED_SPEND_MODEL,
  INSTANT_EVAL_PRICING,
  INSTANT_EVAL_SPEND_MODEL,
  instantEvalJudgeRouteRateVersion,
  instantEvalPriceUsd,
  instantEvalRateVersion,
  instantEvalSpentCostUsd,
  NANO_USD_PER_USD,
  type InstantEvalBilledAs,
  type InstantEvalJudgeCall,
  type InstantEvalJudgeRoutePricing,
  type InstantEvalJudgeSpendPricedEventData,
  type InstantEvalPricing,
} from "@langwatch/instant-eval-judge-contract";

/** The prefix a keyed judge call's request id carries, so the id is the evaluation's own. */
const KEYED_REQUEST_ID_PREFIX = "instantevaljudge_";

/**
 * A redelivered evaluation the hosted classifier answers again lands on its retry key's one row.
 * A routed call, or one with no key, mints a fresh id: its providers charge every attempt, so
 * every attempt has a row (ADR-190 decision 20).
 */
export function instantEvalJudgeSpendRequestId({
  requestKey,
  isRouted,
  mint,
}: {
  requestKey: string | undefined;
  isRouted: boolean;
  mint: () => string;
}): string {
  return requestKey && !isRouted ? `${KEYED_REQUEST_ID_PREFIX}${requestKey}` : mint();
}

/** What the call is priced at, and the fact that records it. */
export function instantEvalJudgeSpendPricedOf({
  organizationId,
  projectId,
  requestId,
  inputTokens,
  outputTokens = 0,
  occurredAt,
  requests,
  runId,
  holdId,
  pricing = INSTANT_EVAL_PRICING,
  routed,
  spendModel,
}: {
  organizationId: string;
  projectId: string;
  requestId: string;
  inputTokens: number;
  /** Output tokens the answer reported: kept on the fact, never in the price. */
  outputTokens?: number | undefined;
  occurredAt: number;
  /** A run's or query's classifications; a judge call is one and leaves it out. */
  requests?: number | undefined;
  runId?: string | undefined;
  /** The free budget hold the spend row releases once it counts the spend. */
  holdId?: string | undefined;
  pricing?: InstantEvalPricing;
  /**
   * A routed spend: its summed cost for the routed tokens plus any other tokens at the published
   * rate, at the one markup, under the router's model and rate.
   */
  routed?:
    | Readonly<{
        costNanoUsd: number;
        routedInputTokens: number;
        pricing: InstantEvalJudgeRoutePricing;
        /** The spend model of the routed job; absent, the routed LLM judge's. */
        model?: string | undefined;
      }>
    | undefined;
  /** The caller's public model id; present, it names the spend routed or not. */
  spendModel?: string | undefined;
}): Readonly<{ priceUsd: number; fact: InstantEvalJudgeSpendPricedEventData }> {
  const costUsd = instantEvalSpentCostUsd({
    inputTokens,
    costNanoUsd: routed?.costNanoUsd,
    routedInputTokens: routed?.routedInputTokens,
    pricing,
  });
  const priceUsd = instantEvalPriceUsd({ costUsd, pricing });
  return {
    priceUsd,
    fact: {
      tenantId: organizationId,
      occurredAt,
      organizationId,
      projectId,
      requestId,
      model:
        spendModel ??
        (routed
          ? (routed.model ?? INSTANT_EVAL_JUDGE_ROUTED_SPEND_MODEL)
          : INSTANT_EVAL_SPEND_MODEL),
      rateVersion: routed
        ? instantEvalJudgeRouteRateVersion({ routePricing: routed.pricing, pricing })
        : instantEvalRateVersion(pricing),
      inputTokens,
      ...(outputTokens > 0 ? { outputTokens } : {}),
      priceNanoUsd: Math.round(priceUsd * NANO_USD_PER_USD),
      costNanoUsd: Math.round(costUsd * NANO_USD_PER_USD),
      ...(requests === undefined ? {} : { requests }),
      ...(runId === undefined ? {} : { runId }),
      ...(holdId === undefined ? {} : { holdId }),
    },
  };
}

/**
 * Who a judgement's spend is charged to, under which key and public model id, and for a capped
 * call the hold its spend row releases, set to the charge by `beforeRecord` before the fact goes.
 */
export type InstantEvalJudgeSpendTarget = Readonly<{
  organizationId: string;
  projectId: string;
  requestKey?: string | undefined;
  spendModel?: string | undefined;
  holdId?: string | undefined;
  beforeRecord?: ((priceUsd: number) => Promise<void>) | undefined;
  /** A paid LangWatch models call (ADR-252): its priced fact is marked so the ledger says so. */
  billedAs?: InstantEvalBilledAs | undefined;
  /** The gateway key that made the call (ADR-270): its priced fact names it. */
  virtualKeyId?: string | undefined;
  /** The online evaluation the call is made for (ADR-275): its priced fact names it. */
  onlineEvaluation?: InstantEvalJudgeCall["onlineEvaluation"];
}>;

/** Who a call is charged to and under which id, beside its organization. */
export type InstantEvalJudgeCallNames = Pick<
  InstantEvalJudgeSpendTarget,
  "requestKey" | "spendModel" | "virtualKeyId" | "onlineEvaluation"
>;
