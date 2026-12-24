/**
 * The ledger row one Instant Evals judge call, run or judged query writes, from the judge's priced
 * fact (ADR-174 decision 13). The customer price is the row's cost, and our own cost rides in the
 * metadata. Spec: modules/instant-eval/specs/instant-eval-judge-model.feature
 */
import type { GatewayPricedSpend, VirtualKeyPurpose } from "@langwatch/gateway-contract";
import {
  INSTANT_EVAL_REQUEST_TYPE,
  type InstantEvalJudgeSpendPricedEventData,
  LANGWATCH_MODELS_REQUEST_TYPE,
} from "@langwatch/instant-eval-judge-contract";

const NANO_USD_PER_USD = 1_000_000_000;

export function gatewayPricedSpendOfJudge({
  fact,
  teamId,
  principalUserId,
  keyPurpose,
}: {
  fact: InstantEvalJudgeSpendPricedEventData;
  teamId: string;
  /** The key's owner, when the key is personal. */
  principalUserId?: string | null;
  /** The calling key's purpose, when a key made the call. */
  keyPurpose?: VirtualKeyPurpose | null;
}): GatewayPricedSpend {
  return {
    requestId: fact.requestId,
    projectId: fact.projectId,
    organizationId: fact.organizationId,
    teamId,
    // The key that made the call and its owner, so their budgets are charged (ADR-270).
    ...(fact.virtualKeyId ? { virtualKeyId: fact.virtualKeyId } : {}),
    ...(principalUserId ? { principalUserId } : {}),
    requestType: requestTypeOf({ fact, keyPurpose }),
    model: fact.model,
    rateVersion: fact.rateVersion,
    inputTokens: fact.inputTokens,
    ...(fact.outputTokens ? { outputTokens: fact.outputTokens } : {}),
    costNanoUsd: fact.priceNanoUsd,
    ...(fact.onlineEvaluation ? { onlineEvaluation: fact.onlineEvaluation } : {}),
    metadata: JSON.stringify({
      instant_eval: {
        cost_usd: fact.costNanoUsd / NANO_USD_PER_USD,
        // A judge call is one classification; a run or query says how many it made.
        requests: fact.requests ?? 1,
        ...(fact.runId ? { run_id: fact.runId } : {}),
      },
    }),
    occurredAt: fact.occurredAt,
  };
}

/**
 * A paid API call is billed apart from the free allowance (ADR-252 decision 5); a licence's call is
 * hosted Instant Evals spend on its contract, which card credits never pay (ADR-271 decision 5).
 */
function requestTypeOf({
  fact,
  keyPurpose,
}: {
  fact: InstantEvalJudgeSpendPricedEventData;
  keyPurpose?: VirtualKeyPurpose | null;
}): string {
  if (fact.billedAs !== "model_call" || keyPurpose === "CONNECT") return INSTANT_EVAL_REQUEST_TYPE;
  return LANGWATCH_MODELS_REQUEST_TYPE;
}
