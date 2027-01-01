import { AuditLogApi } from "@langwatch/audit-log-contract";
import { AuthzApi } from "@langwatch/authz-contract";
import {
  dataRetentionConfig,
  DataRetentionApi,
  INDEFINITE_RETENTION_DAYS,
  resolvePlatformDefaultRetentionDays,
  retentionCategories,
  type DataRetentionApi as DataRetentionApiContract,
  type DataRetentionServerConfig,
  type IdIndexRetentionRaiseInput,
  type KillRetroactiveMutationInput,
  type OrganizationRetention,
  type OrganizationStorageEstimate,
  type PinTraceInput,
  type PinnedTrace,
  type ResolvedRetention,
  type RetentionCallerInput,
  type RetentionCategory,
  type RetentionPolicy,
  type RetentionPolicySnapshot,
  type RetentionStorageUsage,
  type RetroactiveMutationProgress,
  type RetroactiveMutationProjectInput,
  type ScopeAssignment,
  type StorageMeterTenantInput,
  type StoredPastRetention,
  type StoredRetentionReport,
  type StorageMeterTenantsInput,
  type UnpinTraceInput,
} from "@langwatch/data-retention-contract";
import { BillingApi } from "@langwatch/enterprise-billing-contract";
import { EntitlementApi } from "@langwatch/entitlement-contract";
import type { EventingCommands, PriorEventsRead } from "@langwatch/eventing";
import { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { createLogger } from "@langwatch/observability";
import type { FeatureSetup } from "@langwatch/process";
import { nowInstant, type Instant } from "@langwatch/time";
import { UserApi } from "@langwatch/user-contract";

import {
  buildDataRetentionFactsPipeline,
  type DataRetentionFactsPipeline,
} from "../eventing/data-retention-facts.pipeline.ts";
import {
  buildDataRetentionSeatPolicyPipeline,
  type DataRetentionSeatPolicyPipeline,
} from "../eventing/data-retention-seat-policy.pipeline.ts";
import { CheckRetentionDriftCommand } from "../eventing/retention-drift.commands.ts";
import {
  buildRetentionDriftPipeline,
  type RetentionDriftPipelineDefinition,
} from "../eventing/retention-drift.pipeline.ts";
import { ApplyRetentionExtensionCommand } from "../eventing/retention-extension.commands.ts";
import {
  buildRetentionExtensionPipeline,
  type RetentionExtensionPipelineDefinition,
} from "../eventing/retention-extension.pipeline.ts";
import { ReportRetentionStorageCommand } from "../eventing/retention-storage-report.commands.ts";
import {
  buildRetentionStorageReportPipeline,
  type RetentionStorageReportPipelineDefinition,
} from "../eventing/retention-storage-report.pipeline.ts";
import type { DataRetentionRepositories } from "../repositories/data-retention.repositories.ts";
import type { RetentionApplyStatusRepository } from "../repositories/retention-apply-status.repository.ts";
import {
  DataRetentionPolicyService,
  type RetentionActor,
} from "../services/data-retention-policy.service.ts";
import { DataRetentionSnapshotService } from "../services/data-retention-snapshot.service.ts";
import { DataRetentionTraceErasureService } from "../services/data-retention-trace-erasure.service.ts";
import { DataRetentionService } from "../services/data-retention.service.ts";
import { OrganizationStorageEstimateService } from "../services/organization-storage-estimate.service.ts";
import { RetentionDriftCheckService } from "../services/retention-drift-check.service.ts";
import {
  RetentionDriftRequestService,
  type RetentionDriftRequestOutcome,
} from "../services/retention-drift-request.service.ts";
import { RetentionExtensionService } from "../services/retention-extension.service.ts";
import { RetentionPermissionsService } from "../services/retention-permissions.service.ts";
import { RetentionPlanService } from "../services/retention-plan.service.ts";
import {
  RetentionStorageReportRequestService,
  type RetentionStorageRequestOutcome,
} from "../services/retention-storage-report-request.service.ts";
import { RetentionStorageReportService } from "../services/retention-storage-report.service.ts";
import { SeatRetentionPolicyService } from "../services/seat-retention-policy.service.ts";
import { StorageMeterScopeService } from "../services/storage-meter-scope.service.ts";
import { StorageMeterService } from "../services/storage-meter.service.ts";
import { StoredPastRetentionService } from "../services/stored-past-retention.service.ts";
import { StoredRetentionCountService } from "../services/stored-retention-count.service.ts";
import { StoredRetentionHoldService } from "../services/stored-retention-hold.service.ts";
import {
  StoredRetentionPaceService,
  StoredRetentionRewriteDeferredError,
} from "../services/stored-retention-pace.service.ts";
import { StoredRetentionReadService } from "../services/stored-retention-read.service.ts";
import {
  type StoredRetentionRepairInput,
  type StoredRetentionRepairReport,
  StoredRetentionRepairService,
} from "../services/stored-retention-repair.service.ts";
import {
  type DataRetentionFactSenders,
  StoredRetentionWriteService,
} from "../services/stored-retention-write.service.ts";

const logger = createLogger("langwatch:data-retention:retention-storage");

/** A project's place in the organization chain, plus the name it renders under. */
export type RetentionProjectLineage = Readonly<{
  projectId: string;
  name: string;
  teamId: string | null;
  organizationId: string | null;
  organizationName: string | null;
}>;

/** One organization's scope targets, as the settings page lists them. */
export type RetentionOrganizationDirectory = Readonly<{
  teams: readonly { id: string; name: string }[];
  /**
   * Archived projects stay in the list so an existing rule that targets one
   * still resolves a NAME; the picker drops them, which is a filter the
   * snapshot applies rather than one this read makes.
   */
  projects: readonly { id: string; name: string; teamId: string; archived: boolean }[];
}>;

/**
 * The organization lineage a retention rule is placed, named and gated against.
 * Not this feature's own repository: `Organization`, `Team` and `Project`
 * belong to other features, and a repository here would claim them.
 */
export interface DataRetentionDirectoryReader {
  /** The project the settings page was opened from, or null when there is none. */
  findProjectLineage(input: { projectId: string }): Promise<RetentionProjectLineage | null>;

  findOrganizationDirectory(input: {
    organizationId: string;
  }): Promise<RetentionOrganizationDirectory>;

  /**
   * The live projects one scope resolves to, enumerated FROM the organization
   * so a foreign id resolves to no rows. Archived projects are excluded: the
   * storage card must not count what the reader cannot see.
   */
  findScopeProjects(input: {
    organizationId: string;
    scope: ScopeAssignment;
  }): Promise<readonly { id: string; teamId: string }[]>;

  /** When the organization was created; an empty answer when there is no such organization. */
  findOrganizationCreatedAt(input: { organizationId: string }): Promise<readonly Instant[]>;
}

type DataRetentionSetup = FeatureSetup<
  typeof DataRetentionModule.dependencies,
  DataRetentionServerConfig,
  DataRetentionRepositories
>;

export class DataRetentionModule implements DataRetentionApiContract {
  static readonly contract = DataRetentionApi;
  static readonly dependencies = {
    permissions: AuthzApi,
    users: UserApi,
    entitlement: EntitlementApi,
    billing: BillingApi,
    featureFlags: FeatureFlagApi,
    auditLog: AuditLogApi,
  };
  static readonly config = dataRetentionConfig;

  readonly #retention: DataRetentionService;
  readonly #storedRetention: StoredRetentionWriteService;
  readonly #rewriteHold: StoredRetentionHoldService;
  readonly #storedCount: StoredRetentionCountService;
  readonly #storedRepair: StoredRetentionRepairService;
  readonly #policy: DataRetentionPolicyService;
  readonly #snapshots: DataRetentionSnapshotService;
  readonly #scopeMeter: StorageMeterScopeService;
  readonly #extensions: RetentionExtensionService;
  readonly #storedPastRetention: StoredPastRetentionService;
  readonly #storageEstimates: OrganizationStorageEstimateService;
  readonly #storageReport: RetentionStorageReportService;
  readonly #storageRequests: RetentionStorageReportRequestService;
  readonly #users: UserApi;
  readonly #applyStatus: RetentionApplyStatusRepository;
  readonly #driftCheck: RetentionDriftCheckService;
  readonly #driftRequests: RetentionDriftRequestService;
  readonly #traceErasure: DataRetentionTraceErasureService;

  private constructor(services: {
    retention: DataRetentionService;
    storedRetention: StoredRetentionWriteService;
    rewriteHold: StoredRetentionHoldService;
    storedCount: StoredRetentionCountService;
    storedRepair: StoredRetentionRepairService;
    policy: DataRetentionPolicyService;
    snapshots: DataRetentionSnapshotService;
    scopeMeter: StorageMeterScopeService;
    extensions: RetentionExtensionService;
    storedPastRetention: StoredPastRetentionService;
    storageEstimates: OrganizationStorageEstimateService;
    storageReport: RetentionStorageReportService;
    storageRequests: RetentionStorageReportRequestService;
    users: UserApi;
    applyStatus: RetentionApplyStatusRepository;
    driftCheck: RetentionDriftCheckService;
    driftRequests: RetentionDriftRequestService;
    traceErasure: DataRetentionTraceErasureService;
  }) {
    this.#retention = services.retention;
    this.#storedRetention = services.storedRetention;
    this.#rewriteHold = services.rewriteHold;
    this.#storedCount = services.storedCount;
    this.#storedRepair = services.storedRepair;
    this.#policy = services.policy;
    this.#snapshots = services.snapshots;
    this.#scopeMeter = services.scopeMeter;
    this.#extensions = services.extensions;
    this.#storedPastRetention = services.storedPastRetention;
    this.#storageEstimates = services.storageEstimates;
    this.#storageReport = services.storageReport;
    this.#storageRequests = services.storageRequests;
    this.#users = services.users;
    this.#applyStatus = services.applyStatus;
    this.#driftCheck = services.driftCheck;
    this.#driftRequests = services.driftRequests;
    this.#traceErasure = services.traceErasure;
  }

  static create({ repositories, dependencies, config }: DataRetentionSetup): DataRetentionModule {
    const storageMeter = StorageMeterService.create({
      meter: repositories.storageMeter,
      cache: repositories.storageMeterCache,
    });
    const retention = DataRetentionService.create({
      policies: repositories.policies,
      pins: repositories.pins,
      projectScopes: repositories.projectScopes,
      defaultRetentionDays: resolvePlatformDefaultRetentionDays({
        LANGWATCH_DEFAULT_RETENTION_DAYS: config.platformDefaultDays,
        NODE_ENV: config.nodeEnvironment,
      }),
      retroactive: repositories.retroactive,
      cache: repositories.cache,
      storageMeter,
    });
    const permissions = RetentionPermissionsService.create({ authz: dependencies.permissions });
    const policy = DataRetentionPolicyService.create({
      directory: repositories.directory,
      permissions,
      plans: RetentionPlanService.create({
        entitlement: dependencies.entitlement,
        isSaas: config.isSaas,
      }),
    });

    const storageReport = RetentionStorageReportService.create({
      policies: repositories.policies,
      projects: retention,
      meter: repositories.storageMeter,
      billing: dependencies.billing,
    });

    const rewriteHold = StoredRetentionHoldService.create({
      featureFlags: dependencies.featureFlags,
      targets: repositories.retroactive,
    });
    const storedReads = StoredRetentionReadService.create({
      stored: repositories.storedRetention,
      targets: repositories.retroactive,
    });
    const storedCount = StoredRetentionCountService.create({
      reads: storedReads,
      projects: retention,
      placements: repositories.projectScopes,
      meter: dependencies.entitlement,
    });

    return new DataRetentionModule({
      retention,
      storedRetention: StoredRetentionWriteService.create({
        retention,
        pace: StoredRetentionPaceService.create({
          retroactive: repositories.retroactive,
          lease: repositories.rewriteLease,
        }),
      }),
      rewriteHold,
      storedCount,
      storedRepair: StoredRetentionRepairService.create({
        stored: repositories.storedRepair,
        projects: retention,
        hold: rewriteHold,
      }),
      policy,
      snapshots: DataRetentionSnapshotService.create({
        retention,
        directory: repositories.directory,
        permissions,
        policy,
        applyStatus: repositories.applyStatus,
      }),
      scopeMeter: StorageMeterScopeService.create({
        meter: storageMeter,
        directory: repositories.directory,
        permissions,
      }),
      extensions: RetentionExtensionService.create({
        seatPolicies: SeatRetentionPolicyService.create({ rules: retention }),
        projects: retention,
      }),
      storedPastRetention: StoredPastRetentionService.create({
        retention,
        retroactive: repositories.retroactive,
        directory: repositories.directory,
      }),
      storageEstimates: OrganizationStorageEstimateService.create({
        meter: storageMeter,
        directory: repositories.directory,
        retention,
      }),
      storageReport,
      storageRequests: RetentionStorageReportRequestService.create({
        organizations: storageReport,
      }),
      users: dependencies.users,
      applyStatus: repositories.applyStatus,
      driftCheck: RetentionDriftCheckService.create({
        projects: retention,
        stored: storedReads,
        applyStatus: repositories.applyStatus,
        directory: repositories.directory,
        hold: rewriteHold,
      }),
      driftRequests: RetentionDriftRequestService.create({ policies: repositories.policies }),
      traceErasure: DataRetentionTraceErasureService.create({ pins: repositories.pins }),
    });
  }

  /** The pipeline `data_retention_seat_policy` registers, over billing's activation fact. */
  seatPolicyPipeline(): DataRetentionSeatPolicyPipeline {
    return buildDataRetentionSeatPolicyPipeline({ extensions: this.#extensions });
  }

  /** The `data_retention_extension` pipeline: the activation's extension, raised per project. */
  retentionExtensionPipeline({
    rewriteWaitMs,
    heldWaitMs,
    priorEvents,
    ...deps
  }: {
    applyRetryDelayMs?: (params: { attempt: number }) => number;
    /** How long a raise refused by a running rewrite, or without room, waits; jittered. */
    rewriteWaitMs?: () => number;
    /** How long a raise waits to ask again whether rewrites are held; jittered by default. */
    heldWaitMs?: () => number;
    /** The project's earlier events: an apply that waited asks whether a later one already ran. */
    priorEvents?: PriorEventsRead;
  } = {}): RetentionExtensionPipelineDefinition {
    return buildRetentionExtensionPipeline({
      applyCommand: ApplyRetentionExtensionCommand.create({
        retention: this.#storedRetention,
        hold: this.#rewriteHold,
        ...(rewriteWaitMs === undefined ? {} : { waitMs: rewriteWaitMs }),
        ...(heldWaitMs === undefined ? {} : { heldWaitMs }),
        ...(priorEvents === undefined ? {} : { priorEvents }),
      }),
      extensions: this.#extensions,
      applyStatusStore: this.#applyStatus,
      ...deps,
    });
  }

  connectRetentionExtensionCommands(
    commands: EventingCommands<RetentionExtensionPipelineDefinition>,
  ): void {
    this.#extensions.connect({
      record: (data) => commands.recordRetentionExtension.send(data),
      request: (data) => commands.requestStoredRetentionApply.send(data),
      change: (data) => commands.recordRetentionPolicyChange.send(data),
      apply: (data) => commands.applyRetentionExtension.send(data),
    });
  }

  /** The `data_retention_storage_report` pipeline: daily clock, measure command and bill. */
  storageReportPipeline(deps: {
    deleteDispatchedBefore: (params: { processName: string; before: number }) => Promise<number>;
  }): RetentionStorageReportPipelineDefinition {
    return buildRetentionStorageReportPipeline({
      reportCommand: ReportRetentionStorageCommand.create({ measurer: this.#storageReport }),
      sweep: {
        request: ({ at }) => this.#storageRequests.requestAll({ at }),
        deleteDispatchedBefore: deps.deleteDispatchedBefore,
      },
      bill: (measured) => this.#storageReport.bill(measured),
    });
  }

  connectStorageReportCommands(
    commands: EventingCommands<RetentionStorageReportPipelineDefinition>,
  ): void {
    this.#storageRequests.connect((data) => commands.reportRetentionStorage.send(data));
  }

  /** The `data_retention_drift_check` pipeline: daily clock and the per-organization check. */
  driftCheckPipeline(deps: {
    deleteDispatchedBefore: (params: { processName: string; before: number }) => Promise<number>;
  }): RetentionDriftPipelineDefinition {
    return buildRetentionDriftPipeline({
      checkCommand: CheckRetentionDriftCommand.create({ checker: this.#driftCheck }),
      sweep: {
        request: ({ at }) => this.#driftRequests.requestAll({ at }),
        deleteDispatchedBefore: deps.deleteDispatchedBefore,
      },
    });
  }

  connectDriftCheckCommands(commands: EventingCommands<RetentionDriftPipelineDefinition>): void {
    this.#driftRequests.connect((data, options) =>
      commands.checkRetentionDrift.send(data, options),
    );
  }

  /** Sends a drift check now, for one organization or for every one with rules. */
  requestRetentionDriftCheck(input: {
    organizationId?: string;
  }): Promise<RetentionDriftRequestOutcome> {
    return input.organizationId
      ? this.#driftRequests.requestOrganization({ organizationId: input.organizationId })
      : this.#driftRequests.requestAll();
  }

  /** Sends today's measure command for one organization, or for every one with rules. */
  requestRetentionStorageReport(input: {
    organizationId?: string;
  }): Promise<RetentionStorageRequestOutcome> {
    return input.organizationId
      ? this.#storageRequests.requestOrganization({ organizationId: input.organizationId })
      : this.#storageRequests.requestAll();
  }

  /** The `data_retention_facts` pipeline, with this owner's part of a GDPR erasure (ADR-217). */
  factsPipeline(): DataRetentionFactsPipeline {
    return buildDataRetentionFactsPipeline({
      eraseMarkedTraces: (delivery) => this.#traceErasure.eraseMarkedTraces(delivery),
    });
  }

  /** Binds `data_retention_facts`' senders once the pipeline registers in this process. */
  connectFacts(senders: DataRetentionFactSenders): void {
    this.#storedRetention.connectFacts(senders);
    if (senders.recordTraceRowsErased && senders.recordTraceRowsEraseFailed) {
      this.#traceErasure.connect({
        erased: senders.recordTraceRowsErased,
        failed: senders.recordTraceRowsEraseFailed,
      });
    }
  }

  getResolvedForProject(input: { projectId: string }): Promise<ResolvedRetention> {
    return this.#retention.getResolvedForProject(input);
  }

  getPlatformDefaultRetentionDays(): number {
    return this.#retention.getPlatformDefaultRetentionDays();
  }

  getRetentionDays(input: { projectId: string; category: RetentionCategory }): Promise<number> {
    return this.#retention.getRetentionDays(input);
  }

  listOrganizationRules(input: { organizationId: string }): Promise<RetentionPolicy[]> {
    return this.#retention.listOrganizationRules(input);
  }

  setForScope(input: {
    organizationId: string;
    scope: ScopeAssignment;
    category: RetentionCategory;
    retentionDays: number;
  }): Promise<RetentionPolicy> {
    return this.#retention.setForScope(input);
  }

  applyGrowthRetention({ organizationId }: { organizationId: string }): Promise<void> {
    const at = nowInstant().epochMilliseconds;
    return this.#extensions.extendFromActivation({
      organizationId,
      extensionId: `growth:${organizationId}:${at}`,
      at,
    });
  }

  pin(input: PinTraceInput): Promise<PinnedTrace> {
    return this.#retention.pin(input);
  }

  unpin(input: UnpinTraceInput): Promise<void> {
    return this.#retention.unpin(input);
  }

  autoPin(input: UnpinTraceInput): Promise<PinnedTrace> {
    return this.#retention.autoPin(input);
  }

  autoUnpin(input: UnpinTraceInput): Promise<void> {
    return this.#retention.autoUnpin(input);
  }

  isPinned(input: UnpinTraceInput): Promise<boolean> {
    return this.#retention.isPinned(input);
  }

  findPin(input: UnpinTraceInput): Promise<PinnedTrace | null> {
    return this.#retention.findPin(input);
  }

  listByProject(input: { projectId: string }): Promise<PinnedTrace[]> {
    return this.#retention.listByProject(input);
  }

  getPinnedTraceIds(input: { projectId: string }): Promise<string[]> {
    return this.#retention.getPinnedTraceIds(input);
  }

  getRetroactiveMutationProgress(
    input: RetroactiveMutationProjectInput,
  ): Promise<RetroactiveMutationProgress[]> {
    return this.#retention.getRetroactiveMutationProgress(input);
  }

  raiseIdIndexRetention(input: IdIndexRetentionRaiseInput): Promise<{ tables: string[] }> {
    return this.#retention.raiseIdIndexRetention(input);
  }

  countStoredRetention(input: {
    projectIds: readonly string[];
    deadlineAtMs: number;
  }): Promise<StoredRetentionReport> {
    return this.#storedCount.count(input);
  }

  /** The operator's raise of stored rows below their setting, on one ClickHouse server. */
  repairStoredRetention(input: StoredRetentionRepairInput): Promise<StoredRetentionRepairReport> {
    return this.#storedRepair.run(input);
  }

  getTotalStorageBytes(input: StorageMeterTenantInput): Promise<number> {
    return this.#retention.getTotalStorageBytes(input);
  }

  getTotalStorageBytesForTenants(input: StorageMeterTenantsInput): Promise<number> {
    return this.#retention.getTotalStorageBytesForTenants(input);
  }

  async getPolicySnapshot(
    input: { projectId: string } & RetentionCallerInput,
  ): Promise<RetentionPolicySnapshot> {
    return this.#snapshots.getSnapshot({
      projectId: input.projectId,
      actor: await this.#actor(input.userId),
    });
  }

  async getScopeStorageUsage(
    input: { projectId: string; scope: ScopeAssignment } & RetentionCallerInput,
  ): Promise<RetentionStorageUsage> {
    return this.#scopeMeter.getScopeUsage({
      projectId: input.projectId,
      scope: input.scope,
      actor: await this.#actor(input.userId),
    });
  }

  getOrganizationStorageEstimate(input: {
    organizationId: string;
  }): Promise<OrganizationStorageEstimate> {
    return this.#storageEstimates.getEstimate(input);
  }

  getOrganizationRetention(input: { organizationId: string }): Promise<OrganizationRetention> {
    return this.#storageEstimates.getRetention(input);
  }

  /**
   * The door has asked the target's permission; this refuses a target outside the named
   * organization, so the preview never leaks another organization's resolved default.
   */
  async previewScopeRemoval(
    input: { organizationId?: string; scope: ScopeAssignment } & RetentionCallerInput,
  ): Promise<ResolvedRetention> {
    const target = await this.#scopeTarget(input);
    await this.#retention.assertScopeInOrganization(target);

    return this.#retention.previewScopeRemoval(target);
  }

  /** A length that bills storage on this plan is refused by name: it is set through billing. */
  async changeScopeRetention(
    input: {
      organizationId?: string;
      scope: ScopeAssignment;
      category: RetentionCategory;
      retentionDays: number;
    } & RetentionCallerInput,
  ): Promise<RetentionPolicy> {
    const target = await this.#scopeTarget(input);
    return this.#saveScopeRetention({ ...input, ...target, through: "scope" });
  }

  /** The door asked `subscription:manage` on the organization; this may add the storage line. */
  async changeBilledScopeRetention(
    input: {
      organizationId: string;
      scope: ScopeAssignment;
      category: RetentionCategory;
      retentionDays: number;
    } & RetentionCallerInput,
  ): Promise<RetentionPolicy> {
    return this.#saveScopeRetention({ ...input, through: "billing" });
  }

  async #saveScopeRetention(input: {
    organizationId: string;
    scope: ScopeAssignment;
    category: RetentionCategory;
    retentionDays: number;
    userId: string;
    through: "scope" | "billing";
  }): Promise<RetentionPolicy> {
    const { organizationId, scope, retentionDays, through } = input;
    const actor = await this.#actor(input.userId);
    await this.#retention.assertScopeInOrganization({ organizationId, scope });
    // Any paid plan may persist any whole-week length; free plans none. Keep-forever is
    // refused below unless the caller is a platform operator.
    await this.#policy.assertWriteAllowed({ actor, organizationId, retentionDays, through });
    if (retentionDays === INDEFINITE_RETENTION_DAYS) {
      await this.#policy.assertCanDisableRetention({ actor });
    }

    const { policy, lengthens, shortens } = await this.#retention.saveForScope({
      organizationId,
      scope,
      category: input.category,
      retentionDays,
    });
    await this.#syncStorageLine({ organizationId, addLine: through === "billing" });
    await this.#recordChange({ organizationId, scope, policy, shortens });
    if (lengthens) await this.#extendFromSave({ organizationId, scope, policy });
    return policy;
  }

  /** Per category, the stored items an Apply on the scope would delete, over every project. */
  async getStoredPastRetention(
    input: { projectId: string; scope: ScopeAssignment } & RetentionCallerInput,
  ): Promise<StoredPastRetention> {
    return this.#storedPastRetention.getForScope({
      projectId: input.projectId,
      scope: input.scope,
      nowMs: nowInstant().epochMilliseconds,
    });
  }

  /**
   * Records the ask; the worker then rewrites every project under the scope to the period it
   * resolves to, one command per project and category, so a shorter period deletes rows.
   */
  async applyScopeRetentionToStoredData(
    input: { organizationId?: string; scope: ScopeAssignment } & RetentionCallerInput,
  ): Promise<void> {
    const actor = await this.#actor(input.userId);
    const { organizationId, scope } = await this.#scopeTarget(input);
    await this.#retention.assertScopeInOrganization({ organizationId, scope });
    await this.#policy.assertPlanForScope({ actor, organizationId });
    const at = nowInstant().epochMilliseconds;
    await this.#extensions.requestApply({
      organizationId,
      scope,
      categories: retentionCategories,
      requestId: `apply:${scope.scopeType}:${scope.scopeId}:${at}`,
      at,
    });
  }

  /** The rule is saved; a change that cannot be recorded is logged and shows no status. */
  async #recordChange({
    organizationId,
    scope,
    policy,
    shortens,
  }: {
    organizationId: string;
    scope: ScopeAssignment;
    policy: RetentionPolicy;
    shortens: boolean;
  }): Promise<void> {
    try {
      await this.#extensions.recordChange({
        organizationId,
        scope,
        category: policy.category,
        retentionDays: policy.retentionDays,
        shortens,
        changeId: `save:${policy.id}:${policy.updatedAt.getTime()}`,
        at: policy.updatedAt.getTime(),
      });
    } catch (error) {
      logger.error({ organizationId, error }, "Retention change could not be recorded");
    }
  }

  /** The rule is saved; a failed record is logged, and an Apply on the page still reaches it. */
  async #extendFromSave({
    organizationId,
    scope,
    policy,
  }: {
    organizationId: string;
    scope: ScopeAssignment;
    policy: RetentionPolicy;
  }): Promise<void> {
    try {
      await this.#extensions.extendFromSave({
        organizationId,
        scope,
        category: policy.category,
        retentionDays: policy.retentionDays,
        extensionId: `save:${policy.id}:${policy.updatedAt.getTime()}`,
        at: policy.updatedAt.getTime(),
      });
    } catch (error) {
      logger.error(
        { organizationId, error },
        "Lengthened retention could not be recorded for stored data",
      );
    }
  }

  async removeForScope(
    input: {
      organizationId?: string;
      scope: ScopeAssignment;
      category: RetentionCategory;
    } & RetentionCallerInput,
  ): Promise<void> {
    const actor = await this.#actor(input.userId);
    const { organizationId, scope } = await this.#scopeTarget(input);
    await this.#retention.assertScopeInOrganization({ organizationId, scope });
    await this.#policy.assertPlanForScope({ actor, organizationId });
    await this.#retention.removeForScope({
      organizationId,
      scope,
      category: input.category,
    });
    await this.#syncStorageLine({ organizationId, addLine: false });
  }

  /**
   * Resolved through the cascade, never taken from the caller: a client value would let
   * `project:update` contract data to any number. The answer names the days applied; while
   * rewrites are held or have no room the ask is recorded, and the worker applies it later.
   */
  async applyRetentionToExistingData(
    input: { projectId: string; category: RetentionCategory } & RetentionCallerInput,
  ): Promise<{ tables: string[]; appliedRetentionDays: number }> {
    const actor = await this.#actor(input.userId);
    await this.#policy.assertPlanForProject({ actor, projectId: input.projectId });
    const effective = await this.#retention.getResolvedForProject({ projectId: input.projectId });
    const appliedRetentionDays = effective[input.category];
    if (await this.#rewriteHold.isHeld({ projectId: input.projectId })) {
      await this.#requestProjectApply({ ...input, retentionDays: appliedRetentionDays });
      return { tables: [], appliedRetentionDays };
    }
    try {
      const result = await this.#storedRetention.triggerRetroactiveUpdate({
        projectId: input.projectId,
        category: input.category,
        newRetentionDays: appliedRetentionDays,
      });
      return { ...result, appliedRetentionDays };
    } catch (error) {
      if (!(error instanceof StoredRetentionRewriteDeferredError)) throw error;
      await this.#requestProjectApply({ ...input, retentionDays: appliedRetentionDays });
      return { tables: [], appliedRetentionDays };
    }
  }

  async #requestProjectApply({
    projectId,
    category,
    retentionDays,
  }: {
    projectId: string;
    category: RetentionCategory;
    retentionDays: number;
  }): Promise<void> {
    const scope: ScopeAssignment = { scopeType: "PROJECT", scopeId: projectId };
    const at = nowInstant().epochMilliseconds;
    await this.#extensions.requestApply({
      organizationId: await this.#retention.getScopeOrganizationId({ scope }),
      scope,
      categories: [category],
      askedPeriods: [{ retention: [{ category, retentionDays }], projectIds: [projectId] }],
      requestId: `apply:PROJECT:${projectId}:${category}:${at}`,
      at,
    });
  }

  async killRetroactiveMutation(
    input: KillRetroactiveMutationInput & RetentionCallerInput,
  ): Promise<void> {
    const actor = await this.#actor(input.userId);
    await this.#policy.assertPlanForProject({ actor, projectId: input.projectId });
    await this.#retention.killRetroactiveMutation({
      projectId: input.projectId,
      mutationId: input.mutationId,
    });
  }

  /**
   * Aligns the storage line after a rule change; only the billed write may add one. The rule is
   * already saved, so a billing failure is logged rather than undoing it.
   */
  async #syncStorageLine({
    organizationId,
    addLine,
  }: {
    organizationId: string;
    addLine: boolean;
  }): Promise<void> {
    try {
      await this.#storageReport.syncLine({ organizationId, addLine });
    } catch (error) {
      logger.error(
        { organizationId, error },
        "Retention storage line could not follow the rule change",
      );
    }
  }

  /**
   * The caller's profile, resolved from the id rather than read off the
   * request.
   */
  async #actor(userId: string): Promise<RetentionActor> {
    const user = await this.#users.findById({ id: userId });

    return { userId, email: user?.email ?? null };
  }

  /** The named organisation, or the one the approved target sits in; never the page's project. */
  async #scopeTarget(input: {
    organizationId?: string;
    scope: ScopeAssignment;
  }): Promise<{ organizationId: string; scope: ScopeAssignment }> {
    const organizationId =
      input.organizationId ??
      (await this.#retention.getScopeOrganizationId({ scope: input.scope }));

    return { organizationId, scope: input.scope };
  }
}
