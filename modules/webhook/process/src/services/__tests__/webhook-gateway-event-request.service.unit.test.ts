// SPDX-License-Identifier: Apache-2.0
/**
 * Spend delivery is requested only when the fact's organization has an endpoint that would
 * receive it; a fact that cannot name its organization is always requested.
 * @see modules/webhook/specs/webhook-gateway-events.feature
 */
import type { WebhookSpendDeliveryRequest } from "@langwatch/webhook-contract";
import { describe, expect, it } from "vitest";

import { spendSteps } from "../../__tests__/fixtures/spend-delivery.fixtures.ts";
import type { WebhookId, WebhookSecret } from "../../app/webhook.app.ts";
import { MemoryWebhookEndpointRepository } from "../../repositories/memory/memory.webhook-endpoint.repository.ts";
import { MemoryWebhookDatabase } from "../../repositories/memory/memory.webhook.database.ts";
import {
  INITIAL_WEBHOOK_DELIVERY_STATE,
  type DeliverPayload,
  type WebhookDeliveryEndpointService,
} from "../../rules/webhook-delivery-contract.rules.ts";
import { onAdmission, onSpendOutcome } from "../../rules/webhook-delivery-fold.rules.ts";
import { confirmedDeliverPayload } from "../../rules/webhook-spend-payload.rules.ts";
import { WebhookGatewayEventRequestService } from "../webhook-gateway-event-request.service.ts";

const ORGANIZATION_ID = "organization-1";
const PROJECT_ID = "project-1";

let endpointCount = 0;
const ids: WebhookId = { newEndpointId: () => `webhook_endpoint_${(endpointCount += 1)}` };
const secrets: WebhookSecret = {
  encrypt: (value: string) => `enc:${value}`,
  decrypt: (value: string) => value.replace(/^enc:/, ""),
};

class RecordingSender {
  readonly sent: Record<string, unknown>[] = [];
  async send(payload: Record<string, unknown>): Promise<void> {
    this.sent.push(payload);
  }
}

const ENDPOINT_READ_FAILED = "endpoint_read_failed";

class FailingEndpoints implements Pick<WebhookDeliveryEndpointService, "findActiveByOrganization"> {
  async findActiveByOrganization(): Promise<never> {
    throw Object.assign(new Error("endpoint read failed"), { code: ENDPOINT_READ_FAILED });
  }
}

function harness({ entitled = true }: { entitled?: boolean } = {}) {
  const endpoints = MemoryWebhookEndpointRepository.create({
    database: MemoryWebhookDatabase.create(),
    options: { ids, secrets },
  });
  const spend = new RecordingSender();
  const planReads: string[] = [];
  const build = (reads: Pick<WebhookDeliveryEndpointService, "findActiveByOrganization">) =>
    WebhookGatewayEventRequestService.create({
      requestSpendDelivery: spend,
      requestGovernanceDelivery: new RecordingSender(),
      audience: {
        endpoints: reads,
        getPlan: async (organizationId) => {
          planReads.push(organizationId);
          return { webhookEndpointsEnabled: entitled };
        },
      },
    });
  const addEndpoint = async (enabledEvents: string[]) =>
    (
      await endpoints.create({
        organizationId: ORGANIZATION_ID,
        url: "https://receiver.example.test/hook",
        enabledEvents,
        maxBatchDelayMs: 0,
      })
    ).endpoint;
  return { endpoints, spend, planReads, requests: build(endpoints), build, addEndpoint };
}

function steps({ outcomeCarriesAttribution = false } = {}) {
  const { admitted, confirmed } = spendSteps({
    organizationId: ORGANIZATION_ID,
    projectId: PROJECT_ID,
    requestId: "gateway-request-1",
    admittedAt: 1_700_000_000_000,
  });
  if (admitted.spend.type !== "lw.gateway.spend.admitted") throw new Error("fixture changed");
  if (confirmed.spend.type !== "lw.gateway.spend.confirmed") throw new Error("fixture changed");
  const admittedFact: WebhookSpendDeliveryRequest = {
    ...admitted,
    spend: {
      ...admitted.spend,
      data: { ...admitted.spend.data, outcome_carries_attribution: outcomeCarriesAttribution },
    },
  };
  const settled: WebhookSpendDeliveryRequest = {
    sourceEventId: `${PROJECT_ID}:gateway-request-1:settled`,
    spend: {
      type: "lw.gateway.spend.settled",
      data: {
        ...confirmed.spend.data,
        reason: "reservation_expired",
      },
    },
  };
  const unattributed: WebhookSpendDeliveryRequest = {
    ...confirmed,
    spend: { ...confirmed.spend, data: { ...confirmed.spend.data, organization_id: "" } },
  };
  return {
    admitted: admittedFact,
    confirmed,
    confirmedData: confirmed.spend.data,
    settled,
    unattributed,
  };
}

