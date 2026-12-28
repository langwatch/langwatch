import {
  ClickHouseQueryClient,
  type InsertRequest,
  type QueryDriver,
  type QueryResult,
  TenantGuard,
} from "@langwatch/clickhouse-client";
/**
 * @vitest-environment node
 * `experiment_run_processing` as a deployment without Redis composes it: the run-state fold
 * reads ClickHouse uncached, and the cell command and execution manager ride with it.
 */
import { createTenantId, type EventSubscriberDefinition } from "@langwatch/eventing";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { SPAN_RECEIVED_EVENT_TYPE } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import type { ExperimentRunBoardWriteBackService } from "../../features/run/services/experiment-run-board-write-back.service.ts";
import type { ExperimentRunCellService } from "../../features/run/services/experiment-run-cell.service.ts";
import { ExperimentRunCommandDispatcherService } from "../../features/run/services/experiment-run-command-dispatcher.service.ts";
import { ClickHouseExperimentRunProcessingRepository } from "../../repositories/clickhouse/clickhouse.experiment-run-processing.repository.ts";
import { ClickHouseExperimentSession } from "../../repositories/clickhouse/clickhouse.experiment-session.store.ts";
import { MemoryExperimentRunEventStreamRepository } from "../../repositories/memory/memory.experiment-run-event-stream.repository.ts";
import { MemoryExperimentRunFoldRepository } from "../../repositories/memory/memory.experiment-run-fold.repository.ts";
import { EXPERIMENT_RUN_EVENT_TYPES } from "../../rules/experiment-run-event-types.rules.ts";
import type { ExperimentRunActivityRecorder } from "../experiment-run-activity.subscriber.ts";
import { ExecuteExperimentCellCommand } from "../experiment-run-cell.commands.ts";
import { targetResultEventSchema } from "../experiment-run-events.process.ts";
import { completeRun, executeCell, failLostCell } from "../experiment-run-execution.intent.ts";
import { createExperimentRunFramesSubscriber } from "../experiment-run-frames.subscriber.ts";
import { ExperimentRunPlanStore } from "../experiment-run-plan.store.ts";
import { buildExperimentRunProcessingPipeline } from "../experiment-run-processing.pipeline.ts";
import { ExperimentRunProgressStore } from "../experiment-run-progress.store.ts";
import { ExperimentRunStateStore } from "../experiment-run-state.store.ts";
import type { WorkflowEvaluationRunner } from "../experiment-workflow-evaluation.subscriber.ts";

class SilentDriver implements QueryDriver {
  readonly inserts: InsertRequest[] = [];

  execute<Row>(): Promise<QueryResult<Row>> {
    return Promise.resolve({ rows: [] });
  }

  insert(request: InsertRequest): Promise<void> {
    this.inserts.push(request);
    return Promise.resolve();
  }

  command(): Promise<void> {
    return Promise.resolve();
  }
}

function build() {
  let retentionReads = 0;
  const defaultRetentionDays = () => {
    retentionReads += 1;
    return 49;
  };
  const folds = MemoryExperimentRunFoldRepository.create();
  const commands = ExperimentRunCommandDispatcherService.create();
  const eventing = ClickHouseExperimentRunProcessingRepository.create({
    resolveClient: ClickHouseExperimentSession.resolverOver(
      new ClickHouseQueryClient({ tenantGuard: new TenantGuard(), driver: new SilentDriver() }),
    ),
    clickhouseEnabled: true,
  });
  const pipeline = buildExperimentRunProcessingPipeline({
    workflowEvaluations: createApiFixture<WorkflowEvaluationRunner>({}, "workflowEvaluations"),
    experimentRunPlanFoldStore: ExperimentRunPlanStore.create({ repository: folds }),
    experimentRunProgressFoldStore: ExperimentRunProgressStore.create({ repository: folds }),
    executeCell: ExecuteExperimentCellCommand.create({
      cells: createApiFixture<ExperimentRunCellService>({}, "cells"),
    }),
    runExecution: {
      executeCell: executeCell(commands),
      failCell: failLostCell(commands),
      complete: completeRun({
        commands,
        boardWriteBack: createApiFixture<ExperimentRunBoardWriteBackService>({}, "boardWriteBack"),
      }),
    },
    erasedTraces: {
      findErasedTraceIds: async ({ traceIds }) =>
        traceIds.filter((traceId) => traceId === "trace-erased"),
    },
    traceMetricsSync: async () => undefined,
    runActivity: createApiFixture<ExperimentRunActivityRecorder>({}, "runActivity"),
    runFrames: createExperimentRunFramesSubscriber({
      stream: MemoryExperimentRunEventStreamRepository.create(),
    }),
    retention: { resolve: async () => null },
    experimentRunStateFoldStore: ExperimentRunStateStore.create({
      repository: eventing.stateRepository({ defaultRetentionDays }),
    }),
    experimentRunItemAppendStore: eventing.itemStore({ defaultRetentionDays }),
  });
  return { pipeline, retentionReads: () => retentionReads };
}

