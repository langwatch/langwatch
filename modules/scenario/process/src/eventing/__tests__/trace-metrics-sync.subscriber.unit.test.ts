/**
 * @vitest-environment node
 * @unit
 * Scenario's peer reaction to a settled trace: reads trace's fold, sends its own computeRunMetrics.
 * Spec: specs/trace-processing/blank-trace-id-consumers.feature
 */
import type { ComputeRunMetricsCommandData } from "@langwatch/scenario-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import {
  BLANK_TRACE_ID_SKIPPED,
  traceSummaryLookupInputSchema,
  type TraceSummaryData,
} from "@langwatch/trace-contract";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  TRACE_SPAN_METRICS_SETTLE_MS,
  carriesScenarioRunMarker,
  createTraceSpanMetricsSyncHandler,
  hasSimulationMetrics,
  scenarioTraceSpanSchema,
} from "../trace-metrics-sync.subscriber.ts";

const logged = await vi.hoisted(async () => {
  const { createTestLogger } = await import("@langwatch/test-harness");
  return createTestLogger();
});

vi.mock("@langwatch/observability", () => ({ createLogger: () => logged.logger }));

const SETTLED = { tenantId: "project-1", traceId: "trace-1", occurredAt: 1_234 };

function summary(overrides: Partial<TraceSummaryData> = {}): TraceSummaryData {
  return createApiFixture<TraceSummaryData>({
    spanCount: 2,
    totalCost: 0.001,
    attributes: { "scenario.run_id": "run-1" },
    ...overrides,
  });
}

function setup(found: TraceSummaryData | null) {
  // Parses its input as TraceService.findSummary does, so a refused id throws here too.
  const findSummary = vi.fn(async (input: unknown) => {
    traceSummaryLookupInputSchema.parse(input);
    return found;
  });
  const computeRunMetrics = vi
    .fn<(data: ComputeRunMetricsCommandData) => Promise<void>>()
    .mockResolvedValue(undefined);
  return {
    findSummary,
    computeRunMetrics,
    handle: createTraceSpanMetricsSyncHandler({ findSummary, computeRunMetrics }),
  };
}

describe("the trace settle window", () => {
  it("is main's 60 seconds", () => {
    expect(TRACE_SPAN_METRICS_SETTLE_MS).toBe(60_000);
  });
});

const RUN_ID = { key: "scenario.run_id", value: { stringValue: "run-1" } };

function admits({ span, resource = [] }: { span: unknown[]; resource?: unknown[] }) {
  return carriesScenarioRunMarker(
    scenarioTraceSpanSchema.parse({
      span: { attributes: span },
      resource: { attributes: resource },
    }),
  );
}

describe("the scenario run marker filter", () => {
  /** @scenario "The run id starts the metrics sync wherever the trace summary reads it" */
  it.each([
    ["on the span", { span: [RUN_ID] }],
    ["on the resource", { span: [], resource: [RUN_ID] }],
    [
      "nested under scenario",
      {
        span: [
          {
            key: "scenario",
            value: { kvlistValue: { values: [{ key: "run_id", value: RUN_ID.value }] } },
          },
        ],
      },
    ],
  ])("admits a span with the run id %s", (_, attributes) => {
    expect(admits(attributes)).toBe(true);
  });

  /** @scenario "Only a span that names a simulation run starts the metrics sync" */
  it.each([
    ["no attributes", []],
    ["an empty run id", [{ key: "scenario.run_id", value: { stringValue: "" } }]],
    ["a run id with no value", [{ key: "scenario.run_id", value: {} }]],
    ["a null run id", [{ key: "scenario.run_id", value: { stringValue: null } }]],
    [
      "other scenario attributes",
      [
        { key: "scenario.role", value: { stringValue: "Agent" } },
        { key: "scenario", value: { kvlistValue: { values: [] } } },
      ],
    ],
  ])("declines a span with %s, so no job or read follows", (_, span) => {
    expect(admits({ span })).toBe(false);
  });

  it("declines a span that has no resource", () => {
    expect(
      carriesScenarioRunMarker(
        scenarioTraceSpanSchema.parse({ span: { attributes: [] }, resource: null }),
      ),
    ).toBe(false);
  });

  it("admits a span whose attributes cannot be read", () => {
    expect(carriesScenarioRunMarker(scenarioTraceSpanSchema.parse({ span: "?" }))).toBe(true);
  });
});

