import type {
  ArchiveGatewayBudgetInput,
  CreateGatewayBudgetInput,
  GatewayBudgetDetail,
  GatewayBudgetBreachAction,
  GatewayBudgetHealth,
  GatewayBudgetListWithHealth,
  GatewayBudgetPageWithHealth,
  GatewayBudgetPageInput,
  GatewayBudgetResolutionTarget,
  GatewayBudgetResource,
  GatewayBudgetScopeTarget,
  GatewayResolvedBudget,
  ResetGatewayBudgetInput,
  UpdateGatewayBudgetInput,
  GatewayBudgetWithSeats,
  GatewayBudgetWindow,
  GatewayBudgetScopeType,
  GatewayBudgetCheckInput,
  GatewayBudgetCheckResult,
} from "@langwatch/gateway-contract";
import type { ProjectIdentity } from "@langwatch/project-contract";
import type { Instant } from "@langwatch/time";

import type { VirtualKeyOwnership } from "../rules/gateway-personal-key.rules.ts";

export type ArchiveBudgetInput = ArchiveGatewayBudgetInput;
export type BudgetCheckInput = GatewayBudgetCheckInput;
export type BudgetCheckResult = GatewayBudgetCheckResult;
/**
 * The detail as read, before the caller's view is applied: each ledger row says whose key it ran
 * on (null for a key gone), and a key's budget or an end-user cap says whose key its scope names.
 */
export type BudgetDetail = Omit<GatewayBudgetDetail, "recentLedger"> & {
  recentLedger: (GatewayBudgetDetail["recentLedger"][number] & {
    keyOwner: VirtualKeyOwnership | null;
  })[];
  scopeKeyOwner: VirtualKeyOwnership | null;
};
/** What decides whether a budget is one person's: its scope, and whose key its scope id names. */
export type BudgetScopeOwnership = {
  scopeType: GatewayBudgetScopeType;
  scopeId: string;
  scopeKeyOwner: VirtualKeyOwnership | null;
};
/** A budget's id and the scope that decides whether it is one person's. */
export type ScopedBudget = Pick<BudgetScopeOwnership, "scopeType" | "scopeId"> & { id: string };
/** Newest ledger rows a detail reads, so enough remain once a caller's view hides some. */
export const RECENT_LEDGER_READ_LIMIT = 200;
export type BudgetHealth = GatewayBudgetHealth;
export type BudgetListWithHealth = GatewayBudgetListWithHealth;
export type BudgetPageWithHealth = GatewayBudgetPageWithHealth;
export type CreateBudgetInput = CreateGatewayBudgetInput;
export type UpdateBudgetInput = UpdateGatewayBudgetInput;

type GatewayProjectBudgetScopeInput = {
  organizationId: string;
  teamId: string;
  projectId: string;
};
export type GatewayKeyReachCandidate = {
  organizationId: string;
  scopedTeamIds: string[];
  traceProjectId: string | null;
  virtualKeyId: string;
  principalUserId: string | null;
  groupIds: string[];
};

/** A key's reach facts before the organization feature has named its principal's groups. */
export type GatewayKeyReachRow = Omit<GatewayKeyReachCandidate, "groupIds">;

export type ScopeReach = {
  reachable: boolean;
  reachableProjectIds: string[];
  activeKeyCount: number;
};

export type GatewayBudgetScopeReach = {
  budgetId: string;
  reachable: boolean;
  reachableProjectIds: string[];
};

export type GatewayBudgetScope = {
  scopeType:
    | "ORGANIZATION"
    | "TEAM"
    | "PROJECT"
    | "VIRTUAL_KEY"
    | "PRINCIPAL"
    | "GROUP"
    | "ATTRIBUTED_USER";
  scopeId: string;
};

export type GatewayOrganizationBudgetReadInput = {
  organizationId: string;
  tenantIds: string[];
};

export type GatewayProjectBudgetReadInput = GatewayProjectBudgetScopeInput & {
  tenantIds: string[];
};

export type GatewayBudgetReadInput = GatewayOrganizationBudgetReadInput & {
  id: string;
};

export type GatewayBudgetCheckReadInput = BudgetCheckInput & {
  tenantIds: string[];
  /** The groups the organization feature says the principal belongs to; empty without one. */
  memberGroupIds: string[];
};

/** A resolution target plus the principal's group ids, which the organization feature owns. */
export type GatewayBudgetResolutionRead = GatewayBudgetResolutionTarget & {
  memberGroupIds: string[];
};

export type GatewayVirtualKeyProjectScope = {
  virtualKeyId: string;
  projectId: string;
};

/**
 * One attributed-user budget template, with exactly the fields the end-user
 * cap reader needs — spelled portably so the port carries no generated row
 * type across the repository boundary.
 */
