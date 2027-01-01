/**
 * Simulation pipeline wiring: validates command instances from composition
 * root are correctly registered (mismatch only shows on boot).
 */

import { createTenantId, type Event, type EventSubscriberDefinition } from "@langwatch/eventing";
import {
  SCENARIO_EVALUATIONS_JOB,
  SIMULATION_PROCESSING_EVENT_TYPES,
  type RunScenarioEvaluationsDeps,
  SIMULATION_EVENT_VERSIONS,
  SIMULATION_RUN_EVENT_TYPES,
  SimulationRunMetricsComputedEventSchema,
} from "@langwatch/scenario-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { SPAN_RECEIVED_EVENT_TYPE, type TraceSummaryData } from "@langwatch/trace-contract";
import { describe, expect, it, vi } from "vitest";

import { SimulationCommandDispatcherService } from "../../features/simulation/services/simulation-command-dispatcher.service.ts";
import { ComputeRunMetricsCommand } from "../compute-run-metrics.commands.ts";
import { FinishRunCommand } from "../finish-run.commands.ts";
import { QueueRunCommand } from "../queue-run.commands.ts";
import { RecordEvaluationsCommand } from "../record-evaluations.commands.ts";
import {
  SCENARIO_EVALUATIONS_PROCESS_NAME,
  scenarioEvaluationsPM,
} from "../scenario-evaluations.process.ts";
import { SimulationProcessingPipelineAdapter } from "../simulation-processing.pipeline.ts";
import {
  SIMULATION_RUN_EXECUTION_PROCESS_NAME,
  simulationRunExecutionPM,
} from "../simulation-run-execution.process.ts";
import {
  TRACE_SPAN_METRICS_LATE_MS,
  TRACE_SPAN_METRICS_SETTLE_MS,
  type TraceSpanMetricsSyncDeps,
} from "../trace-metrics-sync.subscriber.ts";

