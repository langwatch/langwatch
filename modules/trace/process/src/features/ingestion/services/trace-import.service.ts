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
  TraceImportHeldBackError,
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

import type {
  TraceImportClaim,
  TraceImportClaimRepository,
} from "../../../repositories/trace-import-claim.repository.ts";
import { buildTrackedEventSpan } from "../../../rules/tracked-event-span.rules.ts";
import {
  type CollectorMetadata,
  splitCollectorMetadata,
} from "../rules/trace-collector-body.rules.ts";
import { traceIdRefusalMessage, traceIdVerdictOf } from "../rules/trace-id-admission.rules.ts";
import {
  historyOutcomes,
  isHistory,
  type TraceStarts,
} from "../rules/trace-import-history.rules.ts";
import { TraceCollectorSpanService } from "./trace-collector-span.service.ts";
import type { HistoryTrace } from "./trace-history-hand-off.service.ts";
import type { NormalizedSpanInput, SpanIngestionResult } from "./trace-span-collection.service.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const FAILED = "storing the trace failed, send it again";
const NOT_TAKEN =
  "the project does not take this trace: it was erased on request, or is filtered out";
/** Evaluations recorded at the same time: a request may hold thousands. */
const EVALUATIONS_AT_ONCE = 50;
/** Above this share of Redis' memory limit the import waits: live traces need the rest. */
const MOST_REDIS_MEMORY = 0.8;
const PLAN_LIMIT_CODE = "ERR_PLAN_LIMIT";

