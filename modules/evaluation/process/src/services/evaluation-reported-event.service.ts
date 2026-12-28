import {
  EVALUATION_REPORTED_EVENT_TYPE,
  EVALUATION_REPORTED_EVENT_VERSION_LATEST,
  evaluationReportedEventDataSchema,
  evaluatorErrorTextOf,
  parseEvaluatorFailureCause,
  isOffloadedInputsMarker,
  scrubbedErrorText,
  safeEvaluatorDetails,
  type EvaluationProcessingEvent,
  type EvaluationResultColumns,
  type EvaluationReportedEvent,
  type ExecuteEvaluationCommandData,
} from "@langwatch/evaluation-contract";
import { createTenantId, EventUtils } from "@langwatch/eventing";

import type { EvaluationDependentPresenceService } from "../features/dependent/services/evaluation-dependent-presence.service.ts";
import {
  EVAL_INPUTS_PREVIEW_BYTES,
  type EvaluationInputsOffload,
} from "../features/execution/services/evaluation-inputs-offload.service.ts";
import { batchItemInputsMarkerOf } from "../rules/evaluation-batch-inputs.rules.ts";
import type { EvaluationErasedTraceService } from "./evaluation-erased-trace.service.ts";

export type EvaluationReportedResult = {
  status: "processed" | "error" | "skipped";
  score?: number;
  passed?: boolean;
  label?: string;
  details?: string;
  inputs?: Record<string, unknown> | null;
  error?: string;
  errorDetails?: string | null;
  costId?: string | null;
  /** The evaluator version that judged the run, when the run resolved one. */
  evaluatorVersion?: number | null;
  /** The result columns the run recorded; absent while the project does not record them. */
  columns?: EvaluationResultColumns;
};

/**
 * The evaluated trace's end, or the last millisecond of a batch item's window, so a late result
 * is on the day it is about. Spec: monitor-evaluation-business-time.feature
 */
function businessTimeOf(
  data: Pick<ExecuteEvaluationCommandData, "spanEndedAt" | "batch" | "occurredAt">,
): number {
  return data.spanEndedAt ?? (data.batch ? data.batch.periodEndMs - 1 : data.occurredAt);
}

export class EvaluationReportedEventService {
  static create({
    inputsOffload,
    erasedTraces,
    dependents,
  }: {
    inputsOffload: EvaluationInputsOffload;
    erasedTraces: Pick<EvaluationErasedTraceService, "isErased">;
    /** Marks whether anything runs after the result; absent, the event leaves it unsaid. */
    dependents?: Pick<EvaluationDependentPresenceService, "dependentsOf">;
  }): EvaluationReportedEventService {
    return new EvaluationReportedEventService(inputsOffload, erasedTraces, dependents);
  }

  private constructor(
    private readonly inputsOffload: EvaluationInputsOffload,
    private readonly erasedTraces: Pick<EvaluationErasedTraceService, "isErased">,
    private readonly dependents?: Pick<EvaluationDependentPresenceService, "dependentsOf">,
  ) {}

  async emit(
    data: ExecuteEvaluationCommandData,
    result: EvaluationReportedResult,
  ): Promise<EvaluationProcessingEvent[]> {
    // Asked before the inputs are offloaded: an object no run names is never erased (ADR-217 §9).
    if (await this.erasedTraces.isErased(data)) return [];
    const inputs = result.inputs
      ? await this.storedInputsOf({ data, inputs: result.inputs })
      : null;
    const presence = await this.dependents?.dependentsOf({
      tenantId: data.tenantId,
      evaluatorId: data.evaluatorId,
    });
    // The cause set where the run failed; a customer's own message is stored as written.
    const cause = parseEvaluatorFailureCause(result.columns?.reason);
    const eventData = evaluationReportedEventDataSchema.parse({
      evaluationId: data.evaluationId,
      evaluatorId: data.evaluatorId,
      evaluatorType: data.evaluatorType,
      evaluatorName: data.evaluatorName,
      traceId: data.traceId,
      isGuardrail: data.isGuardrail,
      status: result.status,
      score: result.score ?? null,
      passed: result.passed ?? null,
      label: result.label ?? null,
      // A provider error can quote the key it refused; a verdict's explanation is kept.
      details: safeEvaluatorDetails({
        status: result.status,
        details: result.details ?? null,
        cause,
      }),
      inputs,
      error: result.error === undefined ? null : evaluatorErrorTextOf(result.error, { cause }),
      errorDetails: result.errorDetails ? scrubbedErrorText(result.errorDetails) : null,
      costId: result.costId ?? null,
      evaluatorVersion: result.evaluatorVersion ?? null,
      ...(presence === undefined || presence === "unread"
        ? {}
        : { hasDependents: presence === "some" }),
      ...(data.systemCreated ? { systemCreated: true } : {}),
      ...result.columns,
      // A batch item's window rides its run, so the window's counts read the runs (ADR-261 §7).
      ...(data.batch ? { batchPeriodEnd: data.batch.periodEndMs } : {}),
    });
    const event = EventUtils.createEvent<EvaluationReportedEvent>({
      aggregateType: "evaluation",
      aggregateId: data.evaluationId,
      tenantId: createTenantId(data.tenantId),
      type: EVALUATION_REPORTED_EVENT_TYPE,
      version: EVALUATION_REPORTED_EVENT_VERSION_LATEST,
      data: eventData,
      occurredAt: businessTimeOf(data),
      idempotencyKey: `${data.tenantId}:${data.evaluationId}:reported`,
    });

    return [event];
  }

  /** A batch item keeps only a preview and its item, read again from there (ADR-267). */
  private storedInputsOf({
    data,
    inputs,
  }: {
    data: ExecuteEvaluationCommandData;
    inputs: Record<string, unknown>;
  }): Promise<Record<string, unknown>> | Record<string, unknown> {
    if (!data.batch) {
      return this.inputsOffload.offload({
        tenantId: data.tenantId,
        evaluationId: data.evaluationId,
        inputs,
      });
    }
    if (isOffloadedInputsMarker(inputs)) return inputs;
    return batchItemInputsMarkerOf({
      inputs,
      previewBytes: EVAL_INPUTS_PREVIEW_BYTES,
      source: {
        monitorId: data.evaluatorId,
        traceId: data.traceId,
        conversationId: data.threadId ?? null,
        periodStartMs: data.batch.periodStartMs,
        periodEndMs: data.batch.periodEndMs,
      },
    });
  }
}
