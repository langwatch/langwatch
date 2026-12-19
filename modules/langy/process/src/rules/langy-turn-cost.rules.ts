/**
 * Which Langy turn a priced gateway call belongs to, and the fact it records (ADR-232
 * decision 20). The Langy relay names the turn in the call's metadata; the gateway echoes it.
 * @see modules/langy/specs/langy-turn-cost.feature
 */
import type { CommandEnvelope } from "@langwatch/eventing";
import type {
  GATEWAY_SPEND_CONFIRMED_EVENT_TYPE,
  GatewaySpendEvent,
} from "@langwatch/gateway-contract";
import type {
  LangyConversationTurnData,
  LangyTurnCost,
  LangyTurnCostRecordedEventData,
} from "@langwatch/langy-contract";
import { z } from "zod";

const NANO_USD_PER_USD = 1_000_000_000;

/** The metadata keys the relay stamps; anything else in the echo is the caller's own. */
const langyTurnMetadataSchema = z.object({
  langy_conversation_id: z.string().min(1),
  langy_turn_id: z.string().min(1),
});

/** The fields of gateway's confirmed spend a turn's cost is recorded from. */
export type LangyPricedSpend = Pick<
  Extract<GatewaySpendEvent, { type: typeof GATEWAY_SPEND_CONFIRMED_EVENT_TYPE }>["data"],
  "gateway_request_id" | "tenantId" | "occurred_at" | "metadata" | "cost_nano_usd" | "usage"
>;

export type LangyTurnRef = Readonly<{ conversationId: string; turnId: string }>;

/** The turn a priced call names: one entry, or none for a call no Langy turn made. */
export function langyTurnOfSpend({
  spend,
}: {
  spend: Pick<LangyPricedSpend, "metadata">;
}): LangyTurnRef[] {
  if (spend.metadata === "") return [];
  let echo: unknown;
  try {
    echo = JSON.parse(spend.metadata);
  } catch {
    return [];
  }
  const named = langyTurnMetadataSchema.safeParse(echo);
  if (!named.success) return [];
  return [{ conversationId: named.data.langy_conversation_id, turnId: named.data.langy_turn_id }];
}

/** The turn_cost_recorded command one priced call of the turn sends. */
export function turnCostFactOf({
  spend,
  turn,
}: {
  spend: LangyPricedSpend;
  turn: LangyTurnRef;
}): LangyTurnCostRecordedEventData & CommandEnvelope {
  return {
    tenantId: spend.tenantId,
    occurredAt: spend.occurred_at,
    conversationId: turn.conversationId,
    turnId: turn.turnId,
    gatewayRequestId: spend.gateway_request_id,
    costNanoUsd: spend.cost_nano_usd,
    costUsd: spend.cost_nano_usd / NANO_USD_PER_USD,
    tokens: { input: spend.usage.input_tokens, output: spend.usage.output_tokens },
  };
}

/** The turn's summed cost off its fold: one entry, or none before a call is priced. */
export function turnCostOfFold({ turn }: { turn: LangyConversationTurnData }): LangyTurnCost[] {
  if (!turn.Cost) return [];
  return [{ costUsd: turn.Cost.costNanoUsd / NANO_USD_PER_USD, callCount: turn.Cost.callCount }];
}
