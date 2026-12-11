/**
 * What analytics leaves out of an organization's gateway spend for one reader, and what the spend
 * event list leaves out (gateway-budget-service.feature). A failed lookup throws, so spend is never
 * read unfiltered.
 */
import type { GatewayBudgetReader, GatewayHiddenPersonalUsage } from "@langwatch/gateway-contract";

import type { GatewayBudgetRepository } from "../../../repositories/gateway-budget.repository.ts";
import {
  isPersonalRow,
  isReader,
  opensFor,
} from "../../../rules/gateway-budget-visibility.rules.ts";
import { scopeNamesKey } from "../../../rules/gateway-personal-key.rules.ts";
import type { GatewayBudgetVisibilityService } from "./gateway-budget-visibility.service.ts";

const NOTHING_HIDDEN: GatewayHiddenPersonalUsage = {
  virtualKeyIds: [],
  budgetIds: [],
  principalUserIds: [],
};

type Dependencies = Readonly<{
  visibility: Pick<GatewayBudgetVisibilityService, "seesOthers" | "goneCreators">;
  budgets: Pick<
    GatewayBudgetRepository,
    "findOrganizationKeyOwnerships" | "findPersonalScopeBudgets"
  >;
}>;

export class GatewayHiddenPersonalUsageService {
  static create(dependencies: Dependencies): GatewayHiddenPersonalUsageService {
    return new GatewayHiddenPersonalUsageService(dependencies);
  }

  private constructor(private readonly dependencies: Dependencies) {}

  /**
   * Each key a budget's detail would hide from `reader`, each budget it could not open or on such
   * a key (archived ones included), and each other member holding a key (their GROUP buckets).
   * Nothing for a reader who sees other members' personal keys, the system among them.
   */
  async getHiddenUsage({
    organizationId,
    reader,
  }: {
    organizationId: string;
    reader: GatewayBudgetReader;
  }): Promise<GatewayHiddenPersonalUsage> {
    const { visibility, budgets } = this.dependencies;
    if (await visibility.seesOthers({ organizationId, reader })) return NOTHING_HIDDEN;
    const [owners, scoped] = await Promise.all([
      budgets.findOrganizationKeyOwnerships({ organizationId }),
      budgets.findPersonalScopeBudgets({ organizationId }),
    ]);
    const gone = await visibility.goneCreators({
      owners: [...owners.values()],
      accounts: new Map(),
    });
    const virtualKeyIds = [...owners]
      .filter(([, owner]) => isPersonalRow({ owner, gone }))
      .filter(([, owner]) => !isReader({ userId: owner.principalUserId, reader }))
      .map(([id]) => id);
    const hiddenKeys = new Set(virtualKeyIds);
    const budgetIds = scoped
      .filter(({ scopeType, scopeId }) => {
        const namesKey = scopeNamesKey({ scopeType });
        if (namesKey && hiddenKeys.has(scopeId)) return true;
        const scopeKeyOwner = namesKey ? (owners.get(scopeId) ?? null) : null;
        return !opensFor({ scope: { scopeType, scopeId, scopeKeyOwner }, reader });
      })
      .map(({ id }) => id);
    const principals = [...owners.values()].flatMap(({ principalUserId }) =>
      principalUserId === null ? [] : [principalUserId],
    );
    const principalUserIds = [...new Set(principals)].filter(
      (userId) => !isReader({ userId, reader }),
    );
    return { virtualKeyIds, budgetIds, principalUserIds };
  }
}