describe("experiment_run_processing without Redis", () => {
  describe("when the deployment has no Redis", () => {
    it("builds experiment_run_processing with its run-state fold over ClickHouse", () => {
      const { pipeline } = build();

      expect(pipeline.metadata.name).toBe("experiment_run_processing");
      expect(pipeline.foldProjections.get("experimentRunState")).toBeDefined();
    });

    /** @scenario "The worker runs an opened cell by its ordinal and phase" */
    it("runs the run's cells from its plan and progress folds under its execution manager", () => {
      const { pipeline } = build();

      expect(pipeline.foldProjections.get("experimentRunPlan")).toBeDefined();
      expect(pipeline.foldProjections.get("experimentRunProgress")).toBeDefined();
      expect(pipeline.processManagers.has("experimentRunExecution")).toBe(true);
      expect(pipeline.commands.map((command) => command.definition.name)).toContain(
        "executeExperimentCell",
      );
    });

    /** @scenario Another owner's late event of a deleted trace is not written */
    it("admits no event that names a trace deleted forever", async () => {
      const { pipeline } = build();
      const resultOf = (index: number, traceId: string) =>
        targetResultEventSchema.parse({
          id: `result-of-${traceId}`,
          aggregateId: "exp:run",
          aggregateType: "experiment_run",
          tenantId: createTenantId("project-1"),
          type: EXPERIMENT_RUN_EVENT_TYPES.TARGET_RESULT,
          version: "2026-12-02",
          createdAt: 1,
          occurredAt: 1,
          data: { runId: "run", experimentId: "exp", index, targetId: "t", entry: {}, traceId },
        });
      const kept = resultOf(1, "trace-kept");

      const admitted = await pipeline.eventAdmission?.({
        tenantId: "project-1",
        events: [resultOf(0, "trace-erased"), kept],
      });

      expect(admitted).toEqual([kept]);
    });

    /** @scenario "Result commands of a backed-up row are appended together" */
    it("coalesces the appends of both result commands and of the result storage", () => {
      const { pipeline } = build();
      const batchOf = (name: string) =>
        pipeline.commands.find((command) => command.definition.name === name)?.definition.options
          ?.coalesceMaxBatch;

      expect(batchOf("recordTargetResult")).toBeGreaterThan(1);
      expect(batchOf("recordEvaluatorResult")).toBeGreaterThan(1);
      expect(
        pipeline.mapProjections.get("experimentRunResultStorage")?.definition.options
          ?.coalesceMaxBatch,
      ).toBeGreaterThan(1);
    });

    it("reads the retention default only when a row is written, never while composing", () => {
      const { retentionReads } = build();

      expect(retentionReads()).toBe(0);
    });
  });
});

describe("experiment_run_processing's alias of main's trace metrics lane", () => {
  describe("when the run pipeline is built", () => {
    /** @scenario "Metrics jobs the previous release queued on trace run on experiment's lane" */
    it("aliases main's experimentMetricsSync key to its span metrics lane for span_received", () => {
      const { pipeline } = build();

      expect(
        pipeline.laneAliases?.filter(
          ({ from }) => from === "trace_processing:reactor:experimentMetricsSync",
        ),
      ).toEqual([
        {
          from: "trace_processing:reactor:experimentMetricsSync",
          to: { jobType: "subscriber", lane: "traceSpanMetricsSync" },
          eventTypes: [SPAN_RECEIVED_EVENT_TYPE],
        },
      ]);
    });
  });
});

describe("experiment's trace metrics lane on a spent job", () => {
  describe("when the pipeline registers it", () => {
    /** @scenario "Each order-free trace subscriber declares that a spent job is dead-lettered" */
    it("dead-letters a spent job instead of blocking the trace", () => {
      const lanes = new Map<string, EventSubscriberDefinition>();
      for (const projection of build().pipeline.globalProjections ?? []) {
        projection.register(
          createApiFixture<Parameters<typeof projection.register>[0]>({
            registerEventSubscriber: (subscriber) => void lanes.set(subscriber.name, subscriber),
          }),
        );
      }

      expect(
        lanes.get("experiment_run_processing.traceSpanMetricsSync")?.options?.onExhausted,
      ).toBe("dead-letter");
    });
  });
});
