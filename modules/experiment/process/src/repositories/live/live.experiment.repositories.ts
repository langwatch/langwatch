import type { ClickHouseQueryClient } from "@langwatch/clickhouse-client";
import type { ExperimentServerConfig } from "@langwatch/experiment-contract";
import type { Cluster, Redis } from "ioredis";

import { ClickHouseExperimentDspyRepository } from "../clickhouse/clickhouse.experiment-dspy.repository.ts";
import { ClickHouseExperimentRunProcessingRepository } from "../clickhouse/clickhouse.experiment-run-processing.repository.ts";
import { ClickHouseExperimentRunSizeRepository } from "../clickhouse/clickhouse.experiment-run-size.repository.ts";
import { ClickHouseExperimentRunRepository } from "../clickhouse/clickhouse.experiment-run.repository.ts";
import { ClickHouseExperimentSession } from "../clickhouse/clickhouse.experiment-session.store.ts";
import { ClickHouseExperimentStoredErrorRepository } from "../clickhouse/clickhouse.experiment-stored-error.repository.ts";
import type { ExperimentRepositories } from "../experiment.repositories.ts";
import {
  type ExperimentPeopleDatabase,
  PrismaExperimentPeopleRepository,
} from "../prisma/prisma.experiment-people.repository.ts";
import {
  type ExperimentResultFeedbackDatabase,
  PrismaExperimentResultFeedbackRepository,
} from "../prisma/prisma.experiment-result-feedback.repository.ts";
import {
  type ExperimentWorkflowVersionDatabase,
  PrismaExperimentWorkflowVersionRepository,
} from "../prisma/prisma.experiment-workflow-version.repository.ts";
import {
  type ExperimentDatabase,
  PrismaExperimentRepository,
} from "../prisma/prisma.experiment.repository.ts";
import { RedisExperimentRunAbortRepository } from "../redis/redis.experiment-run-abort.repository.ts";
import { RedisExperimentRunActivityRepository } from "../redis/redis.experiment-run-activity.repository.ts";
import { RedisExperimentRunEventStreamRepository } from "../redis/redis.experiment-run-event-stream.repository.ts";
import { RedisExperimentRunFoldRepository } from "../redis/redis.experiment-run-fold.repository.ts";
import { RedisExperimentRunProcessingRepository } from "../redis/redis.experiment-run-processing.repository.ts";

/**
 * Experiment's live stores: experiments and versions in Postgres, runs and DSPy steps in
 * ClickHouse, and a run's plan, folds, stop signal and frames in the Redis every replica shares.
 */
export class LiveExperimentRepositories {
  static readonly requires = ["prisma", "clickhouse", "redis"] as const;

  static create({
    prisma,
    clickhouse,
    redis,
    config,
  }: Readonly<{
    prisma: ExperimentDatabase &
      ExperimentWorkflowVersionDatabase &
      ExperimentPeopleDatabase &
      ExperimentResultFeedbackDatabase;
    clickhouse: ClickHouseQueryClient;
    redis: Redis | Cluster;
    config: Pick<ExperimentServerConfig, "foldCacheTtlSeconds">;
  }>): ExperimentRepositories {
    const resolveClient = ClickHouseExperimentSession.resolverOver(clickhouse);
    const telemetry = ClickHouseExperimentRunRepository.loggedTelemetry();
    const folds = RedisExperimentRunFoldRepository.create({ redis });
    const abort = RedisExperimentRunAbortRepository.create({ redis });
    const stream = RedisExperimentRunEventStreamRepository.create({ redis });
    const activity = RedisExperimentRunActivityRepository.create({ redis });

    return {
      experiments: PrismaExperimentRepository.create(prisma),
      runHistory: ClickHouseExperimentRunRepository.create({
        workflowVersions: PrismaExperimentWorkflowVersionRepository.create(prisma),
        resolveClient,
        tupleParam: (values) => ClickHouseExperimentRunRepository.tupleParam(values),
        telemetry,
        erasureClient: clickhouse,
      }),
      runSizes: ClickHouseExperimentRunSizeRepository.create(clickhouse),
      storedErrors: ClickHouseExperimentStoredErrorRepository.create({
        client: clickhouse,
        privateOrganizations: () => [...clickhouse.privateRoutes().keys()],
      }),
      dspySteps: ClickHouseExperimentDspyRepository.create({ resolveClient, telemetry }),
      people: PrismaExperimentPeopleRepository.create(prisma),
      resultFeedback: PrismaExperimentResultFeedbackRepository.create({ prisma }),
      runProcessing: {
        open: ({ defaultRetentionDays }) => {
          const cached = RedisExperimentRunProcessingRepository.create({
            resolveClient,
            erasureClient: clickhouse,
            defaultRetentionDays,
            redis,
            foldCacheTtlSeconds: config.foldCacheTtlSeconds,
          });
          return {
            folds,
            abort,
            activity,
            stream,
            idLookup: ClickHouseExperimentRunProcessingRepository.create({
              resolveClient,
              clickhouseEnabled: true,
            }).idLookup(),
            experimentRunStateFoldStore: cached.stateFoldStore(),
            experimentRunItemAppendStore: cached.itemStore(),
          };
        },
      },
    };
  }
}
