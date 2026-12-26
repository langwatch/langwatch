/**
 * Customer-reported evaluations, read back out of trace's spans. Both span events, the standard
 * `gen_ai.evaluation.result` and our older SDKs' `langwatch.evaluation.custom` (rewritten into the
 * standard's attributes first, ADR-231), go through one parser.
 */

import {
  type ReportEvaluationCommandData,
  timedInReportOrder,
} from "@langwatch/evaluation-contract";
import { createLogger } from "@langwatch/observability";
import { normalizeOtlpAttributeMap } from "@langwatch/otlp";
import { type OtlpSpan, spanSchema } from "@langwatch/otlp/trace-request";
import { nowInstant } from "@langwatch/time";
import { STALE_TRACE_THRESHOLD_MS } from "@langwatch/trace-contract";
import { z } from "zod";

import {
  customEvaluationAttributes,
  LANGWATCH_EVALUATION_CUSTOM_EVENT_NAME,
  LANGWATCH_EVALUATION_CUSTOM_PAYLOAD_KEY,
} from "../rules/langwatch-evaluation-custom.rules.ts";
import {
  namesOtelEvaluation,
  OTEL_EVALUATION_RESULT_EVENT_NAME,
  otelEvaluationReports,
} from "../rules/otel-evaluation-result.rules.ts";

const logger = createLogger("langwatch:evaluation:trace-custom-evaluation-sync");

export const CUSTOM_EVAL_SYNC_DELAY_MS = 5_000;
export const CUSTOM_EVAL_SYNC_DEDUP_TTL_MS = 30_000;

export interface CustomEvaluationSyncSubscriberDeps {
  reportEvaluation: (data: ReportEvaluationCommandData) => Promise<void>;
  /** The evaluator id a result naming no evaluator id gets (the autoslug rule). */
  deriveEvaluatorId: (evaluationName: string) => string;
}

type OtlpSpanEvent = NonNullable<OtlpSpan["events"]>[number];

/** The older event's string payload: one, or none on any other event. */
function customEvaluationPayloads(event: OtlpSpanEvent): string[] {
  if (event.name !== LANGWATCH_EVALUATION_CUSTOM_EVENT_NAME) return [];
  const jsonAttr = event.attributes.find(
    (attr) => attr.key === LANGWATCH_EVALUATION_CUSTOM_PAYLOAD_KEY,
  );
  const payload =
    jsonAttr?.value && "stringValue" in jsonAttr.value ? jsonAttr.value.stringValue : undefined;
  return typeof payload === "string" ? [payload] : [];
}

function isOtelEvaluationEvent(event: OtlpSpanEvent): boolean {
  return (
    event.name === OTEL_EVALUATION_RESULT_EVENT_NAME &&
    namesOtelEvaluation(normalizeOtlpAttributeMap(event.attributes))
  );
}

/**
 * Cheap presence check, no JSON.parse: it runs on the projection hot path with attacker-supplied
 * payloads, so the older event only needs a string payload here; parsing stays in the handler.
 */
function spanHasEvaluationEvents(span: Pick<OtlpSpan, "events">): boolean {
  return (span.events ?? []).some(
    (event) => isOtelEvaluationEvent(event) || customEvaluationPayloads(event).length > 0,
  );
}

/** One event's attributes in the canonical shape: one map, or none without an evaluation. */
function canonicalAttributesOf({
  event,
  traceId,
}: {
  event: OtlpSpanEvent;
  traceId: string;
}): Record<string, string>[] {
  if (event.name === OTEL_EVALUATION_RESULT_EVENT_NAME) {
    return [normalizeOtlpAttributeMap(event.attributes)];
  }
  return customEvaluationPayloads(event).flatMap((payload) =>
    customEvaluationAttributes({ traceId, payload }),
  );
}

/**
 * The reports of a span's evaluation events. An event naming no evaluation id has no id of its
 * own, so its place on the span and its time tell two results of one name apart, on every
 * delivery alike.
 */
