/**
 * @see ADR-021 (scopeType+scopeId is the single inline source of truth)
 * Business logic for GatewayBudget CRUD and the pre-request check the Go gateway calls.
 * Every budget row belongs to exactly one organization.
 */

import {
  serializeRowForAudit,
  computeBudgetPeriodFloorMs,
  attributedUserBucketScopeId,
  bucketScopeIdFor,
  budgetAppliesToProvider,
  GatewayWindow,
  GatewayBudgetCycleAnchorInvalidError,
  type GatewayBudgetPageInput,
  type GatewayBudget as GatewayBudgetRow,
  type GatewayBudgetResource,
  type GatewayBudgetScopeTarget,
  type GatewayResolvedBudget,
  GatewayBudgetNotFoundError,
  GatewayGroupBudgetUnsupportedError,
  GatewayScopeOrgMismatchError,
  translateExternalIdConflict,
  VirtualKeyNotFoundError,
  usdToNanoUsd,
  identityPatchData,
  type ResourceMetadata,
} from "@langwatch/gateway-contract";
import { createLogger } from "@langwatch/observability";
import type {
  GatewayBudget,
  GatewayBudgetWindow,
  PrismaClient,
} from "@langwatch/prisma-client/generated";
import { Prisma } from "@langwatch/prisma-client/generated";
import type { ProjectIdentity } from "@langwatch/project-contract";
import { type Instant, fromDate, nowInstant, toDate } from "@langwatch/time";

import { scopeNamesKey, type VirtualKeyOwnership } from "../../rules/gateway-personal-key.rules.ts";
import { keysetAfter } from "../../rules/gateway-wire-pagination.rules.ts";
import type {
  BudgetBucketBoundary,
  GatewayBudgetSpendRepository,
} from "../gateway-budget-spend.repository.ts";
import {
  type GatewayBudgetScopeReach,
  GatewayBudgetRepository,
  type AttributedUserBudgetTemplate,
  type BucketBoundaryRow,
  type BudgetScopeOwnership,
  type GatewayBudgetCheckReadInput,
  type GatewayBudgetReadInput,
  type GatewayKeyReachRow,
  type GatewayBudgetResolutionRead,
  type GatewayOrganizationBudgetReadInput,
  type GatewayProjectBudgetReadInput,
  type GatewayVirtualKeyProjectScope,
  type ScopedBudget,
  RECENT_LEDGER_READ_LIMIT,
} from "../gateway-budget.repository.ts";
import { PrismaGatewayAuditRepository } from "./prisma.gateway-audit.repository.ts";
import { PrismaGatewayBudgetResolutionRepository } from "./prisma.gateway-budget-resolution.repository.ts";
import { PrismaGatewayBudgetScopeReachRepository } from "./prisma.gateway-budget-scope-reach.repository.ts";
import {
  type BudgetScopeTargetInfo,
  PrismaGatewayBudgetScopeTargetRepository,
} from "./prisma.gateway-budget-scope-target.repository.ts";
import { PrismaGatewayChangeEventsRepository } from "./prisma.gateway-change-event.repository.ts";

const logger = createLogger("langwatch:gateway:budget-service");

/**
 * Per-person standing for a fanned-out (ATTRIBUTED_USER) budget: how many end users this
 * period, and how many are over cap. Every other scope leaves both fields absent.
 */
type GatewayBudgetWithSeats = GatewayBudgetResource & {
  /**
   * Current-period spend as the ledger's nano-USD integer. spentUsd on the same row is this
   * rendered, so a consumer publishing an integer takes it from here rather than re-deriving
   * from decimals, which can't recover digits the decimal never had.
   */
  spentNanoUsd?: number;
  /** Distinct end users with spend against this template this period. */
  endUsersSeen?: number;
  /** How many of those are at or over the per-person limit. */
  endUsersOver?: number;
};

type BudgetHealth = {
  budget: GatewayBudgetWithSeats;
  spendAvailable: boolean;
  readAt: Instant;
  unreachableByAnyKey: boolean;
};

type BudgetListWithHealth = {
  budgets: GatewayBudgetWithSeats[];
  /**
   * False when spend could not be totalled. Consumers must say so rather
   * than render the untotalled figure as if it were real spend.
   */
  spendAvailable: boolean;
  /**
   * Instant the spend above was read at. A caller rendering the period beside the figure must
   * resolve it at THIS instant, not the wall clock, or a boundary crossed in between shows the
   * new period next to the old spend.
   */
  readAt: Instant;
  scopeReach: Map<string, GatewayBudgetScopeReach>;
};

type BudgetPageWithHealth = BudgetListWithHealth & { total: number };

type BudgetScope =
  | { kind: "ORGANIZATION"; organizationId: string }
  | { kind: "TEAM"; teamId: string }
  | { kind: "PROJECT"; projectId: string }
  | { kind: "VIRTUAL_KEY"; virtualKeyId: string }
  | { kind: "PRINCIPAL"; principalUserId: string }
  | { kind: "GROUP"; groupId: string }
  // Template: each distinct external end user on the anchor gets the
  // budget's limit per window. The anchor is a virtual key or a project.
  | {
      kind: "ATTRIBUTED_USER";
      anchorVirtualKeyId?: string;
      anchorProjectId?: string;
    };

type CreateBudgetInput = {
  organizationId: string;
  scope: BudgetScope;
  name: string;
  description?: string | null;
  window: GatewayBudgetWindow;
  limitUsd: number | string | Prisma.Decimal;
  onBreach?: "BLOCK" | "WARN";
  timezone?: string | null;
  /**
   * ModelProvider row id the budget counts and constrains. Null (the
   * default) counts every provider. Orthogonal to the scope target, which
   * is what makes the full target x provider matrix expressible.
   */
  providerKey?: string | null;
  /** The caller's own id for this budget; must be free within the org. */
  externalId?: string | null;
  /** Customer-owned bookkeeping. Never read by the gateway. */
  metadata?: ResourceMetadata;
  /**
   * Phases a cyclic window off this instant instead of the calendar (e.g. a MONTH anchored
   * 17th 09:00 UTC rolls every 17th 09:00 UTC). Null (default) keeps calendar alignment.
   * Rejected on TOTAL and MANUAL, which don't cycle.
   */
  cycleAnchorAt?: Instant | null;
  /**
   * Keeps a budget no active key can reach, instead of refusing it.
   * Provisioning ahead of the keys that will use it is legitimate; the
   * refusal is a guardrail, not a prohibition.
   */
  allowUnreachable?: boolean;
  actorUserId: string;
};

type UpdateBudgetInput = {
  id: string;
  organizationId: string;
  name?: string;
  description?: string | null;
  limitUsd?: number | string | Prisma.Decimal;
  onBreach?: "BLOCK" | "WARN";
  timezone?: string | null;
  /** Undefined leaves it alone; null clears it; a value claims it. */
  externalId?: string | null;
  /** Undefined leaves the stored map alone; a value REPLACES it wholesale. */
  metadata?: ResourceMetadata;
  actorUserId: string;
};

