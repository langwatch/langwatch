/**
 * The import door: whole traces of an older LangWatch, with their own ids and times, through the
 * same span pipeline as every other door. Off by default, never on Cloud. ADR-289.
 */
import type { DataRetentionApi } from "@langwatch/data-retention-contract";
import { deriveEvaluatorId } from "@langwatch/evaluation-contract";
import { HandledError } from "@langwatch/handled-error";
import { createLogger, type Logger } from "@langwatch/observability";
import { nowEpochMs } from "@langwatch/time";
import {
  type CollectorEvaluationReceivedEventData,
  collectorEvaluationReceivedEventDataSchema,
  DEFAULT_PII_REDACTION_LEVEL,
  isStorableSpanTimeMs,
  REST_COLLECTOR_INSTRUMENTATION_SCOPE,
  TraceImportDisabledError,
  type TraceServerConfig,
  TRACK_EVENT_SPAN_NAME,
} from "@langwatch/trace-contract";
import {
  startedBeforeMonthOf,
  TRACE_IMPORT_MAX_PARTS,
  TRACE_IMPORT_MAX_PAST_DAYS,
  TRACE_IMPORT_MAX_TRACES,
  type TraceImportResult,
  type TraceImportSettings,
  type TraceImportTrace,
  traceImportTraceSchema,
} from "@langwatch/trace-contract/trace-import";
import { fromZodError } from "zod-validation-error";

import { buildTrackedEventSpan } from "../../../rules/tracked-event-span.rules.ts";
import {
  type CollectorMetadata,
  splitCollectorMetadata,
} from "../rules/trace-collector-body.rules.ts";
import { traceIdRefusalMessage, traceIdVerdictOf } from "../rules/trace-id-admission.rules.ts";
import { TraceCollectorSpanService } from "./trace-collector-span.service.ts";
import type { NormalizedSpanInput, SpanIngestionResult } from "./trace-span-collection.service.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const FAILED = "storing the trace failed, send it again";
const NOT_TAKEN =
  "the project does not take this trace: it was erased on request, or is filtered out";
/** Evaluations recorded at the same time: a request may hold thousands. */
const EVALUATIONS_AT_ONCE = 50;
const PLAN_LIMIT_CODE = "ERR_PLAN_LIMIT";

type TraceImportDependencies = Readonly<{
  /** The module's own settings: on LangWatch Cloud the door stays closed whatever they say. */
  config: Pick<TraceServerConfig, "traceImportEnabled" | "isSaas" | "otlpTracesMaxBodyBytes">;
  ingestSpans: (inputs: readonly NormalizedSpanInput[]) => Promise<SpanIngestionResult[]>;
  recordEvaluation: (evaluation: CollectorEvaluationReceivedEventData) => Promise<void>;
  /** Throws the plan limit when the month is full; answers when the trace may be counted. */
  assertWithinAllowance: (input: { projectId: string }) => Promise<void>;
  retention: Pick<DataRetentionApi, "getResolvedForProject">;
  logger?: Pick<Logger, "info" | "error"> | undefined;
  now?: (() => number) | undefined;
}>;

/** A trace read and checked, ready to send on. */
type ReadyTrace = Readonly<{
  trace: TraceImportTrace;
  metadata: CollectorMetadata;
  evaluations: readonly CollectorEvaluationReceivedEventData[];
  /** Whether any of its spans or events is of the current month: the meter counts each. */
  counted: boolean;
}>;
type Admission = ReadyTrace | TraceImportResult;

export class TraceImportService {
  static create(dependencies: TraceImportDependencies): TraceImportService {
    return new TraceImportService(dependencies);
  }

  private readonly logger: Pick<Logger, "info" | "error">;
  private readonly now: () => number;

  private constructor(private readonly deps: TraceImportDependencies) {
    this.logger = deps.logger ?? createLogger("langwatch:trace:import");
    this.now = deps.now ?? nowEpochMs;
  }

  /** What an importer checks before it sends anything; refuses while the door is closed. */
  async getSettings({ projectId }: { projectId: string }): Promise<TraceImportSettings> {
    this.assertEnabled();
    const { traces } = await this.deps.retention.getResolvedForProject({ projectId });
    return {
      project_id: projectId,
      max_past_days: TRACE_IMPORT_MAX_PAST_DAYS,
      retention_days: traces,
      max_traces: TRACE_IMPORT_MAX_TRACES,
      max_body_bytes: this.deps.config.otlpTracesMaxBodyBytes,
    };
  }

