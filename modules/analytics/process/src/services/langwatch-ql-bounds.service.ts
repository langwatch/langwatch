import {
  LangWatchQLRateLimitedError,
  LWQL_AGENT_JUDGE_PER_MINUTE,
  LWQL_ALERT_SWEEP_PER_MINUTE,
  LWQL_BACKFILL_PER_MINUTE,
  LWQL_BACKFILL_PREVIEW_PER_MINUTE,
  LWQL_INSIGHT_BOARD_CHECK_PER_MINUTE,
  type LangWatchQLRateBudget,
} from "@langwatch/analytics-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import type { ProjectApi } from "@langwatch/project-contract";

import type { AnalyticsRateLimitRepository } from "../repositories/analytics-rate-limit.repository.ts";

/** The window each budget counts in, at a fixed bound no plan changes. */
const BUDGET_WINDOWS: Readonly<
  Record<LangWatchQLRateBudget, Readonly<{ keyPrefix: string; requests: number }>>
> = {
  agent_judge: { keyPrefix: "lwql-agent-judge", requests: LWQL_AGENT_JUDGE_PER_MINUTE },
  alert_sweep: { keyPrefix: "lwql-alert-sweep", requests: LWQL_ALERT_SWEEP_PER_MINUTE },
  backfill: { keyPrefix: "lwql-backfill", requests: LWQL_BACKFILL_PER_MINUTE },
  backfill_preview: {
    keyPrefix: "lwql-backfill-preview",
    requests: LWQL_BACKFILL_PREVIEW_PER_MINUTE,
  },
  insight_board_check: {
    keyPrefix: "lwql-insight-board-check",
    requests: LWQL_INSIGHT_BOARD_CHECK_PER_MINUTE,
  },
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
   * Counts one execution against the project's window, before the statement runs. A
   * budget is its own window at a fixed bound, apart from the members' one.
   */
  async assertQueryWithinBounds(input: {
    projectId: string;
    budget?: LangWatchQLRateBudget;
  }): Promise<void> {
    if (input.budget !== undefined) {
      const { keyPrefix, requests } = BUDGET_WINDOWS[input.budget];
      const decision = await this.deps.rateLimits.check(`${keyPrefix}:${input.projectId}`, {
        requests,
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
