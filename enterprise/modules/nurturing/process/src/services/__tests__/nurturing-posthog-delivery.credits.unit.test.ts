/**
 * @vitest-environment node
 * Billing's credits_purchased fact reaches PostHog as one product event (ADR-250).
 */
import type { CreditsPurchasedEventData } from "@langwatch/enterprise-billing-contract";
import { describe, expect, it } from "vitest";

import { MemoryPostHogChannel } from "../../channels/memory/memory.posthog.channel.ts";
import { creditsPurchasedSignal } from "../../rules/nurturing-owner-signals.rules.ts";
import { NurturingPostHogDeliveryService } from "../nurturing-posthog-delivery.service.ts";

const fact: CreditsPurchasedEventData = {
  tenantId: "org_acme",
  occurredAt: 1_797_000_000_000,
  organizationId: "org_acme",
  purchaseId: "credit_1",
  amountUsdCents: 2500,
  chargedAmountMinor: 2125,
  chargedCurrency: "EUR",
  purchasedByUserId: "user_ana",
};

describe("a credits purchase reaching nurturing", () => {
  it("is keyed by its purchase, so billing restating it is one signal", () => {
    const first = creditsPurchasedSignal({ data: fact, aggregateId: "org_acme" });
    const restated = creditsPurchasedSignal({ data: fact, aggregateId: "org_acme" });

    expect(first.sourceEventId).toBe("org_acme:credits_purchased:credit_1");
    expect(restated).toEqual(first);
  });

  it("is tracked as the buyer's credits_purchased event on the organisation", () => {
    const posthog = MemoryPostHogChannel.create();

    NurturingPostHogDeliveryService.create(posthog).send(
      creditsPurchasedSignal({ data: fact, aggregateId: "org_acme" }),
    );

    expect(posthog.tracked).toEqual([
      {
        userId: "user_ana",
        event: "credits_purchased",
        properties: {
          purchaseId: "credit_1",
          amountUsd: 25,
          chargedAmountMinor: 2125,
          chargedCurrency: "EUR",
          $groups: { organization: "org_acme" },
        },
      },
    ]);
  });

  it("is the organisation's event when no signed-in member bought them", () => {
    const posthog = MemoryPostHogChannel.create();
    const { purchasedByUserId: _buyer, ...anonymous } = fact;

    NurturingPostHogDeliveryService.create(posthog).send(
      creditsPurchasedSignal({ data: anonymous, aggregateId: "org_acme" }),
    );

    expect(posthog.tracked[0]?.userId).toBe("org_acme");
  });
});
