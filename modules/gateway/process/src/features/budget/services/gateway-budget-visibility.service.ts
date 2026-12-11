/**
 * Who may open, list or write a budget, and what of its detail they see
 * (gateway-budget-service.feature). The doors ask the budget permission; this rule depends on the
 * stored budget and each row's key, so the service asks the rest before every read and write.
 */
import {
  GatewayBudgetNotFoundError,
  GatewayScopeOrgMismatchError,
  VirtualKeyNotFoundError,
  type ArchiveGatewayBudgetInput,
  type CreateGatewayBudgetInput,
  type GatewayBudgetDetail,
  type GatewayBudgetHealth,
  type GatewayBudgetListWithHealth,
  type GatewayBudgetPageInput,
  type GatewayBudgetPageWithHealth,
  type GatewayBudgetReader,
  type GatewayBudgetResource,
  type GatewayBudgetScope,
  type GatewayBudgetWriteAs,
  type ResetGatewayBudgetInput,
  type UpdateGatewayBudgetInput,
} from "@langwatch/gateway-contract";

import type { GatewayUserDirectoryChannel } from "../../../channels/gateway-user-directory.channel.ts";
import {
  RECENT_LEDGER_READ_LIMIT,
  type BudgetDetail,
  type BudgetScopeOwnership,
  type GatewayBudgetRepository,
} from "../../../repositories/gateway-budget.repository.ts";
import {
  cursorAfter,
  isPersonalRow,
  isReader,
  joinedPages,
  keysLeftOut,
  opensFor,
  withoutOwner,
  type ScopeReading,
} from "../../../rules/gateway-budget-visibility.rules.ts";
import {
  hangsOnItsCreator,
  scopeNamesKey,
  type VirtualKeyOwnership,
} from "../../../rules/gateway-personal-key.rules.ts";
import type { GatewayScopePermissions } from "../../virtual-key/services/virtual-key-authorization.service.ts";

type LedgerRow = BudgetDetail["recentLedger"][number];

/** How many recent ledger rows the detail screen lists. */
const RECENT_LEDGER_SHOWN = 20;

/** Ledger reads one detail makes at most while hidden rows crowd out the reader's own. */
const MAX_LEDGER_READS = 5;

/** The only scopes a budget can be one person's through; an end-user cap through its anchor key. */
const PERSONAL_SCOPE_TYPES = new Set(["PRINCIPAL", "VIRTUAL_KEY", "ATTRIBUTED_USER"]);

/** A scope a budget may be created on, before whose key it names is read. */
type PersonalTarget = Omit<BudgetScopeOwnership, "scopeKeyOwner">;

/** Whether a new budget's scope could be one person's; a shared one needs no further check. */
type ScopeToCreate = { kind: "personal"; target: PersonalTarget } | { kind: "shared" };

/** A budget by id in its organization. */
type BudgetRef = { id: string; organizationId: string };

/** The budget reads and writes this service opens for a reader before they run. */
type BudgetStore = Readonly<{
  listWithHealth(organizationId: string): Promise<GatewayBudgetListWithHealth>;
  listPageWithHealth(input: GatewayBudgetPageInput): Promise<GatewayBudgetPageWithHealth>;
  findDetailById(input: BudgetRef): Promise<BudgetDetail | null>;
  findHealthById(input: BudgetRef): Promise<GatewayBudgetHealth | null>;
  findRecentLedger(
    input: BudgetRef & { excludingVirtualKeyIds: readonly string[] },
  ): Promise<LedgerRow[]>;
  create(input: CreateGatewayBudgetInput): Promise<GatewayBudgetResource>;
  update(input: UpdateGatewayBudgetInput): Promise<GatewayBudgetResource>;
  archive(input: ArchiveGatewayBudgetInput): Promise<GatewayBudgetResource>;
  reset(input: ResetGatewayBudgetInput): Promise<GatewayBudgetResource>;
}>;

/** A cursor page of an organization's budgets, read for `reader`. */
type PageRead = GatewayBudgetPageInput & { reader: GatewayBudgetReader };

/** What a listed budget is opened by: its scope, typed as loosely as the lists carry it. */
type ListedBudget = Readonly<{ scopeType: string; scopeId: string }>;

/** Each creator asked about so far during one read, and whether their account exists. */
type KnownAccounts = Map<string, boolean>;

