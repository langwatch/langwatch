/**
 * The facade's own contract: late meter resolution, boundary enforcement,
 * and gauges that survive being declared before boot. A hand-written meter
 * stands in for the SDK, since its aggregation isn't ours to test.
 */
import { metrics, type Attributes, type MeterProvider } from "@opentelemetry/api";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { HISTOGRAM_BOUNDARIES } from "../histogram-boundaries.ts";
import {
  activateMetrics,
  counter,
  deactivateMetrics,
  gauge,
  histogram,
  observableGauge,
  resetMetricsForTests,
} from "../instruments.ts";

interface Recorded {
  readonly instrument: string;
  readonly value: number;
  readonly attributes: Attributes | undefined;
}

/** Collects every value written through it, in order. */
function createRecordingMeterProvider() {
  const recorded: Recorded[] = [];
  const observableCallbacks: ((result: {
    observe: (v: number, a?: Attributes) => void;
  }) => unknown)[] = [];

  const write = (instrument: string) => ({
    add: (value: number, attributes?: Attributes) => {
      recorded.push({ instrument, value, attributes });
    },
    record: (value: number, attributes?: Attributes) => {
      recorded.push({ instrument, value, attributes });
    },
  });

  const meter = {
    createCounter: (name: string) => write(name),
    createHistogram: (name: string) => write(name),
    createGauge: (name: string) => write(name),
    createUpDownCounter: (name: string) => write(name),
    createObservableGauge: (_name: string) => ({
      addCallback: (
        callback: (result: { observe: (v: number, a?: Attributes) => void }) => unknown,
      ) => {
        observableCallbacks.push(async (result) => await callback(result));
      },
      removeCallback: () => void 0,
    }),
    createObservableCounter: (_name: string) => ({
      addCallback: () => void 0,
      removeCallback: () => void 0,
    }),
    createObservableUpDownCounter: (_name: string) => ({
      addCallback: () => void 0,
      removeCallback: () => void 0,
    }),
    addBatchObservableCallback: () => void 0,
    removeBatchObservableCallback: () => void 0,
  };

  /** Runs every observable callback, the way an export interval would. */
  const collect = async (instrument: string) => {
    for (const callback of observableCallbacks) {
      await callback({
        observe: (value, attributes) => recorded.push({ instrument, value, attributes }),
      });
    }
  };

  const provider: MeterProvider = { getMeter: () => meter };

  return {
    recorded,
    collect,
    observableCount: () => observableCallbacks.length,
    provider,
  };
}

