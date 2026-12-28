/**
 * @see enterprise/modules/billing/specs/stripe-webhook.feature
 * @see enterprise/modules/billing/adrs/003-stripe-webhook-handoff.md
 */
import { PLATFORM_TENANT_ID } from "@langwatch/authz-contract";
import type { HandleEventResult } from "@langwatch/enterprise-billing-contract";
import { createTenantId } from "@langwatch/eventing";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type Stripe from "stripe";
import { describe, expect, it, vi } from "vitest";

import {
  ProcessStripeEventCommandHandler,
  type ProcessStripeEventCommandData,
} from "../stripe-webhook.pipeline.ts";

const EVENT = createApiFixture<Stripe.Event>({
  id: "evt_1",
  object: "event",
  type: "customer.subscription.updated",
  livemode: false,
  created: 1,
});

function command(data: ProcessStripeEventCommandData) {
  return {
    type: ProcessStripeEventCommandHandler.schema.type,
    tenantId: createTenantId(PLATFORM_TENANT_ID),
    aggregateId: data.stripeEventId,
    data,
  };
}

describe("given a queued Stripe event", () => {
  describe("when the queued command runs", () => {
    /** @scenario "A signed delivery is answered once it is queued, and handled by the worker afterwards" */
    it("hands the event to billing's handler and appends nothing", async () => {
      const handled: Stripe.Event[] = [];
      const handler = ProcessStripeEventCommandHandler.create({
        process: async (event) => {
          handled.push(event);
          return { status: "ok" } satisfies HandleEventResult;
        },
      });

      const events = await handler.handle(
        command({ tenantId: PLATFORM_TENANT_ID, stripeEventId: EVENT.id, event: EVENT }),
      );

      expect(events).toEqual([]);
      expect(handled.map((event) => event.id)).toEqual(["evt_1"]);
    });

    /** @scenario "Each queued Stripe event is retried on its own" */
    it("groups each Stripe event on its own, so one stuck event holds up no other", () => {
      const groups = ["evt_8", "evt_9"].map((stripeEventId) =>
        ProcessStripeEventCommandHandler.getAggregateId({
          tenantId: PLATFORM_TENANT_ID,
          stripeEventId,
          event: createApiFixture<Stripe.Event>({ id: stripeEventId }),
        }),
      );

      expect(groups).toEqual(["evt_8", "evt_9"]);
    });
  });

  describe("when billing's handler reports the event failed", () => {
    /** @scenario "A queued Stripe event whose handling fails is retried by the queue" */
    it("throws, so the queue runs it again", async () => {
      const process = vi.fn(async (): Promise<HandleEventResult> => ({
        status: "error",
        httpStatus: 500,
        message: "Webhook processing error",
      }));
      const handler = ProcessStripeEventCommandHandler.create({ process });

      const failure: unknown = await handler
        .handle(command({ tenantId: PLATFORM_TENANT_ID, stripeEventId: EVENT.id, event: EVENT }))
        .then(
          () => void 0,
          (error: unknown) => error,
        );

      // A plain Error carries no `retryable: false`, so the queue retries it.
      expect(Object.getPrototypeOf(failure)).toBe(Error.prototype);
      expect(failure).not.toHaveProperty("retryable");
      expect(process).toHaveBeenCalledTimes(1);
    });
  });
});