export type AttributedUserBudgetTemplate = {
  id: string;
  scopeType: GatewayBudgetScopeType;
  scopeId: string;
  providerKey: string | null;
  window: GatewayBudgetWindow;
  onBreach: GatewayBudgetBreachAction;
  /** Decimal-like: the money adapters read it through `toString()`. */
  limitUsd: { toString(): string };
  currentPeriodStartedAt: Instant;
  resetsAt: Instant;
  lastResetAt: Instant | null;
  cycleAnchorAt: Instant | null;
  timezone: string | null;
};

/** When one budget's bucket last rolled over. */
export type BucketBoundaryRow = {
  budgetId: string;
  bucketScopeId: string;
  periodStartedAt: Instant | null;
};

export abstract class GatewayBudgetRepository {
  abstract check(input: GatewayBudgetCheckReadInput): Promise<BudgetCheckResult>;
  abstract findAll(input: GatewayOrganizationBudgetReadInput): Promise<GatewayBudgetWithSeats[]>;
  abstract findForProject(input: GatewayProjectBudgetReadInput): Promise<GatewayBudgetWithSeats[]>;
  abstract findWithHealth(input: GatewayOrganizationBudgetReadInput): Promise<BudgetListWithHealth>;
  abstract findPageWithHealth(
    input: GatewayBudgetPageInput & GatewayOrganizationBudgetReadInput,
  ): Promise<BudgetPageWithHealth>;
  abstract findForProjectWithHealth(
    input: GatewayProjectBudgetReadInput,
  ): Promise<BudgetListWithHealth>;
  abstract findById(input: GatewayBudgetReadInput): Promise<GatewayBudgetWithSeats | null>;
  abstract findHealthById(input: GatewayBudgetReadInput): Promise<BudgetHealth | null>;
  abstract findDetailById(input: GatewayBudgetReadInput): Promise<BudgetDetail | null>;
  /** The detail's newest ledger rows read again, none through `excludingVirtualKeyIds`. */
  abstract findRecentLedger(
    input: GatewayBudgetReadInput & { excludingVirtualKeyIds: readonly string[] },
  ): Promise<BudgetDetail["recentLedger"]>;
  /** Archived budgets included; throws GatewayBudgetNotFoundError for an id the org lacks. */
  abstract getScopeOwnership(input: {
    id: string;
    organizationId: string;
  }): Promise<BudgetScopeOwnership>;
  /** Whose key a budget's scope would name; null when the organization lacks it. */
  abstract findScopeKeyOwnership(input: {
    virtualKeyId: string;
    organizationId: string;
  }): Promise<VirtualKeyOwnership | null>;
  /** As findScopeKeyOwnership for many keys; a key the organization lacks is absent. */
  abstract findScopeKeyOwnerships(input: {
    virtualKeyIds: readonly string[];
    organizationId: string;
  }): Promise<ReadonlyMap<string, VirtualKeyOwnership>>;
  /** Every key the organization holds, revoked and disabled included, by id. */
  abstract findOrganizationKeyOwnerships(input: {
    organizationId: string;
  }): Promise<ReadonlyMap<string, VirtualKeyOwnership>>;
  /** Every budget scoped to a member or a key, archived included: those that may be personal. */
  abstract findPersonalScopeBudgets(input: { organizationId: string }): Promise<ScopedBudget[]>;
  abstract findScopeReachCandidates(organizationId: string): Promise<GatewayKeyReachRow[]>;
  /** Refuses a request-supplied scope id naming anything outside the budget's organization. */
  abstract assertScopeWithinOrganization(input: CreateBudgetInput): Promise<void>;
  abstract create(input: CreateBudgetInput): Promise<GatewayBudgetResource>;
  abstract update(input: UpdateBudgetInput): Promise<GatewayBudgetResource>;
  abstract archive(input: ArchiveBudgetInput): Promise<GatewayBudgetResource>;
  abstract reset(input: ResetGatewayBudgetInput): Promise<GatewayBudgetResource>;
  abstract resolveApplicableBudgets(
    input: GatewayBudgetResolutionRead,
  ): Promise<GatewayResolvedBudget[]>;
  abstract resolveScopeTargets(input: {
    budgets: { scopeType: string; scopeId: string }[];
    organizationId: string | null;
    projects: ProjectIdentity[];
    virtualKeyProjectScopes: GatewayVirtualKeyProjectScope[];
  }): Promise<Map<string, GatewayBudgetScopeTarget>>;
  /**
   * The attributed-user budget templates an end user's caps read from, and
   * the bucket boundaries for when each period started. Two reads, not one
   * join: boundaries key by budget AND bucket scope, which only the caller knows.
   */
  abstract findAttributedUserTemplates(input: {
    organizationId: string;
    virtualKeyId?: string;
  }): Promise<AttributedUserBudgetTemplate[]>;
  abstract findBucketBoundaries(input: {
    organizationId: string;
    budgetIds: string[];
  }): Promise<BucketBoundaryRow[]>;

  abstract findVirtualKeyProjectScopes(input: {
    organizationId: string | null;
    virtualKeyIds: string[];
  }): Promise<GatewayVirtualKeyProjectScope[]>;
}