describe("metric instruments", () => {
  let harness: ReturnType<typeof createRecordingMeterProvider>;

  beforeEach(() => {
    resetMetricsForTests();
    metrics.disable();
    harness = createRecordingMeterProvider();
  });

  afterEach(() => {
    metrics.disable();
    resetMetricsForTests();
  });

  describe("given an instrument declared before a provider is registered", () => {
    let jobs: ReturnType<typeof counter>;

    beforeEach(() => {
      jobs = counter({ name: "job_processing_counter", description: "Jobs processed" });
      metrics.setGlobalMeterProvider(harness.provider);
      activateMetrics();
    });

    it("records into the provider registered afterwards", () => {
      jobs.inc({ job_type: "trace" });

      expect(harness.recorded).toEqual([
        { instrument: "job_processing_counter", value: 1, attributes: { job_type: "trace" } },
      ]);
    });

    it("stops writing to a provider that has been replaced", () => {
      jobs.inc();

      const replacement = createRecordingMeterProvider();
      metrics.disable();
      metrics.setGlobalMeterProvider(replacement.provider);
      activateMetrics();
      jobs.inc();

      expect(harness.recorded).toHaveLength(1);
      expect(replacement.recorded).toHaveLength(1);
    });
  });

  describe("when a counter is incremented", () => {
    beforeEach(() => {
      metrics.setGlobalMeterProvider(harness.provider);
      activateMetrics();
    });

    it("adds one by default", () => {
      counter({ name: "pii_checks", description: "PII checks" }).inc();
      expect(harness.recorded[0]?.value).toBe(1);
    });

    it("adds the value it is given", () => {
      counter({ name: "pii_checks", description: "PII checks" }).inc({ method: "presidio" }, 7);
      expect(harness.recorded[0]).toEqual({
        instrument: "pii_checks",
        value: 7,
        attributes: { method: "presidio" },
      });
    });
  });

  describe("given a counter declared with starting series", () => {
    const zeroSeries = [
      { caller: "cli", outcome: "query_memory_exceeded" },
      { caller: "mcp", outcome: "query_memory_exceeded" },
    ];
    const zeros = zeroSeries.map((attributes) => ({
      instrument: "runs_total",
      value: 0,
      attributes,
    }));
    const declare = () => counter({ name: "runs_total", description: "Runs", zeroSeries });

    it("writes each at 0 once a provider activates, before any increment", () => {
      declare();
      metrics.setGlobalMeterProvider(harness.provider);
      activateMetrics();

      expect(harness.recorded).toEqual(zeros);
    });

    it("writes them at 0 again into a provider that replaces the first", () => {
      metrics.setGlobalMeterProvider(harness.provider);
      activateMetrics();
      declare();

      const replacement = createRecordingMeterProvider();
      metrics.disable();
      metrics.setGlobalMeterProvider(replacement.provider);
      activateMetrics();

      expect(harness.recorded).toEqual(zeros);
      expect(replacement.recorded).toEqual(zeros);
    });

    it("writes them at 0 into a provider activated after the first was deactivated", () => {
      declare();
      metrics.setGlobalMeterProvider(harness.provider);
      activateMetrics();
      deactivateMetrics();

      const next = createRecordingMeterProvider();
      metrics.disable();
      metrics.setGlobalMeterProvider(next.provider);
      activateMetrics();

      expect(next.recorded).toEqual(zeros);
    });

    it("writes them at 0 once per activation when the counter is declared again", () => {
      declare();
      declare();
      metrics.setGlobalMeterProvider(harness.provider);
      activateMetrics();

      const replacement = createRecordingMeterProvider();
      metrics.disable();
      metrics.setGlobalMeterProvider(replacement.provider);
      activateMetrics();

      expect(harness.recorded).toEqual(zeros);
      expect(replacement.recorded).toEqual(zeros);
    });
  });

  describe("when a histogram is declared", () => {
    it("refuses a name with no bucket boundaries", () => {
      expect(() =>
        histogram({ name: "not_in_the_manifest_milliseconds", description: "…" }),
      ).toThrowError(/HISTOGRAM_BOUNDARIES/);
    });

    it("accepts every name the manifest carries", () => {
      for (const name of Object.keys(HISTOGRAM_BOUNDARIES)) {
        expect(() => histogram({ name, description: "…" })).not.toThrow();
      }
    });

    it("observes the value it is given", () => {
      metrics.setGlobalMeterProvider(harness.provider);
      activateMetrics();
      histogram({ name: "trace_span_count", description: "Spans" }).observe(42);
      expect(harness.recorded[0]).toEqual({
        instrument: "trace_span_count",
        value: 42,
        attributes: void 0,
      });
    });
  });

  describe("when a gauge is set", () => {
    it("records the last value written", () => {
      metrics.setGlobalMeterProvider(harness.provider);
      activateMetrics();
      const active = gauge({ name: "gq_active_groups", description: "Active groups" });
      active.set(3, { queue: "traces" });
      active.set(5, { queue: "traces" });
      expect(harness.recorded.map((r) => r.value)).toEqual([3, 5]);
    });
  });

  describe("given an observable gauge declared before activation", () => {
    it("is not registered until a provider exists", () => {
      observableGauge({ name: "pm_instances", description: "Process instances" }, (observer) => {
        observer.observe(2, { process_name: "billing" });
      });

      metrics.setGlobalMeterProvider(harness.provider);
      expect(harness.observableCount()).toBe(0);

      activateMetrics();
      expect(harness.observableCount()).toBe(1);
    });

    it("reports on collection, awaiting an async read", async () => {
      observableGauge(
        { name: "pm_outbox_pending", description: "Pending outbox rows" },
        async (observer) => {
          await Promise.resolve();
          observer.observe(11, { process_name: "billing" });
        },
      );

      metrics.setGlobalMeterProvider(harness.provider);
      activateMetrics();
      await harness.collect("pm_outbox_pending");

      expect(harness.recorded).toEqual([
        { instrument: "pm_outbox_pending", value: 11, attributes: { process_name: "billing" } },
      ]);
    });
  });

  describe("given an observable gauge declared after activation", () => {
    it("registers immediately", () => {
      metrics.setGlobalMeterProvider(harness.provider);
      activateMetrics();

      observableGauge({ name: "pm_instances", description: "Process instances" }, (observer) => {
        observer.observe(1);
      });

      expect(harness.observableCount()).toBe(1);
    });
  });
});
