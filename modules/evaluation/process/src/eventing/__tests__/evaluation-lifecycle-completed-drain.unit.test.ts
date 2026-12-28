/**
 * A settled evaluation no longer queues its lifecycle job; the jobs the previous release queued
 * drain through a lane that mints none of its own.
 * @vitest-environment node
 * @see modules/evaluation/specs/evaluation-service.feature
 */
import {
  EVALUATION_COMPLETED_EVENT_TYPE,
  EVALUATION_REPORTED_EVENT_TYPE,
  type EvaluationProcessingEvent,
  type EvaluationRunData,
} from "@langwatch/evaluation-contract";
import {
  type AppendStore,
  createTenantId,
  type FoldProjectionStore,
  type FoldStateRead,
} from "@langwatch/eventing";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { ErasedTraces } from "../../__tests__/support/erased-traces.fixture.ts";
import type { EvaluationExecutionIntentService } from "../../features/execution/services/evaluation-execution-intent.service.ts";
import { EvaluationErasedTraceService } from "../../services/evaluation-erased-trace.service.ts";
import type { EvaluationLifecycleService } from "../../services/evaluation-lifecycle.service.ts";
import type { EvaluationAnalyticsRollupRow } from "../evaluation-analytics-rollup.projection.ts";
import type { EvaluationAnalyticsData } from "../evaluation-analytics-row.projection.ts";
import { ExecuteEvaluationCommand } from "../evaluation-execution.intent.ts";
import { buildEvaluationLifecyclePipeline } from "../evaluation-lifecycle.pipeline.ts";
import { createEvaluationProcessingPipeline } from "../evaluation-processing-definition.pipeline.ts";

type Completed = Parameters<EvaluationLifecycleService["completed"]>[0];

const run = {
  evaluationId: "eval-1",
  evaluatorType: "langevals/exact_match",
  score: 1,
  passed: true,
} as EvaluationRunData;

function built({
  folded,
  erased = new ErasedTraces(),
}: {
  folded: FoldStateRead<EvaluationRunData>;
  erased?: ErasedTraces;
}) {
  const recorded: Completed[] = [];
  const pipeline = createEvaluationProcessingPipeline({
    evalRunStore: createApiFixture<FoldProjectionStore<EvaluationRunData>>({
      get: async () => folded,
    }),
    evaluationAnalyticsStore: createApiFixture<FoldProjectionStore<EvaluationAnalyticsData>>({}),
    evaluationAnalyticsRollupAppendStore: createApiFixture<
      AppendStore<EvaluationAnalyticsRollupRow>
    >({}),
    executeEvaluationCommand: ExecuteEvaluationCommand.create(
      createApiFixture<Pick<EvaluationExecutionIntentService, "execute">>({}),
    ),
    erasedTraces: EvaluationErasedTraceService.create({ traces: erased.api }),
    lifecycle: {
      completed: async (input) => {
        recorded.push(input);
      },
    },
  });
  return { pipeline, recorded };
}

/** A retired lifecycle job's stored body, as the lane alias hands it to the drain. */
function queuedBody(
  pipeline: ReturnType<typeof built>["pipeline"],
  stored: { event: EvaluationProcessingEvent; foldState: unknown },
): unknown {
  const alias = pipeline.laneAliases?.find(
    (each) => each.from === "evaluation_processing:reactor:lifecycleCompleted",
  );
  if (!alias || !("to" in alias) || !alias.data) throw new Error("no lifecycle alias body");
  return alias.data(stored);
}

function settledEvent(type: string): EvaluationProcessingEvent {
  return {
    id: "event-1",
    aggregateId: "eval-1",
    aggregateType: "evaluation",
    tenantId: createTenantId("project-1"),
    createdAt: 2_000,
    occurredAt: 1_000,
    type,
    version: "2025-01-01",
    data: { evaluationId: "eval-1", status: "processed" },
  } as EvaluationProcessingEvent;
}

