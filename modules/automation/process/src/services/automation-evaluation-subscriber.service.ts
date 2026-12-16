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
import type { AutomationMatchRecordMetricsSink } from "../features/runaway/services/automation-match-record-metrics.service.ts";
import type { AutomationTriggerMatchRecorder } from "../features/settlement/services/automation-trigger-match-dispatcher.service.ts";
import type { AutomationTraceTriggerCatalogueRepository } from "../repositories/automation-trace-trigger-catalogue.repository.ts";
import type { AutomationEvaluationTriggerFilter } from "./automation-evaluation-trigger-filter.service.ts";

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
    runs: Pick<EvaluationApi, "findRunByEvaluationId">;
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
      runs: Pick<EvaluationApi, "findRunByEvaluationId">;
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

  /** Evaluation's completed or reported event, settled; a completed run's trace is read. */
  async handleEvaluationSettled(input: {
    projectId: string;
    evaluationId: string;
    status: EvaluationStatus;
    traceId?: string | null;
    occurredAt: number;
    createdAt: number;
  }): Promise<void> {
    const { projectId, evaluationId } = input;
    const traceId =
      input.traceId ??
      (await this.deps.runs.findRunByEvaluationId({ tenantId: projectId, evaluationId }))?.traceId;
    await this.handleEvaluationTriggerMatch(
      { occurredAt: input.occurredAt, createdAt: input.createdAt },
      { tenantId: projectId, state: { status: input.status, traceId } },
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