describe("WebhookGatewayEventRequestService", () => {
  describe("when the organization has no ACTIVE endpoint subscribed to completed requests", () => {
    /** @scenario "A spend outcome for an organization with no listening endpoint is not queued" */
    it("requests no spend delivery and reads no plan", async () => {
      const { requests, spend, planReads, addEndpoint } = harness();
      await addEndpoint(["governance.*"]);

      await requests.request(steps().confirmed);

      expect(spend.sent).toEqual([]);
      expect(planReads).toEqual([]);
    });

    /** @scenario "A spend outcome that names no organization is always queued" */
    it("still requests an outcome that names no organization", async () => {
      const { requests, spend, planReads } = harness();

      await requests.request(steps().unattributed);

      expect(spend.sent).toHaveLength(1);
      expect(planReads).toEqual([]);
    });

    /** @scenario "An admission its outcomes depend on is always queued" */
    it("still requests an admission whose outcomes carry no attribution", async () => {
      const { requests, spend } = harness();
      const { admitted } = steps({ outcomeCarriesAttribution: false });

      await requests.request(admitted);

      expect(spend.sent).toHaveLength(1);
      if (admitted.spend.type !== "lw.gateway.spend.admitted") throw new Error("not an admission");
      const folded = onAdmission({
        state: INITIAL_WEBHOOK_DELIVERY_STATE,
        ctx: { projectId: PROJECT_ID, intent: (_name, key, payload) => ({ key, payload }) },
        admit: admitted.spend.data,
      });
      expect(folded.state.attribution?.organization_id).toBe(ORGANIZATION_ID);
    });

    /** @scenario "An admission whose outcomes carry attribution is skipped when nothing listens" */
    it("skips an admission whose outcomes carry attribution, which the fold would ignore", async () => {
      const { requests, spend } = harness();
      const { admitted } = steps({ outcomeCarriesAttribution: true });

      await requests.request(admitted);

      expect(spend.sent).toEqual([]);
      if (admitted.spend.type !== "lw.gateway.spend.admitted") throw new Error("not an admission");
      const folded = onAdmission({
        state: INITIAL_WEBHOOK_DELIVERY_STATE,
        ctx: { projectId: PROJECT_ID, intent: (_name, key, payload) => ({ key, payload }) },
        admit: admitted.spend.data,
      });
      expect(folded).toEqual({ state: INITIAL_WEBHOOK_DELIVERY_STATE });
    });
  });

  describe("when an ACTIVE endpoint subscribes to completed requests", () => {
    /** @scenario "A spend outcome is queued when an endpoint of its organization listens to it" */
    it("requests the outcome unchanged, under its tenant", async () => {
      const { requests, spend, addEndpoint } = harness();
      await addEndpoint(["gateway.request.completed"]);
      const { confirmed } = steps();

      await requests.request(confirmed);

      expect(spend.sent).toEqual([{ ...confirmed, tenantId: PROJECT_ID }]);
    });

    /** @scenario "A settled outcome is skipped when the organization listens only to completed requests" */
    it("skips a settled outcome", async () => {
      const { requests, spend, addEndpoint } = harness();
      await addEndpoint(["gateway.request.completed"]);

      await requests.request(steps().settled);

      expect(spend.sent).toEqual([]);
    });

    /** @scenario "A spend outcome is not queued when the organization's plan has no webhooks" */
    it("skips the outcome when the plan has no webhooks", async () => {
      const { requests, spend, planReads, addEndpoint } = harness({ entitled: false });
      await addEndpoint(["gateway.request.completed"]);

      await requests.request(steps().confirmed);

      expect(spend.sent).toEqual([]);
      expect(planReads).toEqual([ORGANIZATION_ID]);
    });
  });

  describe("when the only listening endpoint is disabled", () => {
    /** @scenario "A disabled endpoint does not count as listening" */
    it("requests no spend delivery", async () => {
      const { requests, spend, endpoints, addEndpoint } = harness();
      const endpoint = await addEndpoint(["gateway.request.completed"]);
      await endpoints.disable({ organizationId: ORGANIZATION_ID, endpointId: endpoint.id });

      await requests.request(steps().confirmed);

      expect(spend.sent).toEqual([]);
    });
  });

  describe("when the endpoint read fails", () => {
    /** @scenario "A failed endpoint read fails the request so the subscriber retries" */
    it("throws and requests nothing", async () => {
      const { build, spend } = harness();

      await expect(build(new FailingEndpoints()).request(steps().confirmed)).rejects.toMatchObject({
        code: ENDPOINT_READ_FAILED,
      });

      expect(spend.sent).toEqual([]);
    });
  });

  describe("when the delivery process folds an outcome that names its organization", () => {
    /** @scenario "An outcome that names its organization is never stashed" */
    it("emits the delivery at once and stashes nothing", () => {
      const { confirmedData } = steps();
      const folded = onSpendOutcome<{ key: string; payload: DeliverPayload }, typeof confirmedData>(
        {
          state: INITIAL_WEBHOOK_DELIVERY_STATE,
          ctx: { projectId: PROJECT_ID, intent: (_name, key, payload) => ({ key, payload }) },
          status: "confirmed",
          data: confirmedData,
          toPayload: confirmedDeliverPayload,
        },
      );

      expect(folded.state).toEqual(INITIAL_WEBHOOK_DELIVERY_STATE);
      expect(folded.intents).toHaveLength(1);
    });
  });
});
