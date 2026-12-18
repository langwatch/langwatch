import type {
  AutomationEvaluationActivityContext,
  AutomationEvaluationSubscriberContext,
  AutomationEvaluationSubscriberEvent,
  AutomationTraceSubscriberContext,
} from "@langwatch/automation-contract";
import type { EvaluationApi, EvaluationStatus } from "@langwatch/evaluation-contract";
import { createLogger } from "@langwatch/observability";
import type { TraceSummaryData, TraceSummaryLookupInput } from "@langwatch/trace-contract";
import {
  BLANK_TRACE_ID_SKIPPED,
  passesTraceOriginGuards,
  SPAN_RECEIVED_EVENT_TYPE,
  traceAddressingOf,
  withResolvedOrigin,
} from "@langwatch/trace-contract";

import { handleEvaluationAlertTriggerMatch } from "../eventing/evaluation-alert-trigger-match.subscriber.ts";
import { handleGraphTriggerActivity } from "../eventing/graph-trigger-activity.subscriber.ts";
import { handleTraceAlertTriggerMatch } from "../eventing/trace-alert-trigger-match.subscriber.ts";
import type { AutomationGraphActivity } from "../features/graph-alert/services/automation-graph-activity.service.ts";
import type { TriggerLabelRemovalService } from "../features/label/services/trigger-label-removal.service.ts";
import type { AutomationMicrobatchQueue } from "../features/microbatch/services/automation-microbatch-queue.service.ts";
import type { AutomationMatchRecordMetricsSink } from "../features/runaway/services/automation-match-record-metrics.service.ts";
import type { AutomationTriggerMatchRecorder } from "../features/settlement/services/automation-trigger-match-dispatcher.service.ts";
import type { AutomationTraceTriggerCatalogueRepository } from "../repositories/automation-trace-trigger-catalogue.repository.ts";
import {
  triggerEvaluationRowOf,
  triggerEvaluationRowOfRun,
  type EvaluationSettledResult,
} from "../rules/trigger-evaluation-row.rules.ts";
import type { AutomationEvaluationTriggerFilter } from "./automation-evaluation-trigger-filter.service.ts";
import type { TriggerMonitorGateService } from "./trigger-monitor-gate.service.ts";
import type { TriggerQueryFlag } from "./trigger-query-flag.service.ts";

export type { EvaluationSettledResult };

const logger = createLogger("langwatch:automation:trace-trigger-match");

/**
 * Evaluation event subscribers using four narrow ports instead of two capability
 * services, enabling different composition for application vs. background contexts.
 */
export class AutomationEvaluationSubscriberService {
  static create(input: {
    triggers: AutomationTraceTriggerCatalogueRepository;
    graphActivity: AutomationGraphActivity;
    traces: AutomationEvaluationTraceSummary;
    evaluationFilters: AutomationEvaluationTriggerFilter;
    triggerMatches: AutomationTriggerMatchRecorder;
    matchRecordMetrics: AutomationMatchRecordMetricsSink;
    runs: Pick<EvaluationApi, "findRunByEvaluationId" | "findRunsByTraceId">;
    queryFlag: TriggerQueryFlag;
    microbatchQueue: AutomationMicrobatchQueue;
    monitorGate: Pick<TriggerMonitorGateService, "findWithLiveSubject">;
    labels: Pick<TriggerLabelRemovalService, "removeTriggerLabel">;
  }): AutomationEvaluationSubscriberService {
    return new AutomationEvaluationSubscriberService(input);
  }

  private constructor(
    private readonly deps: {
      triggers: AutomationTraceTriggerCatalogueRepository;
      graphActivity: AutomationGraphActivity;
      traces: AutomationEvaluationTraceSummary;
      evaluationFilters: AutomationEvaluationTriggerFilter;
      triggerMatches: AutomationTriggerMatchRecorder;
      matchRecordMetrics: AutomationMatchRecordMetricsSink;
      runs: Pick<EvaluationApi, "findRunByEvaluationId" | "findRunsByTraceId">;
      queryFlag: TriggerQueryFlag;
      microbatchQueue: AutomationMicrobatchQueue;
      monitorGate: Pick<TriggerMonitorGateService, "findWithLiveSubject">;
      labels: Pick<TriggerLabelRemovalService, "removeTriggerLabel">;
    },
  ) {}