type ArchiveBudgetInput = {
  id: string;
  organizationId: string;
  actorUserId: string;
};

type BudgetDetail = {
  budget: GatewayBudgetWithSeats;
  scopeTarget: BudgetScopeTargetInfo;
  recentLedger: {
    id: string;
    virtualKeyId: string;
    amountUsd: Prisma.Decimal;
    model: string;
    status: "SUCCESS" | "PROVIDER_ERROR" | "BLOCKED_BY_GUARDRAIL" | "CANCELLED";
    occurredAt: Instant;
    virtualKey: { name: string; displayPrefix: string } | null;
    keyOwner: VirtualKeyOwnership | null;
  }[];
  scopeKeyOwner: VirtualKeyOwnership | null;
  /** False when spend could not be totalled, so `spentUsd` is not real spend. */
  spendAvailable: boolean;
  /** True when no active key can produce traffic this budget matches. */
  unreachableByAnyKey: boolean;
};

type BudgetCheckDecision = "allow" | "soft_warn" | "hard_block";

type BudgetCheckResult = {
  decision: BudgetCheckDecision;
  warnings: { scope: string; pctUsed: number; limitUsd: string }[];
  blockReason: string | null;
  blockedBy: {
    budgetId: string;
    scope: string;
    scopeId: string;
    window: string;
    limitUsd: string;
    spentUsd: string;
  }[];
  /**
   * Raw per-scope ledger used by the gateway's `Checker.ApplyLive` to
   * reconcile near-limit cached preview against live DB state (contract §4.4).
   * Includes every applicable budget, not just those in warn/block.
   */
  scopes: {
    scope: string;
    scopeId: string;
    window: string;
    spentUsd: string;
    limitUsd: string;
  }[];
};

/**
 * The client slice the whole budget chain binds to — its own writes plus the
 * audit, change-feed, reach, resolution and scope-target repositories, so the
 * composition adapter can declare this without importing the generated client.
 */
export type GatewayBudgetDatabase = Pick<
  PrismaClient,
  | "$queryRaw"
  | "$transaction"
  | "auditLog"
  | "gatewayBudget"
  | "gatewayBudgetBucketBoundary"
  | "gatewayChangeEvent"
  | "group"
  | "groupMembership"
  | "modelProvider"
  | "organization"
  | "team"
  | "user"
  | "virtualKey"
  | "virtualKeyScope"
>;

export class PrismaGatewayBudgetRepository extends GatewayBudgetRepository {
  private readonly prisma: GatewayBudgetDatabase;
  private readonly changeEvents: PrismaGatewayChangeEventsRepository;
  private readonly auditLog: PrismaGatewayAuditRepository;
  private readonly scopeReach: PrismaGatewayBudgetScopeReachRepository;
  private readonly chRepo?: GatewayBudgetSpendRepository;

  constructor({
    prisma,
    changeEvents = new PrismaGatewayChangeEventsRepository(prisma),
    auditLog = new PrismaGatewayAuditRepository(prisma),
    scopeReach = PrismaGatewayBudgetScopeReachRepository.create(prisma),
    chRepo,
  }: {
    prisma: GatewayBudgetDatabase;
    changeEvents?: PrismaGatewayChangeEventsRepository;
    auditLog?: PrismaGatewayAuditRepository;
    scopeReach?: PrismaGatewayBudgetScopeReachRepository;
    chRepo?: GatewayBudgetSpendRepository;
  }) {
    super();
    this.prisma = prisma;
    this.changeEvents = changeEvents;
    this.auditLog = auditLog;
    this.scopeReach = scopeReach;
    this.chRepo = chRepo;
  }

  static create(
    database: GatewayBudgetDatabase,
    chRepo?: GatewayBudgetSpendRepository,
  ): PrismaGatewayBudgetRepository {
    return new PrismaGatewayBudgetRepository({
      prisma: database,
      changeEvents: new PrismaGatewayChangeEventsRepository(database),
      auditLog: new PrismaGatewayAuditRepository(database),
      scopeReach: PrismaGatewayBudgetScopeReachRepository.create(database),
      chRepo,
    });
  }

  async resolveApplicableBudgets(
    input: GatewayBudgetResolutionRead,
  ): Promise<GatewayResolvedBudget[]> {
    const resolved =
      await PrismaGatewayBudgetResolutionRepository.create().resolveApplicableBudgets({
        client: this.prisma,
        target: input,
      });

    return resolved.map((entry) => ({
      budget: PrismaGatewayBudgetRepository.toGatewayBudgetResource(entry.budget),
      bucketScopeId: entry.bucketScopeId,
      principalUserId: entry.principalUserId,
      groupId: entry.groupId,
      endUserId: entry.endUserId,
    }));
  }

  async resolveScopeTargets({
    budgets,
    organizationId,
    projects,
    virtualKeyProjectScopes,
  }: {
    budgets: { scopeType: string; scopeId: string }[];
    organizationId: string | null;
    projects: ProjectIdentity[];
    virtualKeyProjectScopes: GatewayVirtualKeyProjectScope[];
  }): Promise<Map<string, GatewayBudgetScopeTarget>> {
    const targets =
      await PrismaGatewayBudgetScopeTargetRepository.create().resolveScopeTargetsBatch({
        prisma: this.prisma,
        budgets,
        organizationId,
        projects,
        virtualKeyProjectScopes,
      });

    return new Map(targets);
  }

  findVirtualKeyProjectScopes(input: {
    organizationId: string | null;
    virtualKeyIds: string[];
  }): Promise<GatewayVirtualKeyProjectScope[]> {
    return PrismaGatewayBudgetScopeTargetRepository.create().findVirtualKeyProjectScopes(
      this.prisma,
      input.organizationId,
      input.virtualKeyIds,
    );
  }

  async findAll(input: GatewayOrganizationBudgetReadInput): Promise<GatewayBudgetWithSeats[]> {
    const budgets = await this.prisma.gatewayBudget.findMany({
      where: { organizationId: input.organizationId, archivedAt: null },
      orderBy: [{ scopeType: "asc" }, { createdAt: "desc" }],
    });
    return this.applyClickHouseSpend(
      budgets.map((row) => PrismaGatewayBudgetRepository.toGatewayBudgetResource(row)),
      input,
    );
  }

  async findForProject(input: GatewayProjectBudgetReadInput): Promise<GatewayBudgetWithSeats[]> {
    const budgets = await this.prisma.gatewayBudget.findMany({
      where: {
        organizationId: input.organizationId,
        archivedAt: null,
        OR: [
          { scopeType: "ORGANIZATION", scopeId: input.organizationId },
          { scopeType: "TEAM", scopeId: input.teamId },
          { scopeType: "PROJECT", scopeId: input.projectId },
        ],
      },
      orderBy: [{ scopeType: "asc" }, { createdAt: "desc" }],
    });
    return this.applyClickHouseSpend(
      budgets.map((row) => PrismaGatewayBudgetRepository.toGatewayBudgetResource(row)),
      input,
    );
  }

