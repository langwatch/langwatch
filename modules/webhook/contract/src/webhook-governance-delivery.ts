/**
 * The gateway governance facts webhook delivers, taken from gateway's contract:
 * a budget crossing and a virtual key lifecycle change. Needs
 * "@langwatch/gateway-contract" declared and installed in this package first.
 */
import { gatewayGovernanceEventSchema } from "@langwatch/gateway-contract";
import type { Named } from "@langwatch/module";
import { z } from "zod";

import { webhookSpendDeliveryRequestSchema } from "./webhook-spend-envelope.ts";

export const WEBHOOK_GOVERNANCE_DELIVERY_REQUESTED_EVENT_TYPE =
  "lw.webhook.governance_delivery.requested" as const;
export const WEBHOOK_GOVERNANCE_DELIVERY_REQUESTED_EVENT_VERSION = "2026-09-29" as const;
export const REQUEST_GOVERNANCE_DELIVERY_COMMAND_TYPE =
  "lw.webhook.request_governance_delivery" as const;

const webhookGovernanceDeliveryRequestSchemaDefinition = z.object({
  sourceEventId: z.string().min(1),
  governance: gatewayGovernanceEventSchema,
});
export interface WebhookGovernanceDeliveryRequestSchema extends Named<
  typeof webhookGovernanceDeliveryRequestSchemaDefinition
> {}
export const webhookGovernanceDeliveryRequestSchema: WebhookGovernanceDeliveryRequestSchema =
  webhookGovernanceDeliveryRequestSchemaDefinition;
export type WebhookGovernanceDeliveryRequest = z.infer<
  typeof webhookGovernanceDeliveryRequestSchema
>;

/** What gateway hands over: one committed gateway event, named by its idempotency key. */
const webhookGatewayEventDeliveryRequestSchemaDefinition = z.union([
  webhookSpendDeliveryRequestSchema,
  webhookGovernanceDeliveryRequestSchema,
]);
export interface WebhookGatewayEventDeliveryRequestSchema extends Named<
  typeof webhookGatewayEventDeliveryRequestSchemaDefinition
> {}
export const webhookGatewayEventDeliveryRequestSchema: WebhookGatewayEventDeliveryRequestSchema =
  webhookGatewayEventDeliveryRequestSchemaDefinition;
export type WebhookGatewayEventDeliveryRequest = z.infer<
  typeof webhookGatewayEventDeliveryRequestSchema
>;

/**
 * The OCSF event body governance hands over and webhook keeps until it is sent: where it names its
 * trace, and the same event without the people in it (ADR-217). Both modules clear one shape.
 */
type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
type JsonObject = { [key: string]: JsonValue };

/** Where an OCSF event names its trace. */
export const OCSF_BODY_TRACE_ID_PATH = ["unmapped", "langwatch", "trace_id"] as const;

/** A LangWatch extension omits what it does not know, so a cleared user is left out. */
const USER_KEYS: readonly string[] = ["end_user_uid", "impersonated_user_uid"];

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The event with an empty actor and no end user; the same object when it names none. */
export function withoutOcsfUsers(body: JsonObject): JsonObject {
  const { actor, unmapped } = body;
  const langwatch = isObject(unmapped) ? unmapped.langwatch : undefined;
  const namesActor = isObject(actor) && Object.keys(actor).length > 0;
  const cleared = namesActor ? { ...body, actor: {} } : body;
  if (!isObject(unmapped) || !isObject(langwatch)) return cleared;
  if (!USER_KEYS.some((key) => key in langwatch)) return cleared;
  const withoutUsers = Object.fromEntries(
    Object.entries(langwatch).filter(([key]) => !USER_KEYS.includes(key)),
  );
  return { ...cleared, unmapped: { ...unmapped, langwatch: withoutUsers } };
}