describe("the settled-evaluation lifecycle lane", () => {
  describe("when a settled evaluation's events are appended", () => {
    /** @scenario "A settled evaluation queues no lifecycle job" */
    it("mints no lifecycle job for a completed or reported event", () => {
      const { pipeline } = built({ folded: { kind: "folded", state: run } });

      expect(pipeline.foldSubscribers.has("lifecycleCompleted")).toBe(false);
      const drain = pipeline.eventSubscribers.get("lifecycleCompletedDrain");
      const filter = drain?.options?.enqueue?.filter;
      expect(filter).toBeDefined();
      expect(filter?.(settledEvent(EVALUATION_COMPLETED_EVENT_TYPE))).toBe(false);
      expect(filter?.(settledEvent(EVALUATION_REPORTED_EVENT_TYPE))).toBe(false);
    });
  });

  describe("when a worker takes a job the previous release queued", () => {
    /** @scenario "A lifecycle job the previous release queued is still recorded" */
    it("routes the retired lane to the drain, which records the folded run", async () => {
      const { pipeline, recorded } = built({ folded: { kind: "folded", state: run } });

      expect(pipeline.laneAliases).toContainEqual(
        expect.objectContaining({
          from: "evaluation_processing:reactor:lifecycleCompleted",
          to: { jobType: "subscriber", lane: "lifecycleCompletedDrain" },
        }),
      );
      await pipeline.eventSubscribers
        .get("lifecycleCompletedDrain")!
        .handle(settledEvent(EVALUATION_COMPLETED_EVENT_TYPE), {
          tenantId: "project-1",
          aggregateId: "eval-1",
        });

      expect(recorded).toEqual([{ projectId: "project-1", run, occurredAt: 1_000 }]);
    });

    /** @scenario "A queued lifecycle job whose run is not folded yet is delivered again" */
    it("throws without recording while the run does not read back", async () => {
      const { pipeline, recorded } = built({ folded: { kind: "empty" } });

      await expect(
        pipeline.eventSubscribers
          .get("lifecycleCompletedDrain")!
          .handle(settledEvent(EVALUATION_REPORTED_EVENT_TYPE), {
            tenantId: "project-1",
            aggregateId: "eval-1",
          }),
      ).rejects.toThrow("not folded yet");
      expect(recorded).toEqual([]);
    });

    /** @scenario "A queued lifecycle job whose run was erased with its trace is acknowledged" */
    it("acknowledges without recording a reported run whose trace was deleted forever", async () => {
      const erased = new ErasedTraces();
      erased.deleteForever({ projectId: "project-1", traceId: "trace-1" });
      const { pipeline, recorded } = built({ folded: { kind: "empty" }, erased });
      const reported = settledEvent(EVALUATION_REPORTED_EVENT_TYPE);
      const ofTrace = { ...reported, data: { ...reported.data, traceId: "trace-1" } };

      await pipeline.eventSubscribers
        .get("lifecycleCompletedDrain")!
        .handle(ofTrace as EvaluationProcessingEvent, {
          tenantId: "project-1",
          aggregateId: "eval-1",
        });

      expect(recorded).toEqual([]);
    });

    /** @scenario "A queued lifecycle job whose run was erased with its trace is acknowledged" */
    it("acknowledges a completed run whose queued state names a trace deleted forever", async () => {
      const erased = new ErasedTraces();
      erased.deleteForever({ projectId: "project-1", traceId: "trace-1" });
      const { pipeline, recorded } = built({ folded: { kind: "empty" }, erased });
      const body = queuedBody(pipeline, {
        event: settledEvent(EVALUATION_COMPLETED_EVENT_TYPE),
        foldState: { ...run, traceId: "trace-1" },
      });

      await pipeline.eventSubscribers
        .get("lifecycleCompletedDrain")!
        .handle(body as EvaluationProcessingEvent, {
          tenantId: "project-1",
          aggregateId: "eval-1",
        });

      expect(recorded).toEqual([]);
    });

    it("still delivers again a run whose queued trace was kept", async () => {
      const { pipeline, recorded } = built({ folded: { kind: "empty" } });
      const body = queuedBody(pipeline, {
        event: settledEvent(EVALUATION_COMPLETED_EVENT_TYPE),
        foldState: { ...run, traceId: "trace-kept" },
      });

      await expect(
        pipeline.eventSubscribers
          .get("lifecycleCompletedDrain")!
          .handle(body as EvaluationProcessingEvent, {
            tenantId: "project-1",
            aggregateId: "eval-1",
          }),
      ).rejects.toThrow("not folded yet");
      expect(recorded).toEqual([]);
    });
  });

  describe("when the lifecycle pipeline takes a command the previous release queued", () => {
    /** @scenario "A lifecycle fact sent before this release is still recorded" */
    it("keeps the record command registered", () => {
      const names = buildEvaluationLifecyclePipeline().commands.map(
        ({ definition }) => definition.name,
      );

      expect(names).toContain("recordEvaluationLifecycleCompleted");
    });
  });
});