type TraceImportDependencies = Readonly<{
  /** The module's own settings: on LangWatch Cloud the door stays closed whatever they say. */
  config: Pick<TraceServerConfig, "traceImportEnabled" | "isSaas" | "otlpTracesMaxBodyBytes">;
  ingestSpans: (inputs: readonly NormalizedSpanInput[]) => Promise<SpanIngestionResult[]>;
  /** Old traces whole, many to a command: one answer per span, in order. */
  ingestHistory: (traces: readonly HistoryTrace[]) => Promise<SpanIngestionResult[]>;
  claims: TraceImportClaimRepository;
  recordEvaluation: (evaluation: CollectorEvaluationReceivedEventData) => Promise<void>;
  /** Stores finished evaluations of old traces, many to a command: nothing reacts to them. */
  importEvaluations: (input: {
    projectId: string;
    evaluations: readonly CollectorEvaluationReceivedEventData[];
  }) => Promise<void>;
  /** Whether the project has a trace already: its first one is noted as news. */
  hasTraces: (input: { projectId: string }) => Promise<boolean>;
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
  starts: TraceStarts;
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
    if ((await this.deps.claims.getMemoryUse()) > MOST_REDIS_MEMORY) {
      throw new TraceImportHeldBackError();
    }
    const now = this.now();
    const admissions = await this.withinAllowance({
      projectId,
      admissions: traces.map((trace) => admit({ trace, settings, now })),
    });
    const ready = admissions.filter((admission) => "trace" in admission);
    const { failed, notTaken } = await this.record({ projectId, ready, now });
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

  /** The spans of every trace, then the evaluations of those whose spans were all taken. */
  private async record({
    projectId,
    ready,
    now,
  }: {
    projectId: string;
    ready: readonly ReadyTrace[];
    now: number;
  }): Promise<Readonly<{ failed: Set<string>; notTaken: Set<string> }>> {
    const { history: old, live } = await this.split({ projectId, ready, now });
    const { history, unevaluated, sending } = await this.claim({ projectId, old });
    try {
      const { failed, notTaken } = await this.recordSpans({ projectId, history, live, now });
      const isTaken = ({ trace }: ReadyTrace) =>
        !failed.has(trace.trace_id) && !notTaken.has(trace.trace_id);
      const taken = [...history.filter(isTaken), ...unevaluated];
      const unrecorded = new Set([
        ...(await this.recordEach({ projectId, evaluations: evaluationsIn(live.filter(isTaken)) })),
        ...(await this.recordTogether({ projectId, evaluations: evaluationsIn(taken) })),
      ]);
      await this.noteProgress({ projectId, history, taken, unrecorded });
      return { failed: new Set([...failed, ...unrecorded, ...sending]), notTaken };
    } catch (error) {
      await this.deps.claims.release({ projectId, claimIds: history.map(claimIdOf) });
      throw error;
    }
  }

  /** A trace whose spans are queued is never freed: a second copy could overtake the first. */
  private async noteProgress({
    projectId,
    history,
    taken,
    unrecorded,
  }: {
    projectId: string;
    history: readonly ReadyTrace[];
    taken: readonly ReadyTrace[];
    unrecorded: ReadonlySet<string>;
  }): Promise<void> {
    const { claims } = this.deps;
    const whole = taken.filter(({ trace }) => !unrecorded.has(trace.trace_id));
    const partial = taken.filter(({ trace }) => unrecorded.has(trace.trace_id));
    const refused = history.filter((admitted) => !taken.includes(admitted));
    await claims.mark({ projectId, claimIds: whole.map(claimIdOf), as: "queued" });
    await claims.mark({ projectId, claimIds: partial.map(claimIdOf), as: "spans_queued" });
    await claims.release({ projectId, claimIds: refused.map(claimIdOf) });
  }

  /**
   * The old traces this request sends. One an earlier request queued is imported already. One that
   * another request is still sending may yet fail there, and a second version of a trace waits for
   * the first: both are answered as failed, to be sent again.
   */
  private async claim({
    projectId,
    old,
  }: {
    projectId: string;
    old: readonly ReadyTrace[];
  }): Promise<Readonly<{ history: ReadyTrace[]; unevaluated: ReadyTrace[]; sending: string[] }>> {
    const byClaim = new Map(old.map((admitted) => [claimIdOf(admitted), admitted]));
    if (byClaim.size === 0) return { history: [], unevaluated: [], sending: [] };
    const claims = await this.deps.claims.claim({ projectId, claimIds: [...byClaim.keys()] });
    const answered = (answer: TraceImportClaim) =>
      [...byClaim.values()].filter((_, index) => claims[index] === answer);
    const free = answered("free");
    const history = [...new Map(free.map((each) => [each.trace.trace_id, each])).values()];
    const later = free.filter((admitted) => !history.includes(admitted));
    await this.deps.claims.release({ projectId, claimIds: later.map(claimIdOf) });
    const sending = [...answered("sending"), ...later].map(({ trace }) => trace.trace_id);
    return { history, unevaluated: answered("spans_queued"), sending };
  }

  /** The live ones first: when that call throws, no old trace is queued yet. */
  private async recordSpans({
    projectId,
    history,
    live,
    now,
  }: {
    projectId: string;
    history: readonly ReadyTrace[];
    live: readonly ReadyTrace[];
    now: number;
  }): Promise<Readonly<{ failed: Set<string>; notTaken: Set<string> }>> {
    const spans = live.flatMap((admitted) => spansOf({ projectId, ...admitted }));
    const traces = history.map((admitted): HistoryTrace => {
      const { trace, evaluations, starts } = admitted;
      return {
        traceId: trace.trace_id,
        spans: spansOf({ projectId, ...admitted }),
        outcomes: historyOutcomes({ evaluations, starts, nowMs: now }),
      };
    });
    const liveAnswers = spans.length === 0 ? [] : await this.deps.ingestSpans(spans);
    const historyAnswers = traces.length === 0 ? [] : await this.deps.ingestHistory(traces);
    return refusedTraces([
      { spans, answers: liveAnswers },
      { spans: traces.flatMap((trace) => trace.spans), answers: historyAnswers },
    ]);
  }

  /**
   * Old traces go in many at a time. A trace of the current month, or one that may still be live,
   * goes span by span, as does a new project's first, which its pages wait for (ADR-289).
   */
  private async split({
    projectId,
    ready,
    now,
  }: {
    projectId: string;
    ready: readonly ReadyTrace[];
    now: number;
  }): Promise<Readonly<{ history: ReadyTrace[]; live: ReadyTrace[] }>> {
    const history = ready.filter(
      ({ counted, starts }) => !counted && isHistory({ starts, nowMs: now }),
    );
    const live = ready.filter((admitted) => !history.includes(admitted));
    const isFirst =
      history.length > 0 && live.length === 0 && !(await this.deps.hasTraces({ projectId }));
    return isFirst ? { history: history.slice(1), live: history.slice(0, 1) } : { history, live };
  }

  /** Each evaluation on its own, a bounded number at a time; answers the traces of those lost. */
  private async recordEach({
    projectId,
    evaluations,
  }: {
    projectId: string;
    evaluations: readonly CollectorEvaluationReceivedEventData[];
  }): Promise<string[]> {
    const recorded: PromiseSettledResult<void>[] = [];
    for (let from = 0; from < evaluations.length; from += EVALUATIONS_AT_ONCE) {
      const group = evaluations.slice(from, from + EVALUATIONS_AT_ONCE);
      recorded.push(
        ...(await Promise.allSettled(group.map((each) => this.deps.recordEvaluation(each)))),
      );
    }
    return evaluations.flatMap(({ traceId }, index) => {
      const outcome = recorded[index];
      if (outcome?.status !== "rejected") return [];
      this.logger.error(
        { error: outcome.reason, projectId, traceId },
        "An imported evaluation was not recorded",
      );
      return [traceId];
    });
  }

  /** All of them in one call; when it fails, every trace of theirs is sent again. */
  private async recordTogether({
    projectId,
    evaluations,
  }: {
    projectId: string;
    evaluations: readonly CollectorEvaluationReceivedEventData[];
  }): Promise<string[]> {
    if (evaluations.length === 0) return [];
    try {
      await this.deps.importEvaluations({ projectId, evaluations });
      return [];
    } catch (error) {
      this.logger.error(
        { error, projectId, evaluations: evaluations.length },
        "Imported evaluations were not recorded",
      );
      return evaluations.map(({ traceId }) => traceId);
    }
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

function evaluationsIn(traces: readonly ReadyTrace[]): CollectorEvaluationReceivedEventData[] {
  return traces.flatMap(({ evaluations }) => evaluations);
}

/** The trace and how much it holds, so that one which grew is not taken for sent already. */
function claimIdOf({ trace }: ReadyTrace): string {
  return `${trace.trace_id}:${trace.spans.length + trace.evaluations.length + trace.events.length}`;
}

/** The traces with a span that failed, and those with a span the project does not take. */
function refusedTraces(
  sent: readonly Readonly<{
    spans: readonly NormalizedSpanInput[];
    answers: readonly SpanIngestionResult[];
  }>[],
): Readonly<{ failed: Set<string>; notTaken: Set<string> }> {
  const failed = new Set<string>();
  const notTaken = new Set<string>();
  for (const { spans, answers } of sent) {
    for (const [index, { span }] of spans.entries()) {
      const status = answers[index]?.status ?? "failed";
      if (status === "failed") failed.add(span.traceId);
      if (status === "filtered" || status === "dropped") notTaken.add(span.traceId);
    }
  }
  return { failed, notTaken };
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
  return {
    trace,
    metadata: read.metadata,
    evaluations,
    counted,
    starts: { earliestMs: Math.min(...starts), latestMs: Math.max(...starts) },
  };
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
