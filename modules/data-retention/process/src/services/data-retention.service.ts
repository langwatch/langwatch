import {
  idIndexRetentionRaiseInputSchema,
  ScopeTargetNotFoundError,
  platformDefaultRetentionDaysSchema,
  resolveRetention,
  resolveScopeChain,
  retentionDaysInputSchema,
  retroactiveRetentionUpdateInputSchema,
  type IdIndexRetentionRaiseInput,
  type KillRetroactiveMutationInput,
  type ResolvedRetention,
  type RetentionCategory,
  type RetentionPolicy,
  type ScopeAssignment,
  type PinnedTrace,
  type PinTraceInput,
  type RetroactiveMutationProgress,
  type RetroactiveMutationProjectInput,
  type RetroactiveRetentionUpdateInput,
  pinTraceInputSchema,
  type UnpinTraceInput,
  unpinTraceInputSchema,
} from "@langwatch/data-retention-contract";
import { createLogger, type Logger } from "@langwatch/observability";
import {
  AggregateProjectIsReadOnlyError,
  isAggregateProjectKind,
} from "@langwatch/project-contract";

import type { DataRetentionCacheRepository } from "../repositories/data-retention-cache.repository.ts";
import type { DataRetentionProjectScopeRepository } from "../repositories/data-retention-project-scope.repository.ts";
import type { DataRetentionRepository } from "../repositories/data-retention.repository.ts";
import type { PinnedTraceRepository } from "../repositories/pinned-trace.repository.ts";
import type { RetroactiveRetentionRepository } from "../repositories/retroactive-retention.repository.ts";
import {
  lengthensRetention,
  longerRetentionDays,
  sameRetention,
  shortensRetention,
  unknownProjectRetention,
} from "../rules/retention-period.rules.ts";
import type { StorageMeterService } from "./storage-meter.service.ts";

type DataRetentionServiceOptions = Readonly<{
  policies: DataRetentionRepository;
  pins: PinnedTraceRepository;
  /** Where each project sits, read through project's and organization's shares (R40). */
  projectScopes: DataRetentionProjectScopeRepository;
  defaultRetentionDays: number;
  /**
   * The rewrite path. Not nullable: a deployment with no ClickHouse refuses at
   * boot, so by the time this service exists there is a store behind it —
   * answering `[]` for "no backend" let an in-flight rewrite read as finished.
   */
  retroactive: RetroactiveRetentionRepository;
  cache: DataRetentionCacheRepository;
  storageMeter: StorageMeterService;
  logger?: Pick<Logger, "warn">;
}>;

/** One category's retention as set at one scope of the organization. */
type ScopeRule = Readonly<{
  organizationId: string;
  scope: ScopeAssignment;
  category: RetentionCategory;
  retentionDays: number;
}>;

/** Projects whose placements one retention lookup reads at once. */
const RETENTION_LOOKUP_CHUNK = 1_000;

export class DataRetentionService {
  readonly #logger: Pick<Logger, "warn">;

  static create(options: DataRetentionServiceOptions): DataRetentionService {
    return new DataRetentionService({
      ...options,
      defaultRetentionDays: platformDefaultRetentionDaysSchema.parse(options.defaultRetentionDays),
    });
  }

  private constructor(private readonly options: DataRetentionServiceOptions) {
    this.#logger = options.logger ?? createLogger("langwatch:data-retention");
  }

  /** The days a row with no override in its cascade is kept for. */
  getPlatformDefaultRetentionDays(): number {
    return this.options.defaultRetentionDays;
  }

  async getResolvedForProject(input: { projectId: string }): Promise<ResolvedRetention> {
    const cached = await this.options.cache.get(input.projectId);
    if (cached.kind === "hit") {
      return cached.value;
    }

    // A project with no row (deleted, or not yet visible) is never cached, so a job for it
    // neither retries forever nor keeps this answer once the row exists.
    const context = await this.findProjectContext(input.projectId);
    if (!context) {
      this.#logger.warn({ projectId: input.projectId }, "no project row, its rows are kept long");
      return unknownProjectRetention(this.options.defaultRetentionDays);
    }
    const chain = resolveScopeChain(context);
    const resolved = resolveRetention({
      rows: await this.options.policies.findForProjectChain({
        organizationId: context.organizationId,
        scopes: chain,
      }),
      chain,
      defaultRetentionDays: this.options.defaultRetentionDays,
    });
    await this.options.cache.set(input.projectId, resolved);

    return resolved;
  }

