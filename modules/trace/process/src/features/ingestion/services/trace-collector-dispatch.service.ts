/** Dispatcher for validated collector bodies: age filtering, span/eval
 * fan-out with rejection reporting. */
import crypto from "node:crypto";

import { timedInReportOrder } from "@langwatch/evaluation-contract";
import { createLogger } from "@langwatch/observability";
import { nowInstant } from "@langwatch/time";
import {
  DEFAULT_PII_REDACTION_LEVEL,
  isStorableSpanTimeMs,
  REST_COLLECTOR_INSTRUMENTATION_SCOPE,
  type Span,
  SPAN_MAX_PAST_MS,
} from "@langwatch/trace-contract";

import type {
  CollectorEvaluation,
  CollectorIngestInput,
  CollectorIngestOutcome,
  CollectorMetadata,
  EvaluationDispatchOutcome,
  SpanDispatchOutcome,
} from "#features/ingestion/rules/trace-collector-body.rules";
import { TraceCollectorSpanService } from "#features/ingestion/services/trace-collector-span.service";

const logger = createLogger("langwatch.collector");

/** One already-normalized span, handed to the ingestion pipeline. */
export type CollectorSpanIngestInput = {
  tenantId: string;
  span: ReturnType<typeof TraceCollectorSpanService.convertSpanToOtlp>;
  resource: ReturnType<typeof TraceCollectorSpanService.buildResource>;
  instrumentationScope: Readonly<{ name: string }>;
  piiRedactionLevel: typeof DEFAULT_PII_REDACTION_LEVEL;
};
export type CollectorSpanIngestResult = Readonly<{ status: string; error?: string | undefined }>;
type CollectorSpanIngest = (input: CollectorSpanIngestInput) => Promise<CollectorSpanIngestResult>;

/** One custom SDK evaluation, reported to the evaluation pipeline. */
export type CollectorEvaluationReportInput = {
  tenantId: string;
  evaluationId: string;
  evaluatorId: string;
  evaluatorType: string;
  evaluatorName: string;
  traceId: string;
  isGuardrail?: boolean | undefined;
  status: string;
  score: number | null;
  passed: boolean | null;
  label: string | null;
  details: string | null;
  error: string | null;
  occurredAt: number;
};
type CollectorEvaluationReport = (input: CollectorEvaluationReportInput) => Promise<unknown>;

/**
 * What `partialSuccess.errorMessage` says about a span or an evaluation the pipeline refused.
 * The pipeline's own strings name the datastore and its address, and this body reaches any
 * project key, so the count and the action travel and the diagnosis stays on the log line.
 */
const SPAN_INGESTION_FAILED = "span ingestion failed, please retry";
const EVALUATION_INGESTION_FAILED = "evaluation ingestion failed, please retry";

/** The age cutoff itself; see the method of the same name for why it is applied. */
function partitionFreshSpans(
  spans: Span[],
  input: Readonly<{ projectId: string; traceId: string }>,
): Readonly<{ freshSpans: Span[]; droppedOldSpans: number; droppedUnstorableSpans: number }> {
  const startedAtCutoff = nowInstant().epochMilliseconds - SPAN_MAX_PAST_MS;
  const freshSpans: Span[] = [];
  let droppedOldSpans = 0;
  let droppedUnstorableSpans = 0;
  for (const span of spans) {
    if (span.timestamps.started_at && span.timestamps.started_at < startedAtCutoff) {
      droppedOldSpans++;
      continue;
    }
    // The OTLP door's predicate: the check above passes a zero `started_at` through.
    if (
      !isStorableSpanTimeMs(span.timestamps.started_at) ||
      !isStorableSpanTimeMs(span.timestamps.finished_at)
    ) {
      droppedUnstorableSpans++;
      continue;
    }
    freshSpans.push(span);
  }
  if (droppedOldSpans > 0) {
    logger.info(
      { projectId: input.projectId, traceId: input.traceId, droppedOldSpans },
      "dropped spans with start time more than 31 days in the past",
    );
  }

  if (droppedUnstorableSpans > 0) {
    logger.warn(
      { projectId: input.projectId, traceId: input.traceId, droppedUnstorableSpans },
      "dropped spans whose start or end time is not a valid timestamp",
    );
  }

  return { freshSpans, droppedOldSpans, droppedUnstorableSpans };
}