describe("traceSpanMetricsSync handler", () => {
  describe("when the settled trace's id addresses no trace", () => {
    beforeEach(() => {
      logged.lines.length = 0;
    });

    /** @scenario "Scenario's span metrics sync skips a trace whose id addresses no trace" */
    it.each([
      ["an empty id", ""],
      ["an id of NUL bytes", "\u0000\u0000"],
    ])("reads no summary, sends nothing and completes for %s", async (_, traceId) => {
      const { handle, findSummary, computeRunMetrics } = setup(summary());

      await handle({ ...SETTLED, traceId });

      expect(findSummary).not.toHaveBeenCalled();
      expect(computeRunMetrics).not.toHaveBeenCalled();
      expect(logged.lines.filter((line) => line.msg === BLANK_TRACE_ID_SKIPPED)).toEqual([
        expect.objectContaining({
          level: 40,
          consumer: "simulation_processing.traceSpanMetricsSync",
          traceIdLength: traceId.length,
        }),
      ]);
    });
  });

  describe("when the settled trace carries a scenario run id", () => {
    /**
     * @scenario "Scenario's subscriber publishes metrics after the trace settles"
     * @scenario "Scenario and Experiment metrics are published from the worker"
     */
    it("reads trace's summary, then sends computeRunMetrics in pull mode at the span's time", async () => {
      const { handle, findSummary, computeRunMetrics } = setup(summary());

      await handle(SETTLED);

      expect(findSummary).toHaveBeenCalledWith({
        projectId: "project-1",
        traceId: "trace-1",
        occurredAtMs: 1_234,
      });
      expect(computeRunMetrics).toHaveBeenCalledExactlyOnceWith({
        tenantId: "project-1",
        scenarioRunId: "run-1",
        traceId: "trace-1",
        retryCount: 0,
        occurredAt: 1_234,
      });
    });

    it("sends when the cost is zero but the trace has spans", async () => {
      const { handle, computeRunMetrics } = setup(summary({ totalCost: 0 }));

      await handle(SETTLED);

      expect(computeRunMetrics).toHaveBeenCalledTimes(1);
    });
  });

  describe("when the settled trace is not a scenario trace", () => {
    /** @scenario "Scenario's subscriber ignores non-scenario traces" */
    it("sends nothing", async () => {
      const { handle, findSummary, computeRunMetrics } = setup(
        summary({ attributes: { "langwatch.origin": "sdk" } }),
      );

      await handle(SETTLED);

      expect(findSummary).toHaveBeenCalledTimes(1);
      expect(computeRunMetrics).not.toHaveBeenCalled();
    });
  });

  describe("when trace has no summary for the trace yet", () => {
    it("sends nothing", async () => {
      const { handle, computeRunMetrics } = setup(null);

      await handle(SETTLED);

      expect(computeRunMetrics).not.toHaveBeenCalled();
    });
  });

  describe("when the trace has no spans and no cost", () => {
    it("sends nothing", async () => {
      const { handle, computeRunMetrics } = setup(summary({ spanCount: 0, totalCost: null }));

      await handle(SETTLED);

      expect(computeRunMetrics).not.toHaveBeenCalled();
    });
  });

  describe("when computeRunMetrics fails", () => {
    it("throws, so the queue retries the settled trace", async () => {
      const { handle, computeRunMetrics } = setup(summary());
      computeRunMetrics.mockRejectedValue(new Error("Dispatch error"));

      await expect(handle(SETTLED)).rejects.toThrow("Dispatch error");
    });
  });

  describe("when trace's summary cannot be read", () => {
    it("throws, so the queue retries the settled trace", async () => {
      const { handle, findSummary, computeRunMetrics } = setup(null);
      findSummary.mockRejectedValue(new Error("read failed"));

      await expect(handle(SETTLED)).rejects.toThrow("read failed");
      expect(computeRunMetrics).not.toHaveBeenCalled();
    });
  });
});

describe("hasSimulationMetrics", () => {
  it("is true for a scenario trace with data to aggregate", () => {
    expect(hasSimulationMetrics(summary())).toBe(true);
  });

  it("is false without a scenario run id", () => {
    expect(hasSimulationMetrics(summary({ attributes: { "langwatch.origin": "sdk" } }))).toBe(
      false,
    );
  });

  it("is false for no spans and no cost", () => {
    expect(hasSimulationMetrics(summary({ spanCount: 0, totalCost: null }))).toBe(false);
  });
});
