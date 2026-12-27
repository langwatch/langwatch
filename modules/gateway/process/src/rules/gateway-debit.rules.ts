import { PII_REDACTION_REQUEST_TYPE } from "@langwatch/data-privacy-contract/pii-redaction-spend";
import { CONTRACT_BUDGET_EXTERNAL_ID } from "@langwatch/enterprise-connect-contract";
import {
  type GatewayBudgetResource,
  PROJECT_COST_RULE_RATE_VERSION,
  rateSpendNanoUsd,
} from "@langwatch/gateway-contract";
import { z } from "zod";

import type { WriteGatewayDebitsPayload } from "../eventing/gateway-debit.intent.ts";
import type {
  AdmitSpendCommandData,
  ConfirmSpendCommandData,
  FailSpendCommandData,
} from "../eventing/gateway-spend-commands.process.ts";
import { EMPTY_SPEND_USAGE } from "./gateway-spend-projection.rules.ts";

/** Who a debit is charged to, from the outcome itself or the admission remembered. */
export type DebitAttribution = Pick<
  AdmitSpendCommandData,
  "organization_id" | "team_id" | "virtual_key_id" | "principal_user_id" | "end_user_id"
>;

export type SpendOutcome =
  | { status: "confirmed"; data: ConfirmSpendCommandData }
  | { status: "failed"; data: FailSpendCommandData };

/**
 * Whether an outcome debits a budget: rejections admit and fail at zero, while an unpriced model
 * still burned real quantities. A spent AI budget must never turn redaction off (ADR-201 §8), so
 * redaction is debited only as an online evaluation's judge (ADR-275).
 */
export function isDebitedOutcome({ data }: SpendOutcome): boolean {
  const redacts = data.request_type === PII_REDACTION_REQUEST_TYPE;
  if (redacts && !namedOnlineEvaluation(data).id) return false;
  return data.cost_nano_usd !== 0 || Object.values(data.usage).some((quantity) => quantity !== 0);
}

/** An older gateway build sends outcomes without attribution; the organization tells. */
export function hasAttribution({ data }: SpendOutcome): boolean {
  return Boolean(data.organization_id);
}

export function attributionOfOutcome({ data }: SpendOutcome): DebitAttribution {
  return {
    organization_id: data.organization_id,
    team_id: data.team_id,
    virtual_key_id: data.virtual_key_id,
    principal_user_id: data.principal_user_id,
    end_user_id: data.end_user_id,
  };
}

const onlineEvaluationMetadataSchema = z.object({
  online_evaluation_id: z.string(),
  online_evaluation_backfill_id: z.string().optional(),
});

/** The online evaluation a platform call was made for, "" for none; a key's own is ignored. */
function namedOnlineEvaluation(
  data: Pick<ConfirmSpendCommandData, "metadata" | "virtual_key_id">,
): { id: string; isBackfill: boolean } {
  const metadata = data.virtual_key_id ? "" : data.metadata;
  const named = metadata
    ? onlineEvaluationMetadataSchema.safeParse(JSON.parse(metadata) as unknown).data
    : undefined;
  return {
    id: named?.online_evaluation_id ?? "",
    isBackfill: Boolean(named?.online_evaluation_backfill_id),
  };
}

/** The online evaluation whose day a call is charged to; none for a backfill call. */
function onlineEvaluationIdOf({
  data,
  attribution,
}: {
  data: Pick<ConfirmSpendCommandData, "metadata">;
  attribution: DebitAttribution;
}): string {
  const named = namedOnlineEvaluation({
    metadata: data.metadata,
    virtual_key_id: attribution.virtual_key_id,
  });
  return named.isBackfill ? "" : named.id;
}

/** The debit one outcome writes, charged to `attribution`. */
export function debitOfOutcome({
  attribution,
  projectId,
  outcome,
}: {
  attribution: DebitAttribution;
  projectId: string;
  outcome: SpendOutcome;
}): WriteGatewayDebitsPayload {
  const { data } = outcome;
  return {
    gateway_request_id: data.gateway_request_id,
    project_id: projectId,
    ...attribution,
    online_evaluation_id: onlineEvaluationIdOf({ data, attribution }),
    model: data.model,
    model_provider_id: data.model_provider_id,
    usage: data.usage,
    cost_nano_usd: data.cost_nano_usd,
    rate_version: data.rate_version,
    status: outcome.status,
    error_type: outcome.status === "failed" ? outcome.data.error.type : "",
    duration_ms: data.duration_ms,
    occurred_at: data.occurred_at,
  };
}

/**
 * What one budget is debited. A Connect contract is charged the list price, so a customer's own
 * cost rule never moves what LangWatch enforces or reports against a contract (10986).
 */
export function debitedNanoUsdFor({
  payload,
  budget,
}: {
  payload: WriteGatewayDebitsPayload;
  budget: Pick<GatewayBudgetResource, "externalId">;
}): number {
  const isContract = budget.externalId === CONTRACT_BUDGET_EXTERNAL_ID;
  if (!isContract || payload.rate_version !== PROJECT_COST_RULE_RATE_VERSION) {
    return payload.cost_nano_usd;
  }
  // The rating the row would have had without the project's price: provider usage, base rates.
  const usage = payload.usage ?? EMPTY_SPEND_USAGE;
  return rateSpendNanoUsd({ model: payload.model, usage, promptTokensForTier: 0 }).costNanoUsd;
}