function reportsOfSpan({
  span,
  ...target
}: {
  tenantId: string;
  traceId: string;
  occurredAt: number;
  span: EvaluationSpan;
  deriveEvaluatorId: CustomEvaluationSyncSubscriberDeps["deriveEvaluatorId"];
}): ReportEvaluationCommandData[] {
  return (span.events ?? []).flatMap((event, index) =>
    canonicalAttributesOf({ event, traceId: target.traceId }).flatMap((attributes) =>
      otelEvaluationReports({
        ...target,
        spanId: span.spanId,
        identity: JSON.stringify([index, event.timeUnixNano]),
        attributes,
      }),
    ),
  );
}

/**
 * Reports every evaluation before surfacing failures, so one broken
 * evaluation cannot block the rest of the span's evaluations.
 */
async function reportEvaluations({
  deps,
  payloads,
}: {
  deps: CustomEvaluationSyncSubscriberDeps;
  payloads: ReportEvaluationCommandData[];
}): Promise<Error[]> {
  const errors: Error[] = [];
  for (const payload of payloads) {
    const report = await reportOneEvaluation({ deps, payload });
    if (report.outcome === "failed") errors.push(report.error);
  }
  return errors;
}

/**
 * Reports one evaluation through the reportEvaluation command, returning
 * the failure instead of throwing so the caller can attempt the rest of the
 * span's evaluations first.
 */
type EvaluationReport = { outcome: "reported" } | { outcome: "failed"; error: Error };

async function reportOneEvaluation({
  deps,
  payload,
}: {
  deps: CustomEvaluationSyncSubscriberDeps;
  payload: ReportEvaluationCommandData;
}): Promise<EvaluationReport> {
  try {
    await deps.reportEvaluation(payload);
    return { outcome: "reported" };
  } catch (error) {
    logger.error(
      {
        tenantId: payload.tenantId,
        traceId: payload.traceId,
        evaluationId: payload.evaluationId,
        evaluatorId: payload.evaluatorId,
        error: error instanceof Error ? error.message : String(error),
      },
      "Failed to sync custom evaluation",
    );
    return { outcome: "failed", error: error instanceof Error ? error : new Error(String(error)) };
  }
}

/** All of span_received this subscriber reads: the span's id and its events. */
export const traceCustomEvaluationSpanSchema = z.object({
  span: spanSchema.pick({ spanId: true, events: true }),
});

type EvaluationSpan = Pick<OtlpSpan, "spanId" | "events">;

/** One job per span event: two spans of a trace each carry their own evaluations. */
export function traceCustomEvaluationSyncDedupId(event: {
  tenantId: string;
  aggregateId: string;
  id: string;
}): string {
  return `subscriber:traceCustomEvaluationSync:${event.tenantId}:${event.aggregateId}:${event.id}`;
}

/** Pre-enqueue relevance: only a span carrying an evaluation event mints a job. */
export function hasSyncableEvaluations(
  data: z.output<typeof traceCustomEvaluationSpanSchema>,
): boolean {
  return spanHasEvaluationEvents(data.span);
}

/**
 * Evaluation's peer reaction to trace's span_received (§9): reports the evaluations a recent
 * span carries on evaluation's own reportEvaluation command, with deterministic ids
 * so a redelivery replaces rather than duplicates. A resync's stale span reports nothing.
 */
export function createTraceCustomEvaluationSync(
  deps: CustomEvaluationSyncSubscriberDeps,
): (input: {
  tenantId: string;
  traceId: string;
  occurredAt: number;
  span: EvaluationSpan;
}) => Promise<void> {
  return async ({ tenantId, traceId, occurredAt, span }) => {
    if (occurredAt < nowInstant().epochMilliseconds - STALE_TRACE_THRESHOLD_MS) return;
    const target = { tenantId, traceId, occurredAt, deriveEvaluatorId: deps.deriveEvaluatorId };
    const payloads = timedInReportOrder({ reports: reportsOfSpan({ ...target, span }) });
    if (payloads.length === 0) return;

    logger.debug(
      { tenantId, traceId, evaluationCount: payloads.length },
      "Syncing span-reported evaluations",
    );
    const errors = await reportEvaluations({ deps, payloads });
    logger.debug(
      { tenantId, traceId, evaluationCount: payloads.length, failedCount: errors.length },
      "Span-reported evaluations synced",
    );

    if (errors.length > 0) throw errors[0];
  };
}
