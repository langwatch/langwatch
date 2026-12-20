// SPDX-License-Identifier: Apache-2.0

import {
  GATEWAY_SPEND_ADMITTED_EVENT_TYPE,
  GATEWAY_SPEND_CONFIRMED_EVENT_TYPE,
  GATEWAY_SPEND_FAILED_EVENT_TYPE,
  GATEWAY_SPEND_SETTLED_EVENT_TYPE,
} from "@langwatch/gateway-contract";
import {
  eventMatches,
  type WebhookEndpointView,
  type WebhookSpendDeliveryRequest,
} from "@langwatch/webhook-contract";

import { deliveryEventType, extractAttributionFromOutcome } from "./webhook-spend-payload.rules.ts";

/** The organization whose endpoints a spend fact can reach and the envelope types it can become,
 *  or `unnamed` when the fact cannot say, in which case delivery is always requested. */
export type SpendFactAudience =
  | Readonly<{ kind: "named"; organizationId: string; eventTypes: readonly string[] }>
  | Readonly<{ kind: "unnamed" }>;

const UNNAMED: SpendFactAudience = { kind: "unnamed" };

/**
 * Who a spend fact can reach. An admission is named only when its outcomes carry their own
 * attribution: otherwise the delivery process remembers it for them, so it is always kept.
 */
export function spendFactAudience(spend: WebhookSpendDeliveryRequest["spend"]): SpendFactAudience {
  switch (spend.type) {
    case GATEWAY_SPEND_ADMITTED_EVENT_TYPE:
      if (!spend.data.outcome_carries_attribution || !spend.data.organization_id) return UNNAMED;
      return {
        kind: "named",
        organizationId: spend.data.organization_id,
        eventTypes: [deliveryEventType("confirmed"), deliveryEventType("settled")],
      };
    case GATEWAY_SPEND_CONFIRMED_EVENT_TYPE:
      return outcomeAudience(spend.data, "confirmed");
    case GATEWAY_SPEND_FAILED_EVENT_TYPE:
      return outcomeAudience(spend.data, "failed");
    case GATEWAY_SPEND_SETTLED_EVENT_TYPE:
      return outcomeAudience(spend.data, "settled");
  }
}

function outcomeAudience(
  data: Parameters<typeof extractAttributionFromOutcome>[0],
  status: Parameters<typeof deliveryEventType>[0],
): SpendFactAudience {
  const attribution = extractAttributionFromOutcome(data);
  if (!attribution) return UNNAMED;
  return {
    kind: "named",
    organizationId: attribution.organization_id,
    eventTypes: [deliveryEventType(status)],
  };
}

/** Whether any of these endpoints subscribes to one of the audience's envelope types. */
export function anyEndpointReceives({
  endpoints,
  eventTypes,
}: {
  endpoints: readonly Pick<WebhookEndpointView, "enabledEvents">[];
  eventTypes: readonly string[];
}): boolean {
  return endpoints.some((endpoint) =>
    eventTypes.some((eventType) => eventMatches(endpoint.enabledEvents, eventType)),
  );
}
