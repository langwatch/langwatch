/**
 * @vitest-environment node
 * The two metrics passes of one trace, through the real command handler and the run's fold as the
 * executor applies it: a store that keeps the applied tokens, as the cached store does.
 * Spec: specs/scenarios/simulation-run-metrics.feature
 */
import {
  createTenantId,
  FoldProjectionExecutor,
  type FoldProjectionStore,
} from "@langwatch/eventing";
import { SIMULATION_RUN_COMMAND_TYPES } from "@langwatch/scenario-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { TraceSummaryData } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { simulationRunState } from "../../__tests__/support/simulation-run-state.fixture.ts";
import { ComputeRunMetricsCommand } from "../compute-run-metrics.commands.ts";
import {
  type SimulationRunStateData,
  SimulationRunStateFoldProjection,
} from "../simulation-run-state.projection.ts";
import {
  createTraceSpanMetricsSyncHandler,
  TRACE_SPAN_METRICS_LATE_MS,
} from "../trace-metrics-sync.subscriber.ts";

const TENANT = createTenantId("project-1");
const CONTEXT = { tenantId: TENANT, aggregateId: "run-1" };
const MARKED_SPAN_AT = 1_764_800_000_000;

/** A run whose trace holds `trace.cost` now, and the sync that computes its metrics. */
function runWithTrace(trace: { cost: number; spanCount: number }) {
  let state: SimulationRunStateData = simulationRunState({
    ScenarioRunId: "run-1",
    TraceIds: ["trace-1"],
  });
  let applied: string[] = [];
  let writes = 0;
  const keys: (string | undefined)[] = [];
  const store: FoldProjectionStore<SimulationRunStateData> = {
    store: async (next, context) => {
      state = next;
      applied = [...(context.appliedEventIds ?? [])];
      writes += 1;
    },
    get: async () => ({ kind: "folded", state }),
    getWithApplied: async () => ({ state, appliedEventIds: applied }),
  };
  const summary = () =>
    createApiFixture<TraceSummaryData>({
      traceId: "trace-1",
      spanCount: trace.spanCount,
      occurredAt: MARKED_SPAN_AT,
      totalCost: trace.cost,
      attributes: { "scenario.run_id": "run-1" },
    });
  const command = ComputeRunMetricsCommand.create({
    traceSummaryStore: { get: async () => ({ kind: "folded", state: summary() }) },
    scheduleRetry: async () => undefined,
    deriveScenarioRoleMetrics: async () => ({
      scenarioRoleCosts: { Agent: trace.cost },
      scenarioRoleLatencies: { Agent: 1_200 },
    }),
  });
  const fold = SimulationRunStateFoldProjection.create({ store });
  const executor = new FoldProjectionExecutor();
  const sync = createTraceSpanMetricsSyncHandler({
    findSummary: async () => summary(),
    computeRunMetrics: async (data) => {
      const events = await command.handle({
        tenantId: TENANT,
        aggregateId: "run-1",
        type: SIMULATION_RUN_COMMAND_TYPES.COMPUTE_METRICS,
        data,
      });
      for (const event of events) {
        keys.push(event.idempotencyKey);
        await executor.execute(fold, event, CONTEXT);
      }
    },
  });
  return {
    pass: (occurredAt: number) => sync({ tenantId: "project-1", traceId: "trace-1", occurredAt }),
    run: () => state,
    writes: () => writes,
    keys,
  };
}

describe("a simulation trace's metrics passes", () => {
  describe("when a span without the run id arrives between the two passes", () => {
    /** @scenario "Spans that arrive after the first pass still reach the run's metrics" */
    it("shows the second pass's totals on the run in place of the first's", async () => {
      const trace = { cost: 0.003, spanCount: 2 };
      const { pass, run } = runWithTrace(trace);

      await pass(MARKED_SPAN_AT);
      expect(run().TotalCost).toBe(0.003);

      Object.assign(trace, { cost: 0.005, spanCount: 3 });
      await pass(MARKED_SPAN_AT + TRACE_SPAN_METRICS_LATE_MS);

      expect(run().TotalCost).toBe(0.005);
      expect(run().RoleCosts).toEqual({ Agent: [0.005] });
    });
  });

  describe("when the same pass is delivered twice", () => {
    /** @scenario "A repeated metrics pass is recorded on the run once" */
    it("keeps the event's key and does not write the run again", async () => {
      const { pass, run, writes, keys } = runWithTrace({ cost: 0.003, spanCount: 2 });

      await pass(MARKED_SPAN_AT);
      await pass(MARKED_SPAN_AT);

      expect(keys[1]).toBe(keys[0]);
      expect(writes()).toBe(1);
      expect(run().TotalCost).toBe(0.003);
    });
  });
});
