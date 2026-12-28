import { DataRetentionApi } from "@langwatch/data-retention-contract";
import { EvaluationApi } from "@langwatch/evaluation-contract";
import { EvaluatorApi } from "@langwatch/evaluator-contract";
import type { EventingCommands } from "@langwatch/eventing";
import { ModelProviderApi } from "@langwatch/model-provider-contract";
import { MonitorApi } from "@langwatch/monitor-contract";
import type { FeatureSetup } from "@langwatch/process";
import { ProjectApi } from "@langwatch/project-contract";
import type { TenantMigrationOutcome } from "@langwatch/system-migrations";
import { nowInstant } from "@langwatch/time";
import type {
  NamedTopicCounts,
  Topic,
  TopicApi,
  TopicClusteringRunHistoryEntry,
  TopicClusteringRunHistoryPage,
  TopicClusteringRunHistoryPageInput,
  TopicClusteringStatus,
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
import {
  LegacyImportTopicClusteringMigration,
  type TopicSeedStepInput,
  type TopicSeedStepReport,
} from "../migrations/legacy-import.topic-clustering.migration.ts";
import type { TopicRepositories } from "../repositories/topic.repositories.ts";
import { EventingTopicClusteringCommandsService } from "../services/topic-clustering-commands.service.ts";
import { TopicCountsService } from "../services/topic-counts.service.ts";
import { TopicDefaultAdoptionService } from "../services/topic-default-adoption.service.ts";
import { TopicEvaluationAssignmentService } from "../services/topic-evaluation-assignment.service.ts";
import { TopicHealthService } from "../services/topic-health.service.ts";
import { TopicMoveBackfillService } from "../services/topic-move-backfill.service.ts";
import { TopicMovePaceService } from "../services/topic-move-pace.service.ts";
import { TopicMoveProvisioningService } from "../services/topic-move-provisioning.service.ts";
import { TopicMoveService } from "../services/topic-move.service.ts";
import { TopicWindowClusteringService } from "../services/topic-window-clustering.service.ts";
import { TopicService } from "../services/topic.service.ts";
import type { TopicBrowserApi } from "../transport/topic.trpc.ts";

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
    projects: ProjectApi,
  };

  readonly #topics: TopicService;
  readonly #counts: TopicCountsService;
  readonly #health: TopicHealthService;
  readonly #commands: EventingTopicClusteringCommandsService;
  readonly #pipeline: TopicClusteringProcessingPipelineDefinition;
  readonly #seeds: LegacyImportTopicClusteringMigration;
  readonly #windows: TopicWindowClusteringService;
  readonly #move: TopicMoveService;

  private constructor(parts: {
    topics: TopicService;
    counts: TopicCountsService;
    health: TopicHealthService;
    commands: EventingTopicClusteringCommandsService;
    pipeline: TopicClusteringProcessingPipelineDefinition;
    seeds: LegacyImportTopicClusteringMigration;
    windows: TopicWindowClusteringService;
    move: TopicMoveService;
  }) {
    this.#topics = parts.topics;
    this.#counts = parts.counts;
    this.#health = parts.health;
    this.#commands = parts.commands;
    this.#pipeline = parts.pipeline;
    this.#seeds = parts.seeds;
    this.#windows = parts.windows;
    this.#move = parts.move;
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

  /** The `topic:seed-topic-model-history` ledger step's pass, through the connected pipeline. */
  seedTopicModelHistoryStep(input: TopicSeedStepInput): Promise<TopicSeedStepReport> {
    return this.#seeds.seedTopicModelHistoryStep(input);
  }

  /** The released `topic:seed-clustering-schedules` step's pass: there is nothing to schedule. */
  seedClusteringSchedulesStep({
    afterId,
    dryRun,
  }: TopicSeedStepInput): Promise<TopicSeedStepReport> {
    return Promise.resolve({ afterId, seeded: 0, skipped: 0, failed: 0, dryRun });
  }

  static create(setup: TopicSetup): TopicModule {
    const { repositories, dependencies, config } = setup;
    const commands = EventingTopicClusteringCommandsService.create();
    const migration = LegacyImportTopicClusteringMigration.create({
      repository: repositories.clustering,
      claims: repositories.claims,
      commands,
    });
    const now = () => nowInstant().epochMilliseconds;
    const provisioning = TopicMoveProvisioningService.create({
      clustering: repositories.clustering,
      defaults: repositories.defaultEvaluations,
      evaluators: dependencies.evaluators,
      monitors: dependencies.monitors,
      traces: dependencies.traces,
      now,
    });
    const adoption = TopicDefaultAdoptionService.create({
      defaults: repositories.defaultEvaluations,
      provisioning,
      monitors: dependencies.monitors,
      now,
    });
    const evaluationTopics = TopicEvaluationAssignmentService.create({
      defaults: repositories.defaultEvaluations,
      adoption,
      topics: repositories.topics,
      evaluationTopics: repositories.evaluationTopics,
      seed: migration,
      commands,
      traces: dependencies.traces,
      now,
    });
    const pace = TopicMovePaceService.create({ claims: repositories.claims });
    const move = TopicMoveService.create({
      clustering: repositories.clustering,
      evaluationTopics: repositories.evaluationTopics,
      defaults: repositories.defaultEvaluations,
      provisioning,
      projects: dependencies.projects,
      backfill: TopicMoveBackfillService.create({
        traces: dependencies.traces,
        evaluations: dependencies.evaluations,
        pace,
      }),
      pace,
      nlpServiceUrl: config.nlpServiceUrl,
    });

    const topics = TopicService.create({
      repository: repositories.topics,
      activeEvaluations: (input) => move.findActiveDefaultEvaluations(input),
      nextEvaluations: (input) => adoption.findAwaitingFirstResult(input),
    });

    return new TopicModule({
      topics,
      counts: TopicCountsService.create({ traces: dependencies.traces, topics }),
      health: TopicHealthService.create({ topics, traces: dependencies.traces }),
      commands,
      seeds: migration,
      windows: TopicWindowClusteringService.create({
        models: dependencies.modelProviders,
        topics: repositories.evaluationTopics,
      }),
      move,
      pipeline: createTopicClusteringProcessingPipeline({
        retention: {
          resolve: (tenantId) =>
            dependencies.retention.getResolvedForProject({ projectId: tenantId }),
        },
        topicClusteringRunStatusStore: repositories.runStatus,
        topicClusteringRunHistoryStore: repositories.runHistory,
        topicModelStore: repositories.topicModel,
        seeds: migration,
        evaluationTopics,
      }),
    });
  }

  /** This module's own application, which the browser door reads through. */
  topics(): TopicApi {
    return this;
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
    this.#commands.connect({ recordTopics: commands.recordTopics });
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