  async getRetentionDays(input: {
    projectId: string;
    category: RetentionCategory;
  }): Promise<number> {
    const retention = await this.getResolvedForProject({ projectId: input.projectId });
    return retention[input.category];
  }

  /** Refuses a target that does not sit in `organizationId`, as its row places it. */
  async assertScopeInOrganization(input: {
    organizationId: string;
    scope: ScopeAssignment;
  }): Promise<void> {
    if (!(await this.findScopeChain(input))) {
      throw new ScopeTargetNotFoundError("Scope target not found.");
    }
  }

  /** The organisation the target's own row places it in; refuses a target no row places. */
  async getScopeOrganizationId({ scope }: { scope: ScopeAssignment }): Promise<string> {
    if (scope.scopeType === "ORGANIZATION") {
      return scope.scopeId;
    }
    const organizationId =
      scope.scopeType === "TEAM"
        ? await this.options.projectScopes.findTeamOrganizationId({ teamId: scope.scopeId })
        : (await this.findProjectContext(scope.scopeId))?.organizationId;
    if (!organizationId) {
      throw new ScopeTargetNotFoundError("Scope target not found.");
    }

    return organizationId;
  }

  async previewScopeRemoval(input: {
    organizationId: string;
    scope: ScopeAssignment;
  }): Promise<ResolvedRetention> {
    const chain = await this.findScopeChain(input);
    if (!chain) {
      return sameRetention(this.options.defaultRetentionDays);
    }

    const rows = await this.options.policies.findAllInOrganization({
      organizationId: input.organizationId,
    });
    const remaining = rows.filter(
      (row) => !(row.scopeType === input.scope.scopeType && row.scopeId === input.scope.scopeId),
    );

    return resolveRetention({
      rows: remaining,
      chain,
      defaultRetentionDays: this.options.defaultRetentionDays,
    });
  }

  listOrganizationRules(input: { organizationId: string }): Promise<RetentionPolicy[]> {
    return this.options.policies.findAllInOrganization(input);
  }

  async setForScope(input: ScopeRule): Promise<RetentionPolicy> {
    return (await this.saveForScope(input)).policy;
  }

  /**
   * As `setForScope`, also saying whether the save may lengthen what stored rows keep: no rule
   * before, or one keeping fewer days. A raise where it did not is a no-op, so this errs to true.
   * `shortens` compares with what the scope resolved to before, its own rule or inherited.
   */
  async saveForScope(
    input: ScopeRule,
  ): Promise<{ policy: RetentionPolicy; lengthens: boolean; shortens: boolean }> {
    const retentionDays = retentionDaysInputSchema.parse(input.retentionDays);
    await this.assertScopeInOrganization(input);
    const previous = (
      await this.options.policies.findAllInOrganization({ organizationId: input.organizationId })
    ).find(
      (row) =>
        row.scopeType === input.scope.scopeType &&
        row.scopeId === input.scope.scopeId &&
        row.category === input.category,
    );
    const before =
      previous?.retentionDays ?? (await this.previewScopeRemoval(input))[input.category];

    const policy = await this.options.policies.upsertForScope({ ...input, retentionDays });
    await this.invalidateForScope(input);

    return {
      policy,
      lengthens: lengthensRetention({ from: previous?.retentionDays, to: retentionDays }),
      shortens: shortensRetention({ from: before, to: retentionDays }),
    };
  }

  /** Saves the rule only where the scope has none, so one saved at the same moment stays. */
  async fillForScope(input: ScopeRule): Promise<RetentionPolicy> {
    const retentionDays = retentionDaysInputSchema.parse(input.retentionDays);
    await this.assertScopeInOrganization(input);
    const policy = await this.options.policies.createIfAbsentForScope({ ...input, retentionDays });
    await this.invalidateForScope(input);
    return policy;
  }

  async removeForScope(input: {
    organizationId: string;
    scope: ScopeAssignment;
    category: RetentionCategory;
  }): Promise<void> {
    await this.assertScopeInOrganization(input);
    await this.options.policies.deleteForScope({ scope: input.scope, category: input.category });
    await this.invalidateForScope(input);
  }

  async pin(input: PinTraceInput): Promise<PinnedTrace> {
    const parsed = pinTraceInputSchema.parse(input);
    await this.refuseOnAggregate(parsed.projectId);

    return this.options.pins.create({ ...parsed, source: "manual" });
  }

  async unpin(input: UnpinTraceInput): Promise<void> {
    const parsed = unpinTraceInputSchema.parse(input);
    await this.refuseOnAggregate(parsed.projectId);
    await this.options.pins.delete(parsed);
  }