  /** One answer per trace, in request order. */
  async importTraces({
    projectId,
    traces,
  }: {
    projectId: string;
    traces: readonly Record<string, unknown>[];
  }): Promise<TraceImportResult[]> {
    const settings = await this.getSettings({ projectId });
    const now = this.now();
    const admissions = await this.withinAllowance({
      projectId,
      admissions: traces.map((trace) => admit({ trace, settings, now })),
    });
    const ready = admissions.filter((admission) => "trace" in admission);
    const { failed, notTaken } = await this.record({ projectId, ready });
    const results = admissions.map((admission): TraceImportResult => {
      if (!("trace" in admission)) return admission;
      const { counted } = admission;
      const { trace_id } = admission.trace;
      if (failed.has(trace_id)) return { trace_id, status: "failed", counted, error: FAILED };
      if (notTaken.has(trace_id)) {
        return { trace_id, status: "rejected", counted: false, error: NOT_TAKEN };
      }
      return { trace_id, status: "imported", counted };
    });
    this.report({ projectId, results });
    return results;
  }

  private assertEnabled(): void {
    const { traceImportEnabled, isSaas } = this.deps.config;
    if (!traceImportEnabled || isSaas) throw new TraceImportDisabledError();
  }

  /** Only traces of the current month ask the plan: earlier ones are not counted (ADR-289). */
  private async withinAllowance({
    projectId,
    admissions,
  }: {
    projectId: string;
    admissions: Admission[];
  }): Promise<Admission[]> {
    if (!admissions.some((admission) => "trace" in admission && admission.counted)) {
      return admissions;
    }
    try {
      await this.deps.assertWithinAllowance({ projectId });
      return admissions;
    } catch (error) {
      // Anything else is ours to answer for, and the sender tries again.
      if (!HandledError.isHandled(error) || error.code !== PLAN_LIMIT_CODE) throw error;
      const { message } = error;
      return admissions.map((admission) =>
        "trace" in admission && admission.counted
          ? {
              trace_id: admission.trace.trace_id,
              status: "over_limit",
              counted: true,
              error: message,
            }
          : admission,
      );
    }
  }

  /** Every span in one batch, then the evaluations of the traces whose spans were all taken. */
  private async record({
    projectId,
    ready,
  }: {
    projectId: string;
    ready: readonly ReadyTrace[];
  }): Promise<Readonly<{ failed: Set<string>; notTaken: Set<string> }>> {
    const failed = new Set<string>();
    const notTaken = new Set<string>();
    const spans = ready.flatMap((admitted) => spansOf({ projectId, ...admitted }));
    const outcomes = spans.length === 0 ? [] : await this.deps.ingestSpans(spans);
    for (const [index, { span }] of spans.entries()) {
      const status = outcomes[index]?.status ?? "failed";
      if (status === "failed") failed.add(String(span.traceId));
      if (status === "filtered" || status === "dropped") notTaken.add(String(span.traceId));
    }
    const evaluations = ready
      .filter(({ trace }) => !failed.has(trace.trace_id) && !notTaken.has(trace.trace_id))
      .flatMap((admitted) => admitted.evaluations);
    const recorded: PromiseSettledResult<void>[] = [];
    for (let from = 0; from < evaluations.length; from += EVALUATIONS_AT_ONCE) {
      const group = evaluations.slice(from, from + EVALUATIONS_AT_ONCE);
      recorded.push(
        ...(await Promise.allSettled(group.map((each) => this.deps.recordEvaluation(each)))),
      );
    }
    for (const [index, { traceId }] of evaluations.entries()) {
      const outcome = recorded[index];
      if (outcome?.status !== "rejected") continue;
      failed.add(traceId);
      this.logger.error(
        { error: outcome.reason, projectId, traceId },
        "An imported evaluation was not recorded",
      );
    }
    return { failed, notTaken };
  }

  /** How an operator sees what the plan's month leaves out. */
  private report({
    projectId,
    results,
  }: {
    projectId: string;
    results: readonly TraceImportResult[];
  }): void {
    const imported = results.filter(({ status }) => status === "imported");
    const uncountedTraces = imported.filter(({ counted }) => !counted).length;
    this.logger.info(
      {
        projectId,
        uncountedTraces,
        countedTraces: imported.length - uncountedTraces,
        refusedTraces: results.length - imported.length,
      },
      "Imported old traces; those of earlier months are not counted towards the plan",
    );
  }
}

