// SPDX-License-Identifier: Apache-2.0

import type { WebhookGatewayEventDeliveryRequest } from "@langwatch/webhook-contract";

import type { WebhookDeliveryEndpointService } from "../rules/webhook-delivery-contract.rules.ts";
import {
  anyEndpointReceives,
  spendFactAudience,
} from "../rules/webhook-spend-delivery-audience.rules.ts";
import type { WebhookDeliveryProcessDeps } from "./webhook-delivery.service.ts";

type CommandSender = { send(payload: Record<string, unknown>): Promise<unknown> };

export interface WebhookGatewayEventRequestDeps {
  requestSpendDelivery: CommandSender;
  requestGovernanceDelivery: CommandSender;
  /** The reads delivery itself makes; absent, every spend fact is requested. */
  audience?: Readonly<{
    endpoints: Pick<WebhookDeliveryEndpointService, "findActiveByOrganization">;
    getPlan: WebhookDeliveryProcessDeps["getPlan"];
  }>;
}

/**
 * Queues one committed gateway fact for delivery. A spend fact whose organization has no
 * ACTIVE endpoint subscribed to it, or whose plan has no webhooks, is not requested: the
 * delivery process would read the same endpoints and plan and deliver nothing.
 */
export class WebhookGatewayEventRequestService {
  private constructor(private readonly deps: WebhookGatewayEventRequestDeps) {}

  static create(deps: WebhookGatewayEventRequestDeps): WebhookGatewayEventRequestService {
    return new WebhookGatewayEventRequestService(deps);
  }

  async request(input: WebhookGatewayEventDeliveryRequest): Promise<void> {
    if ("spend" in input) {
      if (!(await this.isSpendDeliverable(input.spend))) return;
      await this.deps.requestSpendDelivery.send({ ...input, tenantId: input.spend.data.tenantId });
      return;
    }
    await this.deps.requestGovernanceDelivery.send({
      ...input,
      tenantId: input.governance.data.tenantId,
    });
  }

  /** Endpoints first: one indexed read by organization, and the plan only when one listens. */
  private async isSpendDeliverable(
    spend: Extract<WebhookGatewayEventDeliveryRequest, { spend: unknown }>["spend"],
  ): Promise<boolean> {
    const audience = this.deps.audience;
    if (!audience) return true;
    const target = spendFactAudience(spend);
    if (target.kind === "unnamed") return true;
    const endpoints = await audience.endpoints.findActiveByOrganization({
      organizationId: target.organizationId,
    });
    if (!anyEndpointReceives({ endpoints, eventTypes: target.eventTypes })) return false;
    const plan = await audience.getPlan(target.organizationId);
    return plan.webhookEndpointsEnabled === true;
  }
}
