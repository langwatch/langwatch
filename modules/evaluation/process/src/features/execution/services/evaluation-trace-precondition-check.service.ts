import type { ExecuteEvaluationCommandData } from "@langwatch/evaluation-contract";
import type { MonitorWithEvaluator } from "@langwatch/monitor-contract";
import { createLogger } from "@langwatch/observability";
import type { EvaluationTraceEvent, EvaluationTraceSpan } from "@langwatch/trace-contract";

import type { ExecuteEvaluationCommandDeps } from "./evaluation-execution-intent.service.ts";
import { EvaluationPreconditionService } from "./evaluation-precondition.service.ts";

const logger = createLogger("langwatch:evaluation-processing:execute-evaluation");

/** The drop a trace the preconditions refuse records, on either path. */
const PRECONDITIONS_NOT_MET = "Preconditions not met";

type PreconditionDecision =
  | { kind: "met" }
  | { kind: "reported-skip"; details: string }
  | { kind: "drop"; reason: string };

/** What a run checks on the trace itself: the required fields and the preconditions. */
export class EvaluationTracePreconditionCheckService {
  static create(input: {
    traces: ExecuteEvaluationCommandDeps["traces"];
    queryMatch?: ExecuteEvaluationCommandDeps["queryMatch"];
  }): EvaluationTracePreconditionCheckService {
    return new EvaluationTracePreconditionCheckService(
      input.traces,
      input.queryMatch,
      EvaluationPreconditionService.create(),
    );
  }

  private constructor(
    private readonly traces: ExecuteEvaluationCommandDeps["traces"],
    private readonly queryMatch: ExecuteEvaluationCommandDeps["queryMatch"],
    private readonly preconditions: EvaluationPreconditionService,
  ) {}

  /** The trace's spans, as every check here reads them; none are read when no check needs them. */
  async spansFor({
    data,
    evaluatorType,
    preconditions,
  }: {
    data: ExecuteEvaluationCommandData;
    evaluatorType: string;
    preconditions: unknown;
  }): Promise<EvaluationTraceSpan[]> {
    if (!this.preconditions.needSpans({ evaluatorType, preconditions })) return [];
    return this.traces.getEvaluationSpans({
      tenantId: data.tenantId,
      traceId: data.traceId,
      occurredAtMs: data.occurredAt,
    });
  }

  /** Whether the spans carry what the evaluator type needs to judge at all. */
  requiredFieldsArePresent({
    data,
    evaluatorType,
    spans,
  }: {
    data: ExecuteEvaluationCommandData;
    evaluatorType: string;
    spans: EvaluationTraceSpan[];
  }): boolean {
    const present = this.preconditions.requiredFieldsArePresent({ evaluatorType, spans });
    if (!present) {
      logger.debug(
        { tenantId: data.tenantId, evaluatorId: data.evaluatorId, traceId: data.traceId },
        "Evaluator required fields not met: skipping evaluation",
      );
    }
    return present;
  }

  /**
   * Whether the stored preconditions let a run judge: a reported skip names an element no run can
   * apply, a trace that does not meet them drops.
   */
  async decide({
    data,
    monitor,
    spans,
  }: {
    data: ExecuteEvaluationCommandData;
    monitor: MonitorWithEvaluator;
    spans: EvaluationTraceSpan[];
  }): Promise<PreconditionDecision> {
    const { preconditions } = monitor;
    const [held] = this.preconditions.findHeldReasons(preconditions);
    if (held) return { kind: "reported-skip", details: held };
    const loaded = await this.queryMatch?.withTraceContent({ data, preconditions });
    if (await this.areMet({ data: loaded ?? data, monitor, spans })) return { kind: "met" };
    return { kind: "drop", reason: PRECONDITIONS_NOT_MET };
  }

  /** The monitor's preconditions on the trace's spans, and its events when one reads them. */
  private async areMet({
    data,
    monitor,
    spans,
  }: {
    data: ExecuteEvaluationCommandData;
    monitor: MonitorWithEvaluator;
    spans: EvaluationTraceSpan[];
  }): Promise<boolean> {
    const events = await this.eventsFor({ data, preconditions: monitor.preconditions });
    const met = this.preconditions.areMet({
      data,
      preconditions: monitor.preconditions,
      spans,
      events,
    });
    if (!met) {
      logger.debug(
        { tenantId: data.tenantId, evaluatorId: data.evaluatorId, traceId: data.traceId },
        "Preconditions not met: skipping evaluation",
      );
    }
    return met;
  }

  private async eventsFor({
    data,
    preconditions,
  }: {
    data: ExecuteEvaluationCommandData;
    preconditions: unknown;
  }): Promise<EvaluationTraceEvent[] | null> {
    if (!this.preconditions.needEvents(preconditions)) return null;
    return this.traces.getEvaluationEvents({ tenantId: data.tenantId, traceId: data.traceId });
  }
}
