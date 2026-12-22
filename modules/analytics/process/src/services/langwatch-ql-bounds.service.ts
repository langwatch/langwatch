import {
  LangWatchQLRateLimitedError,
  LWQL_ALERT_SWEEP_PER_MINUTE,
  type LangWatchQLRateBudget,
} from "@langwatch/analytics-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import type { ProjectApi } from "@langwatch/project-contract";

import type { AnalyticsRateLimitRepository } from "../repositories/analytics-rate-limit.repository.ts";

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
   * sweep's budget is its own window at a fixed bound, apart from the members' one.
   */
  async assertQueryWithinBounds(input: {
    projectId: string;
    budget?: LangWatchQLRateBudget;
  }): Promise<void> {
    if (input.budget === "alert_sweep") {
      const decision = await this.deps.rateLimits.check(`lwql-alert-sweep:${input.projectId}`, {
        requests: LWQL_ALERT_SWEEP_PER_MINUTE,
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