/** Checks one trace on its own, so an unreadable one never refuses its neighbours. */
function admit({
  trace: raw,
  settings,
  now,
}: {
  trace: Record<string, unknown>;
  settings: TraceImportSettings;
  now: number;
}): Admission {
  const rejected = (error: string): TraceImportResult => ({
    trace_id: typeof raw.trace_id === "string" ? raw.trace_id : "",
    status: "rejected",
    counted: false,
    error,
  });
  const parsed = traceImportTraceSchema.safeParse(raw);
  if (!parsed.success) return rejected(fromZodError(parsed.error).message);
  const trace = parsed.data;
  const parts = trace.spans.length + trace.evaluations.length + trace.events.length;
  if (parts > TRACE_IMPORT_MAX_PARTS) {
    return rejected(
      `the trace has ${parts} spans, evaluations and events, at most ${TRACE_IMPORT_MAX_PARTS} are imported`,
    );
  }
  const verdict = traceIdVerdictOf({ traceId: trace.trace_id, format: "free_form" });
  if (verdict !== "names_a_trace") {
    return rejected(traceIdRefusalMessage({ refusal: verdict, subject: "trace_id" }));
  }
  const times = [
    ...trace.spans.flatMap(({ timestamps }) => [timestamps.started_at, timestamps.finished_at]),
    ...trace.events.map(({ timestamp }) => timestamp),
  ];
  if (!times.every(isStorableSpanTimeMs)) {
    return rejected("a span or event time is not a valid timestamp in milliseconds");
  }
  const startedAtMs = Math.min(...trace.spans.map(({ timestamps }) => timestamps.started_at));
  const ageDays = (now - startedAtMs) / DAY_MS;
  if (ageDays > settings.max_past_days) {
    return rejected(`the trace started more than ${settings.max_past_days} days ago`);
  }
  if (settings.retention_days > 0 && ageDays > settings.retention_days) {
    return rejected(
      `the trace is older than the ${settings.retention_days} days this project keeps traces`,
    );
  }
  const read = readMetadata(trace);
  if (!read.storable) return rejected("the metadata holds a value LangWatch cannot store");
  const evaluations = evaluationsOf({ projectId: settings.project_id, trace, startedAtMs });
  const unstorable = evaluations
    .map((evaluation) => collectorEvaluationReceivedEventDataSchema.safeParse(evaluation).error)
    .find((error) => error !== undefined);
  if (unstorable) return rejected(`an evaluation: ${fromZodError(unstorable).message}`);
  const starts = [
    ...trace.spans.map(({ timestamps }) => timestamps.started_at),
    ...trace.events.map(({ timestamp }) => timestamp),
  ];
  const counted = starts.some(
    (at) => !startedBeforeMonthOf({ startedAtMs: at, receivedAtMs: now }),
  );
  return { trace, metadata: read.metadata, evaluations, counted };
}

function readMetadata(
  trace: TraceImportTrace,
): { storable: true; metadata: CollectorMetadata } | { storable: false } {
  try {
    return { storable: true, metadata: splitCollectorMetadata(trace.metadata ?? {}) };
  } catch {
    return { storable: false };
  }
}

/** The trace's spans, then one span per user event, as the tracked-event door records it. */
function spansOf({
  projectId,
  trace,
  metadata,
}: ReadyTrace & Readonly<{ projectId: string }>): NormalizedSpanInput[] {
  const resource = TraceCollectorSpanService.buildResource({
    ...metadata,
    expectedOutput: trace.expected_output ?? null,
    // Always named: a trace with no origin is resolved later, as news.
    origin: trace.origin ?? "application",
  });
  const shared = {
    tenantId: projectId,
    resource,
    piiRedactionLevel: DEFAULT_PII_REDACTION_LEVEL,
    imported: true,
  } as const;
  return [
    ...trace.spans.map((span) => ({
      ...shared,
      span: TraceCollectorSpanService.convertSpanToOtlp({ ...span, trace_id: trace.trace_id }),
      instrumentationScope: { name: REST_COLLECTOR_INSTRUMENTATION_SCOPE },
    })),
    ...trace.events.map(({ event_id, event_type, metrics, event_details, timestamp }) => ({
      ...shared,
      span: buildTrackedEventSpan({
        body: { trace_id: trace.trace_id, event_type, metrics, event_details },
        eventId: event_id,
        occurredAtMs: timestamp,
      }),
      instrumentationScope: { name: TRACK_EVENT_SPAN_NAME },
    })),
  ];
}

/** Each evaluation at its own time, under the origin no alert, automation or bill follows. */
function evaluationsOf({
  projectId,
  trace,
  startedAtMs,
}: Readonly<{
  projectId: string;
  trace: TraceImportTrace;
  startedAtMs: number;
}>): CollectorEvaluationReceivedEventData[] {
  const conversationId = trace.metadata?.thread_id;
  return trace.evaluations.map((evaluation) => {
    const status = evaluation.status ?? (evaluation.error ? "error" : "processed");
    const hasVerdict = status === "processed";
    const { finished_at, started_at } = evaluation.timestamps ?? {};
    return {
      tenantId: projectId,
      evaluationId: evaluation.evaluation_id,
      evaluatorId: evaluation.evaluator_id ?? deriveEvaluatorId({ name: evaluation.name }),
      evaluatorType: evaluation.type ?? "custom",
      evaluatorName: evaluation.name,
      traceId: trace.trace_id,
      isGuardrail: evaluation.is_guardrail ?? undefined,
      status,
      score: hasVerdict ? (evaluation.score ?? null) : null,
      passed: hasVerdict ? (evaluation.passed ?? null) : null,
      label: hasVerdict ? (evaluation.label ?? null) : null,
      details: evaluation.details ?? null,
      error: evaluation.error?.message ?? null,
      inputs: evaluation.inputs ?? null,
      origin: "backfill",
      ...(conversationId ? { conversationId } : {}),
      occurredAt: Math.round(finished_at ?? started_at ?? startedAtMs),
    };
  });
}
