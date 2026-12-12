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
  type GatewayApplicableBudget,
  type GatewayBudgetDetail,
  type GatewayBudgetHealth,
  type GatewayBudgetListWithHealth,
  type GatewayBudgetPageInput,
  type GatewayBudgetPageWithHealth,
  type GatewayBudgetReader,
  type GatewayBudgetResource,
  type GatewayBudgetScope,
  type GatewayBudgetWriteAs,
  type GatewaySealedBudgetPage,
  type ResetGatewayBudgetInput,
  type UpdateGatewayBudgetInput,
} from "@langwatch/gateway-contract";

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
  mayHideRow,
  openedPageCursor,
  opensFor,
  withoutOwner,
} from "../../../rules/gateway-budget-visibility.rules.ts";
import { isPersonalScopeType, scopeNamesKey } from "../../../rules/gateway-personal-key.rules.ts";
import type { GatewayBudgetCursorService } from "./gateway-budget-cursor.service.ts";
import type {
  GatewayPersonalKeyReaderService,
  KnownAccounts,
} from "./gateway-personal-key-reader.service.ts";

type LedgerRow = BudgetDetail["recentLedger"][number];

/** How many recent ledger rows the detail screen lists. */
const RECENT_LEDGER_SHOWN = 20;

/** Ledger reads one detail makes at most while hidden rows crowd out the reader's own. */
const MAX_LEDGER_READS = 5;

/** Page reads one list page makes at most while left-out budgets crowd out the reader's own. */
const MAX_PAGE_READS = 5;

/**
 * One read's answer to whether its reader sees other members' personal keys, given whether the
 * read without it left something out: asked at most once per read, and only when it would.
 */
type PermissionWidens = (narrowed: boolean) => Promise<boolean>;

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

/** A cursor page of an organization's budgets, read for `reader` after a sealed cursor. */
type PageRead = Omit<GatewayBudgetPageInput, "cursor"> & {
  cursor: string | null;
  reader: GatewayBudgetReader;
};

/** What a listed budget is opened by: its scope, typed as loosely as the lists carry it. */
type ListedBudget = Readonly<{ scopeType: string; scopeId: string }>;

/** The budgets a key or a draft would be held to, and the member its GROUP buckets are for. */
type ApplicableRead = Readonly<{
  organizationId: string;
  reader: GatewayBudgetReader;
  principalUserId: string | null;
  budgets: readonly GatewayApplicableBudget[];
}>;

