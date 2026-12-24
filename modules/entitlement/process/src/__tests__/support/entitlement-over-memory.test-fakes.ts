/**
 * The real entitlement module over memory, for a peer's suite that reads an organization's plan.
 * The paid source (Cloud's subscription, or an install's licence) answers from the catalogue.
 */
import type { EntitlementApi, EntitlementSource, Plan } from "@langwatch/entitlement-contract";
import { PLANS, quotedLimitsOfPlan, type PlanType } from "@langwatch/plans";

import { createEntitlementTestApp } from "../../app/__tests__/entitlement.fixture.ts";
import { coreBaselinePlan } from "../../rules/plan-baseline.rules.ts";

type EntitlementOverMemoryDeployment = {
  /** Cloud reads a subscription over the Free baseline; an install reads its licence. */
  selfHosted?: boolean;
  /** The paid plan the organization holds; none leaves it on the deployment's baseline. */
  paidPlan?: PlanType | null;
  /** Called as the paid source is read and awaited, to see a plan read start and hold it open. */
  planRead?: () => Promise<void>;
};

function paidSource({
  selfHosted,
  paidPlan,
  planRead,
}: EntitlementOverMemoryDeployment): EntitlementSource {
  return {
    resolve: async () => {
      await planRead?.();
      if (!paidPlan) return { granted: false };
      const plan = PLANS[paidPlan];
      const granted: Plan = {
        planSource: selfHosted ? "license" : "subscription",
        type: plan.type,
        name: plan.name,
        free: plan.free,
        ...quotedLimitsOfPlan(plan),
      };
      return { granted: true, plan: granted };
    },
  };
}

/** The entitlement module for one deployment, answering plans the way production resolves them. */
export function entitlementOverMemory({
  selfHosted = false,
  paidPlan = null,
  planRead,
}: EntitlementOverMemoryDeployment = {}): EntitlementApi {
  const source = paidSource({ selfHosted, paidPlan, planRead });
  return createEntitlementTestApp({
    infrastructure: {
      baseline: coreBaselinePlan({ isSaas: !selfHosted }),
      ...(selfHosted ? { license: source } : { subscription: source }),
    },
  });
}
