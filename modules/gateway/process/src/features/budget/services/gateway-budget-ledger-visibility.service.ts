/**
 * Who may open a budget, and what of its detail they see (gateway-budget-service.feature). The
 * doors ask the budget permission; this rule depends on the stored budget and each row's key, so
 * the service asks the rest, for the detail screen, creates, edits, archives and REST alike.
 */
import {
  GatewayBudgetNotFoundError,
  GatewayScopeOrgMismatchError,
  VirtualKeyNotFoundError,
  type GatewayBudgetDetail,
  type GatewayBudgetReader,
  type GatewayBudgetScope,
} from "@langwatch/gateway-contract";

import type { GatewayUserDirectoryChannel } from "../../../channels/gateway-user-directory.channel.ts";
import type {
  BudgetDetail,
  BudgetScopeOwnership,
  GatewayBudgetRepository,
} from "../../../repositories/gateway-budget.repository.ts";
import {
  hangsOnItsCreator,
  isMarkedPersonal,
  scopeNamesKey,
  type VirtualKeyOwnership,
} from "../../../rules/gateway-personal-key.rules.ts";
import type { GatewayScopePermissions } from "../../virtual-key/services/virtual-key-authorization.service.ts";

type LedgerRow = BudgetDetail["recentLedger"][number];
type ShownRow = GatewayBudgetDetail["recentLedger"][number];

/** How many recent ledger rows the detail screen lists. */
const RECENT_LEDGER_SHOWN = 20;

/** The only scopes a budget can be one person's through; an end-user cap through its anchor key. */
const PERSONAL_SCOPE_TYPES = new Set(["PRINCIPAL", "VIRTUAL_KEY", "ATTRIBUTED_USER"]);

/** A scope a budget may be created on, before whose key it names is read. */
type PersonalTarget = Omit<BudgetScopeOwnership, "scopeKeyOwner">;

/** Whether a new budget's scope could be one person's; a shared one needs no further check. */
type ScopeToCreate = { kind: "personal"; target: PersonalTarget } | { kind: "shared" };

type Dependencies = Readonly<{
  permissions: Pick<GatewayScopePermissions, "sessionHolds" | "apiKeyHolds">;
  users: GatewayUserDirectoryChannel;
  budgets: Pick<GatewayBudgetRepository, "getScopeOwnership" | "findScopeKeyOwnership">;
}>;

export class GatewayBudgetLedgerVisibilityService {
  static create(dependencies: Dependencies): GatewayBudgetLedgerVisibilityService {
    return new GatewayBudgetLedgerVisibilityService(dependencies);
  }

  private constructor(private readonly dependencies: Dependencies) {}