  /**
   * Decorates budgets with current-period CH ledger spend (falls back to PG
   * when CH isn't wired). CH is keyed by TenantId = one project, but ORG/TEAM/
   * PRINCIPAL budgets span multiple, so this sums across the whole org.
   */
  private async applyClickHouseSpend(
    budgets: GatewayBudgetResource[],
    input: GatewayOrganizationBudgetReadInput,
  ): Promise<GatewayBudgetWithSeats[]> {
    const { budgets: decorated } = await this.applyClickHouseSpendWithHealth(budgets, input);
    return decorated;
  }

  /**
   * As applyClickHouseSpend, but also reports whether the figures came from the
   * ledger: GatewayBudget.spentUsd has had no writer since the cutover, so a PG
   * fallback must surface spendAvailable: false rather than a confident zero.
   */
  private async applyClickHouseSpendWithHealth(
    budgets: GatewayBudgetResource[],
    input: GatewayOrganizationBudgetReadInput,
  ): Promise<{
    budgets: GatewayBudgetWithSeats[];
    spendAvailable: boolean;
    readAt: Instant;
  }> {
    // One instant for every read below, so the per-person breakdown cannot
    // land in a later period than the totals it sits beside, and so the
    // period a caller reports is the one the figure was summed in.
    const now = nowInstant();
    if (budgets.length === 0) {
      return { budgets, spendAvailable: true, readAt: now };
    }
    if (!this.chRepo) return { budgets, spendAvailable: false, readAt: now };

    const { organizationId, tenantIds } = input;
    // No project means nothing has ever been able to emit a ledger row, so
    // zero is the true total rather than a missing one.
    if (tenantIds.length === 0) {
      return { budgets, spendAvailable: true, readAt: now };
    }

    const boundariesByBudget = await this.bucketBoundaries(budgets, organizationId);

    let spends;
    let seats: Map<string, { seen: number; over: number }>;
    try {
      spends = await this.chRepo.findSpendForBudgetsAcrossTenants(tenantIds, budgets, now);
      seats = await this.seatStandings({
        budgets,
        tenantIds,
        boundariesByBudget,
        now,
      });
    } catch (error) {
      logger.error(
        { organizationId, budgetCount: budgets.length, error },
        "failed to read gateway budget spend totals",
      );
      return { budgets, spendAvailable: false, readAt: now };
    }

    const spendByBudget = new Map(spends.map((s) => [s.budgetId, s]));
    return {
      spendAvailable: true,
      readAt: now,
      budgets: budgets.map((b) => {
        const ch = spendByBudget.get(b.id);
        const seat = seats.get(b.id);
        const withSeats: GatewayBudgetWithSeats = seat
          ? { ...b, endUsersSeen: seat.seen, endUsersOver: seat.over }
          : b;
        if (ch === undefined) return withSeats;
        return {
          ...withSeats,
          spentNanoUsd: ch.spentNanoUsd,
          spentUsd: new Prisma.Decimal(ch.spentUsd),
        };
      }),
    };
  }

  /**
   * Per-bucket period boundaries for every per-person template in the set,
   * batch-loaded so the spend read stays one round-trip per template.
   */
  async findAttributedUserTemplates({
    organizationId,
    virtualKeyId,
  }: {
    organizationId: string;
    virtualKeyId?: string;
  }): Promise<AttributedUserBudgetTemplate[]> {
    const rows = await this.prisma.gatewayBudget.findMany({
      where: {
        organizationId,
        scopeType: "ATTRIBUTED_USER",
        archivedAt: null,
        ...(virtualKeyId ? { scopeId: virtualKeyId } : {}),
      },
      select: {
        id: true,
        scopeType: true,
        scopeId: true,
        providerKey: true,
        window: true,
        onBreach: true,
        limitUsd: true,
        currentPeriodStartedAt: true,
        resetsAt: true,
        lastResetAt: true,
        cycleAnchorAt: true,
        timezone: true,
      },
    });
    return rows.map((row) => ({
      ...row,
      currentPeriodStartedAt: fromDate(row.currentPeriodStartedAt),
      resetsAt: fromDate(row.resetsAt),
      lastResetAt: row.lastResetAt ? fromDate(row.lastResetAt) : null,
      cycleAnchorAt: row.cycleAnchorAt ? fromDate(row.cycleAnchorAt) : null,
    }));
  }

  async findBucketBoundaries({
    organizationId,
    budgetIds,
  }: {
    organizationId: string;
    budgetIds: string[];
  }): Promise<BucketBoundaryRow[]> {
    if (budgetIds.length === 0) return [];

    const rows = await this.prisma.gatewayBudgetBucketBoundary.findMany({
      where: { organizationId, budgetId: { in: budgetIds } },
      select: { budgetId: true, bucketScopeId: true, periodStartedAt: true },
    });
    return rows.map((row) => ({
      budgetId: row.budgetId,
      bucketScopeId: row.bucketScopeId,
      periodStartedAt: row.periodStartedAt ? fromDate(row.periodStartedAt) : null,
    }));
  }

  private async bucketBoundaries(
    budgets: GatewayBudgetResource[],
    organizationId: string,
  ): Promise<Map<string, BudgetBucketBoundary[]>> {
    const templateIds = budgets.filter((b) => b.scopeType === "ATTRIBUTED_USER").map((b) => b.id);
    const byBudget = new Map<string, BudgetBucketBoundary[]>();
    if (templateIds.length === 0) return byBudget;

    const rows = await this.prisma.gatewayBudgetBucketBoundary.findMany({
      where: { organizationId, budgetId: { in: templateIds } },
      select: { budgetId: true, bucketScopeId: true, periodStartedAt: true },
    });
    for (const row of rows) {
      const list = byBudget.get(row.budgetId) ?? [];
      list.push({
        bucketScopeId: row.bucketScopeId,
        periodStartedAt: fromDate(row.periodStartedAt),
      });
      byBudget.set(row.budgetId, list);
    }
    return byBudget;
  }

  /**
   * How many people each per-person template watches, and how many are over their own cap.
   * Over-cap is >=, the same comparator the gateway refuses a request on, so a seat the list
   * calls over is one actually being stopped.
   */
  private async seatStandings(args: {
    budgets: GatewayBudgetResource[];
    tenantIds: string[];
    boundariesByBudget: Map<string, BudgetBucketBoundary[]>;
    now: Instant;
  }): Promise<Map<string, { seen: number; over: number }>> {
    const out = new Map<string, { seen: number; over: number }>();
    if (!this.chRepo) return out;

    for (const budget of args.budgets) {
      if (budget.scopeType !== "ATTRIBUTED_USER") continue;
      const buckets = await this.chRepo.findBucketSpendBreakdownForBudget({
        budget,
        tenantIds: args.tenantIds,
        boundaries: args.boundariesByBudget.get(budget.id) ?? [],
        now: args.now,
      });
      // Compared as integers, in the unit both sides are exact in. A seat
      // one nano-USD under its cap is under it, and a float comparison at
      // these magnitudes is what decides that wrongly.
      const limitNanoUsd = usdToNanoUsd(budget.limitUsd);
      out.set(budget.id, {
        seen: buckets.length,
        over: buckets.filter((b) => BigInt(b.spentNanoUsd) >= limitNanoUsd).length,
      });
    }
    return out;
  }

