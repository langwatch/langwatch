/**
 * @vitest-environment node
 * The operator's replay of a run's trace metrics after the pull gave up.
 * @see modules/scenario/specs/run-metrics-recompute-task.feature
 */
import { createTenantId } from "@langwatch/eventing";
import type { ComputeRunMetricsCommandData, ScenarioApi } from "@langwatch/scenario-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { TraceApi, TraceSummaryData } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { simulationRunState as runState } from "../../__tests__/support/simulation-run-state.fixture.ts";
import type { SimulationRunStateData } from "../../eventing/simulation-run-state.projection.ts";
import { MemoryScenarioRepositories } from "../../repositories/memory/memory.scenario.repositories.ts";
import { RunMetricsRecomputeService } from "../run-metrics-recompute.service.ts";

const TENANT = "project-1";
const FINISHED_AT = 1_764_800_000_000;

function summary(): TraceSummaryData {
  return createApiFixture<TraceSummaryData>({ spanCount: 2, totalCost: 0.001 });
}

async function harness({
  runs,
  summarised = [],
  failingTraces = [],
}: {
  runs: SimulationRunStateData[];
  summarised?: string[];
  failingTraces?: string[];
}) {
  const repositories = MemoryScenarioRepositories.create();
  const store = repositories.simulationRunProcessing.runStateStore({
    defaultRetentionDays: () => 30,
  });
  for (const state of runs) {
    await store.store(state, {
      tenantId: createTenantId(TENANT),
      aggregateId: state.ScenarioRunId,
    });
  }
  const sent: ComputeRunMetricsCommandData[] = [];
  const summaryReads: { traceId: string; occurredAtMs?: number }[] = [];
  const service = RunMetricsRecomputeService.create({
    runs: store,
    traces: createApiFixture<Pick<TraceApi, "findSummary">>({
      findSummary: async ({ traceId, occurredAtMs }) => {
        summaryReads.push({ traceId, occurredAtMs });
        return summarised.includes(traceId) ? summary() : null;
      },
    }),
    metrics: createApiFixture<Pick<ScenarioApi, "computeRunMetrics">>({
      computeRunMetrics: async (input) => {
        if (failingTraces.includes(input.traceId)) throw new Error("queue unavailable");
        sent.push(input);
      },
    }),
  });
  return { service, sent, summaryReads };
}

function finishedRun(overrides: Partial<SimulationRunStateData> = {}): SimulationRunStateData {
  return runState({
    ScenarioRunId: "run-1",
    TraceIds: ["trace-1"],
    FinishedAt: FINISHED_AT,
    ...overrides,
  });
}