type Dependencies = Readonly<{
  readers: Pick<GatewayPersonalKeyReaderService, "seesOthers" | "goneCreators">;
  budgets: Pick<
    GatewayBudgetRepository,
    "getScopeOwnership" | "findScopeKeyOwnership" | "findScopeKeyOwnerships"
  >;
  store: BudgetStore;
  cursors: Pick<GatewayBudgetCursorService, "seal" | "open">;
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
    const widens = this.permissionWidens({ organizationId, reader });
    const budgets = await this.openBudgets({
      organizationId,
      reader,
      budgets: list.budgets,
      widens,
    });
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
   * A budget on one member, their personal key or that key's end users opens only for them and,
   * asked only then, holders of `virtualKeys:viewOtherPersonal` at the organization; anyone else is
   * told it does not exist. An unmarked key's budget stays shared once its creator is gone.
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
    if (!isPersonalScopeType(scope.scopeType)) return;
    if (opensFor({ scope, reader })) return;
    if (await this.dependencies.readers.seesOthers({ organizationId, reader })) return;
    throw new GatewayBudgetNotFoundError();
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
    const scopeKeyOwner = scopeNamesKey(target)
      ? await this.dependencies.budgets.findScopeKeyOwnership({
          virtualKeyId: target.scopeId,
          organizationId,
        })
      : null;
    if (opensFor({ scope: { ...target, scopeKeyOwner }, reader })) return;
    if (await this.dependencies.readers.seesOthers({ organizationId, reader })) return;
    throw absentTargetRefusal(target);
  }

  /**
   * The budgets of `budgets` that {@link assertOpens} would open for `reader`; the permission is
   * asked only when a budget would be left out without it, so a list of shared ones never asks.
   */
  private async openBudgets<Budget extends ListedBudget>({
    organizationId,
    reader,
    budgets,
    widens,
  }: {
    organizationId: string;
    reader: GatewayBudgetReader;
    budgets: readonly Budget[];
    widens: PermissionWidens;
  }): Promise<Budget[]> {
    const opened = await this.openWithoutPermission({ organizationId, reader, budgets });
    return (await widens(opened.length < budgets.length)) ? [...budgets] : opened;
  }

  /**
   * The budgets a key or a draft is held to, opened as {@link openBudgets} does. A GROUP budget
   * stays, but its spend (its member's own bucket) reads "0" unless that member is the reader or
   * the reader sees others; the permission is asked only when a budget is left out or masked.
   */
  async openApplicableBudgets({
    organizationId,
    reader,
    principalUserId,
    budgets,
  }: ApplicableRead): Promise<GatewayApplicableBudget[]> {
    const masksGroups =
      principalUserId !== null &&
      !isReader({ userId: principalUserId, reader }) &&
      budgets.some(({ scopeType }) => scopeType === "GROUP");
    const opened = await this.openWithoutPermission({ organizationId, reader, budgets });
    const widens = this.permissionWidens({ organizationId, reader });
    if (await widens(masksGroups || opened.length < budgets.length)) return [...budgets];
    if (!masksGroups) return opened;
    return opened.map((budget) =>
      budget.scopeType === "GROUP" ? { ...budget, spentUsd: "0" } : budget,
    );
  }

  /** For a reader without `virtualKeys:viewOtherPersonal`: the shared budgets and their own. */
  private async openWithoutPermission<Budget extends ListedBudget>({
    organizationId,
    reader,
    budgets,
  }: {
    organizationId: string;
    reader: GatewayBudgetReader;
    budgets: readonly Budget[];
  }): Promise<Budget[]> {
    const personal = budgets.filter(({ scopeType }) => isPersonalScopeType(scopeType));
    if (personal.length === 0) return [...budgets];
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
   * them to fill; after {@link MAX_PAGE_READS} reads it comes back short, its sealed cursor after
   * the last page read, so no budget is skipped, none left out is named, no read is unbounded.
   */
  async openPage({ reader, cursor: sealed, ...rest }: PageRead): Promise<GatewaySealedBudgetPage> {
    const { cursors, store } = this.dependencies;
    const input = { ...rest, cursor: sealed === null ? null : cursors.open({ sealed }) };
    const { organizationId, limit } = input;
    const widens = this.permissionWidens({ organizationId, reader });
    const open = (page: GatewayBudgetPageWithHealth) =>
      this.openBudgets({ organizationId, reader, budgets: page.budgets, widens });
    const first = await store.listPageWithHealth(input);
    const pages = [first];
    const shown = await open(first);
    let cursor = cursorAfter({ page: first, limit });
    while (cursor && shown.length < limit && pages.length < MAX_PAGE_READS) {
      const page = await store.listPageWithHealth({ ...input, cursor });
      pages.push(page);
      shown.push(...(await open(page)));
      cursor = cursorAfter({ page, limit });
    }
    const after = openedPageCursor({ shown, limit, readTo: cursor });
    const nextCursor = after === null ? null : cursors.seal({ cursor: after });
    return joinedPages({ first, pages, budgets: shown.slice(0, limit), nextCursor });
  }

  /**
   * The detail, opened as {@link assertOpens} does before its ledger is read. Its newest rows hide
   * another person's key, an unmarked one too once its creator's account is gone, and each leaves
   * without its key's owner. The permission is asked only when the budget or a row would be hidden.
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
    const widens = this.permissionWidens({ organizationId, reader });
    const scope = await this.dependencies.budgets.getScopeOwnership({ id, organizationId });
    const opens = opensFor({ scope, reader });
    const opensByPermission = await widens(!opens);
    if (!opens && !opensByPermission) throw new GatewayBudgetNotFoundError();
    const detail = await this.dependencies.store.findDetailById({ id, organizationId });
    if (!detail) throw new GatewayBudgetNotFoundError();
    const read = detail.recentLedger;
    const mayHide = read.some(({ keyOwner }) => mayHideRow({ owner: keyOwner, reader }));
    const seesEveryRow = opensByPermission || (await widens(mayHide));
    const rows = seesEveryRow
      ? read
      : await this.ownOrSharedLedger({ id, organizationId, reader, read });

    return {
      budget: detail.budget,
      scopeTarget: detail.scopeTarget,
      spendAvailable: detail.spendAvailable,
      unreachableByAnyKey: detail.unreachableByAnyKey,
      recentLedger: rows.slice(0, RECENT_LEDGER_SHOWN).map(withoutOwner),
    };
  }

  /**
   * Asks whether `reader` sees other members' personal keys only for a read that left something
   * out without it, and at most once however many pages or steps that read takes.
   */
  private permissionWidens({
    organizationId,
    reader,
  }: {
    organizationId: string;
    reader: GatewayBudgetReader;
  }): PermissionWidens {
    const { readers } = this.dependencies;
    let answer: Promise<boolean> | undefined;
    return async (narrowed) => {
      if (!narrowed) return false;
      answer ??= readers.seesOthers({ organizationId, reader });
      return answer;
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
    const gone = await this.dependencies.readers.goneCreators({
      owners: rows.map(({ keyOwner }) => keyOwner),
      accounts,
    });
    return rows.filter(
      ({ keyOwner }) =>
        !isPersonalRow({ owner: keyOwner, gone }) ||
        isReader({ userId: keyOwner?.principalUserId, reader }),
    );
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
