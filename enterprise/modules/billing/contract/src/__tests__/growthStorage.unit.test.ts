// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import { describe, expect, it } from "vitest";

import type { ActiveSubscriptionFact } from "../billing-ops-facts.ts";
import { growthStorageByPlan } from "../growth-storage.ts";

const active = (
  plan: ActiveSubscriptionFact["plan"],
  pausedForPayment = false,
): ActiveSubscriptionFact => ({ plan, pausedForPayment });

describe("given an organization's active subscriptions", () => {
  describe("when asked whether they give the storage time Growth includes", () => {
    it.each([
      { name: "the tiered Growth plan", subscriptions: [active("GROWTH")] },
      { name: "a seat plan", subscriptions: [active("GROWTH_SEAT_USD_ANNUAL")] },
      { name: "a newer Free one", subscriptions: [active("FREE"), active("GROWTH")] },
      {
        name: "one Growth unpaid, one paid",
        subscriptions: [active("GROWTH", true), active("GROWTH_SEAT_EUR_MONTHLY")],
      },
    ])("gives it with $name", ({ subscriptions }) => {
      expect(growthStorageByPlan(subscriptions)).toBe("included");
    });

    it.each([
      { subscriptions: [], reason: "no_live_growth_subscription" },
      { subscriptions: [active("FREE")], reason: "no_live_growth_subscription" },
      { subscriptions: [active("LAUNCH")], reason: "no_live_growth_subscription" },
      {
        subscriptions: [active("GROWTH"), active("ENTERPRISE")],
        reason: "other_paid_subscription",
      },
      { subscriptions: [active("GROWTH"), active("other")], reason: "other_paid_subscription" },
      { subscriptions: [active("GROWTH", true)], reason: "growth_subscription_unpaid" },
    ])("answers $reason for $subscriptions", ({ subscriptions, reason }) => {
      expect(growthStorageByPlan(subscriptions)).toBe(reason);
    });
  });
});