vi.mock("@langwatch/observability", () => ({
  createLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));

const noop = async () => {};
const noAttachments = async () => ({
  suiteId: null,
  planId: null,
  attachments: [],
});

function build(traceSpanMetricsSync: TraceSpanMetricsSyncDeps = {} as never) {
  const simulations = {} as never;
  return SimulationProcessingPipelineAdapter.create({
    simulationRunStore: { store: noop, get: async () => null } as never,
    simulationRunMetricsStore: {} as never,
    queueRunCommand: new QueueRunCommand({ loadRunAttachments: noAttachments }),
    finishRunCommand: new FinishRunCommand({
      loadPriorEvents: async () => [],
      loadRunAttachments: noAttachments,
    }),
    recordEvaluationsCommand: new RecordEvaluationsCommand({
      loadPriorEvents: async () => [],
    }),
    computeRunMetricsCommand: new ComputeRunMetricsCommand({
      traceSummaryStore: {} as never,
      scheduleRetry: noop as never,
      deriveScenarioRoleMetrics: (async () => ({})) as never,
    }),
    scenarioRunExecution: {
      name: SIMULATION_RUN_EXECUTION_PROCESS_NAME,
      process: simulationRunExecutionPM({} as never, simulations),
    },
    scenarioEvaluations: {
      name: SCENARIO_EVALUATIONS_PROCESS_NAME,
      process: scenarioEvaluationsPM({
        evaluations: createApiFixture<RunScenarioEvaluationsDeps>(),
        loadPriorEvents: async () => [],
        spansFor: async () => ({ getSpansByTraceId: async () => [] }),
      }),
    },
    simulations,
    erasedTraces: {
      findErasedTraceIds: async ({ traceIds }) =>
        traceIds.filter((traceId) => traceId === "trace-erased"),
    },
    snapshotUpdateBroadcast: {} as never,
    traceMetricsSync: {} as never,
    traceSpanMetricsSync,
  });
}

const SPAN_EVENT: Event = {
  id: "event-1",
  aggregateId: "trace-1",
  aggregateType: "trace",
  tenantId: createTenantId("project-1"),
  createdAt: 7_000,
  occurredAt: 7_000,
  type: SPAN_RECEIVED_EVENT_TYPE,
  version: "2026-01-01",
  data: {},
};

function spanEvent(attributes: { key: string; value: { stringValue: string } }[]): Event {
  return { ...SPAN_EVENT, data: { span: { attributes }, resource: { attributes: [] } } };
}

const MARKED_SPAN = spanEvent([{ key: "scenario.run_id", value: { stringValue: "run-1" } }]);
const UNMARKED_SPAN = spanEvent([{ key: "gen_ai.request.model", value: { stringValue: "m" } }]);

function traceSpanMetricsSyncLane(
  deps?: TraceSpanMetricsSyncDeps,
  name: "traceSpanMetricsSync" | "traceSpanMetricsLateSync" = "traceSpanMetricsSync",
) {
  const lanes = new Map<string, EventSubscriberDefinition>();
  for (const projection of build(deps).globalProjections ?? []) {
    projection.register(
      createApiFixture<Parameters<typeof projection.register>[0]>({
        registerEventSubscriber: (subscriber) => void lanes.set(subscriber.name, subscriber),
      }),
    );
  }
  return lanes.get(`simulation_processing.${name}`);
}

describe("the simulation processing pipeline", () => {
  describe("when it is built the way the composition root builds it", () => {
    it("registers every command, the queued one with its evaluator lookup", () => {
      const pipeline = build();

      const names = pipeline.commands.map((command) => command.definition.name);

      expect(names).toContain("queueRun");
      expect(names).toContain("finishRun");
      expect(names).toContain("recordEvaluations");
      expect([...pipeline.processManagers.keys()]).toContain(SCENARIO_EVALUATIONS_PROCESS_NAME);
    });
    it("registers a sender for every write the command dispatcher sends", async () => {
      const registered = build().commands.map((command) => command.definition.name);
      const dispatcher = SimulationCommandDispatcherService.create();
      dispatcher.connect(
        Object.fromEntries(registered.map((name) => [name, { send: async () => undefined }])),
      );
      const writes = Object.getOwnPropertyNames(
        SimulationCommandDispatcherService.prototype,
      ).filter((name) => name !== "constructor" && name !== "connect");
      const unregistered: string[] = [];
      for (const write of writes) {
        const method: unknown = Reflect.get(dispatcher, write);
        if (typeof method !== "function") continue;
        await Promise.resolve(Reflect.apply(method, dispatcher, [{}])).catch(() =>
          unregistered.push(write),
        );
      }
      expect(writes).toContain("refreshMetadata");
      expect(unregistered).toEqual([]);
    });
    it("declares every simulation_processing event type", () => {
      const declared = [...build().eventSchemas.keys()];
      expect(declared).toEqual(expect.arrayContaining([...SIMULATION_PROCESSING_EVENT_TYPES]));
    });

    /** @scenario "Trace data that has not arrived yet is retried with a growing delay" */
    it("retries a run's grading with main's growing delay, up to main's attempt cap", () => {
      const outbox = build().processManagers.get(SCENARIO_EVALUATIONS_PROCESS_NAME)?.config.outbox;

      expect(outbox?.maxAttempts).toBe(SCENARIO_EVALUATIONS_JOB.MAX_ATTEMPTS);
      expect([1, 2, 3].map((attempt) => outbox?.retryDelayMs?.({ attempt }))).toEqual([
        3_000, 6_000, 12_000,
      ]);
    });
  });

  describe("when an event names a trace deleted forever", () => {
    /** @scenario Another owner's late event of a deleted trace is not written */
    it("admits the other events only", async () => {
      const metricsOf = (traceId: string) =>
        SimulationRunMetricsComputedEventSchema.parse({
          id: `metrics-of-${traceId}`,
          aggregateId: `run-of-${traceId}`,
          aggregateType: "simulation_run",
          tenantId: createTenantId("project-1"),
          type: SIMULATION_RUN_EVENT_TYPES.METRICS_COMPUTED,
          version: SIMULATION_EVENT_VERSIONS.METRICS_COMPUTED,
          createdAt: 1,
          occurredAt: 1,
          data: {
            scenarioRunId: `run-of-${traceId}`,
            traceId,
            totalCost: 1,
            roleCosts: {},
            roleLatencies: {},
          },
        });
      const kept = metricsOf("trace-kept");

      const admitted = await build().eventAdmission?.({
        tenantId: "project-1",
        events: [metricsOf("trace-erased"), kept],
      });

      expect(admitted).toEqual([kept]);
    });
  });

  describe("when it subscribes to trace's span event", () => {
    /** @scenario "Each order-free trace subscriber declares that a spent job is dead-lettered" */
    it("dead-letters a spent job instead of blocking the trace", () => {
      expect(traceSpanMetricsSyncLane()?.options?.onExhausted).toBe("dead-letter");
    });

    /** @scenario "Scenario's subscriber publishes metrics after the trace settles" */
    it("waits main's 60 seconds, once per trace", () => {
      const lane = traceSpanMetricsSyncLane();

      expect(lane?.eventTypes).toEqual([SPAN_RECEIVED_EVENT_TYPE]);
      expect(lane?.options?.delay).toBe(TRACE_SPAN_METRICS_SETTLE_MS);
      const dedup = lane?.options?.deduplication;
      expect(typeof dedup === "object" ? dedup.ttlMs : undefined).toBe(
        TRACE_SPAN_METRICS_SETTLE_MS,
      );
      expect(
        typeof dedup === "object" && typeof dedup.makeId === "function"
          ? dedup.makeId(SPAN_EVENT)
          : undefined,
      ).toBe("subscriber:traceSpanMetricsSync:project-1:trace-1");
    });

    /**
     * @scenario "Only a span that names a simulation run starts the metrics sync"
     * @scenario "A run id on a later span still starts the metrics sync"
     */
    it.each(["traceSpanMetricsSync", "traceSpanMetricsLateSync"] as const)(
      "%s queues a job for the span that names a run, and none for the trace's other spans",
      (name) => {
        const filter = traceSpanMetricsSyncLane(undefined, name)?.options?.enqueue?.filter;

        expect([UNMARKED_SPAN, MARKED_SPAN, UNMARKED_SPAN].map((event) => filter?.(event))).toEqual(
          [false, true, false],
        );
      },
    );

    /** @scenario "Spans that arrive after the first pass still reach the run's metrics" */
    it("reads the summary once more after 10 minutes, dated after the first pass", async () => {
      const computeRunMetrics = vi.fn().mockResolvedValue(undefined);
      const findSummary = vi.fn().mockResolvedValue(
        createApiFixture<TraceSummaryData>({
          spanCount: 3,
          totalCost: 0.2,
          attributes: { "scenario.run_id": "run-1" },
        }),
      );
      const lane = traceSpanMetricsSyncLane(
        { findSummary, computeRunMetrics },
        "traceSpanMetricsLateSync",
      );

      await lane?.handle(MARKED_SPAN, { tenantId: "project-1", aggregateId: "trace-1" });

      expect(lane?.options?.delay).toBe(600_000);
      expect(lane?.options?.onExhausted).toBe("dead-letter");
      expect(findSummary).toHaveBeenCalledTimes(1);
      expect(computeRunMetrics).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          scenarioRunId: "run-1",
          traceId: "trace-1",
          occurredAt: MARKED_SPAN.occurredAt + TRACE_SPAN_METRICS_LATE_MS,
        }),
      );
    });

    /** @scenario "A metrics sync queued before the filter existed still runs" */
    it("reads trace's summary and sends computeRunMetrics at the span's instant", async () => {
      const computeRunMetrics = vi.fn().mockResolvedValue(undefined);
      const findSummary = vi.fn().mockResolvedValue(
        createApiFixture<TraceSummaryData>({
          spanCount: 2,
          totalCost: 0.1,
          attributes: { "scenario.run_id": "run-1" },
        }),
      );
      const lane = traceSpanMetricsSyncLane({ findSummary, computeRunMetrics });

      await lane?.handle(SPAN_EVENT, { tenantId: "project-1", aggregateId: "trace-1" });

      expect(findSummary).toHaveBeenCalledWith({
        projectId: "project-1",
        traceId: "trace-1",
        occurredAtMs: 7_000,
      });
      expect(computeRunMetrics).toHaveBeenCalledExactlyOnceWith({
        tenantId: "project-1",
        scenarioRunId: "run-1",
        traceId: "trace-1",
        retryCount: 0,
        occurredAt: 7_000,
      });
    });
  });
});
