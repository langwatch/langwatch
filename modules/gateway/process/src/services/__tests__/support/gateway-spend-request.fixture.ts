import {
  admitSpendCommandDataSchema,
  type AdmitSpendCommandData,
  confirmSpendCommandDataSchema,
  type ConfirmSpendCommandData,
} from "../../../eventing/gateway-spend-commands.process.ts";
import { EMPTY_SPEND_USAGE } from "../../../rules/gateway-spend-projection.rules.ts";

export const REQUEST_COST_NANO_USD = 1_500_000;

export interface SpendRequest {
  tenantId: string;
  requestId: string;
  traceId: string;
  endUserId: string;
  at: number;
}

/** An admission as the gateway sends it, naming its trace like the outcome does. */
export function admission(request: SpendRequest): AdmitSpendCommandData {
  return admitSpendCommandDataSchema.parse({
    gateway_request_id: request.requestId,
    tenantId: request.tenantId,
    occurred_at: request.at,
    organization_id: "org-1",
    virtual_key_id: "vk-1",
    principal_user_id: "key-owner",
    model: "openai/gpt-5-mini",
    request_type: "chat",
    trace_id: request.traceId,
    ...callerData(request),
  });
}

/** Its priced outcome. */
export function confirmation(request: SpendRequest): ConfirmSpendCommandData {
  return confirmSpendCommandDataSchema.parse({
    gateway_request_id: request.requestId,
    tenantId: request.tenantId,
    occurred_at: request.at + 1_000,
    organization_id: "org-1",
    virtual_key_id: "vk-1",
    principal_user_id: "key-owner",
    model: "openai/gpt-5-mini",
    trace_id: request.traceId,
    usage: { ...EMPTY_SPEND_USAGE, input_tokens: 100, output_tokens: 20 },
    cost_nano_usd: REQUEST_COST_NANO_USD,
    rate_version: "catalog@test",
    ...callerData(request),
  });
}

const callerData = ({ endUserId }: SpendRequest) => ({
  end_user_id: endUserId,
  labels: [`customer:${endUserId}`],
  metadata: JSON.stringify({ user: endUserId }),
});
