/**
 * The monitor feature's application layer; all business rules for monitors
 * live here.
 */
import { AnalyticsApi } from "@langwatch/analytics-contract";
import { type AuthzPermission } from "@langwatch/authorization";
import { AuthzApi } from "@langwatch/authz-contract";
import { EvaluatorApi } from "@langwatch/evaluator-contract";
import { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { generate } from "@langwatch/ksuid";
import { ReactEmailMailRenderer } from "@langwatch/mail";
import {
  MonitorApi,
  monitorConfig,
  MonitorNotFoundError,
  MonitorSourceProjectForbiddenError,
  monitorSettingsSchema,
  storedMonitorLevel,
  type Monitor,
  type MonitorAppliedTemplates,
  type MonitorApplyTemplatesInput,
  type MonitorCopyInput,
  type MonitorTemplateSpanNames,
  type MonitorCreateInput,
  type MonitorDependent,
  type MonitorDescribeQueryInput,
  type MonitorEnabledGuardrailInput,
  type MonitorExperimentUpsertInput,
  type MonitorIdInput,
  type MonitorNameAvailabilityInput,
  type MonitorPatchInput,
  type MonitorQueryDescription,
  type MonitorReplicationInput,
  type MonitorRunnableCheckInput,
  type MonitorServerConfig,
  type MonitorToggleInput,
  type MonitorUpdateInput,
  type MonitorWithEvaluator,
  type MonitorUsageCount,
  type EnabledGuardrailMonitor,
  type MonitorBatchSchedule,
  type MonitorSummary,
  type MonitorStoredQuerySetting,
  type MonitorMoveInput,
  type MonitorMoveReport,
} from "@langwatch/monitor-contract";
import { NotificationService } from "@langwatch/notification-contract";
import type { FeatureSetup } from "@langwatch/process";
import { ProjectApi } from "@langwatch/project-contract";
import type { TenantMigrationOutcome } from "@langwatch/system-migrations";
import { UserApi } from "@langwatch/user-contract";
import { WorkflowApi } from "@langwatch/workflow-contract";

import {
  buildMonitorAutoPausePipeline,
  type MonitorAutoPausePipeline,
} from "../eventing/monitor-auto-pause.pipeline.ts";
import {
  buildMonitorEvaluatorCleanupPipeline,
  type MonitorEvaluatorCleanupPipeline,
} from "../eventing/monitor-evaluator-cleanup.pipeline.ts";
import type { MonitorRepositories } from "../repositories/monitor.repositories.ts";
import { resumesOnSave } from "../rules/monitor-auto-pause.rules.ts";
import { assertMonitorCheckRunnable } from "../rules/monitor-check.rules.ts";
import { storedPreconditionsOf } from "../rules/monitor-move.rules.ts";
import { monitorPlatformUrl } from "../rules/monitor-platform-url.rules.ts";
import { repurposesMonitor } from "../rules/monitor-system-created.rules.ts";
import { MonitorAutoPauseService } from "../services/monitor-auto-pause.service.ts";
import { MonitorCatalogService } from "../services/monitor-catalog.service.ts";
import { MonitorDailyCapService } from "../services/monitor-daily-cap.service.ts";
import { MonitorDependencyService } from "../services/monitor-dependency.service.ts";
import {
  MonitorLifecycleFactsService,
  type MonitorLifecycleSenders,
} from "../services/monitor-lifecycle-facts.service.ts";
import { MonitorMoveService } from "../services/monitor-move.service.ts";
import { MonitorQueryService } from "../services/monitor-query.service.ts";
import { MonitorReplicationService } from "../services/monitor-replication.service.ts";
import { MonitorTemplateService } from "../services/monitor-template.service.ts";
import { MonitorService } from "../services/monitor.service.ts";

/** The app's KSUID resource for a monitor row (`KSUID_RESOURCES.MONITOR`). */
const MONITOR_KSUID_RESOURCE = "monitor";

type MonitorSetup = FeatureSetup<
  typeof MonitorModule.dependencies,
  MonitorServerConfig,
  MonitorRepositories
>;

export class MonitorModule implements MonitorApi {
  static readonly contract = MonitorApi;
  static readonly dependencies = {
    permissions: AuthzApi,
    /** Evaluator service for the port and copy replication. */
    evaluators: EvaluatorApi,
    /** The settings-recovery rollback switch a monitor's parameters are checked under. */
    featureFlags: FeatureFlagApi,
    /** Removes the workflow a monitor copy replicated when the replica is refused. */
    workflows: WorkflowApi,
    /** The project's name, slug and organization, for the paused-monitor email. */
    projects: ProjectApi,
    /** The admins' addresses the paused-monitor email goes to. */
    users: UserApi,
    /** Sends the paused-monitor email through this install's gateway. */
    notifications: NotificationService,
    /** Judges and describes an online evaluation's LangWatchQL statement (ADR-235). */
    analytics: AnalyticsApi,
  };
  /** The shared deployment origin, absent where the deployment named no `BASE_HOST`. */
  static readonly config = monitorConfig;

  #monitors: MonitorService;
  #usage: MonitorRepositories["monitors"];
  #catalogue: MonitorCatalogService;
  #permissions: AuthzApi;
  #replication: MonitorReplicationService;
  #autoPause: MonitorAutoPauseService;
  #dailyCap: MonitorDailyCapService;
  #queries: MonitorQueryService;
  #dependencies: MonitorDependencyService;
  #templates: MonitorTemplateService;
  #move: MonitorMoveService;
  readonly #lifecycleFacts = MonitorLifecycleFactsService.create();
  readonly #publicBaseUrl: string | undefined;

  private constructor(
    repositories: MonitorRepositories,
    dependencies: MonitorSetup["dependencies"],
    config: MonitorServerConfig,
  ) {
    const { publicBaseUrl } = config;
    this.#monitors = MonitorService.create({
      repository: repositories.monitors,
      evaluators: dependencies.evaluators,
      featureFlags: dependencies.featureFlags,
      users: dependencies.users,
      generateId: () => generate(MONITOR_KSUID_RESOURCE).toString(),
      lifecycleFacts: this.#lifecycleFacts,
    });
    this.#catalogue = MonitorCatalogService.create({ repository: repositories.monitors });
    this.#queries = MonitorQueryService.create({
      analytics: dependencies.analytics,
      featureFlags: dependencies.featureFlags,
      projects: dependencies.projects,
      evaluators: dependencies.evaluators,
    });
    this.#dependencies = MonitorDependencyService.create({ repository: repositories.monitors });
    this.#move = MonitorMoveService.create({
      repository: repositories.monitors,
      evaluators: dependencies.evaluators,
      queries: this.#queries,
      projects: dependencies.projects,
      flags: dependencies.featureFlags,
      isSaas: config.isSaas,
    });
    this.#templates = MonitorTemplateService.create({
      evaluators: dependencies.evaluators,
      analytics: dependencies.analytics,
      isEnabled: (projectId) => this.#queries.isEnabled(projectId),
      describe: (input) => this.#queries.describe(input),
      isNameAvailable: (input) => this.#monitors.isNameAvailable(input),
      createMonitor: (input) => this.create(input),
      deleteMonitor: (input) => this.delete(input),
    });
    this.#usage = repositories.monitors;
    this.#permissions = dependencies.permissions;
    this.#replication = MonitorReplicationService.create({
      evaluators: dependencies.evaluators,
      workflows: dependencies.workflows,
    });
    this.#publicBaseUrl = publicBaseUrl;
    this.#dailyCap = MonitorDailyCapService.create({ repository: repositories.monitors });
    this.#autoPause = MonitorAutoPauseService.create({
      repository: repositories.monitors,
      projects: dependencies.projects,
      administrators: dependencies.permissions,
      users: dependencies.users,
      mail: dependencies.notifications,
      renderer: ReactEmailMailRenderer.create(),
      ...(publicBaseUrl === undefined
        ? {}
        : {
            platformUrl: (input: { projectSlug: string; path: string }) =>
              monitorPlatformUrl({ publicBaseUrl, ...input }),
          }),
    });
  }

  static create(setup: MonitorSetup): MonitorModule {
    return new MonitorModule(setup.repositories, setup.dependencies, setup.config);
  }

  /** monitor_lifecycle's senders, once the pipeline registers in this process. */
  connectLifecycle(senders: MonitorLifecycleSenders): void {
    this.#lifecycleFacts.connect(senders);
  }

  /** Removes the monitors that ran an evaluator once evaluator records it deleted. */
  evaluatorCleanupPipeline(): MonitorEvaluatorCleanupPipeline {
    return buildMonitorEvaluatorCleanupPipeline({ monitors: this.#monitors });
  }

  /** Pauses a monitor whose evaluations mostly errored, and marks a capped one, from its facts. */
  autoPausePipeline(): MonitorAutoPausePipeline {
    return buildMonitorAutoPausePipeline({ autoPause: this.#autoPause, dailyCap: this.#dailyCap });
  }

  list(input: Readonly<{ projectId: string }>): Promise<MonitorWithEvaluator[]> {
    return this.#monitors.getAllForProject(input);
  }

  async listForReaders(input: Readonly<{ projectId: string }>): Promise<MonitorWithEvaluator[]> {
    return this.#queries.forReaders({
      projectId: input.projectId,
      monitors: await this.#monitors.getAllForProject(input),
    });
  }

  findUnreadableQuerySettings(input: MonitorIdInput): Promise<MonitorStoredQuerySetting[]> {
    return this.#monitors.findUnreadableQuerySettings(input);
  }

  async getForReaders(input: MonitorIdInput): Promise<MonitorWithEvaluator> {
    const monitor = await this.#monitors.getById(input);
    const [shown] = await this.#queries.forReaders({
      projectId: input.projectId,
      monitors: [monitor],
    });
    return shown ?? monitor;
  }

  describeQuery(input: MonitorDescribeQueryInput): Promise<MonitorQueryDescription> {
    return this.#queries.describe(input);
  }

  applyTemplates(input: MonitorApplyTemplatesInput): Promise<MonitorAppliedTemplates> {
    return this.#templates.applyTemplates(input);
  }

  findTemplateSpanNames(input: { projectId: string }): Promise<MonitorTemplateSpanNames> {
    return this.#templates.findSpanNames(input);
  }

  findByEvaluator(input: {
    projectId: string;
    evaluatorId: string;
  }): Promise<{ id: string; name: string }[]> {
    return this.#monitors.findByEvaluator(input);
  }

  getById(input: MonitorIdInput): Promise<MonitorWithEvaluator> {
    return this.#monitors.getById(input);
  }

  findById(input: MonitorIdInput): Promise<MonitorWithEvaluator | undefined> {
    return this.#monitors.findById(input);
  }

  findBySlug(input: { projectId: string; slug: string }): Promise<MonitorWithEvaluator[]> {
    return this.#monitors.findBySlug(input);
  }

  isNameAvailable(input: MonitorNameAvailabilityInput): Promise<{ available: boolean }> {
    return this.#monitors.isNameAvailable(input);
  }

  /** Refuses checks that cannot run (`assertMonitorCheckRunnable`). */
  async assertCheckRunnable(input: MonitorRunnableCheckInput): Promise<void> {
    assertMonitorCheckRunnable({ checkType: input.checkType, parameters: input.parameters });
  }

  /** Writes the query fields only where the project has them, with the plan derived from them. */
  async create(input: MonitorCreateInput): Promise<Monitor> {
    const columns = await this.#queries.columnsFor({ projectId: input.projectId, write: input });
    await this.#dependencies.assertSavable({
      projectId: input.projectId,
      matchPlan: columns.matchPlan,
    });
    return this.#asReaderSees(
      await this.#monitors.create({
        ...input,
        ...columns,
        preconditions: storedPreconditionsOf({ input, columns, existing: undefined }),
      }),
    );
  }

  update(input: MonitorUpdateInput): Promise<Monitor> {
    return this.#save({ input, resumesAutoPause: true, namesPreconditions: true });
  }

  /**
   * Writes the monitor; only a full settings save may resume one that paused itself. A write that
   * names the preconditions, or gives a monitor its first query, makes a query match answer to
   * them (ADR-271); any other patch keeps the mark, so an older query row stays as is (ADR-239).
   */
  async #save({
    input,
    resumesAutoPause,
    namesPreconditions,
    retried = false,
  }: {
    input: MonitorUpdateInput;
    resumesAutoPause: boolean;
    namesPreconditions: boolean;
    retried?: boolean;
  }): Promise<Monitor> {
    const [[existing], unreadable] = await Promise.all([
      this.#monitors.getAllByIds({ monitorIds: [input.id], projectId: input.projectId }),
      this.#monitors.findUnreadableQuerySettings({ id: input.id, projectId: input.projectId }),
    ]);
    const columns = await this.#queries.columnsFor({
      projectId: input.projectId,
      write: input,
      existing,
      unreadable,
    });
    await this.#dependencies.assertSavable({
      projectId: input.projectId,
      monitorId: input.id,
      matchPlan: columns.matchPlan,
    });
    const write = {
      ...input,
      ...columns,
      ...(input.level === undefined ? {} : { level: storedMonitorLevel(input.level) }),
    };
    // A system-created evaluation turned into another workload is billed from this write on.
    const repurposed = existing?.systemCreated === true && repurposesMonitor({ existing, write });
    const resumed = resumesAutoPause && resumesOnSave({ existing, write: input });
    const addsFirstQuery = !existing?.query && typeof columns.query === "string";
    // The query-only mark reads the query this write keeps, so the write holds to it (ADR-271).
    const keepsQuery = existing && columns.query === undefined;
    try {
      return await this.#asReaderSees(
        await this.#monitors.update({
          ...input,
          ...columns,
          preconditions: storedPreconditionsOf({ input, columns, existing }),
          ...(repurposed ? { systemCreated: false } : {}),
          ...(resumed ? { enabled: true } : {}),
          ...(namesPreconditions || addsFirstQuery
            ? { preconditionsAfterQuery: true as const }
            : {}),
          ...(keepsQuery ? { readQuery: existing.query ?? null } : {}),
        }),
      );
    } catch (error) {
      if (!keepsQuery || retried || !(error instanceof MonitorNotFoundError)) throw error;
      return this.#save({ input, resumesAutoPause, namesPreconditions, retried: true });
    }
  }

  async #asReaderSees(monitor: Monitor): Promise<Monitor> {
    const [shown] = await this.#queries.forReaders({
      projectId: monitor.projectId,
      monitors: [monitor],
    });
    return shown ?? monitor;
  }

  /**
   * Creates or replaces the monitor an experiment is published as. A wizard
   * experiment publishes to exactly one monitor, keyed by experiment id — so
   * "Save as monitor" pressed twice edits the same monitor, not a second one.
   */
  upsertForExperiment(input: MonitorExperimentUpsertInput): Promise<Monitor> {
    return this.#monitors.upsertForExperiment(input);
  }

  /** Applies a partial change, keeping every field the caller did not mention. */
  async patch(input: MonitorPatchInput): Promise<Monitor> {
    const { id, projectId, changes } = input;
    const existing = await this.#monitors.getById({ id, projectId });
    await this.#monitors.assertPatchParametersWillRun({ existing, changes });

    // Settings that no longer parse against their evaluator's schema are
    // replaced with an empty object rather than carried forward, so a monitor
    // whose evaluator changed shape does not fail every later edit.
    const existingParameters = monitorSettingsSchema.safeParse(existing.parameters);

    return this.#save({
      resumesAutoPause: false,
      namesPreconditions: changes.preconditions !== undefined,
      input: {
        id,
        projectId,
        name: changes.name ?? existing.name,
        checkType: changes.checkType ?? existing.checkType,
        executionMode: changes.executionMode ?? existing.executionMode,
        preconditions: changes.preconditions ?? existing.preconditions,
        parameters:
          changes.parameters ?? (existingParameters.success ? existingParameters.data : {}),
        mappings: changes.mappings !== undefined ? changes.mappings : existing.mappings,
        sample: changes.sample ?? existing.sample,
        // A patch names what it changes, so a monitor that paused itself stays paused.
        enabled: changes.enabled,
        evaluatorId: changes.evaluatorId,
        evaluatorLabel: changes.evaluatorLabel,
        actorId: input.actorId,
        level: changes.level,
        query: changes.query,
        endRule: changes.endRule,
        schedule: changes.schedule,
        dailyCapUsd: changes.dailyCapUsd,
        threadIdleTimeout: changes.threadIdleTimeout,
      },
    });
  }

  /** Enables or disables a monitor the project actually has. */
  async toggle(input: MonitorToggleInput): Promise<{ success: true }> {
    await this.#monitors.getById({ id: input.id, projectId: input.projectId });

    return this.#monitors.toggle(input);
  }

  /** Removes a monitor the project actually has. */
  async delete(input: MonitorIdInput): Promise<{ success: true }> {
    await this.#monitors.getById(input);

    return this.#monitors.delete(input);
  }

  /**
   * Replicates a monitor with its evaluator into another project; rolls back
   * both if the insert fails.
   */
  async copy(input: MonitorCopyInput): Promise<Monitor> {
    const { monitorId, sourceProjectId, targetProjectId, actor } = input;

    // The declared check covers the project being copied INTO. Standing in the
    // project copied FROM is a second question, and only the caller's own
    // grants there can answer it.
    await this.#assertMayManage({ actor, projectId: sourceProjectId });

    const source = await this.getById({ id: monitorId, projectId: sourceProjectId });

    let newEvaluatorId: string | null = null;
    let newWorkflowId: string | null = null;

    if (source.evaluatorId) {
      const copied = await this.#replication.copyEvaluatorToProject({
        evaluatorId: source.evaluatorId,
        sourceProjectId,
        targetProjectId,
        actor,
      });
      newEvaluatorId = copied.id;
      newWorkflowId = copied.workflowId;
    }

    try {
      return await this.#asReaderSees(
        await this.replicate({
          sourceMonitorId: monitorId,
          sourceProjectId,
          targetProjectId,
          evaluatorId: newEvaluatorId,
          actorId: input.actorId ?? null,
        }),
      );
    } catch (createError) {
      await this.#replication.rollback({
        evaluatorId: newEvaluatorId,
        workflowId: newWorkflowId,
        projectId: targetProjectId,
      });
      throw createError;
    }
  }

  replicate(input: MonitorReplicationInput): Promise<Monitor> {
    return this.#monitors.replicate(input);
  }

  getEnabledOnMessageMonitors(projectId: string): Promise<MonitorSummary[]> {
    return this.#catalogue.getEnabledOnMessageMonitors(projectId);
  }

  listBatchSchedules(input: { afterId?: string; limit: number }): Promise<MonitorBatchSchedule[]> {
    return this.#catalogue.listBatchSchedules(input);
  }

  findDependents(input: MonitorIdInput): Promise<MonitorDependent[]> {
    return this.#dependencies.findDependents(input);
  }

  listEnabledGuardrailMonitors(
    input: MonitorEnabledGuardrailInput,
  ): Promise<EnabledGuardrailMonitor[]> {
    return this.#monitors.listEnabledGuardrailMonitors(input);
  }

  getAllByIds(input: { monitorIds: string[]; projectId: string }): Promise<Monitor[]> {
    return this.#monitors.getAllByIds(input);
  }

  deleteForExperiment(input: { projectId: string; experimentId: string }): Promise<void> {
    return this.#monitors.deleteForExperiment(input);
  }

  /** Standing in the project a monitor is copied FROM, which is the caller's own. */
  async #assertMayManage(
    input: Readonly<{ actor: Readonly<{ id: string }>; projectId: string }>,
  ): Promise<void> {
    const permitted = await this.#holds(input.actor, input.projectId, "evaluations:manage");

    if (!permitted) throw new MonitorSourceProjectForbiddenError(input.projectId);
  }

  #holds(
    actor: Readonly<{ id: string }>,
    projectId: string,
    permission: AuthzPermission,
  ): Promise<boolean> {
    return this.#permissions.hasProjectPermission({ userId: actor.id, projectId, permission });
  }

  // ── the platform's own links ──────────────────────────────────────────────

  /**
   * The platform's own address for one monitor resource. A deployment that
   * serves this family but named no public origin refuses by name.
   */
  countUsage(input: { projectIds: readonly string[]; since?: number }): Promise<MonitorUsageCount> {
    return this.#usage.countUsage(input);
  }

  async moveToQueries(input: MonitorMoveInput): Promise<MonitorMoveReport> {
    const { aborted: _aborted, ...report } = await this.#move.moveToQueries(input);
    return report;
  }

  /** The `monitor:move-to-queries` tenant step's pass over one organization. */
  moveTenantToQueries(input: {
    tenantId: string;
    signal?: AbortSignal;
  }): Promise<TenantMigrationOutcome> {
    return this.#move.migrateTenant(input);
  }

  platformUrl(input: { projectSlug: string; path: string }): string {
    if (this.#publicBaseUrl === undefined) {
      throw new Error(
        "The monitors REST family was asked for a platform link, but this deployment named no public base URL",
      );
    }

    return monitorPlatformUrl({ publicBaseUrl: this.#publicBaseUrl, ...input });
  }
}
