/**
 * @vitest-environment node
 * A batch refused over its tenant's queue backlog, then sent again, on the real group queue.
 * @see modules/experiment/specs/experiment-batch-log.feature
 */
import { randomUUID } from "node:crypto";

import type { DatasetApi } from "@langwatch/dataset-contract";
import {
  createEventingGroupQueueFactory,
  createTenantId,
  EventSourcing,
} from "@langwatch/eventing";
import { EventStoreMemory, InMemoryProcessStore } from "@langwatch/eventing/testing";
import type { Experiment } from "@langwatch/experiment-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Redis } from "ioredis";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { newRunHistory } from "../../__tests__/support/stored-cells.ts";
import type { ExperimentRunActivityRecorder } from "../../eventing/experiment-run-activity.subscriber.ts";
import { ExecuteExperimentCellCommand } from "../../eventing/experiment-run-cell.commands.ts";
import type { ExperimentRunExecutionEffects } from "../../eventing/experiment-run-execution.process.ts";
import { createExperimentRunFramesSubscriber } from "../../eventing/experiment-run-frames.subscriber.ts";
import { ExperimentRunPlanStore } from "../../eventing/experiment-run-plan.store.ts";
import { buildExperimentRunProcessingPipeline } from "../../eventing/experiment-run-processing.pipeline.ts";
import { ExperimentRunProgressStore } from "../../eventing/experiment-run-progress.store.ts";
import { ExperimentRunStateStore } from "../../eventing/experiment-run-state.store.ts";
import type { WorkflowEvaluationRunner } from "../../eventing/experiment-workflow-evaluation.subscriber.ts";
import type { ExperimentRunCellService } from "../../features/run/services/experiment-run-cell.service.ts";
import { ExperimentRunCommandDispatcherService } from "../../features/run/services/experiment-run-command-dispatcher.service.ts";
import { MemoryExperimentRunEventStreamRepository } from "../../repositories/memory/memory.experiment-run-event-stream.repository.ts";
import { MemoryExperimentRunFoldRepository } from "../../repositories/memory/memory.experiment-run-fold.repository.ts";
import { MemoryExperimentRunStateRepository } from "../../repositories/memory/memory.experiment-run-state.repository.ts";
import { makeExperimentRunKey } from "../../rules/experiment-run-key.rules.ts";
import { ExperimentBatchLogService } from "../experiment-batch-log.service.ts";

const PROJECT_ID = "project-1";
const EXPERIMENT_ID = "experiment-1";
const RUN_ID = "run-1";
const BACKLOG_BOUND = 2;

const redisUrl = process.env.LANGWATCH_TEST_REDIS_URL;
let redis: Redis;
const closers: (() => Promise<void>)[] = [];

/** A batch log over the run pipeline on a queue of its own, which consumes only once started. */
function harness() {
  const queueName = `test/batch-log-backlog/${randomUUID().slice(0, 8)}`;
  const prefix = `{${queueName}}:gq:`;
  const parkedKey = `${prefix}parked:${PROJECT_ID}`;
  const history = newRunHistory();
  const folds = MemoryExperimentRunFoldRepository.create();
  const state = ExperimentRunStateStore.create({
    repository: MemoryExperimentRunStateRepository.create(),
  });
  const handoffStore = InMemoryProcessStore.createForTesting();
  const eventing = new EventSourcing({
    eventStore: EventStoreMemory.createForTesting(),
    processStore: handoffStore,
    processManagerMode: "producer-only",
    queueFactory: createEventingGroupQueueFactory({
      dependencies: { redis, policy: { tenantBacklogBound: BACKLOG_BOUND } },
    }),
    queueName,
  });
  closers.push(async () => {
    await eventing.close();
    const keys = await redis.keys(`{${queueName}}*`);
    if (keys.length > 0) await redis.del(...keys);
  });
  eventing.holdConsumers();
  const { commands } = eventing.register(
    buildExperimentRunProcessingPipeline({
      experimentRunStateFoldStore: state,
      experimentRunItemAppendStore: history.itemStore(),
      experimentRunPlanFoldStore: ExperimentRunPlanStore.create({ repository: folds }),
      experimentRunProgressFoldStore: ExperimentRunProgressStore.create({ repository: folds }),
      workflowEvaluations: createApiFixture<WorkflowEvaluationRunner>({}, "workflowEvaluations"),
      executeCell: ExecuteExperimentCellCommand.create({
        cells: createApiFixture<ExperimentRunCellService>({}, "cells"),
      }),
      runExecution: createApiFixture<ExperimentRunExecutionEffects>({}, "runExecution"),
      runFrames: createExperimentRunFramesSubscriber({
        stream: MemoryExperimentRunEventStreamRepository.create(),
      }),
      runActivity: createApiFixture<ExperimentRunActivityRecorder>(
        { recordCompleted: async () => undefined },
        "runActivity",
      ),
      traceMetricsSync: async () => undefined,
    }),
  );
  const runs = ExperimentRunCommandDispatcherService.create();
  runs.connect(commands);
  const service = ExperimentBatchLogService.create({
    runLookup: { resolve: async () => ({ id: EXPERIMENT_ID, slug: "nightly" }) as Experiment },
    runs,
    report: { reportEvaluation: async () => undefined },
    limits: createApiFixture<DatasetApi>(),
  });

  return {
    service,
    handoffStore,
    startConsumers: () => eventing.startConsumers(),
    /** Parks as many of the project's groups as the bound allows, as dispatch does over its cap. */
    fillBacklog: async () => {
      for (let index = 0; index < BACKLOG_BOUND; index += 1) {
        await redis.zadd(parkedKey, 1000, `${PROJECT_ID}/parked-${index}`);
      }
    },
    clearBacklog: () => redis.del(parkedKey),
    dedupKeys: () => redis.keys(`${prefix}dedup:*`),
    /** Waits until no job is staged or running, read in one step so none slips between the two. */
    settle: () =>
      vi.waitFor(
        async () => {
          const [pending, active] =
            (await redis
              .multi()
              .get(`${prefix}stats:total-pending`)
              .keys(`${prefix}group:*:active`)
              .exec()) ?? [];
          expect([Number(pending?.[1]), active?.[1]]).toEqual([0, []]);
        },
        { timeout: 20_000, interval: 50 },
      ),
    runState: async () => {
      const aggregateId = makeExperimentRunKey(EXPERIMENT_ID, RUN_ID);
      const read = await state.get(aggregateId, {
        aggregateId,
        tenantId: createTenantId(PROJECT_ID),
      });
      return read.kind === "folded" ? read.state : undefined;
    },
    results: () =>
      history
        .findEveryItem()
        .map((item) => `${item.ResultType} ${item.RowIndex}: ${item.Predicted ?? item.Score}`)
        .toSorted(),
  };
}

