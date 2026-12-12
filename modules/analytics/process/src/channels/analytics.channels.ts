import { GatewayApi } from "@langwatch/gateway-contract";
import { InstantEvalApi } from "@langwatch/instant-eval-contract";
import type { BoundApis } from "@langwatch/process";

/** Every channel analytics holds, as the container hands them to the module class. */
export interface AnalyticsChannels {
  /**
   * Judges a synchronous query's eval columns, publishes its limits and records the spend, and
   * answers whether a project may call an eval function at all: Instant Evals owns that rule.
   */
  readonly judge: Pick<InstantEvalApi, "judgeQuery" | "getJudgeLimits" | "isEnabled">;
  /** Names the keys and budgets whose gateway spend a reader does not see: the gateway's rule. */
  readonly personalUsage: Pick<GatewayApi, "getHiddenPersonalUsage">;
}

/**
 * Both tiers bind the judge and the gateway: a binding is to a module, not a store, and is no peer
 * (Alex, 2026-10-08, round 34; record §5), so each may depend back on analytics.
 */
export class BoundAnalyticsChannels {
  static readonly requires = [] as const;
  static readonly binds = { judge: InstantEvalApi, personalUsage: GatewayApi } as const;

  static create({
    bound,
  }: {
    bound: BoundApis<typeof BoundAnalyticsChannels.binds>;
  }): AnalyticsChannels {
    return { judge: bound.judge, personalUsage: bound.personalUsage };
  }
}
