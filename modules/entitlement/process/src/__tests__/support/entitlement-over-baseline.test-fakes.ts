import type { Plan, PlanProvider } from "@langwatch/entitlement-contract";

import { EntitlementService } from "../../services/entitlement.service.ts";

/** The real entitlement resolution over a fixed baseline plan, for a peer's suite. */
export function entitlementOverBaseline({ baseline }: { baseline: Plan }): PlanProvider {
  return EntitlementService.create({ baseline });
}
