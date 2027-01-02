/**
 * @see enterprise/modules/billing/specs/stripe-webhook.feature
 * @see enterprise/modules/billing/adrs/003-stripe-webhook-handoff.md
 */
import { PLATFORM_TENANT_ID } from "@langwatch/authz-contract";
import type { HandleEventResult } from "@langwatch/enterprise-billing-contract";
import { createTenantId, type EventingSetup } from "@langwatch/eventing";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type Stripe from "stripe";
import { describe, expect, it, vi } from "vitest";

import type { BillingModule } from "../../app/billing.app.ts";
import type { BillingRepositories } from "../../repositories/billing.repositories.ts";
import {
  ProcessStripeEventCommandHandler,
  stripeWebhookEventing,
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

function routingOf(eventId: string, type: string, object: object) {
  const pipeline = stripeWebhookEventing.build(
    createApiFixture<EventingSetup<BillingRepositories, BillingModule>>({
      app: createApiFixture<BillingModule>({}),
    }),
  );
  const [registration] = pipeline.commands;
  if (!registration) throw new Error("Missing Stripe event command");
  return registration.open(({ handlerClass, options }) => {
    const parsed = handlerClass.schema.validate({
      tenantId: PLATFORM_TENANT_ID,
      stripeEventId: eventId,
      event: { ...EVENT, id: eventId, type, data: { object } },
    });
    if (!parsed.success) throw new Error("Invalid test event");
    const aggregate = handlerClass.getAggregateId(parsed.data);
    const groupKey = options?.getGroupKey ?? handlerClass.getGroupKey;
    return {
      aggregate,
      group: options?.serializeByAggregate ? aggregate : (groupKey?.(parsed.data) ?? aggregate),
    };
  });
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

    /** @scenario "Unrelated Stripe events are retried independently" */
    it("keeps different subscriptions and events without subscriptions in distinct groups", () => {
      const groups = [
        routingOf("evt_1", "customer.subscription.updated", { id: "sub_a" }),
        routingOf("evt_2", "customer.subscription.deleted", { id: "sub_b" }),
        routingOf("evt_3", "invoice.payment_succeeded", { subscription: null }),
        routingOf("evt_4", "checkout.session.completed", { subscription: null }),
        routingOf("evt_5", "customer.subscription.updated", {}),
        routingOf("evt_6", "invoice.payment_succeeded", { subscription: { id: "" } }),
      ];

      expect(groups.map(({ group }) => group)).toEqual([
        "sub_a",
        "sub_b",
        "evt_3",
        "evt_4",
        "evt_5",
        "evt_6",
      ]);
    });

    /** @scenario "Concurrent lifecycle deliveries for one Stripe subscription are serialized" */
    it("routes distinct events that can change the same subscription to one queue group", () => {
      const events = [
        routingOf("evt_1", "customer.subscription.updated", { id: "sub_a" }),
        routingOf("evt_2", "customer.subscription.deleted", { id: "sub_a" }),
        routingOf("evt_3", "customer.subscription.updated", { id: "sub_a" }),
        routingOf("evt_4", "checkout.session.completed", { subscription: "sub_a" }),
        routingOf("evt_5", "invoice.payment_succeeded", { subscription: { id: "sub_a" } }),
        routingOf("evt_6", "invoice.payment_failed", { subscription: "sub_a" }),
        routingOf("evt_7", "invoice.paid", { subscription: "sub_a" }),
      ];

      expect(events.map(({ group }) => group)).toEqual(events.map(() => "sub_a"));
      expect(events.map(({ aggregate }) => aggregate)).toEqual([
        "evt_1",
        "evt_2",
        "evt_3",
        "evt_4",
        "evt_5",
        "evt_6",
        "evt_7",
      ]);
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

  describe("when its handling fails once and the queue runs it again", () => {
    /** @scenario "A queued Stripe event whose handling fails is retried by the queue" */
    it("handles the event on the second run", async () => {
      const results: HandleEventResult[] = [
        { status: "error", httpStatus: 500, message: "Webhook processing error" },
        { status: "ok" },
      ];
      const process = vi.fn(
        async (): Promise<HandleEventResult> => results.shift() ?? { status: "ok" },
      );
      const handler = ProcessStripeEventCommandHandler.create({ process });
      const queued = command({
        tenantId: PLATFORM_TENANT_ID,
        stripeEventId: EVENT.id,
        event: EVENT,
      });

      await expect(handler.handle(queued)).rejects.toBeInstanceOf(Error);
      await expect(handler.handle(queued)).resolves.toEqual([]);
      expect(process).toHaveBeenCalledTimes(2);
    });
  });

  describe("when the pipeline registers the command", () => {
    /** @scenario "A Stripe event that runs out of retries blocks only its own group" */
    it("leaves a spent job blocking its group instead of dead-lettering it", () => {
      const pipeline = stripeWebhookEventing.build(
        createApiFixture<EventingSetup<BillingRepositories, BillingModule>>({
          app: createApiFixture<BillingModule>({}),
        }),
      );

      const names = pipeline.commands.map(({ definition }) => definition.name);
      const exhausted = pipeline.commands.map(({ definition }) => definition.options?.onExhausted);

      expect(names).toEqual(["processStripeEvent"]);
      // No option is the queue's block; anything but block or none would drop the only copy.
      expect([[undefined], ["block"]]).toContainEqual(exhausted);
    });
  });
});
