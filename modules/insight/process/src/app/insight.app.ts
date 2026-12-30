/**
 * The insight module: what its doors call. Every operation asks the `release_insights` gate
 * first (a card's actions and the agent reads `release_insight_actions` too), then hands the work
 * to the service, which answers for the caller's own insights only.
 */

import { AnalyticsApi } from "@langwatch/analytics-contract";
import { AuditLogApi } from "@langwatch/audit-log-contract";
import { AuthzApi } from "@langwatch/authz-contract";
import { DashboardApi } from "@langwatch/dashboard-contract";
import { DataRetentionApi } from "@langwatch/data-retention-contract";
import type { EventingCommands, ProcessStore } from "@langwatch/eventing";
import { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import {
  type CommentOnInsightInput,
  type ConfigureInsightDailyRunInput,
  InsightApi,
  type FileInsightInput,
  type FileTeamInsightInput,
  type InsightActionRun,
  type InsightClicker,
  type InsightCommentSent,
  type InsightBoardDailyRun,
  type InsightBoardDailyRunScope,
  type InsightDailyRun,
  type InsightDailyRunRequested,
  type InsightDailyRunSetting,
  type FindInsightsBySourceInput,
  type GetInsightReactionsInput,
  type InsightEntry,
  type InsightReactions,
  type InsightRecord,
  type InsightApi as InsightApiContract,
  type InsightOperatorDailySchedule,
  type PostponeInsightInput,
  type RequestInsightDailyRunInput,
  type RunInsightActionInput,
  type TurnOffInsightDailyRunInput,
} from "@langwatch/insight-contract";
import { insightConfig, type InsightServerConfig } from "@langwatch/insight-contract/config";
import { LangyApi } from "@langwatch/langy-contract";
import { NotificationService } from "@langwatch/notification-contract";
import { OrganizationApi } from "@langwatch/organization-contract";
import type { FeatureSetup } from "@langwatch/process";
import { ProjectApi } from "@langwatch/project-contract";
import { UserApi } from "@langwatch/user-contract";

import type { InsightChannels } from "../channels/insight.channels.ts";
import {
  buildInsightDailyRunPipeline,
  type InsightDailyRunPipelineDefinition,
} from "../eventing/insight-daily-run.pipeline.ts";
import {
  buildInsightPipeline,
  type InsightPipelineDefinition,
} from "../eventing/insight.pipeline.ts";
import type { InsightRepositories } from "../repositories/insight.repositories.ts";
import { InsightActionService } from "../services/insight-action.service.ts";
import { InsightBoardCheckService } from "../services/insight-board-check.service.ts";
import { InsightCommandsService } from "../services/insight-commands.service.ts";
import { InsightDailyRunAuditService } from "../services/insight-daily-run-audit.service.ts";
import { InsightDailyRunCommandsService } from "../services/insight-daily-run-commands.service.ts";
import { InsightDailyRunMetricsService } from "../services/insight-daily-run-metrics.service.ts";
import { InsightDailyRunService } from "../services/insight-daily-run.service.ts";
import { InsightDailyScheduleCleanupService } from "../services/insight-daily-schedule-cleanup.service.ts";
import { InsightDailyScheduleOperatorService } from "../services/insight-daily-schedule-operator.service.ts";
import { InsightDailyScheduleReconcileService } from "../services/insight-daily-schedule-reconcile.service.ts";
import { InsightDailyScheduleService } from "../services/insight-daily-schedule.service.ts";
import { InsightReactionService } from "../services/insight-reaction.service.ts";
import { InsightRolloutService } from "../services/insight-rollout.service.ts";
import { InsightRunGateService } from "../services/insight-run-gate.service.ts";
import { InsightRunQueryService } from "../services/insight-run-query.service.ts";
import { InsightService } from "../services/insight.service.ts";

type InsightSetup = FeatureSetup<
  typeof InsightModule.dependencies,
  InsightServerConfig,
  InsightRepositories,
  InsightChannels
>;

type Reader = { userId: string };
type Clicked = Reader & { clicker: InsightClicker };
type ReaderScope = { projectId: string; insightId: string } & Reader;

export class InsightModule implements InsightApiContract {
  static readonly contract = InsightApi;
  static readonly config = insightConfig;
  static readonly dependencies = {
    featureFlags: FeatureFlagApi,
    projects: ProjectApi,
    /** What a daily run asks before it starts: the person, their access and the board. */
    users: UserApi,
    authz: AuthzApi,
    dashboards: DashboardApi,
    /** The turn a daily run reads the board with, as the person and read-only. */
    langy: LangyApi,
    /** Runs a board's queries, admits the one a finding keeps, and says if any trace arrived. */
    analytics: AnalyticsApi,
    /** Where each run's outcome is written down, for the person it acted for. */
    auditLog: AuditLogApi,
    /** Whether the organisation holds a confirmed member, asked where mail is sent (ADR-220). */
    organizations: OrganizationApi,
    /** Each project's retention, which its insight event rows are stamped with. */
    retention: DataRetentionApi,
    notifications: NotificationService,
  };

  readonly #insights: InsightService;
  readonly #actions: InsightActionService;
  readonly #reactions: InsightReactionService;
  readonly #commands: InsightCommandsService;
  readonly #rollout: InsightRolloutService;
  readonly #pipeline: InsightPipelineDefinition;
  readonly #dailySchedules: InsightDailyScheduleService;
  readonly #scheduleReconcile: InsightDailyScheduleReconcileService;
  readonly #scheduleOperator: InsightDailyScheduleOperatorService;
  readonly #dailyRunCommands: InsightDailyRunCommandsService;
  readonly #dailyRunPipeline: InsightDailyRunPipelineDefinition;
  readonly #runs: InsightDailyRunService;

  private constructor(parts: {
    insights: InsightService;
    actions: InsightActionService;
    reactions: InsightReactionService;
    commands: InsightCommandsService;
    rollout: InsightRolloutService;
    pipeline: InsightPipelineDefinition;
    dailySchedules: InsightDailyScheduleService;
    scheduleReconcile: InsightDailyScheduleReconcileService;
    scheduleOperator: InsightDailyScheduleOperatorService;
    dailyRunCommands: InsightDailyRunCommandsService;
    dailyRunPipeline: InsightDailyRunPipelineDefinition;
    runs: InsightDailyRunService;
  }) {
    this.#insights = parts.insights;
    this.#actions = parts.actions;
    this.#reactions = parts.reactions;
    this.#commands = parts.commands;
    this.#rollout = parts.rollout;
    this.#pipeline = parts.pipeline;
    this.#dailySchedules = parts.dailySchedules;
    this.#scheduleReconcile = parts.scheduleReconcile;
    this.#scheduleOperator = parts.scheduleOperator;
    this.#dailyRunCommands = parts.dailyRunCommands;
    this.#dailyRunPipeline = parts.dailyRunPipeline;
    this.#runs = parts.runs;
  }

  static create(setup: InsightSetup): InsightModule {
    const { repositories, dependencies, channels, config } = setup;
    const retention = {
      resolve: (tenantId: string) =>
        dependencies.retention.getResolvedForProject({ projectId: tenantId }),
    };
    const commands = InsightCommandsService.create();
    const dailyRunCommands = InsightDailyRunCommandsService.create();
    const rollout = InsightRolloutService.create({
      featureFlags: dependencies.featureFlags,
      projects: dependencies.projects,
    });
    const runs = InsightDailyRunService.create({
      gate: InsightRunGateService.create({
        rollout,
        projects: dependencies.projects,
        users: dependencies.users,
        authz: dependencies.authz,
        dashboards: dependencies.dashboards,
        organizations: dependencies.organizations,
        mail: dependencies.notifications,
      }),
      boardCheck: InsightBoardCheckService.create({
        analytics: dependencies.analytics,
        insights: repositories.insights,
        commands,
        rollout,
      }),
      langy: dependencies.langy,
      insights: repositories.insights,
      traces: dependencies.analytics,
      queries: InsightRunQueryService.create({ analytics: dependencies.analytics }),
      insightCommands: commands,
      runCommands: dailyRunCommands,
      metrics: InsightDailyRunMetricsService.create(),
      rollout,
      turnDeadlineMs: config.dailyRunTurnWaitMs,
    });
    const scheduleReconcile = InsightDailyScheduleReconcileService.create({
      schedules: repositories.dailySchedules,
      commands: dailyRunCommands,
    });
    return new InsightModule({
      insights: InsightService.create({
        insights: repositories.insights,
        commands,
        turnSources: channels.turnSources,
        rollout,
      }),
      actions: InsightActionService.create({
        insights: repositories.insights,
        schedules: repositories.dailySchedules,
        commands,
        langy: channels.langy,
      }),
      reactions: InsightReactionService.create({ insights: repositories.insights }),
      commands,
      rollout,
      pipeline: buildInsightPipeline({
        insightStore: repositories.insightProjection,
        readerStore: repositories.insightReaderProjection,
        retention,
      }),
      dailySchedules: InsightDailyScheduleService.create({
        schedules: repositories.dailySchedules,
        commands: dailyRunCommands,
        dashboards: dependencies.dashboards,
      }),
      scheduleReconcile,
      scheduleOperator: InsightDailyScheduleOperatorService.create({
        schedules: repositories.dailySchedules,
      }),
      dailyRunCommands,
      dailyRunPipeline: buildInsightDailyRunPipeline({
        scheduleStore: repositories.dailyScheduleProjection,
        runInFlightStore: repositories.runInFlightProjection,
        runs,
        reconcile: scheduleReconcile,
        audit: InsightDailyRunAuditService.create({ auditLog: dependencies.auditLog }),
        cleanup: InsightDailyScheduleCleanupService.create({
          schedules: repositories.dailySchedules,
          commands: dailyRunCommands,
          projects: dependencies.projects,
        }),
        retention,
      }),
      runs,
    });
  }

  /** The pipeline `insight_processing` registers, built once by {@link create}. */
  eventingPipeline(): InsightPipelineDefinition {
    return this.#pipeline;
  }

  /** Binds the registered pipeline's own senders; every insight write goes through them. */
  connectCommands(commands: EventingCommands<InsightPipelineDefinition>): void {
    this.#commands.connect(commands);
  }

  /**
   * The pipeline `insight_daily_run` registers, built once by {@link create}. The process that
   * hosts it lends its process store, which the reconcile pass and the operator's list read
   * each schedule's wake from, and a run asks whether it is still its schedule's.
   */
  dailyRunPipeline({
    processStore,
  }: {
    processStore: ProcessStore;
  }): InsightDailyRunPipelineDefinition {
    this.#scheduleReconcile.connect(processStore);
    this.#scheduleOperator.connect(processStore);
    this.#runs.connect(processStore);
    return this.#dailyRunPipeline;
  }

  /** Binds the daily run pipeline's own senders; a run's request and outcome go through them. */
  connectDailyRunCommands(commands: EventingCommands<InsightDailyRunPipelineDefinition>): void {
    this.#dailyRunCommands.connect(commands);
  }

  async findInsights(input: { projectId: string; userId: string }): Promise<InsightEntry[]> {
    await this.#rollout.assertEnabled(input);
    return this.#insights.findForReader(input);
  }

  async findTeamInsights(input: { projectId: string; userId: string }): Promise<InsightEntry[]> {
    await this.#rollout.assertEnabled(input);
    return this.#insights.findTeamForReader(input);
  }

  async fileInsight(input: FileInsightInput & { userId: string }): Promise<InsightEntry> {
    await this.#rollout.assertEnabled(input);
    return this.#insights.file(input);
  }

  async fileTeamInsight(input: FileTeamInsightInput): Promise<InsightRecord> {
    await this.#rollout.assertEnabled(input);
    return this.#insights.fileForTeam(input);
  }

  async markInsightsSeen(input: {
    projectId: string;
    insightIds: readonly string[];
    userId: string;
  }): Promise<void> {
    await this.#rollout.assertEnabled(input);
    await this.#insights.markSeen(input);
  }

  async archiveInsight(input: ReaderScope): Promise<void> {
    await this.#rollout.assertEnabled(input);
    await this.#insights.archive(input);
  }

  async keepInsight(input: ReaderScope): Promise<void> {
    await this.#rollout.assertEnabled(input);
    await this.#insights.keep(input);
  }

  async runInsightAction(input: RunInsightActionInput & Clicked): Promise<InsightActionRun> {
    await this.#rollout.assertActionsEnabled(input);
    return this.#actions.run(input);
  }

  async commentOnInsight(input: CommentOnInsightInput & Clicked): Promise<InsightCommentSent> {
    await this.#rollout.assertActionsEnabled(input);
    return this.#actions.comment(input);
  }

  async postponeInsight(input: PostponeInsightInput & Reader): Promise<void> {
    await this.#rollout.assertActionsEnabled(input);
    await this.#insights.postpone(input);
  }

  async getReactions(input: GetInsightReactionsInput): Promise<InsightReactions[]> {
    await this.#rollout.assertEnabled(input);
    return this.#reactions.find(input);
  }

  async getInsightReactions(input: {
    projectId: string;
    insightId: string;
  }): Promise<InsightReactions> {
    await this.#rollout.assertEnabled(input);
    return this.#reactions.get(input);
  }

  async findBySource(input: FindInsightsBySourceInput): Promise<InsightRecord[]> {
    await this.#rollout.assertEnabled(input);
    return this.#insights.findBySource(input);
  }

  async listInsightsForAgent(input: { projectId: string } & Reader): Promise<InsightEntry[]> {
    await this.#rollout.assertActionsEnabled(input);
    return this.#insights.findForReader(input);
  }

  async getInsightForAgent(input: ReaderScope): Promise<InsightEntry> {
    await this.#rollout.assertActionsEnabled(input);
    return this.#insights.getForReader(input);
  }

  /** With the flag off no run is asked for; one already asked for is skipped when it starts. */
  async requestDailyRun(input: RequestInsightDailyRunInput): Promise<{ requestId: string }> {
    await this.#rollout.assertEnabled(input);
    return this.#dailySchedules.requestRun(input);
  }

  async runDailyRunNow(input: RequestInsightDailyRunInput): Promise<InsightDailyRunRequested> {
    await this.#rollout.assertEnabled(input);
    return this.#dailySchedules.runNow(input);
  }

  async findDailyRuns(input: { projectId: string; userId: string }): Promise<InsightDailyRun[]> {
    await this.#rollout.assertEnabled(input);
    return this.#dailySchedules.findForUser(input);
  }

  async findDailyRunSettings(input: {
    projectId: string;
    userId: string;
  }): Promise<InsightBoardDailyRun[]> {
    await this.#rollout.assertEnabled(input);
    return this.#dailySchedules.findSettingsForUser(input);
  }

  async getDailyRunSetting(
    input: InsightBoardDailyRunScope & Reader,
  ): Promise<InsightDailyRunSetting> {
    await this.#rollout.assertEnabled(input);
    return this.#dailySchedules.getSetting(input);
  }

  async configureDailyRun(input: ConfigureInsightDailyRunInput & Reader): Promise<void> {
    await this.#rollout.assertEnabled(input);
    await this.#dailySchedules.configure(input);
  }

  async turnOffDailyRun(input: TurnOffInsightDailyRunInput & Reader): Promise<void> {
    await this.#rollout.assertEnabled(input);
    await this.#dailySchedules.turnOff(input);
  }

  /** Across projects, so no project's flag is asked: the operator's door asks the operator. */
  findOperatorDailySchedules(input: { limit: number }): Promise<InsightOperatorDailySchedule[]> {
    return this.#scheduleOperator.find(input);
  }
}