  /**
   * Pins sit under `project:update`, which the door exempts, so the service
   * refuses: an aggregate takes no rows (ADR-177 decision 8).
   */
  private async refuseOnAggregate(projectId: string): Promise<void> {
    const placement = await this.options.projectScopes.findProjectPlacement({ projectId });
    if (isAggregateProjectKind(placement?.kind)) throw new AggregateProjectIsReadOnlyError();
  }

  async autoPin(input: UnpinTraceInput): Promise<PinnedTrace> {
    const parsed = unpinTraceInputSchema.parse(input);

    return this.options.pins.create({ ...parsed, source: "share" });
  }

  async autoUnpin(input: UnpinTraceInput): Promise<void> {
    const parsed = unpinTraceInputSchema.parse(input);
    const keptByHand = await this.options.pins.hasManualPin(parsed);
    if (keptByHand) {
      return;
    }

    await this.options.pins.delete(parsed);
  }

  async isPinned(input: UnpinTraceInput): Promise<boolean> {
    const pin = await this.options.pins.findByProjectAndTrace(unpinTraceInputSchema.parse(input));

    return pin !== null;
  }

  async findPin(input: UnpinTraceInput): Promise<PinnedTrace | null> {
    return this.options.pins.findByProjectAndTrace(unpinTraceInputSchema.parse(input));
  }

  listByProject(input: { projectId: string }): Promise<PinnedTrace[]> {
    return this.options.pins.findAllByProject(input);
  }

  getPinnedTraceIds(input: { projectId: string }): Promise<string[]> {
    return this.options.pins.findAllTraceIds(input);
  }

  async triggerRetroactiveUpdate(
    input: RetroactiveRetentionUpdateInput,
  ): Promise<{ tables: string[] }> {
    const parsed = retroactiveRetentionUpdateInputSchema.parse(input);
    return this.options.retroactive.triggerUpdate(parsed);
  }

  /**
   * Raises one project's stored rows in `category` to the retention its cascade resolves to now,
   * never lowering a row; answers the tables rewritten and the days applied.
   */
  async raiseStoredRetention({
    projectId,
    category,
  }: {
    projectId: string;
    category: RetentionCategory;
  }): Promise<{ tables: string[]; retentionDays: number }> {
    const retentionDays = await this.getRetentionDays({ projectId, category });
    const { tables } = await this.options.retroactive.raiseRetention({
      projectId,
      category,
      newRetentionDays: retentionDays,
    });
    return { tables, retentionDays };
  }

  /**
   * Rewrites one project's stored rows in `category` to the retention its cascade resolves to now,
   * shorter included, but never under `askedRetentionDays`. An apply asked later that already ran
   * decides instead: its rows stay, unless the period in force is longer.
   */
  async applyStoredRetention({
    projectId,
    category,
    askedRetentionDays,
    findLaterAppliedDays,
  }: {
    projectId: string;
    category: RetentionCategory;
    askedRetentionDays?: number;
    /** The days of the last apply asked after this one that already ran. */
    findLaterAppliedDays?: () => Promise<number | undefined>;
  }): Promise<{ tables: string[]; retentionDays: number; isSuperseded?: true }> {
    const laterDays = await findLaterAppliedDays?.();
    const inForce = await this.getRetentionDays({ projectId, category });
    if (laterDays !== undefined && longerRetentionDays(inForce, laterDays) === laterDays) {
      return { tables: [], retentionDays: laterDays, isSuperseded: true };
    }
    const retentionDays =
      laterDays === undefined ? longerRetentionDays(inForce, askedRetentionDays) : inForce;
    const rewrite = { projectId, category, newRetentionDays: retentionDays };
    const { tables } = await this.options.retroactive.triggerUpdate(rewrite);
    return { tables, retentionDays };
  }

  /** Every project the scope reaches, archived included: their stored rows are still kept. */
  findScopeProjectIds({
    organizationId,
    scope,
  }: {
    organizationId: string;
    scope: ScopeAssignment;
  }): Promise<string[]> {
    return this.findAffectedProjectIds({ organizationId, scope });
  }

  async getRetroactiveMutationProgress(
    input: RetroactiveMutationProjectInput,
  ): Promise<RetroactiveMutationProgress[]> {
    return this.options.retroactive.findMutationProgress(input);
  }

  async killRetroactiveMutation(input: KillRetroactiveMutationInput): Promise<void> {
    await this.options.retroactive.killMutation(input);
  }

