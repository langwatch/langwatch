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
import {
  scopeNamesKey,
  type VirtualKeyOwnership,
} from "../../../rules/gateway-personal-key.rules.ts";
import type { GatewayPersonalKeyReaderService } from "./gateway-personal-key-reader.service.ts";

const SEES_EVERYTHING: GatewayHiddenPersonalUsage = {
  seesOthers: true,
  virtualKeyIds: [],
  budgetIds: [],
};

type Dependencies = Readonly<{
  readers: Pick<GatewayPersonalKeyReaderService, "seesOthers" | "goneCreators">;
  budgets: Pick<
    GatewayBudgetRepository,
    "findOrganizationKeyOwnerships" | "findPersonalScopeBudgets"
  >;
}>;

/** One reading of hidden usage: whose organization, for whom. */
type HiddenUsageRead = Readonly<{ organizationId: string; reader: GatewayBudgetReader }>;

export class GatewayHiddenPersonalUsageService {
  static create(dependencies: Dependencies): GatewayHiddenPersonalUsageService {
    return new GatewayHiddenPersonalUsageService(dependencies);
  }

  private constructor(private readonly dependencies: Dependencies) {}

  /**
   * Each key a budget's detail would hide from `reader`, each budget it could not open or on such
   * a key (archived ones included), and whether other members' GROUP buckets are hidden too.
   * Nothing for a reader who sees other members' personal keys, the system among them.
   */
  async getHiddenUsage({
    organizationId,
    reader,
  }: HiddenUsageRead): Promise<GatewayHiddenPersonalUsage> {
    const { readers, budgets } = this.dependencies;
    if (await readers.seesOthers({ organizationId, reader })) return SEES_EVERYTHING;
    const [owners, scoped] = await Promise.all([
      budgets.findOrganizationKeyOwnerships({ organizationId }),
      budgets.findPersonalScopeBudgets({ organizationId }),
    ]);
    const virtualKeyIds = await this.othersKeys({ owners, reader });
    const hiddenKeys = new Set(virtualKeyIds);
    const budgetIds = scoped
      .filter(({ scopeType, scopeId }) => {
        const namesKey = scopeNamesKey({ scopeType });
        if (namesKey && hiddenKeys.has(scopeId)) return true;
        const scopeKeyOwner = namesKey ? (owners.get(scopeId) ?? null) : null;
        return !opensFor({ scope: { scopeType, scopeId, scopeKeyOwner }, reader });
      })
      .map(({ id }) => id);
    return { seesOthers: false, virtualKeyIds, budgetIds };
  }

  /** The keys alone, for a read that leaves out no budget: the spend event list. */
  async getHiddenKeys({ organizationId, reader }: HiddenUsageRead): Promise<readonly string[]> {
    const { readers, budgets } = this.dependencies;
    if (await readers.seesOthers({ organizationId, reader })) return [];
    const owners = await budgets.findOrganizationKeyOwnerships({ organizationId });
    return this.othersKeys({ owners, reader });
  }

  /** The personal keys of `owners` not the reader's; their creators are asked in one lookup. */
  private async othersKeys({
    owners,
    reader,
  }: {
    owners: ReadonlyMap<string, VirtualKeyOwnership>;
    reader: GatewayBudgetReader;
  }): Promise<string[]> {
    const gone = await this.dependencies.readers.goneCreators({ owners: [...owners.values()] });
    return [...owners]
      .filter(([, owner]) => isPersonalRow({ owner, gone }))
      .filter(([, owner]) => !isReader({ userId: owner.principalUserId, reader }))
      .map(([id]) => id);
  }
}