  /**
   * Trace's span or origin event, settled: guards on the folded summary, then matches. An
   * origin event's own origin stands in until the summary has folded it.
   */
  async handleTraceActivity(input: {
    projectId: string;
    traceId: string;
    eventType: string;
    occurredAt: number;
    createdAt?: number;
    origin?: string;
  }): Promise<void> {
    const { projectId, traceId, occurredAt, createdAt } = input;
    const addressing = traceAddressingOf({
      traceId,
      tenantId: projectId,
      consumer:
        input.eventType === SPAN_RECEIVED_EVENT_TYPE
          ? "automations.traceSpanTriggerMatch"
          : "automations.traceOriginTriggerMatch",
    });
    if (!addressing.addresses) {
      logger.warn(addressing.skip, BLANK_TRACE_ID_SKIPPED);
      return;
    }
    const folded = await this.deps.traces.findSummary({
      projectId,
      traceId,
      occurredAtMs: occurredAt,
    });
    if (!folded) return;
    const summary = withResolvedOrigin(folded, input.origin);
    const event = {
      type: input.eventType,
      occurredAt,
      ...(createdAt === undefined ? {} : { createdAt }),
    };
    if (!passesTraceOriginGuards(event, summary)) return;
    await this.handleTraceTriggerMatch(
      { occurredAt },
      { tenantId: projectId, aggregateId: traceId },
    );
  }

  /**
   * Evaluation's completed or reported event, settled. A completed event carries the result but
   * not who ran it, so its run is read for the trace and the evaluator.
   */
  async handleEvaluationSettled(input: {
    projectId: string;
    evaluationId: string;
    status: EvaluationStatus;
    traceId?: string | null;
    result: EvaluationSettledResult;
    occurredAt: number;
    createdAt: number;
  }): Promise<void> {
    const { projectId, evaluationId, result } = input;
    const run =
      input.traceId == null || result.evaluatorId == null
        ? await this.deps.runs.findRunByEvaluationId({ tenantId: projectId, evaluationId })
        : null;
    const row = triggerEvaluationRowOf({ status: input.status, result, run });
    await this.handleEvaluationTriggerMatch(
      { occurredAt: input.occurredAt, createdAt: input.createdAt },
      {
        tenantId: projectId,
        state: {
          status: input.status,
          traceId: input.traceId ?? run?.traceId,
          row,
          evaluationId,
        },
      },
    );
  }

  handleEvaluationTriggerMatch(
    event: AutomationEvaluationSubscriberEvent,
    context: AutomationEvaluationSubscriberContext,
  ): Promise<void> {
    return handleEvaluationAlertTriggerMatch(
      {
        automation: this.deps.triggers,
        traces: this.deps.traces,
        evaluationFilters: this.deps.evaluationFilters,
        triggerMatches: this.deps.triggerMatches,
        metrics: this.deps.matchRecordMetrics,
        queryFlag: this.deps.queryFlag,
        microbatchQueue: this.deps.microbatchQueue,
        monitorGate: this.deps.monitorGate,
        labels: this.deps.labels,
        traceResults: {
          findTraceResultRows: async ({ tenantId, traceId }) =>
            (await this.deps.runs.findRunsByTraceId({ tenantId, traceId })).map((run) => ({
              evaluationId: run.evaluationId,
              row: triggerEvaluationRowOfRun(run),
            })),
        },
      },
      event,
      context,
    );
  }

  handleTraceTriggerMatch(
    event: AutomationEvaluationSubscriberEvent,
    context: AutomationTraceSubscriberContext,
  ): Promise<void> {
    return handleTraceAlertTriggerMatch(
      {
        triggers: this.deps.triggers,
        triggerMatches: this.deps.triggerMatches,
        metrics: this.deps.matchRecordMetrics,
        queryFlag: this.deps.queryFlag,
        microbatchQueue: this.deps.microbatchQueue,
      },
      event,
      context,
    );
  }

  handleEvaluationGraphTriggerActivity(
    event: AutomationEvaluationSubscriberEvent,
    context: AutomationEvaluationActivityContext,
  ): Promise<void> {
    return handleGraphTriggerActivity(this.deps.graphActivity, event, context);
  }
}

/**
 * Trace summary read by evaluation alert subscriber; narrower than full TraceService
 * which carries unused paths.
 */
export interface AutomationEvaluationTraceSummary {
  findSummary(input: TraceSummaryLookupInput): Promise<TraceSummaryData | null>;
}