type Dependencies = Readonly<{
  permissions: Pick<GatewayScopePermissions, "sessionHolds" | "apiKeyHolds">;
  users: GatewayUserDirectoryChannel;
  budgets: Pick<
    GatewayBudgetRepository,
    "getScopeOwnership" | "findScopeKeyOwnership" | "findScopeKeyOwnerships"
  >;
  store: BudgetStore;
}>;

export class GatewayBudgetVisibilityService {
  static create(dependencies: Dependencies): GatewayBudgetVisibilityService {
    return new GatewayBudgetVisibilityService(dependencies);
  }

  private constructor(private readonly dependencies: Dependencies) {}

  /** The organization's budgets with live health, less those {@link openBudgets} leaves out. */
  async openList({
    organizationId,
    reader,
  }: {
    organizationId: string;
    reader: GatewayBudgetReader;
  }): Promise<GatewayBudgetListWithHealth> {
    const list = await this.dependencies.store.listWithHealth(organizationId);
    const budgets = await this.openBudgets({ organizationId, reader, budgets: list.budgets });
    return { ...list, budgets };
  }

  /** The budget with live health, opened for `reader` as {@link assertOpens} does. */
  async openHealth({
    reader,
    ...ref
  }: BudgetRef & { reader: GatewayBudgetReader }): Promise<GatewayBudgetHealth> {
    await this.assertOpens({ ...ref, reader });
    const found = await this.dependencies.store.findHealthById(ref);
    if (!found) throw new GatewayBudgetNotFoundError();
    return found;
  }

  /** Creates the budget only on a scope {@link assertScopeOpens} admits for `reader`. */
  async create({
    reader,
    ...input
  }: GatewayBudgetWriteAs<CreateGatewayBudgetInput>): Promise<GatewayBudgetResource> {
    const { scope, organizationId } = input;
    await this.assertScopeOpens({ scope, organizationId, reader });
    return this.dependencies.store.create(input);
  }

  /** Each write below first opens the budget for `reader`, as {@link assertOpens} does. */
  async update({
    reader,
    ...input
  }: GatewayBudgetWriteAs<UpdateGatewayBudgetInput>): Promise<GatewayBudgetResource> {
    await this.assertOpens({ id: input.id, organizationId: input.organizationId, reader });
    return this.dependencies.store.update(input);
  }

  async archive({
    reader,
    ...input
  }: GatewayBudgetWriteAs<ArchiveGatewayBudgetInput>): Promise<GatewayBudgetResource> {
    await this.assertOpens({ id: input.id, organizationId: input.organizationId, reader });
    return this.dependencies.store.archive(input);
  }

  async reset({
    reader,
    ...input
  }: GatewayBudgetWriteAs<ResetGatewayBudgetInput>): Promise<GatewayBudgetResource> {
    await this.assertOpens({ id: input.id, organizationId: input.organizationId, reader });
    return this.dependencies.store.reset(input);
  }

  /**
   * A budget scoped to one member, or to or capping each end user of a key marked personal, opens
   * only for that person and holders of `virtualKeys:viewOtherPersonal` at the organization; anyone
   * else is told it does not exist. An unmarked key's budget stays shared once its creator is gone.
   */
  private async assertOpens({
    id,
    organizationId,
    reader,
  }: {
    id: string;
    organizationId: string;
    reader: GatewayBudgetReader;
  }): Promise<void> {
    const scope = await this.dependencies.budgets.getScopeOwnership({ id, organizationId });
    if (!PERSONAL_SCOPE_TYPES.has(scope.scopeType)) return;
    if (await this.seesOthers({ organizationId, reader })) return;
    refuseUnlessOpens({ scope, reader });
  }

  /**
   * A budget is created only on a scope {@link assertOpens} would open for its creator afterwards.
   * Another person's scope is refused as an absent target is: a key as not found, a member or an
   * end-user cap's anchor key as outside the organization, so no answer confirms the person or key.
   */
  private async assertScopeOpens({
    scope,
    organizationId,
    reader,
  }: {
    scope: GatewayBudgetScope;
    organizationId: string;
    reader: GatewayBudgetReader;
  }): Promise<void> {
    const toCreate = scopeToCreate({ scope });
    if (toCreate.kind === "shared") return;
    const { target } = toCreate;
    if (await this.seesOthers({ organizationId, reader })) return;
    const scopeKeyOwner = scopeNamesKey(target)
      ? await this.dependencies.budgets.findScopeKeyOwnership({
          virtualKeyId: target.scopeId,
          organizationId,
        })
      : null;
    if (opensFor({ scope: { ...target, scopeKeyOwner }, reader })) return;
    throw absentTargetRefusal(target);
  }

