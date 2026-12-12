/**
 * What analytics leaves out of an organization's gateway spend for one reader, and what the spend
 * screens leave out (gateway-budget-service.feature). A failed lookup throws, so spend is never
 * read unfiltered.
 */
import {
  VirtualKeyNotFoundError,
  type GatewayBudgetReader,
  type GatewayHiddenPersonalUsage,
} from "@langwatch/gateway-contract";

import type { GatewayBudgetRepository } from "../../../repositories/gateway-budget.repository.ts";
import {
  isPersonalRow,
  isReader,
  mayHideRow,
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
    | "findOrganizationKeyOwnerships"
    | "findPersonalScopeBudgets"
    | "findScopeKeyOwnership"
    | "findScopeKeyOwnerships"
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
   * For analytics: others' personal keys, budgets on another member or such a key (archived
   * included) and whether others' GROUP buckets are hidden. Everyone, an admin included, is
   * filtered and no permission is asked; only the system, a job no person runs, sees everything.
   */
  async getHiddenUsage({
    organizationId,
    reader,
  }: HiddenUsageRead): Promise<GatewayHiddenPersonalUsage> {
    if (reader.kind === "system") return SEES_EVERYTHING;
    const { budgets } = this.dependencies;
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

  /**
   * `virtualKeyIds` less the keys whose spend `reader` may not read; only those keys are looked
   * up. A key the organization lacks is kept, for the read that loads it to answer.
   */
  async withoutHiddenKeys({
    organizationId,
    reader,
    virtualKeyIds,
  }: HiddenUsageRead & { virtualKeyIds: readonly string[] }): Promise<string[]> {
    const { readers, budgets } = this.dependencies;
    if (virtualKeyIds.length === 0) return [];
    if (await readers.seesOthers({ organizationId, reader })) return [...virtualKeyIds];
    const owners = await budgets.findScopeKeyOwnerships({ organizationId, virtualKeyIds });
    const hidden = new Set(await this.othersKeys({ owners, reader }));
    return virtualKeyIds.filter((id) => !hidden.has(id));
  }

  /**
   * Seeing a key is not seeing its spend: another member's personal key whose spend `reader` may
   * not read answers as a key that does not exist. Reads that one key alone, and asks the
   * permission only when the key would be hidden without it.
   */
  async assertSpendReadable({
    organizationId,
    reader,
    virtualKeyId,
  }: HiddenUsageRead & { virtualKeyId: string }): Promise<void> {
    const { readers, budgets } = this.dependencies;
    const owner = await budgets.findScopeKeyOwnership({ organizationId, virtualKeyId });
    if (!owner || !mayHideRow({ owner, reader })) return;
    if (await readers.seesOthers({ organizationId, reader })) return;
    const gone = await readers.goneCreators({ owners: [owner] });
    if (isPersonalRow({ owner, gone }) && !isReader({ userId: owner.principalUserId, reader })) {
      throw new VirtualKeyNotFoundError();
    }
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
