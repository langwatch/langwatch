/**
 * @vitest-environment node
 * @see modules/trace/specs/trace-removal.feature
 * A GDPR erasure over the run pipeline's own folds and event store, in memory (ADR-217 §12, §13).
 */
import {
  createTenantId,
  defineAggregate,
  definePipeline,
  type Event,
  EventSourcing,
  PipelineEventStore,
} from "@langwatch/eventing";
import { EventStoreMemory } from "@langwatch/eventing/testing";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  evaluatorResultEventSchema,
  experimentRunStartedEventSchema,
  targetResultEventSchema,
} from "../../eventing/experiment-run-events.process.ts";
import { ExperimentRunPlanFoldProjection } from "../../eventing/experiment-run-plan.projection.ts";
import { ExperimentRunPlanStore } from "../../eventing/experiment-run-plan.store.ts";
import { ExperimentRunStateFoldProjection } from "../../eventing/experiment-run-state.projection.ts";
import { ExperimentRunStateStore } from "../../eventing/experiment-run-state.store.ts";
import { MemoryExperimentRunFoldRepository } from "../../repositories/memory/memory.experiment-run-fold.repository.ts";
import { MemoryExperimentRunStateRepository } from "../../repositories/memory/memory.experiment-run-state.repository.ts";
import { EXPERIMENT_RUN_EVENT_TYPES } from "../../rules/experiment-run-event-types.rules.ts";
import { ExperimentTraceErasureService } from "../experiment-trace-erasure.service.ts";

const tenantId = createTenantId("project-1");
const RUN = "exp:run";

const runEventSchema = z.union([
  experimentRunStartedEventSchema,
  targetResultEventSchema,
  evaluatorResultEventSchema,
]);

function runEvent({ id, type, at, data }: { id: string; type: string; at: number; data: object }) {
  return runEventSchema.parse({
    id,
    aggregateId: RUN,
    aggregateType: "experiment_run",
    tenantId,
    type,
    version: "2026-12-02",
    createdAt: at,
    occurredAt: at,
    data: { runId: "run", experimentId: "exp", ...data },
  });
}

const history = [
  runEvent({
    id: "started",
    type: EXPERIMENT_RUN_EVENT_TYPES.STARTED,
    at: 1000,
    data: { total: 2, targets: [] },
  }),
  ...[0, 1].flatMap((index) => [
    runEvent({
      id: `result-${index}`,
      type: EXPERIMENT_RUN_EVENT_TYPES.TARGET_RESULT,
      at: 2000 + index,
      data: { index, targetId: "target", entry: {}, cost: 1, traceId: `trace-${index}` },
    }),
    runEvent({
      id: `verdict-${index}`,
      type: EXPERIMENT_RUN_EVENT_TYPES.EVALUATOR_RESULT,
      at: 3000 + index,
      data: {
        index,
        targetId: "target",
        evaluatorId: "judge",
        status: "processed",
        score: index,
        inputs: { output: `output of trace-${index}` },
      },
    }),
  ]),
];

describe("erasing a run's results of a trace, over its own folds", () => {
  it("keeps the other trace's events and folds the run's totals again from them", async () => {
    const eventStore = EventStoreMemory.createForTesting();
    const runtime = new EventSourcing({ eventStore });
    const states = MemoryExperimentRunStateRepository.create();
    const definition = definePipeline({
      name: "experiment_run_processing",
      aggregate: defineAggregate({ type: "experiment_run" }),
    })
      .withEvents([
        experimentRunStartedEventSchema,
        targetResultEventSchema,
        evaluatorResultEventSchema,
      ])
      .withClickHouseFoldProjection(
        ExperimentRunStateFoldProjection.create({
          store: ExperimentRunStateStore.create({ repository: states }),
        }),
      )
      .withClickHouseFoldProjection(
        ExperimentRunPlanFoldProjection.create({
          store: ExperimentRunPlanStore.create({
            repository: MemoryExperimentRunFoldRepository.create(),
          }),
        }),
      )
      .build();
    const ownEvents = PipelineEventStore.create({
      pipeline: "experiment_run_processing",
      log: () => eventStore,
      refold: () => (input) => runtime.refoldAggregates(input),
    });
    ownEvents.bindTo(definition);
    const pipeline = runtime.register(definition);
    // One at a time: the in-memory queue does not order one aggregate's jobs.
    for (const event of history) await pipeline.service.storeEvents([event], { tenantId });
    const stateOf = async () => (await states.findProjection(RUN, { tenantId }))?.data;
    expect(await stateOf()).toMatchObject({ Progress: 2, TotalCost: 2, ScoreCount: 2 });

    const service = ExperimentTraceErasureService.create({
      rows: {
        findCellsOfTraces: async () => [
          { experimentId: "exp", runId: "run", index: 1, targetId: "target" },
        ],
        eraseVerdicts: async () => {},
        eraseTraces: async () => {},
      },
    });
    const sender = {
      send: async () => {},
      sendBatch: async () => {},
      close: async () => {},
      waitUntilReady: async () => {},
    };
    service.connect({ recordTraceRowsErased: sender, recordTraceRowsEraseFailed: sender });
    service.bindRunEvents(ownEvents);
    const erasureEvents = PipelineEventStore.create({
      pipeline: "experiment_trace_erasure",
      log: () => eventStore,
    });
    erasureEvents.bindTo(service.pipeline);
    service.bindErasureEvents(erasureEvents);
    await service.eraseMarkedTraces({
      marked: {
        requestId: "request-1",
        organizationId: "org-1",
        projectId: "project-1",
        requestedByUserId: "user-1",
        traceIds: ["trace-1"],
        chunk: { index: 0, count: 1 },
      },
      markedEventId: "event-1",
    });

    const left = await ownEvents.read({
      tenantId: "project-1",
      aggregateId: RUN,
      accepts: (_event): _event is Event => true,
    });
    expect(left.map((event) => event.id)).toEqual(["started", "result-0", "verdict-0"]);
    expect(await stateOf()).toMatchObject({
      Progress: 1,
      TotalCost: 1,
      ScoreCount: 1,
      StartedAt: 1000,
    });
    await runtime.close();
  });
});