/**
 * `ingestNormalizedSpan` catches its own errors and RESOLVES with
 * `{ status: "failed", error }` (never rejects), so inspect the resolved
 * status — the allSettled "rejected" wrapper would miss it. "deduped" is a success.
 */
function ingestionFailureDetails(
  results: PromiseSettledResult<Readonly<{ status: string; error?: string | undefined }>>[],
): string[] {
  const details: string[] = [];
  for (const result of results) {
    if (result.status === "rejected") {
      details.push(result.reason instanceof Error ? result.reason.message : String(result.reason));
      continue;
    }
    if (result.value.status === "failed") {
      details.push(result.value.error ?? "span ingestion failed");
    }
  }

  return details;
}

async function fanOutSpans(
  freshSpans: Span[],
  input: Readonly<{
    projectId: string;
    metadata: CollectorMetadata;
    expectedOutput: string | null | undefined;
    ingestSpan: CollectorSpanIngest;
  }>,
): Promise<string[]> {
  const resource = TraceCollectorSpanService.buildResource({
    reservedTraceMetadata: input.metadata.reservedTraceMetadata,
    customMetadata: input.metadata.customMetadata,
    expectedOutput: input.expectedOutput,
    origin: input.metadata.origin,
  });

  const results = await Promise.allSettled(
    freshSpans.map((span) =>
      // Route through the ingestion pipeline (not the command sender
      // directly) so the REST collector shares the (tenant, trace, span)
      // dedup gate + ADR-022 spool hook with the OTLP path — a retry storm
      // here must not bypass dedup. occurredAt is stamped inside it.
      input.ingestSpan({
        tenantId: input.projectId,
        span: TraceCollectorSpanService.convertSpanToOtlp(span),
        resource,
        instrumentationScope: { name: REST_COLLECTOR_INSTRUMENTATION_SCOPE },
        piiRedactionLevel: DEFAULT_PII_REDACTION_LEVEL,
      }),
    ),
  );

  return ingestionFailureDetails(results);
}

async function dispatchSpans(
  freshSpans: Span[],
  input: Readonly<{
    projectId: string;
    traceId: string;
    droppedOldSpans: number;
    droppedUnstorableSpans: number;
    metadata: CollectorMetadata;
    expectedOutput: string | null | undefined;
    ingestSpan: CollectorSpanIngest;
  }>,
): Promise<SpanDispatchOutcome> {
  const { projectId, traceId, droppedOldSpans, droppedUnstorableSpans } = input;
  const droppedErrors: string[] = [];
  if (droppedOldSpans > 0) {
    droppedErrors.push(
      `${droppedOldSpans} span(s) dropped: start time is more than 31 days in the past`,
    );
  }
  if (droppedUnstorableSpans > 0) {
    droppedErrors.push(
      `${droppedUnstorableSpans} span(s) dropped: started_at or finished_at is not a valid timestamp`,
    );
  }
  const droppedSpans = droppedOldSpans + droppedUnstorableSpans;

  try {
    const failureDetails = await fanOutSpans(freshSpans, input);
    const failureErrors = failureDetails.map(() => SPAN_INGESTION_FAILED);
    if (failureErrors.length > 0) {
      logger.error(
        {
          projectId,
          traceId,
          failureCount: failureDetails.length,
          errors: failureDetails,
        },
        "Error dispatching collector spans to event sourcing",
      );
    }

    return {
      rejectedSpans: droppedSpans + failureErrors.length,
      dispatchFailures: failureErrors.length,
      rejectionErrors: [...droppedErrors, ...failureErrors],
    };
  } catch (error) {
    // Catch synchronous errors (e.g., from buildResource)
    logger.error({ error, projectId, traceId }, "Error initializing event sourcing dispatch");

    return {
      rejectedSpans: droppedSpans + freshSpans.length,
      dispatchFailures: freshSpans.length,
      rejectionErrors: [...droppedErrors, SPAN_INGESTION_FAILED],
    };
  }
}

