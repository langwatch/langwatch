/**
 * @vitest-environment node
 * An SDK's batch sent again, through the real run pipeline over memory stores.
 * @see modules/experiment/specs/experiment-batch-log.feature
 */
import type { DatasetApi } from "@langwatch/dataset-contract";
import { createTenantId, EventSourcing, type QueueSendOptions } from "@langwatch/eventing";
import { EventStoreMemory, SteppedQueue } from "@langwatch/eventing/testing";
import type { Experiment } from "@langwatch/experiment-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { afterEach, describe, expect, it } from "vitest";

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

type Payload = Record<string, unknown>;

/** The stepped queue with the group queue's memory of a dispatched job, for as long as a test. */
class RememberingQueue extends SteppedQueue {
  readonly #taken = new Set<string>();

  override async send(payload: Payload, options?: QueueSendOptions<Payload>): Promise<void> {
    const dedup = options?.deduplication;
    if (dedup?.shouldSurviveDispatch) {
      const id = dedup.makeId(payload);
      if (this.#taken.has(id)) return;
      this.#taken.add(id);
    }
    await super.send(payload, options);
  }
}

const closers: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

/**
 * A batch log over the run pipeline; `refuseRowOnce` makes the queue refuse that row's
 * next send.
 */
function harness() {
  const queue = new RememberingQueue();
  const history = newRunHistory();
  const folds = MemoryExperimentRunFoldRepository.create();
  const state = ExperimentRunStateStore.create({
    repository: MemoryExperimentRunStateRepository.create(),
  });
  const eventing = new EventSourcing({
    eventStore: EventStoreMemory.createForTesting(),
    queueFactory: (definition) => queue.serve(definition),
    processManagerMode: "producer-only",
  });
  closers.push(() => eventing.close());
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
  const refusedRows = new Set<number>();
  const service = ExperimentBatchLogService.create({
    runLookup: { resolve: async () => ({ id: EXPERIMENT_ID, slug: "nightly" }) as Experiment },
    runs: {
      startExperimentRun: (input) => runs.startExperimentRun(input),
      recordTargetResult: async (input) => {
        if (refusedRows.delete(input.index)) throw new Error("the queue refused the send");
        await runs.recordTargetResult(input);
      },
      recordEvaluatorResult: (input) => runs.recordEvaluatorResult(input),
      completeExperimentRun: (input) => runs.completeExperimentRun(input),
    },
    report: { reportEvaluation: async () => undefined },
    limits: createApiFixture<DatasetApi>(),
  });

  return {
    service,
    refuseRowOnce: (index: number) => void refusedRows.add(index),
    /** Lets the worker catch up with everything sent so far. */
    settle: async () => {
      await queue.drain({ rounds: 100 });
      expect(queue.stagedCount).toBe(0);
    },
    runState: async () => {
      const aggregateId = makeExperimentRunKey(EXPERIMENT_ID, RUN_ID);
      const read = await state.get(aggregateId, {
        aggregateId,
        tenantId: createTenantId(PROJECT_ID),
      });
      return read.kind === "folded" ? read.state : undefined;
    },
    outputs: () =>
      history
        .findEveryItem()
        .filter((item) => item.ResultType === "target")
        .map((item) => [item.RowIndex, item.Predicted]),
  };
}

describe("given a batch of which one row could not be saved", () => {
  describe("when the SDK sends the same batch again", () => {
    /** @scenario "A batch sent again after a partial save counts each result once" */
    it("accepts it, ends the run and counts what was saved before once", async () => {
      const { service, refuseRowOnce, settle, runState, outputs } = harness();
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
      await service.log({
        projectId: PROJECT_ID,
        params: { experiment_slug: "nightly", run_id: RUN_ID, total: 2 },
      });
      await settle();
      refuseRowOnce(1);

      await expect(service.log(batch)).rejects.toMatchObject({
        code: "experiment_results_not_saved",
      });
      await settle();
      await expect(service.log(batch)).resolves.toBeUndefined();
      await settle();

      expect(outputs()).toEqual([
        [0, JSON.stringify({ output: "A" })],
        [1, JSON.stringify({ output: "B" })],
      ]);
      expect(await runState()).toMatchObject({
        Progress: 2,
        CompletedCount: 2,
        TotalCost: 2,
        ScoreCount: 1,
        FinishedAt: 1_700_000_000_000,
      });
    });
  });
});

describe("given a run that recorded a row", () => {
  describe("when the SDK reports the same row with another output", () => {
    /** @scenario "A row reported again with another value is still recorded" */
    it("holds the new output", async () => {
      const { service, settle, outputs } = harness();
      const report = (output: string) =>
        service.log({
          projectId: PROJECT_ID,
          params: {
            experiment_slug: "nightly",
            run_id: RUN_ID,
            dataset: [{ index: 0, entry: { input: "a" }, predicted: { output } }],
          },
        });

      await report("first");
      await settle();
      await report("second");
      await settle();

      expect(outputs()).toEqual([[0, JSON.stringify({ output: "second" })]]);
    });
  });
});
