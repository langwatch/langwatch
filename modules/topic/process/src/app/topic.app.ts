import { AutomationApi } from "@langwatch/automation-contract";
import { DataRetentionApi } from "@langwatch/data-retention-contract";
import { EvaluationApi } from "@langwatch/evaluation-contract";
import { EvaluatorApi } from "@langwatch/evaluator-contract";
import type { EventingCommands } from "@langwatch/eventing";
import { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { ModelProviderApi } from "@langwatch/model-provider-contract";
import { MonitorApi } from "@langwatch/monitor-contract";
import { createLogger } from "@langwatch/observability";
import type { FeatureSetup } from "@langwatch/process";
import { ProjectApi } from "@langwatch/project-contract";
import type { TenantMigrationOutcome } from "@langwatch/system-migrations";
import { nowInstant, type Instant } from "@langwatch/time";
import type {
  NamedTopicCounts,
  Topic,
  TopicApi,
  TopicClusteringRunHistoryEntry,
  TopicClusteringRunHistoryPage,
  TopicClusteringRunHistoryPageInput,
  TopicClusteringRequestInput,
  TopicClusteringStatus,
  TopicClusteringTriggerResult,
  TopicDefaultEvaluation,
  TopicHealth,
  TopicHealthInput,
  TopicNamesInput,
  TopicProjectInput,
  TopicWindowClusteringInput,
  TopicWindowClusteringResult,
  TopicWindowSignal,
} from "@langwatch/topic-contract";
import { TopicApi as TopicApiToken } from "@langwatch/topic-contract";
import { topicConfig, type TopicServerConfig } from "@langwatch/topic-contract/config";
import { TraceApi, type traceFilterInputSchema } from "@langwatch/trace-contract";
import type { z } from "zod";

import {
  createTopicClusteringProcessingPipeline,
  type TopicClusteringProcessingPipelineDefinition,
} from "../eventing/topic-clustering-processing.pipeline.ts";
import { TopicClusteringRunner } from "../eventing/topic-clustering-runner.intent.ts";
import { classifyClusteringError } from "../eventing/topic-clustering.intent.ts";
import {
  LegacyImportTopicClusteringMigration,
  type TopicSeedStepInput,
  type TopicSeedStepReport,
} from "../migrations/legacy-import.topic-clustering.migration.ts";
import type { TopicRepositories } from "../repositories/topic.repositories.ts";
import { TopicClusteringBootstrapService } from "../services/topic-clustering-bootstrap.service.ts";
import {
  EventingTopicClusteringCommandsService,
  EventingTopicClusteringOutcomeCommandsService,
} from "../services/topic-clustering-commands.service.ts";
import { TopicClusteringManualRunService } from "../services/topic-clustering-manual-run.service.ts";
import { OtelTopicClusteringMetricsService } from "../services/topic-clustering-metrics.service.ts";
import { ModelProviderTopicClusteringModelsService } from "../services/topic-clustering-models.service.ts";
import { EventingTopicClusteringScheduleService } from "../services/topic-clustering-schedule.service.ts";
import { TopicClusteringTriggerService } from "../services/topic-clustering-trigger.service.ts";
import { TopicCountsService } from "../services/topic-counts.service.ts";
import { TopicEvaluationAssignmentService } from "../services/topic-evaluation-assignment.service.ts";
import { TopicHealthService } from "../services/topic-health.service.ts";
import { TopicMoveBackfillService } from "../services/topic-move-backfill.service.ts";
import { TopicMoveHoldService } from "../services/topic-move-hold.service.ts";
import { TopicMovePaceService } from "../services/topic-move-pace.service.ts";
import { TopicMoveProvisioningService } from "../services/topic-move-provisioning.service.ts";
import { TopicMoveService } from "../services/topic-move.service.ts";
import { TopicRecentUseService } from "../services/topic-recent-use.service.ts";
import { TopicUnusedRemovalService } from "../services/topic-unused-removal.service.ts";
import { TopicWindowClusteringService } from "../services/topic-window-clustering.service.ts";
import { TopicService } from "../services/topic.service.ts";
import type { TopicBrowserApi } from "../transport/topic.trpc.ts";

/** Eventing-owned schedule read needed by the Topic status projection. */
export interface TopicClusteringScheduleReader {
  findNextWakeAt(input: { projectId: string }): Promise<Instant | null>;
}

const triggerLogger = createLogger("langwatch:topic:clustering-trigger");

type TopicSetup = FeatureSetup<
  typeof TopicModule.dependencies,
  TopicServerConfig,
  TopicRepositories
>;

export class TopicModule implements TopicApi, TopicBrowserApi {
  static readonly contract = TopicApiToken;
  static readonly config = topicConfig;
  static readonly dependencies = {
    evaluations: EvaluationApi,
    traces: TraceApi,
    modelProviders: ModelProviderApi,
    /** Each tenant's retention, which the clustering event rows are stamped with. */
    retention: DataRetentionApi,
    /** The move to a topic clustering online evaluation creates its evaluator and evaluation. */
    evaluators: EvaluatorApi,
    monitors: MonitorApi,
    /** The clean-up of unused evaluations keeps one that a member's automation follows. */
    automations: AutomationApi,
    flags: FeatureFlagApi,
    projects: ProjectApi,
  };

  readonly #topics: TopicService;
  readonly #counts: TopicCountsService;
  readonly #health: TopicHealthService;
  readonly #commands: EventingTopicClusteringCommandsService;
  readonly #outcomes: EventingTopicClusteringOutcomeCommandsService;
  readonly #manualRun: TopicClusteringManualRunService;
  readonly #trigger: TopicClusteringTriggerService;
  readonly #pipeline: TopicClusteringProcessingPipelineDefinition;
  readonly #seeds: LegacyImportTopicClusteringMigration;
  readonly #windows: TopicWindowClusteringService;
  readonly #move: TopicMoveService;
  readonly #unusedRemoval: TopicUnusedRemovalService;

  private constructor(parts: {
    topics: TopicService;
    counts: TopicCountsService;
    health: TopicHealthService;
    commands: EventingTopicClusteringCommandsService;
    outcomes: EventingTopicClusteringOutcomeCommandsService;
    manualRun: TopicClusteringManualRunService;
    pipeline: TopicClusteringProcessingPipelineDefinition;
    seeds: LegacyImportTopicClusteringMigration;
    windows: TopicWindowClusteringService;
    move: TopicMoveService;
    unusedRemoval: TopicUnusedRemovalService;
  }) {
    this.#trigger = TopicClusteringTriggerService.create({
      clustering: this,
      activeEvaluations: (input) => parts.move.findActiveDefaultEvaluations(input),
      reportFailure: (error, { projectId }) =>
        triggerLogger.error({ error, projectId }, "Topic clustering request failed."),
      now: () => nowInstant().epochMilliseconds,
    });
    this.#topics = parts.topics;
    this.#counts = parts.counts;
    this.#health = parts.health;
    this.#commands = parts.commands;
    this.#outcomes = parts.outcomes;
    this.#manualRun = parts.manualRun;
    this.#pipeline = parts.pipeline;
    this.#seeds = parts.seeds;
    this.#windows = parts.windows;
    this.#move = parts.move;
    this.#unusedRemoval = parts.unusedRemoval;
  }

  /** The `topic:move-daily-to-evaluation` tenant step's work for one project. */
  moveDailyToEvaluation(args: {
    tenantId: string;
    signal?: AbortSignal;
    waitForRoom?: () => Promise<void>;
  }): Promise<TenantMigrationOutcome> {
    return this.#move.migrateTenant(args);
  }

  /** The projects the move walks: those with any Topic row. */
  moveCandidates(): TopicMoveService["candidateTenants"] {
    return this.#move.candidateTenants;
  }

  /** The `topic:remove-unused-topic-evaluations` tenant step's work for one project. */
  removeUnusedTopicEvaluation(args: {
    tenantId: string;
    signal?: AbortSignal;
    waitForRoom?: () => Promise<void>;
  }): Promise<TenantMigrationOutcome> {
    return this.#unusedRemoval.migrateTenant(args);
  }

  /** The projects that clean-up walks: those the move wrote a row for. */
  unusedRemovalCandidates(): TopicUnusedRemovalService["candidateTenants"] {
    return this.#unusedRemoval.candidateTenants;
  }

  /** The `topic:seed-topic-model-history` ledger step's pass, through the connected pipeline. */
  seedTopicModelHistoryStep(input: TopicSeedStepInput): Promise<TopicSeedStepReport> {
    return this.#seeds.seedTopicModelHistoryStep(input);
  }

  /** The `topic:seed-clustering-schedules` ledger step's pass. */
  seedClusteringSchedulesStep(input: TopicSeedStepInput): Promise<TopicSeedStepReport> {
    return this.#seeds.seedClusteringSchedulesStep(input);
  }

  static create(setup: TopicSetup): TopicModule {
    const { repositories, dependencies, config } = setup;
    const commands = EventingTopicClusteringCommandsService.create();
    const outcomes = EventingTopicClusteringOutcomeCommandsService.create();
    const metrics = OtelTopicClusteringMetricsService.create();
    const schedule = EventingTopicClusteringScheduleService.create({
      processStore: repositories.processStore,
    });
    const migration = LegacyImportTopicClusteringMigration.create({
      repository: repositories.clustering,
      claims: repositories.claims,
      commands,
      schedule,
    });
    const evaluationTopics = TopicEvaluationAssignmentService.create({
      defaults: repositories.defaultEvaluations,
      topics: repositories.topics,
      evaluationTopics: repositories.evaluationTopics,
      seed: migration,
      commands,
      traces: dependencies.traces,
      now: () => nowInstant().epochMilliseconds,
    });
    const pace = TopicMovePaceService.create({ claims: repositories.claims });
    const recentUse = TopicRecentUseService.create({
      traces: dependencies.traces,
      retention: dependencies.retention,
      clustering: repositories.clustering,
      topics: repositories.topics,
      now: () => nowInstant().epochMilliseconds,
    });
    const holds = TopicMoveHoldService.create({ flags: dependencies.flags });
    const move = TopicMoveService.create({
      recentUse,
      clustering: repositories.clustering,
      evaluationTopics: repositories.evaluationTopics,
      defaults: repositories.defaultEvaluations,
      provisioning: TopicMoveProvisioningService.create({
        clustering: repositories.clustering,
        defaults: repositories.defaultEvaluations,
        evaluators: dependencies.evaluators,
        monitors: dependencies.monitors,
        traces: dependencies.traces,
        now: () => nowInstant().epochMilliseconds,
      }),
      holds,
      projects: dependencies.projects,
      backfill: TopicMoveBackfillService.create({
        traces: dependencies.traces,
        evaluations: dependencies.evaluations,
        pace,
      }),
      pace,
      nlpServiceUrl: config.nlpServiceUrl,
    });
    const unusedRemoval = TopicUnusedRemovalService.create({
      defaults: repositories.defaultEvaluations,
      evaluationTopics: repositories.evaluationTopics,
      recentUse,
      evaluators: dependencies.evaluators,
      monitors: dependencies.monitors,
      automations: dependencies.automations,
      evaluations: dependencies.evaluations,
      projects: dependencies.projects,
      holds,
      move,
      now: () => nowInstant().epochMilliseconds,
    });
    const activeEvaluations = (input: { projectId: string }) =>
      move.findActiveDefaultEvaluations(input);
    const readsFromEvaluation = async (input: { projectId: string }) =>
      (await activeEvaluations(input)).length > 0;
    const runner = TopicClusteringRunner.create({
      traces: dependencies.traces,
      models: ModelProviderTopicClusteringModelsService.create({
        modelProviders: dependencies.modelProviders,
      }),
      evaluations: dependencies.evaluations,
      repository: repositories.clustering,
      migration,
      commands,
      observePayloadSize: (kind, sizeBytes) => metrics.observePayloadSize(kind, sizeBytes),
    });

    const topics = TopicService.create({
      repository: repositories.topics,
      schedule,
      activeEvaluations,
    });

    return new TopicModule({
      topics,
      counts: TopicCountsService.create({ traces: dependencies.traces, topics }),
      health: TopicHealthService.create({ topics, traces: dependencies.traces }),
      commands,
      outcomes,
      manualRun: TopicClusteringManualRunService.create({ runner, readsFromEvaluation }),
      seeds: migration,
      windows: TopicWindowClusteringService.create({
        models: dependencies.modelProviders,
        topics: repositories.evaluationTopics,
      }),
      move,
      unusedRemoval,
      pipeline: createTopicClusteringProcessingPipeline({
        retention: {
          resolve: (tenantId) =>
            dependencies.retention.getResolvedForProject({ projectId: tenantId }),
        },
        topicClusteringRunStatusStore: repositories.runStatus,
        topicClusteringRunHistoryStore: repositories.runHistory,
        topicModelStore: repositories.topicModel,
        dispatch: {
          runPort: runner,
          commands: outcomes,
          classifyError: classifyClusteringError,
          metrics,
          mayRunScheduledWork: (input) => dependencies.projects.mayRunScheduledWork(input),
          readsFromEvaluation,
        },
        seeds: migration,
        bootstrap: TopicClusteringBootstrapService.create({
          claims: repositories.claims,
          commands,
        }),
        evaluationTopics,
      }),
    });
  }

  /** This module's own application, which the browser door reads through. */
  topics(): TopicApi {
    return this;
  }

  triggerTopicClustering(input: {
    projectId: string;
    by: Readonly<{ id: string }>;
  }): Promise<TopicClusteringTriggerResult> {
    return this.#trigger.trigger(input);
  }

  getTopicCounts(input: z.infer<typeof traceFilterInputSchema>): Promise<NamedTopicCounts> {
    return this.#counts.getTopicCounts(input);
  }

  /** The pipeline `topic_clustering_processing` registers, built once by {@link create}. */
  eventingPipeline(): TopicClusteringProcessingPipelineDefinition {
    return this.#pipeline;
  }

  /** Binds the registered pipeline's own senders; every clustering write goes through them. */
  connectCommands(commands: EventingCommands<TopicClusteringProcessingPipelineDefinition>): void {
    this.#commands.connect({
      recordTopics: commands.recordTopics,
      requestClustering: commands.requestClustering,
    });
    this.#outcomes.connect({
      recordClusteringRunStarted: commands.recordClusteringRunStarted,
      recordClusteringRunCompleted: commands.recordClusteringRunCompleted,
      recordClusteringRunFailed: commands.recordClusteringRunFailed,
    });
  }

  requestClustering(input: TopicClusteringRequestInput): Promise<void> {
    const { projectId, ...request } = input;
    return this.#commands.requestClustering({ tenantId: projectId, ...request });
  }

  /** The tasks role's manual walk over every clustering page for one project. */
  runClusteringForProject(input: TopicProjectInput): Promise<void> {
    return this.#manualRun.run(input);
  }

  getAll(input: TopicProjectInput): Promise<Topic[]> {
    return this.#topics.getAll(input);
  }

  getNamesByIds(input: TopicNamesInput): Promise<Map<string, string>> {
    return this.#topics.getNamesByIds(input);
  }

  getClusteringStatus(input: TopicProjectInput): Promise<TopicClusteringStatus> {
    return this.#topics.getClusteringStatus(input);
  }

  getClusteringRunHistory(input: TopicProjectInput): Promise<TopicClusteringRunHistoryEntry[]> {
    return this.#topics.getClusteringRunHistory(input);
  }

  getClusteringRunHistoryPage(
    input: TopicClusteringRunHistoryPageInput,
  ): Promise<TopicClusteringRunHistoryPage> {
    return this.#topics.getClusteringRunHistoryPage(input);
  }

  findHealth(input: TopicHealthInput): Promise<TopicHealth[]> {
    return this.#health.findHealth(input);
  }

  clusterWindow(
    input: TopicWindowClusteringInput & { signal?: TopicWindowSignal },
  ): Promise<TopicWindowClusteringResult> {
    return this.#windows.cluster(input);
  }

  findDefaultEvaluations(input: TopicProjectInput): Promise<TopicDefaultEvaluation[]> {
    return this.#move.findDefaultEvaluations(input);
  }
}