/** The report one evaluation of the body becomes. */
function reportOf(
  evaluation: CollectorEvaluation,
  input: Readonly<{
    projectId: string;
    traceId: string;
    occurredAt: number;
    deriveEvaluatorId: (name: string) => string;
  }>,
): CollectorEvaluationReportInput {
  const { projectId, traceId } = input;
  const evaluationMD5 = crypto
    .createHash("md5")
    .update(JSON.stringify({ traceId, evaluation }))
    .digest("hex");
  const evaluationId = evaluation.evaluation_id ?? `eval_md5_${evaluationMD5}`;
  const evaluatorId = evaluation.evaluator_id ?? input.deriveEvaluatorId(evaluation.name);
  const status = evaluation.status ?? (evaluation.error ? "error" : "processed");
  // A verdict is only real when the evaluator ran to completion —
  // an errored/skipped run's stray passed/score/label must not
  // reach analytics or triggers as a real result (#6833). Same
  // gate as the shared verdictGate helpers applied at the
  // executeEvaluation command boundary.
  const hasVerdict = status === "processed";

  return {
    tenantId: projectId,
    evaluationId,
    evaluatorId,
    evaluatorType: "custom",
    evaluatorName: evaluation.name,
    traceId,
    isGuardrail: evaluation.is_guardrail ?? undefined,
    status,
    score: hasVerdict ? (evaluation.score ?? null) : null,
    passed: hasVerdict ? (evaluation.passed ?? null) : null,
    label: hasVerdict ? (evaluation.label ?? null) : null,
    details: evaluation.details ?? null,
    error: evaluation.error?.message ?? null,
    occurredAt: input.occurredAt,
  };
}

/** The evaluation fan-out itself; see the method of the same name. */
async function dispatchEvaluations(
  evaluations: CollectorEvaluation[],
  input: Readonly<{
    projectId: string;
    traceId: string;
    deriveEvaluatorId: (name: string) => string;
    reportEvaluation?: CollectorEvaluationReport | undefined;
  }>,
): Promise<EvaluationDispatchOutcome> {
  const { projectId, traceId, reportEvaluation } = input;
  if (!reportEvaluation) {
    logger.warn(
      { projectId, traceId, count: evaluations.length },
      "no evaluation pipeline on this process; collector evaluations rejected by name",
    );

    return {
      rejectedEvaluations: evaluations.length,
      evaluationErrors: [
        "This deployment records no evaluations, so the evaluations on this trace were not stored.",
      ],
    };
  }

  const occurredAt = nowInstant().epochMilliseconds;
  const reports = timedInReportOrder({
    reports: evaluations.map((evaluation) => reportOf(evaluation, { ...input, occurredAt })),
  });
  let rejectedEvaluations = 0;
  const evaluationErrors: string[] = [];
  for (const report of reports) {
    // try/catch per evaluation so one failing dispatch does not silently
    // drop the remaining evaluations; failures are surfaced to the client
    // via partialSuccess.rejectedEvaluations below.
    try {
      await reportEvaluation(report);
    } catch (error) {
      rejectedEvaluations++;
      evaluationErrors.push(EVALUATION_INGESTION_FAILED);
      logger.error(
        { error, projectId, traceId, evaluationName: report.evaluatorName },
        "Error dispatching REST evaluation to event sourcing",
      );
    }
  }

  return { rejectedEvaluations, evaluationErrors };
}