  /**
   * A budget scoped to one member, or to or capping each end user of a key marked personal, opens
   * only for that person and holders of `virtualKeys:viewOtherPersonal` at the organization; anyone
   * else is told it does not exist. An unmarked key's budget stays shared once its creator is gone.
   */
  async assertOpens({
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
  async assertScopeOpens({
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
   * The detail, opened as {@link assertOpens} does. Its newest rows hide another person's key, an
   * unmarked one too once its creator's account is gone, and each leaves without its key's owner.
   */
  async detailFor({
    organizationId,
    reader,
    detail,
  }: {
    organizationId: string;
    reader: GatewayBudgetReader;
    detail: BudgetDetail;
  }): Promise<GatewayBudgetDetail> {
    const rows = (await this.seesOthers({ organizationId, reader }))
      ? detail.recentLedger
      : await this.ownOrSharedRows({ reader, detail });

    return {
      budget: detail.budget,
      scopeTarget: detail.scopeTarget,
      spendAvailable: detail.spendAvailable,
      unreachableByAnyKey: detail.unreachableByAnyKey,
      recentLedger: rows.slice(0, RECENT_LEDGER_SHOWN).map(withoutOwner),
    };
  }

  /** For a reader without the permission: refuses another's budget, else drops others' rows. */
  private async ownOrSharedRows({
    reader,
    detail,
  }: {
    reader: GatewayBudgetReader;
    detail: BudgetDetail;
  }): Promise<LedgerRow[]> {
    const { scopeType, scopeId } = detail.budget;
    const scopeKeyOwner = detail.scopeKeyOwner;
    refuseUnlessOpens({ scope: { scopeType, scopeId, scopeKeyOwner }, reader });

    const gone = await this.goneCreators({
      owners: detail.recentLedger.map(({ keyOwner }) => keyOwner),
    });
    return detail.recentLedger.filter(
      ({ keyOwner }) =>
        !isPersonalRow({ owner: keyOwner, gone }) ||
        isReader({ userId: keyOwner?.principalUserId, reader }),
    );
  }

  /** Whether the reader holds `virtualKeys:viewOtherPersonal` at the organization. */
  private seesOthers({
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
    }
  }

  /**
   * The creators whose accounts are gone, asked once each. A failed lookup throws, so an outage
   * fails the read rather than counting an account as gone.
   */
  private async goneCreators({
    owners,
  }: {
    owners: readonly (VirtualKeyOwnership | null)[];
  }): Promise<ReadonlySet<string>> {
    const creators = new Set(
      owners.flatMap((owner) => (owner && hangsOnItsCreator(owner) ? [owner.createdById] : [])),
    );
    const answers = await Promise.all(
      [...creators].map(async (userId) => ({
        userId,
        exists: await this.dependencies.users.accountExists({ userId }),
      })),
    );
    return new Set(answers.filter(({ exists }) => !exists).map(({ userId }) => userId));
  }
}

/**
 * A ledger row's key: marked personal, unreadable (fails closed), or hanging on a creator whose
 * account is gone. Only rows read the gone creator; a budget's ownership does not.
 */
function isPersonalRow({
  owner,
  gone,
}: {
  owner: VirtualKeyOwnership | null;
  gone: ReadonlySet<string>;
}): boolean {
  return (
    owner === null ||
    isMarkedPersonal(owner) ||
    (hangsOnItsCreator(owner) && gone.has(owner.createdById))
  );
}

/** Whether `userId` names the reader; a project key, or an API key with no user, is no one. */
function isReader({
  userId,
  reader,
}: {
  userId: string | null | undefined;
  reader: GatewayBudgetReader;
}): boolean {
  if (reader.kind === "projectKey" || !userId) return false;
  return reader.userId === userId;
}

/** Whether a budget belongs to one person; a personal key's budget may name no one. */
type BudgetOwnership =
  | { kind: "shared" }
  | { kind: "owned"; userId: string }
  | { kind: "ownerUnnamed" };

/**
 * A key's budget, or an end-user cap on a key, is personal only on the key's own columns. An
 * unreadable key fails closed for its own budget; an end-user cap naming no key is on a project.
 * An unmarked key stays shared once its creator's account is gone.
 */
function budgetOwnership({ scope }: { scope: BudgetScopeOwnership }): BudgetOwnership {
  if (scope.scopeType === "PRINCIPAL") return { kind: "owned", userId: scope.scopeId };
  if (!scopeNamesKey(scope)) return { kind: "shared" };
  const owner = scope.scopeKeyOwner;
  if (owner === null) {
    return scope.scopeType === "VIRTUAL_KEY" ? { kind: "ownerUnnamed" } : { kind: "shared" };
  }
  if (!isMarkedPersonal(owner)) return { kind: "shared" };
  return owner.principalUserId
    ? { kind: "owned", userId: owner.principalUserId }
    : { kind: "ownerUnnamed" };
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

type ScopeReading = {
  scope: BudgetScopeOwnership;
  reader: GatewayBudgetReader;
};

/** For a reader without `virtualKeys:viewOtherPersonal`: shared, or the reader's own. */
function opensFor({ scope, reader }: ScopeReading): boolean {
  const ownership = budgetOwnership({ scope });
  if (ownership.kind === "shared") return true;
  return ownership.kind === "owned" && isReader({ userId: ownership.userId, reader });
}

/** For a reader without `virtualKeys:viewOtherPersonal`: another person's budget is not found. */
function refuseUnlessOpens(reading: ScopeReading): void {
  if (!opensFor(reading)) throw new GatewayBudgetNotFoundError();
}

function withoutOwner({
  id,
  virtualKeyId,
  amountUsd,
  model,
  status,
  occurredAt,
  virtualKey,
}: LedgerRow): ShownRow {
  return { id, virtualKeyId, amountUsd, model, status, occurredAt, virtualKey };
}