  /**
   * The budgets of `budgets` that {@link assertOpens} would open for `reader`; the permission is
   * asked only when one of them could be one person's.
   */
  async openBudgets<Budget extends ListedBudget>({
    organizationId,
    reader,
    budgets,
  }: {
    organizationId: string;
    reader: GatewayBudgetReader;
    budgets: readonly Budget[];
  }): Promise<Budget[]> {
    const personal = budgets.filter(({ scopeType }) => PERSONAL_SCOPE_TYPES.has(scopeType));
    if (personal.length === 0 || (await this.seesOthers({ organizationId, reader }))) {
      return [...budgets];
    }
    const keyIds = personal.filter((budget) => scopeNamesKey(budget)).map(({ scopeId }) => scopeId);
    const owners = await this.dependencies.budgets.findScopeKeyOwnerships({
      virtualKeyIds: keyIds,
      organizationId,
    });
    return budgets.filter(({ scopeType, scopeId }) => {
      const scopeKeyOwner = owners.get(scopeId) ?? null;
      return opensFor({ scope: { scopeType, scopeId, scopeKeyOwner }, reader });
    });
  }

  /**
   * A page of the organization's budgets less those {@link openBudgets} leaves out, read on past
   * them so the page still fills to its limit and its cursor never skips a budget.
   */
  async openPage({ reader, ...input }: PageRead): Promise<GatewayBudgetPageWithHealth> {
    const { organizationId, limit } = input;
    const first = await this.dependencies.store.listPageWithHealth(input);
    const pages = [first];
    const shown = await this.openBudgets({ organizationId, reader, budgets: first.budgets });
    let cursor = cursorAfter({ page: first, limit });
    while (cursor && shown.length < limit) {
      const page = await this.dependencies.store.listPageWithHealth({ ...input, cursor });
      pages.push(page);
      shown.push(...(await this.openBudgets({ organizationId, reader, budgets: page.budgets })));
      cursor = cursorAfter({ page, limit });
    }
    return joinedPages({ first, pages, budgets: shown.slice(0, limit) });
  }

  /**
   * The detail, opened as {@link assertOpens} does before its ledger is read. Its newest rows hide
   * another person's key, an unmarked one too once its creator's account is gone, and each leaves
   * without its key's owner.
   */
  async openDetail({
    id,
    organizationId,
    reader,
  }: {
    id: string;
    organizationId: string;
    reader: GatewayBudgetReader;
  }): Promise<GatewayBudgetDetail> {
    const scope = await this.dependencies.budgets.getScopeOwnership({ id, organizationId });
    const seesOthers = await this.seesOthers({ organizationId, reader });
    if (!seesOthers) refuseUnlessOpens({ scope, reader });
    const detail = await this.dependencies.store.findDetailById({ id, organizationId });
    if (!detail) throw new GatewayBudgetNotFoundError();
    const rows = seesOthers
      ? detail.recentLedger
      : await this.ownOrSharedLedger({ id, organizationId, reader, read: detail.recentLedger });

    return {
      budget: detail.budget,
      scopeTarget: detail.scopeTarget,
      spendAvailable: detail.spendAvailable,
      unreachableByAnyKey: detail.unreachableByAnyKey,
      recentLedger: rows.slice(0, RECENT_LEDGER_SHOWN).map(withoutOwner),
    };
  }

  /**
   * For a reader without the permission: the rows they may see, newest first. While a full read
   * shows fewer rows than the screen lists, the ledger is read again without every key hidden so
   * far, so older shared rows still show; at most {@link MAX_LEDGER_READS} reads.
   */
  private async ownOrSharedLedger({
    id,
    organizationId,
    reader,
    read,
  }: {
    id: string;
    organizationId: string;
    reader: GatewayBudgetReader;
    read: LedgerRow[];
  }): Promise<LedgerRow[]> {
    const accounts: KnownAccounts = new Map();
    const hidden = new Set<string>();
    let rows = read;
    let shown = await this.shownRows({ reader, rows, accounts });
    for (let reads = 1; needsOlderRows({ shown, rows, reads }); reads += 1) {
      for (const keyId of keysLeftOut({ rows, shown })) hidden.add(keyId);
      rows = await this.dependencies.store.findRecentLedger({
        id,
        organizationId,
        excludingVirtualKeyIds: [...hidden],
      });
      shown = await this.shownRows({ reader, rows, accounts });
    }
    return shown;
  }