/** What the collector door hands over once, so no call has to thread it through. */
interface TraceCollectorDispatchMembers {
  /** Where a normalized span goes. Required: it is the whole of the span half. */
  ingestSpan: CollectorSpanIngest;
  /**
   * Where a custom SDK evaluation goes, or none. None where the process registered no
   * evaluation pipeline, and then evaluations are refused by name rather than dropped.
   */
  reportEvaluation?: CollectorEvaluationReport | undefined;
  /**
   * The evaluator-id slug rule, for an evaluation that names no evaluator. Supplied by the
   * process because the rule is EVALUATION's - the same one its own `custom-evaluation-sync`
   * subscriber applies - and one module's server package may not reach into another's.
   */
  deriveEvaluatorId: (name: string) => string;
}

/**
 * The two fan-outs one validated collector body earns, over the pipelines this deployment
 * composed. Constructed per request by the door, which already resolved the project the body
 * is recorded against.
 */
export class TraceCollectorDispatchService {
  static create(members: TraceCollectorDispatchMembers): TraceCollectorDispatchService {
    return new TraceCollectorDispatchService(members);
  }

  private constructor(private readonly members: TraceCollectorDispatchMembers) {}

  /**
   * OTLP parity: processSpan drops spans older than SPAN_MAX_PAST_MS before the dedup gate, so
   * the same age cutoff applies here - otherwise the REST path alone would write arbitrarily
   * old timestamps into cold ClickHouse partitions, undermining partition pruning.
   */
  partitionFreshSpans(
    spans: Span[],
    input: Readonly<{ projectId: string; traceId: string }>,
  ): Readonly<{ freshSpans: Span[]; droppedOldSpans: number; droppedUnstorableSpans: number }> {
    return partitionFreshSpans(spans, input);
  }

  /** The span fan-out, and what it rejected. */
  dispatchSpans(
    freshSpans: Span[],
    input: Readonly<{
      projectId: string;
      traceId: string;
      droppedOldSpans: number;
      droppedUnstorableSpans: number;
      metadata: CollectorMetadata;
      expectedOutput: string | null | undefined;
    }>,
  ): Promise<SpanDispatchOutcome> {
    return dispatchSpans(freshSpans, { ...input, ingestSpan: this.members.ingestSpan });
  }

  /**
   * Total ingestion failure (e.g. Redis/group-queue outage) has no fallback stack, so a 200
   * would mean permanent trace loss: the door answers 500 so clients retry. Partial success
   * stays 2xx.
   */
  async ingest(input: CollectorIngestInput): Promise<CollectorIngestOutcome> {
    const { projectId, traceId } = input;
    const { freshSpans, droppedOldSpans, droppedUnstorableSpans } = this.partitionFreshSpans(
      input.spans,
      { projectId, traceId },
    );

    const spans = await this.dispatchSpans(freshSpans, {
      projectId,
      traceId,
      droppedOldSpans,
      droppedUnstorableSpans,
      metadata: input.metadata,
      expectedOutput: input.expectedOutput,
    });
    if (freshSpans.length > 0 && spans.dispatchFailures === freshSpans.length) {
      return { kind: "failed", spans };
    }

    const evaluations =
      input.evaluations.length > 0
        ? await this.dispatchEvaluations(input.evaluations, { projectId, traceId })
        : { rejectedEvaluations: 0, evaluationErrors: [] };

    return { kind: "received", spans, evaluations };
  }

  /**
   * Dispatches custom SDK evaluations to the event-sourcing evaluation pipeline. The REST
   * collector receives evaluations as a separate field (not as span events), so they are
   * dispatched independently from the spans.
   */
  dispatchEvaluations(
    evaluations: CollectorEvaluation[],
    input: Readonly<{ projectId: string; traceId: string }>,
  ): Promise<EvaluationDispatchOutcome> {
    return dispatchEvaluations(evaluations, {
      ...input,
      deriveEvaluatorId: this.members.deriveEvaluatorId,
      ...(this.members.reportEvaluation ? { reportEvaluation: this.members.reportEvaluation } : {}),
    });
  }
}