describe.skipIf(!redisUrl)("given a project whose queue backlog is full", () => {
  beforeAll(() => {
    redis = new Redis(redisUrl ?? "", { maxRetriesPerRequest: 0 });
  });

  afterEach(async () => {
    for (const close of closers.splice(0)) await close();
  });

  afterAll(async () => {
    await redis.quit();
  });

  describe("when its refused batch is sent again after the backlog clears", () => {
    /** @scenario "A batch refused over a full queue backlog is saved once when it is sent again" */
    it("saves every result once, and a third send changes nothing", async () => {
      const run = harness();
      const batch = {
        projectId: PROJECT_ID,
        params: {
          experiment_slug: "nightly",
          run_id: RUN_ID,
          total: 2,
          dataset: [
            { index: 0, entry: { input: "a" }, predicted: { output: "A" }, cost: 1 },
            { index: 1, entry: { input: "b" }, predicted: { output: "B" }, cost: 1 },
          ],
          evaluations: [{ evaluator: "exact", index: 0, status: "processed" as const, score: 1 }],
          timestamps: { finished_at: 1_700_000_000_000 },
        },
      };
      const savedResults = [
        "evaluator 0: 1",
        'target 0: {"output":"A"}',
        'target 1: {"output":"B"}',
      ];
      const savedCounters = {
        Progress: 2,
        CompletedCount: 2,
        FailedCount: 0,
        TotalCost: 2,
        ScoreCount: 1,
        TotalScoreSum: 10_000,
        FinishedAt: 1_700_000_000_000,
      };
      // The run's start still waits in the queue, so a full backlog takes its repeat, not the rows.
      await run.service.log({
        projectId: PROJECT_ID,
        params: { experiment_slug: "nightly", run_id: RUN_ID, total: 2 },
      });
      await run.fillBacklog();
      const handoff = vi
        .spyOn(run.handoffStore, "appendIntents")
        .mockRejectedValue(new Error("timeout exceeded when trying to connect"));

      await expect(run.service.log(batch)).rejects.toMatchObject({
        code: "experiment_results_not_saved",
        httpStatus: 503,
        meta: { saved: 1, failed: 4 },
      });
      expect(handoff).toHaveBeenCalled();
      expect(await run.dedupKeys()).toEqual([]);

      handoff.mockRestore();
      await run.clearBacklog();
      await expect(run.service.log(batch)).resolves.toBeUndefined();
      expect(await run.dedupKeys()).toHaveLength(3);
      run.startConsumers();
      await run.settle();

      expect(run.results()).toEqual(savedResults);
      expect(await run.runState()).toMatchObject(savedCounters);

      await expect(run.service.log(batch)).resolves.toBeUndefined();
      await run.settle();

      expect(run.results()).toEqual(savedResults);
      expect(await run.runState()).toMatchObject(savedCounters);
    });
  });
});