  /** The rows of shared keys, and of the reader's own. */
  private async shownRows({
    reader,
    rows,
    accounts,
  }: {
    reader: GatewayBudgetReader;
    rows: LedgerRow[];
    accounts: KnownAccounts;
  }): Promise<LedgerRow[]> {
    const gone = await this.goneCreators({
      owners: rows.map(({ keyOwner }) => keyOwner),
      accounts,
    });
    return rows.filter(
      ({ keyOwner }) =>
        !isPersonalRow({ owner: keyOwner, gone }) ||
        isReader({ userId: keyOwner?.principalUserId, reader }),
    );
  }

  /** Whether the reader is the system or holds `virtualKeys:viewOtherPersonal` at the org. */
  seesOthers({
    organizationId,
    reader,
  }: {
    organizationId: string;
    reader: GatewayBudgetReader;
  }): Promise<boolean> {
    const permission = "virtualKeys:viewOtherPersonal";
    const scope = { type: "org", id: organizationId } as const;
    switch (reader.kind) {
      case "member":
        return this.dependencies.permissions.sessionHolds({
          userId: reader.userId,
          permission,
          scope,
        });
      case "apiKey":
        return this.dependencies.permissions.apiKeyHolds({
          apiKeyId: reader.apiKeyId,
          userId: reader.userId,
          organizationId,
          permission,
          scope,
        });
      case "projectKey":
        return Promise.resolve(false);
      case "system":
        return Promise.resolve(true);
    }
  }

  /**
   * The creators whose accounts are gone, each asked once per read. A failed lookup throws, so an
   * outage fails the read rather than counting an account as gone.
   */
  async goneCreators({
    owners,
    accounts,
  }: {
    owners: readonly (VirtualKeyOwnership | null)[];
    accounts: KnownAccounts;
  }): Promise<ReadonlySet<string>> {
    const creators = new Set(
      owners.flatMap((owner) => (owner && hangsOnItsCreator(owner) ? [owner.createdById] : [])),
    );
    const unasked = [...creators].filter((userId) => !accounts.has(userId));
    const answers = await Promise.all(
      unasked.map(async (userId) => ({
        userId,
        exists: await this.dependencies.users.accountExists({ userId }),
      })),
    );
    for (const { userId, exists } of answers) accounts.set(userId, exists);
    return new Set([...creators].filter((userId) => accounts.get(userId) === false));
  }
}

/** Whether a reader without the permission needs the ledger read again for older rows. */
function needsOlderRows({
  shown,
  rows,
  reads,
}: {
  shown: readonly LedgerRow[];
  rows: readonly LedgerRow[];
  reads: number;
}): boolean {
  return (
    shown.length < RECENT_LEDGER_SHOWN &&
    rows.length >= RECENT_LEDGER_READ_LIMIT &&
    reads < MAX_LEDGER_READS
  );
}

/**
 * The member or key a new budget on `scope` could be one person's through. An end-user cap counts
 * only on a key anchor alone: with both anchors the repository refuses it for everyone alike.
 */
function scopeToCreate({ scope }: { scope: GatewayBudgetScope }): ScopeToCreate {
  const personal = (target: PersonalTarget): ScopeToCreate => ({ kind: "personal", target });
  switch (scope.kind) {
    case "PRINCIPAL":
      return personal({ scopeType: "PRINCIPAL", scopeId: scope.principalUserId });
    case "VIRTUAL_KEY":
      return personal({ scopeType: "VIRTUAL_KEY", scopeId: scope.virtualKeyId });
    case "ATTRIBUTED_USER":
      return scope.anchorVirtualKeyId && !scope.anchorProjectId
        ? personal({ scopeType: "ATTRIBUTED_USER", scopeId: scope.anchorVirtualKeyId })
        : { kind: "shared" };
    default:
      return { kind: "shared" };
  }
}

/** The answer the repository gives when the target is absent, so a refusal confirms nothing. */
function absentTargetRefusal({ scopeType }: PersonalTarget): Error {
  switch (scopeType) {
    case "PRINCIPAL":
      return new GatewayScopeOrgMismatchError("user");
    case "VIRTUAL_KEY":
      return new VirtualKeyNotFoundError();
    default:
      return new GatewayScopeOrgMismatchError("virtual key");
  }
}

/** For a reader without `virtualKeys:viewOtherPersonal`: another person's budget is not found. */
function refuseUnlessOpens(reading: ScopeReading): void {
  if (!opensFor(reading)) throw new GatewayBudgetNotFoundError();
}
