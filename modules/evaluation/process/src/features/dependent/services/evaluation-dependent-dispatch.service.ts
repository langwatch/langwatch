import type { EvaluationReportedEventData } from "@langwatch/evaluation-contract";
import {
  MONITOR_DEPENDENCY_CHAIN_MAX,
  type MonitorApi,
  type MonitorDependent,
} from "@langwatch/monitor-contract";
import { createLogger } from "@langwatch/observability";
import type { TraceApi, TraceSummaryData } from "@langwatch/trace-contract";

import {
  dependencyOf,
  dependentEvaluationIdOf,
  type EvaluationDependency,
} from "../../../rules/evaluation-dependent.rules.ts";
import { runsOnMicrobatch } from "../../../rules/evaluation-microbatch.rules.ts";
import { isEvaluationSampled } from "../../../rules/evaluation-sampling.rules.ts";
import { buildTraceEvaluationFields } from "../../../rules/evaluation-trace-fields.rules.ts";
import type { EvaluationMicrobatchFlagService } from "../../microbatch/services/evaluation-microbatch-flag.service.ts";
import type { EvaluationMicrobatchQueueService } from "../../microbatch/services/evaluation-microbatch-queue.service.ts";

const logger = createLogger("langwatch:evaluation:dependent-dispatch");

/** The trace a result reported on has no summary yet; the subscriber retries the result. */
export class DependentTraceNotReadableError extends Error {
  constructor({ tenantId, traceId }: { tenantId: string; traceId: string }) {
    super(`The trace ${traceId} of project ${tenantId} has no summary yet`);
    this.name = "DependentTraceNotReadableError";
  }
}

type EvaluationDependentDispatchDeps = Readonly<{
  monitors: Pick<MonitorApi, "findDependents">;
  traces: Pick<TraceApi, "findSummary">;
  flag: Pick<EvaluationMicrobatchFlagService, "isOnStrictly">;
  queue: Pick<EvaluationMicrobatchQueueService, "enqueue">;
}>;

/** The reported result as the dispatch reads it. */
export type EvaluationReportedResult = Pick<
  EvaluationReportedEventData,
  "evaluationId" | "evaluatorId" | "traceId" | "status" | "label" | "passed" | "score" | "details"
>;

/**
 * When an evaluation's result lands, queues the trace for each online evaluation whose query reads
 * that result, on the one-minute micro-batch, carrying the result. ADR-249.
 * @see modules/evaluation/specs/online-evaluation-dependent.feature
 */
export class EvaluationDependentDispatchService {
  static create(deps: EvaluationDependentDispatchDeps): EvaluationDependentDispatchService {
    return new EvaluationDependentDispatchService(deps);
  }

  private constructor(private readonly deps: EvaluationDependentDispatchDeps) {}

  async dispatch({
    tenantId,
    result,
    occurredAt,
  }: {
    tenantId: string;
    result: EvaluationReportedResult;
    /** The reported event's business time, which reads the trace summary near it. */
    occurredAt: number;
  }): Promise<void> {
    const { traceId } = result;
    // Every reported status queues: the query decides whether an error or a skip is a match.
    if (!traceId) return;
    // A failed flag read throws, so the result is delivered again rather than consumed as off.
    if (!(await this.deps.flag.isOnStrictly(tenantId))) return;
    const dependents = await this.deps.monitors.findDependents({
      projectId: tenantId,
      id: result.evaluatorId,
    });
    const runnable = dependents.filter((dependent) => this.isRunnable({ dependent, traceId }));
    if (runnable.length === 0) return;
    // The anchored read finds a live trace cheaply; an older one still kept is read unanchored.
    const summary =
      (await this.deps.traces.findSummary({
        projectId: tenantId,
        traceId,
        occurredAtMs: occurredAt,
      })) ?? (await this.deps.traces.findSummary({ projectId: tenantId, traceId }));
    // A result can land before its trace's summary reads back: delivered again, it runs then.
    if (!summary) throw new DependentTraceNotReadableError({ tenantId, traceId });
    const dependency = dependencyOf(result);
    for (const { monitor } of runnable) {
      await this.enqueue({ tenantId, traceId, summary, dependency, monitor, occurredAt });
    }
  }

  /** On, per message, on the micro-batch, in the sample, and within the chain cap. */
  private isRunnable({
    dependent,
    traceId,
  }: {
    dependent: MonitorDependent;
    traceId: string;
  }): boolean {
    const { monitor, chainPlace } = dependent;
    if (chainPlace === null || chainPlace > MONITOR_DEPENDENCY_CHAIN_MAX) {
      logger.warn(
        { tenantId: monitor.projectId, evaluatorId: monitor.id, chainPlace },
        "An online evaluation runs after a chain that loops or is too long; it is not run",
      );
      return false;
    }
    if (!runsOnMicrobatch(monitor)) return false;
    return isEvaluationSampled({ traceId, monitorId: monitor.id, sample: monitor.sample });
  }

  private async enqueue({
    tenantId,
    traceId,
    summary,
    dependency,
    monitor,
    occurredAt,
  }: {
    tenantId: string;
    traceId: string;
    summary: TraceSummaryData;
    dependency: EvaluationDependency;
    monitor: MonitorDependent["monitor"];
    occurredAt: number;
  }): Promise<void> {
    await this.deps.queue.enqueue({
      tenantId,
      traceId,
      evaluationId: dependentEvaluationIdOf({
        upstreamEvaluationId: dependency.evaluationId,
        monitorId: monitor.id,
      }),
      evaluatorId: monitor.id,
      evaluatorType: monitor.checkType,
      evaluatorName: monitor.evaluator?.name ?? monitor.name,
      isGuardrail: false,
      occurredAt: summary.occurredAt > 0 ? summary.occurredAt : occurredAt,
      ...buildTraceEvaluationFields(summary),
      dependency,
    });
  }
}