  /**
   * Raises one target's id indexes to each tenant's resolved retention, never lowering a row; a
   * tenant whose project is gone keeps what it has. Answers the tables raised: none while the
   * target holds no index yet.
   */
  async raiseIdIndexRetention(input: IdIndexRetentionRaiseInput): Promise<{ tables: string[] }> {
    const { organizationId, indexes } = idIndexRetentionRaiseInputSchema.parse(input);
    const target = organizationId === undefined ? {} : { organizationId };
    const held = await this.options.retroactive.findHeldIdIndexes({ ...target, indexes });
    if (held.length === 0) return { tables: [] };

    const tenantIds = await this.options.retroactive.findIdIndexTenantIds({
      ...target,
      indexes: held,
    });
    // The marker rows sit under the empty tenant, which is no project.
    const retentionByTenant = await this.getResolvedForProjects({
      projectIds: tenantIds.filter((tenantId) => tenantId !== ""),
    });
    const tables = await this.options.retroactive.raiseIdIndexRetention({
      ...target,
      indexes: held,
      retentionByTenant,
    });
    return { tables };
  }

  getTotalStorageBytes(input: { tenantId: string }): Promise<number> {
    return this.options.storageMeter.getTotalStorageBytes(input);
  }

  getTotalStorageBytesForTenants(input: { tenantIds: string[] }): Promise<number> {
    return this.options.storageMeter.getTotalStorageBytesForTenants(input);
  }

  /**
   * Many projects' retention from batched reads, a chunk of projects at a time: their placements,
   * then their organisations' rules. A project with no row is left out, as `getResolvedForProject`
   * refuses it.
   */
  async getResolvedForProjects({
    projectIds,
  }: {
    projectIds: readonly string[];
  }): Promise<Map<string, ResolvedRetention>> {
    const resolved = new Map<string, ResolvedRetention>();
    for (let start = 0; start < projectIds.length; start += RETENTION_LOOKUP_CHUNK) {
      const placements = await this.options.projectScopes.findProjectPlacements({
        projectIds: projectIds.slice(start, start + RETENTION_LOOKUP_CHUNK),
      });
      const policies = await this.options.policies.findAllInOrganizations({
        organizationIds: [...new Set(placements.map((each) => each.organizationId))],
      });
      for (const placement of placements) {
        const chain = resolveScopeChain(placement);
        const rows = policies.filter(
          (policy) =>
            policy.organizationId === placement.organizationId &&
            chain.some(
              (scope) => scope.scopeType === policy.scopeType && scope.scopeId === policy.scopeId,
            ),
        );
        resolved.set(
          placement.projectId,
          resolveRetention({
            rows,
            chain,
            defaultRetentionDays: this.options.defaultRetentionDays,
          }),
        );
      }
    }
    return resolved;
  }

  private async invalidateForScope(input: {
    organizationId: string;
    scope: ScopeAssignment;
  }): Promise<void> {
    const projectIds = await this.findAffectedProjectIds(input);
    await Promise.all(projectIds.map((projectId) => this.options.cache.delete(projectId)));
  }

  /** The target's chain inside `organizationId`, or null when its row puts it elsewhere. */
  private async findScopeChain({
    organizationId,
    scope,
  }: {
    organizationId: string;
    scope: ScopeAssignment;
  }): Promise<ScopeAssignment[] | null> {
    const organization: ScopeAssignment = { scopeType: "ORGANIZATION", scopeId: organizationId };
    if (scope.scopeType === "ORGANIZATION") {
      return scope.scopeId === organizationId ? [scope] : null;
    }

    if (scope.scopeType === "TEAM") {
      const teamOrganizationId = await this.options.projectScopes.findTeamOrganizationId({
        teamId: scope.scopeId,
      });

      return teamOrganizationId === organizationId ? [scope, organization] : null;
    }

    const context = await this.findProjectContext(scope.scopeId);
    if (!context || context.organizationId !== organizationId) {
      return null;
    }

    return resolveScopeChain(context);
  }

  /** The project's chain as its row places it, archived included; null when it has no row. */
  private findProjectContext(projectId: string): Promise<{
    organizationId: string;
    teamId: string;
    projectId: string;
  } | null> {
    return this.options.projectScopes.findProjectPlacement({ projectId });
  }

  private async findAffectedProjectIds({
    organizationId,
    scope,
  }: {
    organizationId: string;
    scope: ScopeAssignment;
  }): Promise<string[]> {
    if (scope.scopeType === "PROJECT") {
      return [scope.scopeId];
    }

    return this.options.projectScopes.findProjectIds({
      organizationId,
      ...(scope.scopeType === "TEAM" ? { teamId: scope.scopeId } : {}),
    });
  }
}
