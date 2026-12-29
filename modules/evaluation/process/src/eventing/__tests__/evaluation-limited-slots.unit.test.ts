/**
 * Which groups the shared queue holds to a share of a project's slots.
 * @see packages/group-queue/specs/limited-groups.feature
 */
import type { EvaluationRunData } from "@langwatch/evaluation-contract";
import {
  type AppendStore,
  EventSourcing,
  type EventSourcedQueueDefinition,
  type FoldProjectionStore,
} from "@langwatch/eventing";
import { EventStoreMemory, InMemoryProcessStore } from "@langwatch/eventing/testing";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { ErasedTraces } from "../../__tests__/support/erased-traces.fixture.ts";
import type { EvaluationExecutionIntentService } from "../../features/execution/services/evaluation-execution-intent.service.ts";
import { EvaluationErasedTraceService } from "../../services/evaluation-erased-trace.service.ts";
import type { EvaluationAnalyticsRollupRow } from "../evaluation-analytics-rollup.projection.ts";
import type { EvaluationAnalyticsData } from "../evaluation-analytics-row.projection.ts";
import { RunOnlineEvaluationBackfillCommand } from "../evaluation-backfill.commands.ts";
import { RunOnlineEvaluationBatchCommand } from "../evaluation-batch.commands.ts";
import { buildEvaluationBatchPipeline } from "../evaluation-batch.pipeline.ts";
import { RunOnlineEvaluationDailyChecksCommand } from "../evaluation-daily-check.commands.ts";
import { ExecuteEvaluationCommand } from "../evaluation-execution.intent.ts";
import { createEvaluationProcessingPipeline } from "../evaluation-processing-definition.pipeline.ts";

/** Registers a pipeline and answers, per group, how the shared queue holds it. */
function limitsOf(register: (eventing: EventSourcing) => void) {
  const queues: EventSourcedQueueDefinition<Record<string, unknown>>[] = [];
  const eventing = new EventSourcing({
    eventStore: EventStoreMemory.createForTesting(),
    processStore: InMemoryProcessStore.createForTesting(),
    queueFactory: (definition) => {
      queues.push(definition as never);
      return {
        send: async () => undefined,
        sendBatch: async () => undefined,
        waitUntilReady: async () => undefined,
        close: async () => undefined,
      };
    },
  });
  register(eventing);

  const limited = queues.flatMap((queue) => queue.limitedGroups?.() ?? []);
  const kindOf = (group: string) => {
    const kind = limited.find(({ prefix }) => group.startsWith(prefix));
    if (!kind) return "not limited";
    return kind.goesFirst ? "first" : "limited";
  };
  return { eventing, kindOf };
}

describe("given the evaluation pipeline is registered", () => {
  describe("when the queue asks which groups are limited", () => {
    /** @scenario "The evaluation pipeline limits the groups that run evaluations" */
    it("names an evaluation's group, puts its readers first, and names no trace group", async () => {
      const { eventing, kindOf } = limitsOf((runtime) =>
        runtime.register(
          createEvaluationProcessingPipeline({
            evalRunStore: createApiFixture<FoldProjectionStore<EvaluationRunData>>({}),
            evaluationAnalyticsStore: createApiFixture<
              FoldProjectionStore<EvaluationAnalyticsData>
            >({}),
            evaluationAnalyticsRollupAppendStore: createApiFixture<
              AppendStore<EvaluationAnalyticsRollupRow>
            >({}),
            executeEvaluationCommand: ExecuteEvaluationCommand.create(
              createApiFixture<Pick<EvaluationExecutionIntentService, "execute">>({}),
            ),
            erasedTraces: EvaluationErasedTraceService.create({ traces: new ErasedTraces().api }),
            dependents: { dispatch: async () => undefined },
          }),
        ),
      );

      expect(kindOf("command/evaluation:evaluation-1")).toBe("limited");
      expect(kindOf("fold/evaluationRun/evaluation:evaluation-1")).toBe("first");
      expect(kindOf("fold/evaluationAnalytics/evaluation:evaluation-1")).toBe("first");
      expect(kindOf("map/evaluationAnalyticsRollup/evalRollup:60000")).toBe("first");
      expect(kindOf("subscriber/dependentEvaluations/evaluation:evaluation-1")).toBe("first");
      expect(kindOf("command/trace:trace-1")).toBe("not limited");
      expect(kindOf("fold/traceSummary/trace:trace-1")).toBe("not limited");
      await eventing.close();
    });
  });
});

describe("given the scheduled evaluation pipeline is registered", () => {
  describe("when the queue asks which groups are limited", () => {
    /** @scenario "The daily checks leave slots for new traces" */
    it("names the daily checks' group, and no other scheduled run's", async () => {
      const { eventing, kindOf } = limitsOf((runtime) =>
        runtime.register(
          buildEvaluationBatchPipeline({
            runCommand: RunOnlineEvaluationBatchCommand.create(createApiFixture({})),
            tick: createApiFixture({}),
            deleteDispatchedBefore: async () => 0,
            backfills: {
              runCommand: RunOnlineEvaluationBackfillCommand.create(createApiFixture({})),
              tick: createApiFixture({}),
            },
            dailyChecks: {
              runCommand: RunOnlineEvaluationDailyChecksCommand.create(createApiFixture({})),
              tick: createApiFixture({}),
            },
            sweepStuckRuns: async () => undefined,
          }),
        ),
      );

      expect(kindOf("command/runOnlineEvaluationDailyChecks/global:monitor-1")).toBe("limited");
      expect(kindOf("command/global:monitor-1")).toBe("not limited");
      await eventing.close();
    });
  });
});
