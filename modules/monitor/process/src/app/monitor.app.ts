/**
 * The monitor feature's application layer; all business rules for monitors
 * live here.
 */
import { AnalyticsApi } from "@langwatch/analytics-contract";
import { type AuthzPermission } from "@langwatch/authorization";
import { AuthzApi } from "@langwatch/authz-contract";
import { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import { EvaluatorApi } from "@langwatch/evaluator-contract";
import { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { generate } from "@langwatch/ksuid";
import { ReactEmailMailRenderer } from "@langwatch/mail";
import {
  findModelsIn,
  ModelProviderApi,
  type ModelSaveWarning,
} from "@langwatch/model-provider-contract";
import {
  MonitorApi,
  monitorConfig,
  MonitorSourceProjectForbiddenError,
  type Monitor,
  type MonitorAppliedTemplates,
  type MonitorApplyTemplatesInput,
  type MonitorCopyInput,
  type MonitorPiiCheckTerms,
  type MonitorTemplateSpanNames,
  type MonitorTemplatesPreview,
  type MonitorCreateInput,
  type MonitorDependent,
  type MonitorDescribeQueryInput,
  type MonitorEnabledGuardrailInput,
  type MonitorExperimentUpsertInput,
  type MonitorIdInput,
  type MonitorLevelInput,
  type MonitorNameAvailabilityInput,
  type MonitorPatchInput,
  type MonitorRunningEvaluator,
  type MonitorSpendingAsker,
  type MonitorSpendingPreview,
  type MonitorQueryDefaults,
  type MonitorQueryDescription,
  type MonitorQueryRewrite,
  type MonitorReplicationInput,
  type MonitorRewriteQueryInput,
  type MonitorServerConfig,
  type MonitorToggleInput,
  type MonitorUpdateInput,
  type MonitorWithEvaluator,
  type MonitorsOfEvaluatorInput,
  type MonitorModelCount,
  type MonitorModelRun,
  type MonitorModelRunQuery,
  type MonitorPromptConditions,
  type MonitorPromptConditionsQuery,
  type MonitorUsageCount,
  type EnabledGuardrailMonitor,
  type MonitorBatchSchedule,
  type MonitorPlace,
  type MonitorSummary,
  type MonitorStoredQuerySetting,
  type MonitorMoveInput,
  type MonitorMoveReport,
  type MonitorModelCheck,
} from "@langwatch/monitor-contract";
import { NotificationService } from "@langwatch/notification-contract";
import type { FeatureSetup } from "@langwatch/process";
import { ProjectApi } from "@langwatch/project-contract";
import type { TenantMigrationOutcome } from "@langwatch/system-migrations";
import { UserApi } from "@langwatch/user-contract";
import { WorkflowApi } from "@langwatch/workflow-contract";

import type { MonitorChannels } from "../channels/monitor.channels.ts";
import {
  buildMonitorAutoPausePipeline,
  type MonitorAutoPausePipeline,
} from "../eventing/monitor-auto-pause.pipeline.ts";
import {
  buildMonitorEvaluatorCleanupPipeline,
  type MonitorEvaluatorCleanupPipeline,
} from "../eventing/monitor-evaluator-cleanup.pipeline.ts";
import type { MonitorRepositories } from "../repositories/monitor.repositories.ts";
import { monitorPlatformUrl } from "../rules/monitor-platform-url.rules.ts";
import { MonitorAutoPauseService } from "../services/monitor-auto-pause.service.ts";
import { MonitorCatalogService } from "../services/monitor-catalog.service.ts";
import { MonitorDailyCapService } from "../services/monitor-daily-cap.service.ts";
import { MonitorDependencyService } from "../services/monitor-dependency.service.ts";
import {
  MonitorLifecycleFactsService,
  type MonitorLifecycleSenders,
} from "../services/monitor-lifecycle-facts.service.ts";
import { MonitorMoveHoldService } from "../services/monitor-move-hold.service.ts";
import { MonitorMoveService } from "../services/monitor-move.service.ts";
import { MonitorParametersService } from "../services/monitor-parameters.service.ts";
import { MonitorQueryRewriteService } from "../services/monitor-query-rewrite.service.ts";
import { MonitorQueryService } from "../services/monitor-query.service.ts";
import { MonitorReplicationService } from "../services/monitor-replication.service.ts";
import { MonitorRetiredMoveService } from "../services/monitor-retired-move.service.ts";
import { MonitorRunningEvaluatorService } from "../services/monitor-running-evaluator.service.ts";
import { MonitorSaveService } from "../services/monitor-save.service.ts";
import { MonitorSpendingEstimateService } from "../services/monitor-spending-estimate.service.ts";
import { MonitorSpendingService } from "../services/monitor-spending.service.ts";
import { MonitorTemplateService } from "../services/monitor-template.service.ts";
import { MonitorService } from "../services/monitor.service.ts";

/** The app's KSUID resource for a monitor row (`KSUID_RESOURCES.MONITOR`). */
const MONITOR_KSUID_RESOURCE = "monitor";

type MonitorSetup = FeatureSetup<
  typeof MonitorModule.dependencies,
  MonitorServerConfig,
  MonitorRepositories,
  MonitorChannels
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
    /** The models the project can call: a template's LLM judge, and the one Langy edits on. */
    modelProviders: ModelProviderApi,
    /** Whether the project's plan or licence includes paid PII detection. */
    privacy: DataPrivacyApi,
  };
  /** The shared deployment origin, absent where the deployment named no `BASE_HOST`. */
  static readonly config = monitorConfig;

  #monitors: MonitorService;
  #running: MonitorRunningEvaluatorService;
  #usage: MonitorRepositories["monitors"];
  #catalogue: MonitorCatalogService;
  #permissions: AuthzApi;
  #replication: MonitorReplicationService;
  #autoPause: MonitorAutoPauseService;
  #dailyCap: MonitorDailyCapService;
  #queries: MonitorQueryService;
  #rewrites: MonitorQueryRewriteService;
  #dependencies: MonitorDependencyService;
  #saves: MonitorSaveService;
  #spending: MonitorSpendingService;
  #templates: MonitorTemplateService;
  #move: MonitorMoveService;
  #retiredMove: MonitorRetiredMoveService;
  readonly #privacy: DataPrivacyApi;
  readonly #modelProviders: ModelProviderApi;
  readonly #lifecycleFacts = MonitorLifecycleFactsService.create();
  readonly #publicBaseUrl: string | undefined;

  private constructor({ repositories, dependencies, config, channels }: MonitorSetup) {
    const { publicBaseUrl } = config;
    this.#privacy = dependencies.privacy;
    this.#monitors = MonitorService.create({
      repository: repositories.monitors,
      evaluators: dependencies.evaluators,
      featureFlags: dependencies.featureFlags,
      users: dependencies.users,
      privacy: dependencies.privacy,
      generateId: () => generate(MONITOR_KSUID_RESOURCE).toString(),
      lifecycleFacts: this.#lifecycleFacts,
    });
    this.#running = MonitorRunningEvaluatorService.create({ repository: repositories.monitors });
    this.#catalogue = MonitorCatalogService.create({ repository: repositories.monitors });
    this.#queries = MonitorQueryService.create({
      analytics: dependencies.analytics,
      featureFlags: dependencies.featureFlags,
      projects: dependencies.projects,
      evaluators: dependencies.evaluators,
    });
    this.#rewrites = MonitorQueryRewriteService.create({
      analytics: dependencies.analytics,
      models: dependencies.modelProviders,
      isEnabled: (projectId) => this.#queries.isEnabled(projectId),
      describe: (input) => this.#queries.describe(input),
      findEvaluations: (input) => this.#monitors.getAllForProject(input),
    });
    this.#dependencies = MonitorDependencyService.create({ repository: repositories.monitors });
    this.#saves = MonitorSaveService.create({
      monitors: this.#monitors,
      queries: this.#queries,
      dependencies: this.#dependencies,
    });
    const switches = MonitorParametersService.create({
      evaluators: dependencies.evaluators,
      featureFlags: dependencies.featureFlags,
    });
    this.#spending = MonitorSpendingService.create({
      monitors: this.#monitors,
      saves: this.#saves,
      estimates: MonitorSpendingEstimateService.create({
        evaluators: dependencies.evaluators,
        estimates: channels.estimates,
        switches,
      }),
      evaluators: dependencies.evaluators,
      featureFlags: dependencies.featureFlags,
      projects: dependencies.projects,
      switches,
    });
    const holds = MonitorMoveHoldService.create({
      flags: dependencies.featureFlags,
      isSaas: config.isSaas,
    });
    this.#move = MonitorMoveService.create({
      repository: repositories.monitors,
      evaluators: dependencies.evaluators,
      queries: this.#queries,
      projects: dependencies.projects,
      holds,
    });
    this.#retiredMove = MonitorRetiredMoveService.create({
      repository: repositories.monitors,
      evaluators: dependencies.evaluators,
      projects: dependencies.projects,
      holds,
    });
    this.#templates = MonitorTemplateService.create({
      evaluators: dependencies.evaluators,
      analytics: dependencies.analytics,
      modelProviders: dependencies.modelProviders,
      isEnabled: (projectId) => this.#queries.isEnabled(projectId),
      describe: (input) => this.#queries.describe(input),
      isNameAvailable: (input) => this.#monitors.isNameAvailable(input),
      createMonitor: (input) => this.create(input),
      deleteMonitor: (input) => this.delete(input),
    });
    this.#usage = repositories.monitors;
    this.#modelProviders = dependencies.modelProviders;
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
      hasQueryPage: (projectId) => this.#queries.isEnabled(projectId),
      ...(publicBaseUrl === undefined
        ? {}
        : {
            platformUrl: (input: { projectSlug: string; path: string }) =>
              monitorPlatformUrl({ publicBaseUrl, ...input }),
          }),
    });
  }

  static create(setup: MonitorSetup): MonitorModule {
    return new MonitorModule(setup);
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

  rewriteQuery(input: MonitorRewriteQueryInput): Promise<MonitorQueryRewrite> {
    return this.#rewrites.rewrite(input);
  }

  getQueryDefaults(input: {
    projectId: string;
    level: MonitorLevelInput;
    evaluatorId?: string | undefined;
  }): Promise<MonitorQueryDefaults> {
    return this.#queries.defaults(input);
  }

  applyTemplates(input: MonitorApplyTemplatesInput): Promise<MonitorAppliedTemplates> {
    return this.#templates.applyTemplates(input);
  }

  previewTemplates(input: MonitorApplyTemplatesInput): Promise<MonitorTemplatesPreview> {
    return this.#templates.previewTemplates(input);
  }

  async getPiiCheckTerms(input: {
    projectId: string;
    viewer: Readonly<{ id: string }>;
  }): Promise<MonitorPiiCheckTerms> {
    const { projectId, viewer } = input;
    const [{ terms, ...maximum }, canViewCost] = await Promise.all([
      this.#privacy.getPiiCheckTerms({ projectId }),
      this.#holds(viewer, projectId, "cost:view"),
    ]);
    const hidden = canViewCost ? {} : { monthlyMaximumNanoUsd: null, usedNanoUsd: null };
    return { kind: terms.kind, ...maximum, ...hidden };
  }

  async acceptPiiChecksPrice(input: { projectId: string; userId: string }): Promise<void> {
    await this.#privacy.acceptPiiChecksPrice(input);
  }

  findTemplateSpanNames(input: { projectId: string }): Promise<MonitorTemplateSpanNames> {
    return this.#templates.findSpanNames(input);
  }

  findByEvaluator(input: MonitorsOfEvaluatorInput): Promise<{ id: string; name: string }[]> {
    return this.#monitors.findByEvaluator(input);
  }

  findRunningByEvaluator(input: MonitorsOfEvaluatorInput): Promise<MonitorRunningEvaluator[]> {
    return this.#running.findRunning(input);
  }

  findGuardrailsByEvaluator(input: MonitorsOfEvaluatorInput): Promise<MonitorWithEvaluator[]> {
    return this.#monitors.findGuardrailsByEvaluator(input);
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

  async checkModelsForSave(input: MonitorModelCheck): Promise<ModelSaveWarning[]> {
    const { projectId, id, parameters } = input;
    const models = findModelsIn(parameters);
    if (models.length === 0) return [];
    const saved = id ? await this.findById({ id, projectId }) : undefined;
    // Nothing to check: the change that follows answers that there is no such monitor.
    if (id && !saved) return [];
    const savedModels = findModelsIn(saved?.parameters);
    return this.#modelProviders.checkModelsForSave({ projectId, models, savedModels });
  }

  create(input: MonitorCreateInput): Promise<Monitor> {
    return this.#saves.create(input);
  }

  previewCreate(
    input: MonitorCreateInput,
    by: MonitorSpendingAsker,
  ): Promise<MonitorSpendingPreview> {
    return this.#spending.previewCreate(input, by);
  }

  update(input: MonitorUpdateInput): Promise<Monitor> {
    return this.#saves.update(input);
  }

  patch(input: MonitorPatchInput): Promise<Monitor> {
    return this.#saves.patch(input);
  }

  previewPatch(
    input: MonitorPatchInput,
    by: MonitorSpendingAsker,
  ): Promise<MonitorSpendingPreview> {
    return this.#spending.previewPatch(input, by);
  }

  previewEnable(input: MonitorIdInput, by: MonitorSpendingAsker): Promise<MonitorSpendingPreview> {
    return this.#spending.previewEnable(input, by);
  }

  /**
   * Creates or replaces the monitor an experiment is published as. A wizard
   * experiment publishes to exactly one monitor, keyed by experiment id — so
   * "Save as monitor" pressed twice edits the same monitor, not a second one.
   */
  async upsertForExperiment(input: MonitorExperimentUpsertInput): Promise<Monitor> {
    return this.#saves.asReaderSees(await this.#monitors.upsertForExperiment(input));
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
      return await this.#saves.asReaderSees(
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

  /** Refuses a query the target project would not save, before the copy is written. */
  async replicate(input: MonitorReplicationInput): Promise<Monitor> {
    const { sourceMonitorId, sourceProjectId, targetProjectId: projectId, evaluatorId } = input;
    const source = await this.#monitors.getById({
      id: sourceMonitorId,
      projectId: sourceProjectId,
    });
    const { matchPlan } = await this.#queries.matchPlanForCopy({ projectId, source, evaluatorId });
    await this.#dependencies.assertSavable({ projectId, matchPlan });
    return this.#monitors.replicate({ ...input, matchPlan });
  }

  getEnabledOnMessageMonitors(projectId: string): Promise<MonitorSummary[]> {
    return this.#catalogue.getEnabledOnMessageMonitors(projectId);
  }

  listBatchSchedules(input: { afterId?: string; limit: number }): Promise<MonitorBatchSchedule[]> {
    return this.#catalogue.listBatchSchedules(input);
  }

  listOnMessageMonitors(input: { afterId?: string; limit: number }): Promise<MonitorPlace[]> {
    return this.#catalogue.listOnMessageMonitors(input);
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

  /** The `monitor:move-retired-evaluators` tenant step's pass over one organization. */
  moveTenantRetiredEvaluators(input: {
    tenantId: string;
    signal?: AbortSignal;
  }): Promise<TenantMigrationOutcome> {
    return this.#retiredMove.migrateTenant(input);
  }

  countByOwnModel(input: { models: readonly string[] }): Promise<MonitorModelCount[]> {
    return this.#monitors.countByOwnModel(input);
  }

  findEnabledOnModels(input: MonitorModelRunQuery): Promise<MonitorModelRun[]> {
    return this.#monitors.findEnabledOnModels(input);
  }

  findPromptConditions(input: MonitorPromptConditionsQuery): Promise<MonitorPromptConditions[]> {
    return this.#monitors.findPromptConditions(input);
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
