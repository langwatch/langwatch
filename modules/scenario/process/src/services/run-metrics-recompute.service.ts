import { createTenantId, type FoldStateRead, type TenantId } from "@langwatch/eventing";
import { createLogger } from "@langwatch/observability";
import type { ScenarioApi } from "@langwatch/scenario-contract";
import type { TraceApi } from "@langwatch/trace-contract";

import type { SimulationRunStateData } from "../eventing/simulation-run-state.projection.ts";

const logger = createLogger("langwatch:scenario:run-metrics-recompute");

/** One run to recompute, and optionally the one trace of it; without a trace, every trace. */
export type RunMetricsRecomputeTarget = {
  tenantId: string;
  scenarioRunId: string;
  traceId?: string;
};

export type RunMetricsRecomputeOutcome = {
  tenantId: string;
  scenarioRunId: string;
  traceId: string | null;
  outcome:
    | "run_not_found"
    | "run_not_finished"
    | "trace_not_in_run"
    | "already_computed"
    | "summary_missing"
    | "would_send"
    | "sent"
    | "send_failed";
};

/** The run fold, read only: its finish time, trace ids and the metrics already on it. */
type RunStateReads = {
  get: (
    scenarioRunId: string,
    context: { tenantId: TenantId; aggregateId: string },
  ) => Promise<FoldStateRead<SimulationRunStateData>>;
};

type Collaborators = Readonly<{
  runs: RunStateReads;
  traces: Pick<TraceApi, "findSummary">;
  metrics: Pick<ScenarioApi, "computeRunMetrics">;
}>;

/**
 * Sends a finished run's computeRunMetrics pull again at the run's finish time, as RunFinished
 * did, for traces summarised now and not yet on the run; nothing unless applied.
 * Spec: modules/scenario/specs/run-metrics-recompute-task.feature
 */
export class RunMetricsRecomputeService {
  private constructor(private readonly collaborators: Collaborators) {}

  static create({ runs, traces, metrics }: Collaborators): RunMetricsRecomputeService {
    return new RunMetricsRecomputeService({ runs, traces, metrics });
  }

  async recompute({
    targets,
    apply,
  }: {
    targets: readonly RunMetricsRecomputeTarget[];
    apply: boolean;
  }): Promise<{ outcomes: RunMetricsRecomputeOutcome[] }> {
    const outcomes: RunMetricsRecomputeOutcome[] = [];
    for (const target of targets) {
      outcomes.push(...(await this.#recomputeRun({ target, apply })));
    }
    return { outcomes };
  }

  async #recomputeRun({
    target,
    apply,
  }: {
    target: RunMetricsRecomputeTarget;
    apply: boolean;
  }): Promise<RunMetricsRecomputeOutcome[]> {
    const { tenantId, scenarioRunId } = target;
    const of = (traceId: string | null, outcome: RunMetricsRecomputeOutcome["outcome"]) => ({
      tenantId,
      scenarioRunId,
      traceId,
      outcome,
    });

    const read = await this.collaborators.runs.get(scenarioRunId, {
      tenantId: createTenantId(tenantId),
      aggregateId: scenarioRunId,
    });
    if (read.kind === "empty") return [of(target.traceId ?? null, "run_not_found")];
    const run = read.state;
    if (run.FinishedAt === null) return [of(target.traceId ?? null, "run_not_finished")];
    if (target.traceId !== undefined && !run.TraceIds.includes(target.traceId)) {
      return [of(target.traceId, "trace_not_in_run")];
    }

    const finishedAt = run.FinishedAt;
    const traceIds = target.traceId === undefined ? run.TraceIds : [target.traceId];
    const outcomes: RunMetricsRecomputeOutcome[] = [];
    for (const traceId of traceIds) {
      const outcome = await this.#recomputeTrace({ target, run, traceId, finishedAt, apply });
      outcomes.push(of(traceId, outcome));
    }
    return outcomes;
  }

  async #recomputeTrace({
    target: { tenantId, scenarioRunId },
    run,
    traceId,
    finishedAt,
    apply,
  }: {
    target: RunMetricsRecomputeTarget;
    run: SimulationRunStateData;
    traceId: string;
    finishedAt: number;
    apply: boolean;
  }): Promise<RunMetricsRecomputeOutcome["outcome"]> {
    if (run.TraceMetrics[traceId] !== undefined) return "already_computed";
    const summary = await this.collaborators.traces.findSummary({
      projectId: tenantId,
      traceId,
      occurredAtMs: finishedAt,
    });
    if (!summary) return "summary_missing";
    if (!apply) return "would_send";
    try {
      await this.collaborators.metrics.computeRunMetrics({
        tenantId,
        scenarioRunId,
        traceId,
        retryCount: 0,
        occurredAt: finishedAt,
      });
      return "sent";
    } catch (error) {
      logger.error(
        { error, tenantId, scenarioRunId, traceId },
        "Failed to send computeRunMetrics for a recomputed trace",
      );
      return "send_failed";
    }
  }
}
