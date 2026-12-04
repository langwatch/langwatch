import { createTenantId } from "@langwatch/eventing";
import {
  type ComputeRunMetricsCommandData,
  SIMULATION_RUN_COMMAND_TYPES,
  type ScenarioApi,
} from "@langwatch/scenario-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { ScenarioRoleMetrics, TraceApi, TraceSummaryData } from "@langwatch/trace-contract";

import { ComputeRunMetricsCommand } from "../../eventing/compute-run-metrics.commands.ts";
import {
  type SimulationRunStateData,
  SimulationRunStateFoldProjection,
} from "../../eventing/simulation-run-state.projection.ts";
import { MemoryScenarioRepositories } from "../../repositories/memory/memory.scenario.repositories.ts";
import { RunMetricsRecomputeService } from "../../services/run-metrics-recompute.service.ts";
import { simulationRunState } from "./simulation-run-state.fixture.ts";

export const TENANT = "project-1";
export const FINISHED_AT = 1_764_800_000_000;

const ROLE_METRICS: ScenarioRoleMetrics = {
  scenarioRoleCosts: { Agent: 0.002 },
  scenarioRoleLatencies: { Agent: 1_200 },
};

/** A finished run whose pull gave up: its traces are held, none has metrics on the run. */
export function finishedRun(
  overrides: Partial<SimulationRunStateData> = {},
): SimulationRunStateData {
  return simulationRunState({
    ScenarioRunId: "run-1",
    TraceIds: ["trace-1"],
    FinishedAt: FINISHED_AT,
    ...overrides,
  });
}

/** What the trace store holds now: each summarised trace's cost, and whether it has role spans. */
export type TraceSummaries = Record<string, { totalCost: number | null; roles?: boolean }>;

/**
 * The recompute over the scenario module's own parts: the memory run store, and the compute
 * handler whose events fold onto it through the run's fold. Only the trace peer stands in, as
 * the scenario process does not install trace; `queueDownFor` refuses a trace's send.
 */
export async function runMetricsRecomputeWorld({
  runs,
  summaries = {},
  unreadable = [],
  queueDownFor = [],
}: {
  runs: SimulationRunStateData[];
  summaries?: TraceSummaries;
  unreadable?: string[];
  queueDownFor?: string[];
}) {
  const store = MemoryScenarioRepositories.create().simulationRunProcessing.runStateStore({
    defaultRetentionDays: () => 30,
  });
  const context = (scenarioRunId: string) => ({
    tenantId: createTenantId(TENANT),
    aggregateId: scenarioRunId,
  });
  for (const state of runs) await store.store(state, context(state.ScenarioRunId));

  const summaryReads: { traceId: string; occurredAtMs: number | undefined }[] = [];
  const traces = createApiFixture<Pick<TraceApi, "findSummary" | "deriveScenarioRoleMetrics">>({
    findSummary: async ({ traceId, occurredAtMs }) => {
      summaryReads.push({ traceId, occurredAtMs });
      if (unreadable.includes(traceId)) throw new Error("trace store unavailable");
      const summary = summaries[traceId];
      if (!summary) return null;
      return createApiFixture<TraceSummaryData>({
        traceId,
        spanCount: 2,
        occurredAt: 1_000,
        totalCost: summary.totalCost,
      });
    },
    deriveScenarioRoleMetrics: async ({ traceId }) =>
      summaries[traceId]?.roles === false
        ? { scenarioRoleCosts: {}, scenarioRoleLatencies: {} }
        : ROLE_METRICS,
  });

  const fold = SimulationRunStateFoldProjection.create({ store });
  const handler = ComputeRunMetricsCommand.create({
    traceSummaryStore: {
      get: async (traceId, { tenantId, occurredAtMs }) => {
        const summary = await traces.findSummary({
          projectId: String(tenantId),
          traceId,
          occurredAtMs,
        });
        return summary ? { kind: "folded", state: summary } : { kind: "empty" };
      },
    },
    scheduleRetry: async () => {},
    deriveScenarioRoleMetrics: (params) => traces.deriveScenarioRoleMetrics(params),
  });
  const metrics: Pick<ScenarioApi, "computeRunMetrics"> = {
    computeRunMetrics: async (data: ComputeRunMetricsCommandData) => {
      if (queueDownFor.includes(data.traceId)) throw new Error("queue unavailable");
      const events = await handler.handle({
        tenantId: createTenantId(data.tenantId),
        aggregateId: data.scenarioRunId,
        type: SIMULATION_RUN_COMMAND_TYPES.COMPUTE_METRICS,
        data,
      });
      const read = await store.get(data.scenarioRunId, context(data.scenarioRunId));
      let state = read.kind === "empty" ? fold.init() : read.state;
      for (const event of events) state = fold.apply(state, event);
      await store.store(state, context(data.scenarioRunId));
    },
  };

  const service = RunMetricsRecomputeService.create({ runs: store, traces, metrics });
  const runOf = async (scenarioRunId: string) => {
    const read = await store.get(scenarioRunId, context(scenarioRunId));
    if (read.kind === "empty") throw new Error(`run ${scenarioRunId} is not stored`);
    return read.state;
  };
  return { service, runOf, summaryReads };
}
