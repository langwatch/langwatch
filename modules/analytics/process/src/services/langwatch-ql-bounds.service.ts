import {
  LangWatchQLRateLimitedError,
  LWQL_ALERT_SWEEP_PER_MINUTE,
  LWQL_BACKFILL_PER_MINUTE,
  type LangWatchQLRateBudget,
} from "@langwatch/analytics-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import type { ProjectApi } from "@langwatch/project-contract";

import type { AnalyticsRateLimitRepository } from "../repositories/analytics-rate-limit.repository.ts";

/** The fixed windows apart from the members' one, each its own counter. */
const OWN_WINDOWS: Readonly<Record<LangWatchQLRateBudget, { key: string; requests: number }>> = {
  alert_sweep: { key: "lwql-alert-sweep", requests: LWQL_ALERT_SWEEP_PER_MINUTE },
  backfill: { key: "lwql-backfill", requests: LWQL_BACKFILL_PER_MINUTE },
};

/**
 * The tier-effective window every LangWatchQL execution runs under: a query
 * loop burns compute invoiced to the project, so the counter is the
 * project's window at the bound the caller's plan answers.
 */
export class LangWatchQLBoundsService {
  static create(deps: {
    entitlement: Pick<EntitlementApi, "requestBound">;
    projects: Pick<ProjectApi, "getOrganizationId">;
    rateLimits: AnalyticsRateLimitRepository;
  }): LangWatchQLBoundsService {
    return new LangWatchQLBoundsService(deps);
  }

  private constructor(
    private readonly deps: Readonly<{
      entitlement: Pick<EntitlementApi, "requestBound">;
      projects: Pick<ProjectApi, "getOrganizationId">;
      rateLimits: AnalyticsRateLimitRepository;
    }>,
  ) {}

  /**
   * Counts one execution against the project's window, before the statement runs. The alert
   * sweep and a backfill have their own windows at a fixed bound, apart from the members' one.
   */
  async assertQueryWithinBounds(input: {
    projectId: string;
    budget?: LangWatchQLRateBudget;
  }): Promise<void> {
    if (input.budget) {
      const own = OWN_WINDOWS[input.budget];
      const decision = await this.deps.rateLimits.check(`${own.key}:${input.projectId}`, {
        requests: own.requests,
        seconds: 60,
      });
      if (!decision.allowed) {
        throw new LangWatchQLRateLimitedError({ retryAfterSeconds: decision.retryAfterSeconds });
      }
      return;
    }
    const organizationId = await this.deps.projects.getOrganizationId(input.projectId);

    const requests = await this.deps.entitlement.requestBound({
      key: "lwqlPerMinute",
      organizationId,
    });
    const decision = await this.deps.rateLimits.check(`lwql:${input.projectId}`, {
      requests,
      seconds: 60,
    });
    if (!decision.allowed) {
      throw new LangWatchQLRateLimitedError({ retryAfterSeconds: decision.retryAfterSeconds });
    }
  }
}
