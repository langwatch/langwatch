// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

import type { ActiveSubscriptionFact } from "./billing-ops-facts.ts";
import { GROWTH_SEAT_PLAN_TYPES, PlanTypes } from "./plan-types.ts";

/** Why active subscriptions do not give an organization the storage time Growth includes. */
export const GROWTH_STORAGE_EXCLUSIONS = [
  "no_live_growth_subscription",
  "other_paid_subscription",
  "growth_subscription_unpaid",
] as const;
export type GrowthStorageExclusion = (typeof GROWTH_STORAGE_EXCLUSIONS)[number];

const PLANS_WITH_GROWTH_STORAGE: ReadonlySet<string> = new Set([
  PlanTypes.GROWTH,
  ...GROWTH_SEAT_PLAN_TYPES,
]);

/**
 * The storage time Growth includes needs at least one paid Growth subscription, tiered or per
 * seat, and no other paid plan beside it; a Free one does not count. A licence decides before
 * either and is the caller's to check.
 */
export function growthStorageByPlan(
  active: readonly ActiveSubscriptionFact[],
): "included" | GrowthStorageExclusion {
  const paid = active.filter(({ plan }) => plan !== PlanTypes.FREE);
  const growth = paid.filter(({ plan }) => PLANS_WITH_GROWTH_STORAGE.has(plan));
  if (growth.length === 0) return "no_live_growth_subscription";
  if (growth.length < paid.length) return "other_paid_subscription";
  return growth.every(({ pausedForPayment }) => pausedForPayment)
    ? "growth_subscription_unpaid"
    : "included";
}
