/**
 * @see ADR-097
 * How many voice sessions in a budget's scope closed or run with no usage report. Their cost is
 * not known, so the budget's spend leaves them out and the budget cannot stop them.
 */
import type {
  GatewayBudgetResource,
  GatewayBudgetScopeReachInput,
  GatewayBudgetUnreportedSessions,
} from "@langwatch/gateway-contract";
import { createLogger } from "@langwatch/observability";
import { nowInstant } from "@langwatch/time";

import type {
  GatewayRealtimeSessionRepository,
  UnreportedSessionFilter,
} from "../../../repositories/gateway-realtime-session.repository.ts";
import { realtimeUnreportedSince } from "../../../rules/gateway-realtime-unreported-session.rules.ts";

const logger = createLogger("langwatch:gateway:budget-unreported-sessions");

/** What the count needs to know about the organization a budget belongs to. */
export type GatewayBudgetScopeKeys = {
  listSpendTenantIds(organizationId: string): Promise<string[]>;
  listKeyIdsInScope(input: GatewayBudgetScopeReachInput): Promise<string[]>;
};

export class GatewayBudgetUnreportedSessionsService {
  static create(input: {
    sessions: Pick<GatewayRealtimeSessionRepository, "countUnreported">;
    scopes: GatewayBudgetScopeKeys;
  }): GatewayBudgetUnreportedSessionsService {
    return new GatewayBudgetUnreportedSessionsService(input.sessions, input.scopes);
  }

  private constructor(
    private readonly sessions: Pick<GatewayRealtimeSessionRepository, "countUnreported">,
    private readonly scopes: GatewayBudgetScopeKeys,
  ) {}

  /** Null when there are none, and when they cannot be counted: the budget still shows. */
  async findForBudget({
    budget,
  }: {
    budget: GatewayBudgetResource;
  }): Promise<GatewayBudgetUnreportedSessions | null> {
    if (budget.archivedAt) return null;
    const since = realtimeUnreportedSince({ budget, now: nowInstant() });
    try {
      const count = await this.sessions.countUnreported({
        projectIds: await this.scopes.listSpendTenantIds(budget.organizationId),
        since,
        modelProviderId: budget.providerKey || void 0,
        ...(await this.scopeFilter({ budget })),
      });

      return count > 0 ? { count, since } : null;
    } catch (error) {
      logger.warn(
        { error, budgetId: budget.id },
        "a budget's unreported sessions were not counted",
      );

      return null;
    }
  }

  private async scopeFilter({
    budget: { scopeType, scopeId, organizationId },
  }: {
    budget: GatewayBudgetResource;
  }): Promise<Partial<UnreportedSessionFilter>> {
    switch (scopeType) {
      case "ORGANIZATION":
        return {};
      case "PROJECT":
        return { projectIds: [scopeId] };
      case "VIRTUAL_KEY":
        return { virtualKeyIds: [scopeId] };
      case "ATTRIBUTED_USER":
        return { endUsersOf: scopeId };
      default:
        return {
          virtualKeyIds: await this.scopes.listKeyIdsInScope({
            organizationId,
            scope: { scopeType, scopeId },
          }),
        };
    }
  }
}