describe("RunMetricsRecomputeService", () => {
  describe("when the run is finished and its trace has a summary but no metrics", () => {
    describe("when it is a dry run", () => {
      /** @scenario "A dry run reports what would be sent and sends nothing" */
      it("reports the trace as one that would be sent and sends nothing", async () => {
        const { service, sent } = await harness({
          runs: [finishedRun()],
          summarised: ["trace-1"],
        });

        const { outcomes } = await service.recompute({
          targets: [{ tenantId: TENANT, scenarioRunId: "run-1", traceId: "trace-1" }],
          apply: false,
        });

        expect(outcomes).toEqual([
          { tenantId: TENANT, scenarioRunId: "run-1", traceId: "trace-1", outcome: "would_send" },
        ]);
        expect(sent).toEqual([]);
      });
    });

    describe("when it is applied naming only the run", () => {
      /** @scenario "Applying sends the pull command at the run's finish time for each trace still missing metrics" */
      it("sends the pull command for every trace of the run at the run's finish time", async () => {
        const { service, sent, summaryReads } = await harness({
          runs: [finishedRun({ TraceIds: ["trace-1", "trace-2"] })],
          summarised: ["trace-1", "trace-2"],
        });

        const { outcomes } = await service.recompute({
          targets: [{ tenantId: TENANT, scenarioRunId: "run-1" }],
          apply: true,
        });

        expect(sent).toEqual([
          {
            tenantId: TENANT,
            scenarioRunId: "run-1",
            traceId: "trace-1",
            retryCount: 0,
            occurredAt: FINISHED_AT,
          },
          {
            tenantId: TENANT,
            scenarioRunId: "run-1",
            traceId: "trace-2",
            retryCount: 0,
            occurredAt: FINISHED_AT,
          },
        ]);
        expect(outcomes.map((o) => o.outcome)).toEqual(["sent", "sent"]);
        expect(summaryReads).toEqual([
          { traceId: "trace-1", occurredAtMs: FINISHED_AT },
          { traceId: "trace-2", occurredAtMs: FINISHED_AT },
        ]);
      });
    });
  });

  describe("when the trace's metrics are already folded onto the run", () => {
    /** @scenario "A trace whose metrics are already on the run is not sent again" */
    it("reports it as already computed and sends nothing", async () => {
      const { service, sent } = await harness({
        runs: [
          finishedRun({
            TraceMetrics: { "trace-1": { totalCost: 0.001, roleCosts: {}, roleLatencies: {} } },
          }),
        ],
        summarised: ["trace-1"],
      });

      const { outcomes } = await service.recompute({
        targets: [{ tenantId: TENANT, scenarioRunId: "run-1" }],
        apply: true,
      });

      expect(outcomes.map((o) => o.outcome)).toEqual(["already_computed"]);
      expect(sent).toEqual([]);
    });
  });

  describe("when the trace still has no summary", () => {
    /** @scenario "A trace whose summary is still missing is reported and not sent" */
    it("reports the missing summary and sends nothing", async () => {
      const { service, sent } = await harness({ runs: [finishedRun()] });

      const { outcomes } = await service.recompute({
        targets: [{ tenantId: TENANT, scenarioRunId: "run-1", traceId: "trace-1" }],
        apply: true,
      });

      expect(outcomes.map((o) => o.outcome)).toEqual(["summary_missing"]);
      expect(sent).toEqual([]);
    });
  });

  describe("when the run is unknown, unfinished, or does not hold the trace", () => {
    /** @scenario "An unknown run, an unfinished run or a trace outside the run is reported and not sent" */
    it("reports each by its reason and sends nothing", async () => {
      const { service, sent } = await harness({
        runs: [finishedRun(), finishedRun({ ScenarioRunId: "run-2", FinishedAt: null })],
        summarised: ["trace-1", "trace-9"],
      });

      const { outcomes } = await service.recompute({
        targets: [
          { tenantId: TENANT, scenarioRunId: "run-missing" },
          { tenantId: TENANT, scenarioRunId: "run-2" },
          { tenantId: TENANT, scenarioRunId: "run-1", traceId: "trace-9" },
        ],
        apply: true,
      });

      expect(outcomes).toEqual([
        { tenantId: TENANT, scenarioRunId: "run-missing", traceId: null, outcome: "run_not_found" },
        { tenantId: TENANT, scenarioRunId: "run-2", traceId: null, outcome: "run_not_finished" },
        {
          tenantId: TENANT,
          scenarioRunId: "run-1",
          traceId: "trace-9",
          outcome: "trace_not_in_run",
        },
      ]);
      expect(sent).toEqual([]);
    });
  });

  describe("when sending one trace's command fails", () => {
    /** @scenario "A failed send fails the task once every trace was tried" */
    it("still sends the other trace and reports the failed one", async () => {
      const { service, sent } = await harness({
        runs: [finishedRun({ TraceIds: ["trace-1", "trace-2"] })],
        summarised: ["trace-1", "trace-2"],
        failingTraces: ["trace-1"],
      });

      const { outcomes } = await service.recompute({
        targets: [{ tenantId: TENANT, scenarioRunId: "run-1" }],
        apply: true,
      });

      expect(outcomes.map((o) => [o.traceId, o.outcome])).toEqual([
        ["trace-1", "send_failed"],
        ["trace-2", "sent"],
      ]);
      expect(sent.map((s) => s.traceId)).toEqual(["trace-2"]);
    });
  });
});