  /**
   * Budgets for the organization's list view, with the two health signals
   * the view cannot render honestly without: whether spend could be totalled
   * at all, and which budgets no active key can ever spend against.
   */
  async findWithHealth(input: GatewayOrganizationBudgetReadInput): Promise<BudgetListWithHealth> {
    const rows = await this.prisma.gatewayBudget.findMany({
      where: { organizationId: input.organizationId, archivedAt: null },
      orderBy: [{ scopeType: "asc" }, { createdAt: "desc" }],
    });
    return this.decorateWithHealth(
      rows.map((row) => PrismaGatewayBudgetRepository.toGatewayBudgetResource(row)),
      input,
    );
  }

  /**
   * One page of the org's budgets, newest first, keyed (createdAt, id). The
   * scope-type filter is pushed into the query, not applied after the page —
   * that would make limit mean "rows examined", silently shorting a caller.
   */
  async findPageWithHealth(
    args: GatewayBudgetPageInput & GatewayOrganizationBudgetReadInput,
  ): Promise<BudgetPageWithHealth> {
    const filter = {
      organizationId: args.organizationId,
      archivedAt: null,
      ...(args.scopeTypes ? { scopeType: { in: args.scopeTypes } } : {}),
      ...(args.externalId !== undefined ? { externalId: args.externalId } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.gatewayBudget.findMany({
        where: {
          ...filter,
          ...(args.cursor
            ? {
                OR: keysetAfter([
                  {
                    name: "createdAt",
                    value: args.cursor.createdAt,
                    direction: "desc",
                  },
                  { name: "id", value: args.cursor.id, direction: "desc" },
                ]),
              }
            : {}),
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: args.limit,
      }),
      this.prisma.gatewayBudget.count({ where: filter }),
    ]);
    const list = await this.decorateWithHealth(
      rows.map((row) => PrismaGatewayBudgetRepository.toGatewayBudgetResource(row)),
      args,
    );
    return { ...list, total };
  }

  /** As findWithHealth, for the budgets that apply to one project. */
  async findForProjectWithHealth(
    input: GatewayProjectBudgetReadInput,
  ): Promise<BudgetListWithHealth> {
    const rows = await this.prisma.gatewayBudget.findMany({
      where: {
        organizationId: input.organizationId,
        archivedAt: null,
        OR: [
          { scopeType: "ORGANIZATION", scopeId: input.organizationId },
          { scopeType: "TEAM", scopeId: input.teamId },
          { scopeType: "PROJECT", scopeId: input.projectId },
        ],
      },
      orderBy: [{ scopeType: "asc" }, { createdAt: "desc" }],
    });
    return this.decorateWithHealth(
      rows.map((row) => PrismaGatewayBudgetRepository.toGatewayBudgetResource(row)),
      input,
    );
  }

  private async decorateWithHealth(
    rows: GatewayBudgetResource[],
    input: GatewayOrganizationBudgetReadInput,
  ): Promise<BudgetListWithHealth> {
    const { budgets, spendAvailable, readAt } = await this.applyClickHouseSpendWithHealth(
      rows,
      input,
    );
    return { budgets, spendAvailable, readAt, scopeReach: new Map() };
  }

  /**
   * One budget in exactly the shape findWithHealth returns rows in, including whether the
   * spend figure is real. Dropping spendAvailable here would render an untotalled spentUsd
   * as real spend — the same confusion the list already refuses to create.
   */
  async findHealthById(input: GatewayBudgetReadInput): Promise<BudgetHealth | null> {
    const row = await this.prisma.gatewayBudget.findFirst({
      where: { id: input.id, organizationId: input.organizationId, archivedAt: null },
    });
    if (!row) return null;
    const resource = PrismaGatewayBudgetRepository.toGatewayBudgetResource(row);
    const { budgets, spendAvailable, readAt, scopeReach } = await this.decorateWithHealth(
      [resource],
      input,
    );
    return {
      budget: budgets[0] ?? resource,
      spendAvailable,
      readAt,
      unreachableByAnyKey: scopeReach.get(row.id)?.reachable === false,
    };
  }

  async findById(input: GatewayBudgetReadInput): Promise<GatewayBudgetWithSeats | null> {
    const stored = await this.tryGetStored(input.id, input.organizationId);
    if (!stored) return null;

    const budget = PrismaGatewayBudgetRepository.toGatewayBudgetResource(stored);
    const [decorated] = await this.applyClickHouseSpend([budget], input);

    return decorated ?? budget;
  }

  private tryGetStored(id: string, organizationId: string): Promise<GatewayBudget | null> {
    return this.prisma.gatewayBudget.findFirst({ where: { id, organizationId } });
  }

  /**
   * Budget plus resolved scope-target label (human-friendly name for the scope FK) and up to
   * RECENT_LEDGER_READ_LIMIT newest ledger entries, which the caller filters and trims to 20 for
   * the detail page; one round-trip per scope kind so the UI doesn't chain queries.
   */
  async findDetailById(input: GatewayBudgetReadInput): Promise<BudgetDetail | null> {
    const row = await this.prisma.gatewayBudget.findFirst({
      where: { id: input.id, organizationId: input.organizationId },
    });
    if (!row) return null;
    const resource = PrismaGatewayBudgetRepository.toGatewayBudgetResource(row);
    const { budgets, spendAvailable, scopeReach } = await this.decorateWithHealth(
      [resource],
      input,
    );
    const budget = budgets[0] ?? resource;

    const scopeTarget: BudgetScopeTargetInfo = {
      kind: budget.scopeType,
      id: budget.scopeId,
      name: budget.scopeId,
      secondary: null,
    };

    const recentLedger = await this.findRecentLedger({ ...input, excludingVirtualKeyIds: [] });
    const scopeKeyOwner = scopeNamesKey(budget)
      ? await this.findScopeKeyOwnership({
          virtualKeyId: budget.scopeId,
          organizationId: input.organizationId,
        })
      : null;

    return {
      budget,
      scopeTarget,
      recentLedger,
      scopeKeyOwner,
      spendAvailable,
      unreachableByAnyKey: scopeReach.get(budget.id)?.reachable === false,
    };
  }

  async findRecentLedger({
    id,
    tenantIds,
    excludingVirtualKeyIds,
  }: GatewayBudgetReadInput & {
    excludingVirtualKeyIds: readonly string[];
  }): Promise<BudgetDetail["recentLedger"]> {
    // ClickHouse ledger events lack key names, so one Prisma read resolves them. The ledger shards
    // on the project a trace landed in and wider budgets accrue across the org's projects, so the
    // read fans out over the utilization read's tenant set; BudgetId keeps narrow scopes exact.
    const events =
      this.chRepo && tenantIds.length > 0
        ? await this.chRepo.recentEventsForBudget({
            tenantIds,
            budgetId: id,
            limit: RECENT_LEDGER_READ_LIMIT,
            excludingVirtualKeyIds,
          })
        : [];
    const vkIds = Array.from(new Set(events.map((e) => e.virtualKeyId)));
    const vks = vkIds.length
      ? await this.prisma.virtualKey.findMany({
          where: { id: { in: vkIds } },
          select: {
            id: true,
            name: true,
            displayPrefix: true,
            principalUserId: true,
            mintedAsPersonal: true,
            createdById: true,
          },
        })
      : [];
    const vkById = new Map(vks.map((v) => [v.id, v]));
    return events.map((e) => {
      const key = vkById.get(e.virtualKeyId);
      return {
        id: e.id,
        virtualKeyId: e.virtualKeyId,
        amountUsd: new Prisma.Decimal(e.amountUsd),
        model: e.model,
        status: e.status,
        occurredAt: e.occurredAt,
        virtualKey: key ? { name: key.name, displayPrefix: key.displayPrefix } : null,
        keyOwner: key
          ? {
              principalUserId: key.principalUserId,
              mintedAsPersonal: key.mintedAsPersonal,
              createdById: key.createdById,
            }
          : null,
      };
    });
  }

  async getScopeOwnership({
    id,
    organizationId,
  }: {
    id: string;
    organizationId: string;
  }): Promise<BudgetScopeOwnership> {
    const budget = await this.tryGetStored(id, organizationId);
    if (!budget) throw new GatewayBudgetNotFoundError();
    const scopeKeyOwner = scopeNamesKey(budget)
      ? await this.findScopeKeyOwnership({ virtualKeyId: budget.scopeId, organizationId })
      : null;
    return { scopeType: budget.scopeType, scopeId: budget.scopeId, scopeKeyOwner };
  }

  findScopeKeyOwnership({
    virtualKeyId,
    organizationId,
  }: {
    virtualKeyId: string;
    organizationId: string;
  }): Promise<VirtualKeyOwnership | null> {
    return this.prisma.virtualKey.findFirst({
      where: { id: virtualKeyId, organizationId },
      select: { principalUserId: true, mintedAsPersonal: true, createdById: true },
    });
  }

  async findScopeKeyOwnerships({
    virtualKeyIds,
    organizationId,
  }: {
    virtualKeyIds: readonly string[];
    organizationId: string;
  }): Promise<ReadonlyMap<string, VirtualKeyOwnership>> {
    if (virtualKeyIds.length === 0) return new Map();
    const keys = await this.prisma.virtualKey.findMany({
      where: { id: { in: [...virtualKeyIds] }, organizationId },
      select: { id: true, principalUserId: true, mintedAsPersonal: true, createdById: true },
    });
    return new Map(keys.map(({ id, ...owner }) => [id, owner]));
  }

  async findOrganizationKeyOwnerships({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<ReadonlyMap<string, VirtualKeyOwnership>> {
    const keys = await this.prisma.virtualKey.findMany({
      where: { organizationId },
      select: { id: true, principalUserId: true, mintedAsPersonal: true, createdById: true },
    });
    return new Map(keys.map(({ id, ...owner }) => [id, owner]));
  }

  findPersonalScopeBudgets({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<ScopedBudget[]> {
    return this.prisma.gatewayBudget.findMany({
      where: { organizationId, scopeType: { in: ["PRINCIPAL", "VIRTUAL_KEY", "ATTRIBUTED_USER"] } },
      select: { id: true, scopeType: true, scopeId: true },
    });
  }

  /**
   * The wire spelling of each reach-checked scope, so the refusal's
   * `meta.scope_type` can only ever be one of the three the documentation
   * lists.
   */
  private static readonly REACH_CHECKED_SCOPE_NAMES = {
    TEAM: "team",
    PROJECT: "project",
    GROUP: "group",
  } as const;

  /**
   * Whether any active key can produce traffic this scope matches. Read apart
   * from the create guard (which only refuses three scopes), since omitting
   * it from create's response would disagree with the very next read.
   */
  findScopeReachCandidates(organizationId: string): Promise<GatewayKeyReachRow[]> {
    return this.scopeReach.findAll(organizationId);
  }

  /** Every request-supplied scope id must name something in the budget's own organization. */
  async assertScopeWithinOrganization(input: CreateBudgetInput): Promise<void> {
    // Cross-org guard for TEAM/PROJECT budgets: the scoped team/project must
    // belong to the budget's organization — the scope id is request-supplied
    // and the Team/Project FK is org-agnostic, so without this a caller could
    // target another tenant's team or project.
    if (input.scope.kind === "TEAM") {
      const team = await this.prisma.team.findFirst({
        where: { id: input.scope.teamId, organizationId: input.organizationId },
        select: { id: true },
      });
      if (!team) {
        throw new GatewayScopeOrgMismatchError("team");
      }
    }
    // Cross-org + product-managed guard for VIRTUAL_KEY budgets: the scope id
    // is request-supplied, and a product-managed VK (purpose != USER, e.g. the
    // Langy VK) isn't the customer's to constrain — a $0.01 BLOCK budget on it
    // would deny every turn. Not-found rather than forbidden, so the response
    // never confirms the id exists.
    if (input.scope.kind === "VIRTUAL_KEY") {
      const vk = await this.prisma.virtualKey.findFirst({
        where: {
          id: input.scope.virtualKeyId,
          organizationId: input.organizationId,
        },
        select: { purpose: true },
      });
      if (vk?.purpose !== "USER") {
        throw new VirtualKeyNotFoundError();
      }
    }

    if (input.scope.kind === "GROUP") {
      // A GROUP budget is one enforcement bucket per member, which only exists
      // on the ClickHouse spend path — without it, check() would enforce each
      // member against the whole group's combined PG spentUsd, a different
      // control than the admin asked for. Refuse rather than create a cap that
      // can't mean what it says. Spec: specs/ai-gateway/gateway-budget-targeting.feature.
      if (!this.chRepo) {
        throw new GatewayGroupBudgetUnsupportedError();
      }
    }

    await this.assertAttributedUserAnchorWithinOrganization(input);
  }

  private async assertAttributedUserAnchorWithinOrganization(
    input: CreateBudgetInput,
  ): Promise<void> {
    if (input.scope.kind === "ATTRIBUTED_USER") {
      const vkAnchor = input.scope.anchorVirtualKeyId;
      const projectAnchor = input.scope.anchorProjectId;
      const anchorCount = Number(Boolean(vkAnchor)) + Number(Boolean(projectAnchor));
      if (anchorCount !== 1) {
        throw new GatewayScopeOrgMismatchError("attributed-user anchor");
      }
      // Cross-org guard on the anchor, mirroring VIRTUAL_KEY / PROJECT.
      if (vkAnchor) {
        const vk = await this.prisma.virtualKey.findFirst({
          where: {
            id: vkAnchor,
            organizationId: input.organizationId,
            purpose: "USER",
          },
          select: { id: true },
        });
        if (!vk) {
          throw new GatewayScopeOrgMismatchError("virtual key");
        }
      }
      // Per-end-user buckets are unbounded-cardinality and only exist on the ClickHouse spend
      // path, so refuse as GROUP does. Checked after the anchor, so an absent anchor key and
      // another member's personal key (refused before this) answer alike.
      if (!this.chRepo) {
        throw new GatewayGroupBudgetUnsupportedError();
      }
    }
  }

  private async assertProviderWithinOrganization(input: CreateBudgetInput): Promise<void> {
    // Provider-filtered budgets reference a ModelProvider row. The id is
    // request-supplied, so pin it to the budget's own organization: a
    // cross-org id would create a filter that can never match this org's
    // dispatches and silently count nothing.
    if (input.providerKey) {
      const provider = await this.prisma.modelProvider.findFirst({
        where: {
          id: input.providerKey,
          organizationId: input.organizationId,
        },
        select: { id: true },
      });
      if (!provider) {
        throw new GatewayScopeOrgMismatchError("model provider");
      }
    }
  }

  async create(input: CreateBudgetInput): Promise<GatewayBudgetResource> {
    // An anchor only means something on a window that rolls. Checked before
    // any lookup, since it needs nothing but the request.
    const cycleAnchorAt = input.cycleAnchorAt ?? null;
    if (cycleAnchorAt && !GatewayWindow.isCyclicWindow(input.window)) {
      throw new GatewayBudgetCycleAnchorInvalidError(input.window.toLowerCase());
    }

    await this.assertScopeWithinOrganization(input);
    await this.assertProviderWithinOrganization(input);

    const resetsAt = GatewayWindow.nextBoundaryFor({
      budget: { window: input.window, cycleAnchorAt, timezone: input.timezone ?? null },
    });
    const projectId = extractScopeProjectId(input.scope);

    const created = await this.prisma
      .$transaction(async (tx) => {
        const row = await tx.gatewayBudget.create({
          data: {
            organizationId: input.organizationId,
            scopeType: input.scope.kind,
            scopeId: scopeIdForScope(input.scope),
            name: input.name,
            description: input.description ?? null,
            window: input.window,
            limitUsd: new Prisma.Decimal(input.limitUsd.toString()),
            onBreach: input.onBreach ?? "BLOCK",
            timezone: input.timezone ?? null,
            providerKey: input.providerKey ?? null,
            externalId: input.externalId ?? null,
            ...identityPatchData({ metadata: input.metadata }),
            cycleAnchorAt: cycleAnchorAt ? toDate(cycleAnchorAt) : null,
            resetsAt: toDate(resetsAt),
            currentPeriodStartedAt: toDate(nowInstant()),
            createdById: input.actorUserId,
          },
        });
        await this.changeEvents.append(
          {
            organizationId: input.organizationId,
            projectId,
            kind: "BUDGET_CREATED",
            budgetId: row.id,
          },
          tx,
        );
        await this.auditLog.append(
          {
            organizationId: input.organizationId,
            projectId,
            actorUserId: input.actorUserId,
            action: "gateway.budget.created",
            targetKind: "budget",
            targetId: row.id,
            after: serializeRowForAudit(row),
          },
          tx,
        );
        return row;
      })
      // As on the virtual-key create: the index decides, so the refusal is
      // read off its violation rather than off a racy pre-flight SELECT.
      .catch((error: unknown) => translateExternalIdConflict(error, "budget", input.externalId));

    return PrismaGatewayBudgetRepository.toGatewayBudgetResource(created);
  }

  async update(input: UpdateBudgetInput): Promise<GatewayBudgetResource> {
    const existing = await this.tryGetStored(input.id, input.organizationId);
    if (!existing) throw new GatewayBudgetNotFoundError();
    const before = serializeRowForAudit(existing);

    return this.prisma
      .$transaction(async (tx) => {
        const updated = await tx.gatewayBudget.update({
          where: { id: input.id },
          data: {
            name: input.name ?? existing.name,
            description: input.description === undefined ? existing.description : input.description,
            limitUsd:
              input.limitUsd !== undefined
                ? new Prisma.Decimal(input.limitUsd.toString())
                : existing.limitUsd,
            onBreach: input.onBreach ?? existing.onBreach,
            timezone: input.timezone === undefined ? existing.timezone : input.timezone,
            ...identityPatchData(input),
          },
        });
        await this.changeEvents.append(
          {
            organizationId: input.organizationId,
            kind: "BUDGET_UPDATED",
            budgetId: updated.id,
          },
          tx,
        );
        await this.auditLog.append(
          {
            organizationId: input.organizationId,
            actorUserId: input.actorUserId,
            action: "gateway.budget.updated",
            targetKind: "budget",
            targetId: updated.id,
            before,
            after: serializeRowForAudit(updated),
          },
          tx,
        );
        return PrismaGatewayBudgetRepository.toGatewayBudgetResource(updated);
      })
      .catch((error: unknown) => translateExternalIdConflict(error, "budget", input.externalId));
  }

  async archive(input: ArchiveBudgetInput): Promise<GatewayBudgetResource> {
    const existing = await this.tryGetStored(input.id, input.organizationId);
    if (!existing) throw new GatewayBudgetNotFoundError();
    const before = serializeRowForAudit(existing);

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.gatewayBudget.update({
        where: { id: input.id },
        data: { archivedAt: toDate(nowInstant()) },
      });
      await this.changeEvents.append(
        {
          organizationId: input.organizationId,
          kind: "BUDGET_DELETED",
          budgetId: updated.id,
        },
        tx,
      );
      await this.auditLog.append(
        {
          organizationId: input.organizationId,
          actorUserId: input.actorUserId,
          action: "gateway.budget.deleted",
          targetKind: "budget",
          targetId: updated.id,
          before,
          after: serializeRowForAudit(updated),
        },
        tx,
      );
      return PrismaGatewayBudgetRepository.toGatewayBudgetResource(updated);
    });
  }

  /**
   * Single-end-user branch of {@link reset}: moves one bucket's boundary on an
   * attributed-user template, audited under the same gateway.budget.reset action carrying
   * the reset bucket. The template's own boundary and every other bucket stay put.
   */
  private async resetAttributedUserBucket(params: {
    existing: GatewayBudget;
    endUserId: string;
    organizationId: string;
    actorUserId: string;
    reason?: string | null;
    before: unknown;
    now: Date;
  }): Promise<void> {
    const { existing, organizationId, before, now } = params;
    if (existing.scopeType !== "ATTRIBUTED_USER") {
      throw new GatewayScopeOrgMismatchError("attributed-user budget");
    }
    const bucketScopeId = bucketScopeIdFor(
      existing,
      attributedUserBucketScopeId(existing.scopeId, params.endUserId),
    );
    await this.prisma.$transaction(async (tx) => {
      await tx.gatewayBudgetBucketBoundary.upsert({
        where: {
          budgetId_bucketScopeId: {
            budgetId: existing.id,
            bucketScopeId,
          },
        },
        create: {
          organizationId,
          budgetId: existing.id,
          bucketScopeId,
          periodStartedAt: now,
        },
        update: { periodStartedAt: now },
      });
      await this.auditLog.append(
        {
          organizationId,
          actorUserId: params.actorUserId,
          action: "gateway.budget.reset",
          targetKind: "budget",
          targetId: existing.id,
          before,
          after: {
            row: serializeRowForAudit(existing),
            resetBucketScopeId: bucketScopeId,
            resetReason: params.reason ?? null,
          },
        },
        tx,
      );
    });
  }

  /**
   * Moves a budget's period boundary to now; NEVER mutates recorded spend
   * (ledger + billing are immutable). Calendar windows truncate the running
   * period, MANUAL stays open until reset; endUserId moves one bucket only.
   */
  async reset(input: {
    id: string;
    organizationId: string;
    actorUserId: string;
    endUserId?: string | null;
    reason?: string | null;
  }): Promise<GatewayBudgetResource> {
    const existing = await this.tryGetStored(input.id, input.organizationId);
    if (!existing) throw new GatewayBudgetNotFoundError();
    const before = serializeRowForAudit(existing);
    const now = toDate(nowInstant());

    if (input.endUserId) {
      await this.resetAttributedUserBucket({
        existing,
        endUserId: input.endUserId,
        organizationId: input.organizationId,
        actorUserId: input.actorUserId,
        reason: input.reason,
        before,
        now,
      });
      return PrismaGatewayBudgetRepository.toGatewayBudgetResource(existing);
    }

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.gatewayBudget.update({
        where: { id: input.id },
        data: {
          currentPeriodStartedAt: now,
          lastResetAt: now,
          // A reset forgives the spend so far; it does not re-phase the
          // cycle, so an anchored budget reports the next boundary on its
          // own schedule rather than one window from this instant.
          resetsAt: toDate(
            GatewayWindow.nextBoundaryFor({
              budget: {
                window: existing.window,
                cycleAnchorAt: existing.cycleAnchorAt ? fromDate(existing.cycleAnchorAt) : null,
                timezone: existing.timezone,
              },
              now: fromDate(now),
            }),
          ),
          // The current-period figure the bundle reads; the period just
          // restarted, so it is zero by definition. Ledger rows untouched.
          spentUsd: new Prisma.Decimal(0),
        },
      });
      // Anchor-wide reset clears any per-bucket boundaries: the whole
      // template starts a fresh period, including buckets that had their
      // own single-user resets inside the old one.
      await tx.gatewayBudgetBucketBoundary.deleteMany({
        where: { organizationId: input.organizationId, budgetId: existing.id },
      });
      await this.changeEvents.append(
        {
          organizationId: input.organizationId,
          kind: "BUDGET_UPDATED",
          budgetId: updated.id,
        },
        tx,
      );
      await this.auditLog.append(
        {
          organizationId: input.organizationId,
          actorUserId: input.actorUserId,
          action: "gateway.budget.reset",
          targetKind: "budget",
          targetId: updated.id,
          before,
          after: {
            row: serializeRowForAudit(updated),
            resetReason: input.reason ?? null,
          },
        },
        tx,
      );
      return PrismaGatewayBudgetRepository.toGatewayBudgetResource(updated);
    });
  }

  /**
   * Pre-request projective check: given `projected_cost_usd` would any
   * applicable scope breach? Does NOT mutate spend — that happens in the
   * post-response debit path (contract §4.5).
   */
  async check(input: GatewayBudgetCheckReadInput): Promise<BudgetCheckResult> {
    const projected = new Prisma.Decimal(input.projectedCostUsd.toString());

    // Same resolver the bundle and the debits process use, so what
    // enforces here is exactly what the key was told applies to it.
    const resolved = (
      await PrismaGatewayBudgetResolutionRepository.create().resolveApplicableBudgets({
        client: this.prisma,
        target: {
          organizationId: input.organizationId,
          teamId: input.teamId,
          projectId: input.projectId,
          virtualKeyId: input.virtualKeyId,
          principalUserId: input.principalUserId,
          endUserId: input.endUserId,
          memberGroupIds: input.memberGroupIds,
        },
      })
    ).filter((r) => budgetAppliesToProvider(r.budget, input.providerKey));
    const applicable = resolved.map((r) => r.budget);

    // Prefers ClickHouse spend (debit ledger) when wired, else PG spentUsd. CH
    // rolls up by (budget, period) so it self-resets; PG needs shouldResetBudget
    // since it accumulates. ORG/TEAM/PRINCIPAL budgets fan out across every
    // project in the org, not just the resolved trace project (mirrors
    // materialiser's loadCurrentSpend).
    const chSpendByBudgetId = this.chRepo
      ? await (async () => {
          const tenantIds = input.tenantIds;
          if (tenantIds.length === 0) return new Map<string, string>();
          const spends = await this.chRepo!.findSpendForBudgetsAcrossTenants(
            tenantIds,
            resolved.map((r) => ({
              budgetId: r.budget.id,
              scope: r.budget.scopeType,
              scopeId: r.bucketScopeId,
              window: r.budget.window,
              match: "exact" as const,
              // The same floor the materialiser bakes into the bundle. A
              // MANUAL window has no calendar period to fall back on, so
              // without it this read totals the budget's whole lifetime and
              // decides against a number the gateway never enforces on.
              periodFloorMs: computeBudgetPeriodFloorMs(budgetPeriodOf(r.budget)),
            })),
          );
          return new Map(spends.map((s) => [s.budgetId, s.spentUsd] as const));
        })()
      : null;

    const now = nowInstant();
    const warnings: BudgetCheckResult["warnings"] = [];
    const blockedBy: BudgetCheckResult["blockedBy"] = [];
    const scopes: BudgetCheckResult["scopes"] = [];
    let blockReason: string | null = null;

    for (const budget of applicable) {
      const periodHasRolled = GatewayWindow.shouldResetBudget(
        budget.window,
        fromDate(budget.resetsAt),
        now,
      );
      const storedSpent = periodHasRolled ? new Prisma.Decimal(0) : budget.spentUsd;
      const effectiveSpent = chSpendByBudgetId
        ? new Prisma.Decimal(chSpendByBudgetId.get(budget.id) ?? "0")
        : storedSpent;

      scopes.push({
        scope: budget.scopeType.toLowerCase(),
        scopeId: budget.scopeId,
        window: budget.window.toLowerCase(),
        spentUsd: effectiveSpent.toFixed(6),
        limitUsd: budget.limitUsd.toFixed(6),
      });

      const standing = budgetStandingAfter({ budget, effectiveSpent, projected });
      if (standing.kind === "blocked") {
        blockedBy.push(standing.line);
        blockReason = blockReason ?? standing.reason;
      } else if (standing.kind === "warned") {
        warnings.push(standing.warning);
      }
    }

    const decision: BudgetCheckDecision =
      blockedBy.length > 0 ? "hard_block" : warningDecisionOf(warnings);

    return { decision, warnings, blockReason, blockedBy, scopes };
  }

  static toGatewayBudgetRow(budget: GatewayBudget): GatewayBudgetRow {
    return {
      ...budget,
      currentPeriodStartedAt: fromDate(budget.currentPeriodStartedAt),
      resetsAt: fromDate(budget.resetsAt),
      lastResetAt: budget.lastResetAt ? fromDate(budget.lastResetAt) : null,
      cycleAnchorAt: budget.cycleAnchorAt ? fromDate(budget.cycleAnchorAt) : null,
      archivedAt: budget.archivedAt ? fromDate(budget.archivedAt) : null,
      createdAt: fromDate(budget.createdAt),
      updatedAt: fromDate(budget.updatedAt),
    };
  }

  static toGatewayBudgetResource(budget: GatewayBudget): GatewayBudgetResource {
    return {
      id: budget.id,
      organizationId: budget.organizationId,
      scopeType: budget.scopeType,
      scopeId: budget.scopeId,
      providerKey: budget.providerKey,
      name: budget.name,
      description: budget.description,
      window: budget.window,
      limitUsd: budget.limitUsd,
      onBreach: budget.onBreach,
      timezone: budget.timezone,
      externalId: budget.externalId,
      metadata: budget.metadata,
      spentUsd: budget.spentUsd,
      currentPeriodStartedAt: fromDate(budget.currentPeriodStartedAt),
      resetsAt: fromDate(budget.resetsAt),
      lastResetAt: budget.lastResetAt ? fromDate(budget.lastResetAt) : null,
      cycleAnchorAt: budget.cycleAnchorAt ? fromDate(budget.cycleAnchorAt) : null,
      archivedAt: budget.archivedAt ? fromDate(budget.archivedAt) : null,
      createdAt: fromDate(budget.createdAt),
      updatedAt: fromDate(budget.updatedAt),
      createdById: budget.createdById,
      managedByVirtualKeyId: budget.managedByVirtualKeyId,
    };
  }
}

/** The temporal half of a stored row, as instants, for the window math. */
function budgetPeriodOf(budget: GatewayBudget): {
  window: GatewayBudget["window"];
  currentPeriodStartedAt: Instant;
  lastResetAt: Instant | null;
  cycleAnchorAt: Instant | null;
  timezone: string | null;
} {
  return {
    window: budget.window,
    timezone: budget.timezone,
    currentPeriodStartedAt: fromDate(budget.currentPeriodStartedAt),
    lastResetAt: budget.lastResetAt ? fromDate(budget.lastResetAt) : null,
    cycleAnchorAt: budget.cycleAnchorAt ? fromDate(budget.cycleAnchorAt) : null,
  };
}

// The inline scopeId discriminator for a scope. Post-ADR-021 collapse this
// is the only stored representation of the target; the typed FK columns it
// used to mirror are gone.
function scopeIdForScope(scope: BudgetScope): string {
  switch (scope.kind) {
    case "ORGANIZATION":
      return scope.organizationId;
    case "TEAM":
      return scope.teamId;
    case "PROJECT":
      return scope.projectId;
    case "VIRTUAL_KEY":
      return scope.virtualKeyId;
    case "PRINCIPAL":
      return scope.principalUserId;
    case "GROUP":
      return scope.groupId;
    case "ATTRIBUTED_USER":
      // The stored target is the ANCHOR the template applies to.
      return scope.anchorVirtualKeyId ?? scope.anchorProjectId ?? "";
  }
}

function extractScopeProjectId(scope: BudgetScope): string | null {
  return scope.kind === "PROJECT" ? scope.projectId : null;
}

/** Where a budget stands once the projected cost lands on its effective spend. */
function budgetStandingAfter({
  budget,
  effectiveSpent,
  projected,
}: {
  budget: GatewayBudget;
  effectiveSpent: Prisma.Decimal;
  projected: Prisma.Decimal;
}):
  | { kind: "blocked"; line: BudgetCheckResult["blockedBy"][number]; reason: string }
  | { kind: "warned"; warning: BudgetCheckResult["warnings"][number] }
  | { kind: "clear" } {
  const projectedTotal = effectiveSpent.plus(projected);
  const pctUsed = percentUsed(projectedTotal, budget.limitUsd);
  const warning = {
    scope: budget.scopeType.toLowerCase(),
    pctUsed,
    limitUsd: budget.limitUsd.toString(),
  };
  if (projectedTotal.greaterThanOrEqualTo(budget.limitUsd)) {
    if (budget.onBreach !== "BLOCK") return { kind: "warned", warning };
    return {
      kind: "blocked",
      line: lineFor(budget, effectiveSpent),
      reason: `Budget exceeded for scope=${budget.scopeType.toLowerCase()} window=${budget.window.toLowerCase()}`,
    };
  }
  if (pctUsed >= 80 && budget.onBreach === "BLOCK") return { kind: "warned", warning };
  return { kind: "clear" };
}

// Builds a blockedBy line for a breached budget. effectiveSpent is the
// CH-rollup figure, authoritative post-cutover; b.spentUsd (legacy Prisma
// column) stopped being maintained at the ledger cutover, so reading it
// here would report stale numbers even though the BLOCK decision is
// correct. Must match what scopes[] reports, since UI/errors show it to the user.
function lineFor(
  b: GatewayBudget,
  effectiveSpent: Prisma.Decimal,
): BudgetCheckResult["blockedBy"][number] {
  return {
    budgetId: b.id,
    scope: b.scopeType.toLowerCase(),
    scopeId: b.scopeId,
    window: b.window.toLowerCase(),
    limitUsd: b.limitUsd.toString(),
    spentUsd: effectiveSpent.toFixed(6),
  };
}

function percentUsed(spent: Prisma.Decimal, limit: Prisma.Decimal): number {
  if (limit.isZero()) return 100;
  return Number(spent.div(limit).times(100).toDecimalPlaces(2));
}

function warningDecisionOf(warnings: BudgetCheckResult["warnings"]): BudgetCheckDecision {
  return warnings.length > 0 ? "soft_warn" : "allow";
}
