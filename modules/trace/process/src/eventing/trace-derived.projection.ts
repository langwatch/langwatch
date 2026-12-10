import {
  type FoldProjectionOptions,
  type FoldProjectionStore,
  AbstractFoldProjection,
  type FoldEventHandlers,
} from "@langwatch/eventing";
import { createLogger } from "@langwatch/observability";
import { NON_BILLABLE_ATTR } from "@langwatch/span-normalisation";
import { nowInstant } from "@langwatch/time";
import {
  anchorStorageTime,
  type AnnotationAddedEvent,
  annotationAddedEventSchema,
  type AnnotationRemovedEvent,
  annotationRemovedEventSchema,
  type AnnotationsBulkSyncedEvent,
  annotationsBulkSyncedEventSchema,
  type EvaluationOutcomeRecordedEvent,
  type EvaluationOutcomeRecordedEventData,
  evaluationOutcomeRecordedEventSchema,
  firstUsableAnchor,
  foldSpanIntoTraceAnalytics,
  foldSpanUsageIntoTrace,
  type LogContributedEvent,
  logContributedEventSchema,
  type LogRecordReceivedEvent,
  logRecordReceivedEventSchema,
  MAX_PROCESSED_SPANS,
  mergeModelsMostRecentFirst,
  METRIC_EXEMPLAR_CORRELATION_COUNT_ATTRIBUTE,
  type MetricDataPointCorrelatedEvent,
  metricDataPointCorrelatedEventSchema,
  type NormalizedSpan,
  type OriginResolvedEvent,
  originResolvedEventSchema,
  RESERVED_CACHE_CREATION_TOKENS,
  RESERVED_CACHE_READ_TOKENS,
  RESERVED_REASONING_TOKENS,
  type SpanReceivedEvent,
  spanReceivedEventSchema,
  spanStorabilityOf,
  SYNTHETIC_TRACE_SPAN_NAMES,
  type TopicAssignedEvent,
  topicAssignedEventSchema,
  TRACE_ANALYTICS_PROJECTION_VERSION_PRE_SPLIT,
  type TraceCanonicalisationService,
  type TraceNameChangedEvent,
  traceNameChangedEventSchema,
  type TraceSummaryData,
  trimAttributesForAnalytics,
  UNSTORABLE_SPAN_SKIPPED,
  traceFoldReadAnchorMs,
} from "@langwatch/trace-contract";

import { LOG_FILL_ONLY_KEYS } from "../features/derivation/services/trace-attribute-accumulation.service.ts";
import { isFresherOutcome, keepsEvaluation } from "../rules/trace-evaluation-analytics.rules.ts";
import {
  presentSpanColumns,
  spanColumnsAfter,
} from "../rules/trace-online-evaluation-columns.rules.ts";
import {
  type TraceAnalyticsMetadataColumns,
  traceAnalyticsMetadataColumns,
} from "../rules/trace-widget-columns.rules.ts";
import type { TraceProjectionRuntimeService } from "../services/trace-projection-runtime.service.ts";

const logger = createLogger("langwatch:trace-processing:trace-analytics-fold");

/** The fold's name, which is also its replay lane (analytics ADR-006). */
export const TRACE_ANALYTICS_PROJECTION_NAME = "traceAnalytics";

/**
 * Deterministic fold for the slim `trace_analytics` table: hoisted
 * dimensions, trimmed attributes. `storageAnchorMs` is frozen — the row's
 * partition/sort/TTL address — separate from the timing baseline.
 */

const traceAnalyticsEvents = [
  spanReceivedEventSchema,
  topicAssignedEventSchema,
  logRecordReceivedEventSchema,
  logContributedEventSchema,
  metricDataPointCorrelatedEventSchema,
  originResolvedEventSchema,
  annotationAddedEventSchema,
  annotationRemovedEventSchema,
  annotationsBulkSyncedEventSchema,
  traceNameChangedEventSchema,
  evaluationOutcomeRecordedEventSchema,
] as const;

/**
 * Schema-snapshot version (calendar date), bumped on derivation/trim changes; NOT a refold
 * trigger, see {@link TRACE_ANALYTICS_PROJECTION_VERSION_PRE_SPLIT}. 2026-11-17 = the managed
 * prompt version the trace last used (goose 00133); replayed rows win a tie on `UpdatedAt` by it.
 */
export const TRACE_ANALYTICS_PROJECTION_VERSION_LATEST = "2026-11-17" as const;

/** The stamp before the fold wrote LastUsedPromptVersionId; its rows decode with no version. */
export const TRACE_ANALYTICS_PROJECTION_VERSION_PRE_PROMPT_VERSION = "2026-11-12" as const;

/** The stamp before the fold wrote its metadata columns; its rows decode the same way. */
export const TRACE_ANALYTICS_PROJECTION_VERSION_PRE_METADATA = "2026-07-29" as const;

/**
 * How far OccurredAt (frozen anchor, ADR-071 step 3) may sit from a read's
 * business time: ±7 days, since a late annotation can arrive days later.
 */
const TRACE_ANALYTICS_READ_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * How many same-trace events one cycle may coalesce. Lower than the
 * platform default (500); must stay below MAX_APPLIED_EVENT_IDS.
 */
const TRACE_ANALYTICS_COALESCE_MAX_BATCH = 128;

/** One evaluation's outcome as the trace keeps it, keyed by its evaluation id. */
export type TraceEvaluationOutcome = Omit<EvaluationOutcomeRecordedEventData, "evaluationId">;

/**
 * The slim row in `trace_analytics`. Field names 1:1 to ClickHouse columns.
 * Heavy artifacts (ComputedInput/Output, Events/Links, …) intentionally absent.
 */
export interface TraceAnalyticsRow {
  tenantId: string;
  traceId: string;
  /** Schema-snapshot version (NOT the LWW dedup key — that is UpdatedAt,
   *  same as trace_summaries; migration 00039). */
  version: string;
  /**
   * The trace's STORAGE ANCHOR → `OccurredAt`: partition/sort/TTL key.
   * Since ADR-071 step 3, `state.storageAnchorMs` (frozen first-observed
   * time), NOT the running min of span starts — that's `earliestSpanStartMs`.
   */
  occurredAtMs: number;
  /**
   * The span timing baseline → `EarliestSpanStartMs`: earliest start across
   * non-synthetic spans, or 0 until one is folded. Its own column because
   * `OccurredAt` no longer carries it.
   */
  earliestSpanStartMs: number;
  createdAtMs: number;
  updatedAtMs: number;

  // Hoisted dimensions (typed root-level columns).
  traceName: string;
  topicId: string | null;
  subTopicId: string | null;
  userId: string | null;
  conversationId: string | null;
  customerId: string | null;
  origin: string;
  models: string[];
  labels: string[];

  // Metric scalars.
  totalCost: number | null;
  nonBilledCost: number | null;
  /** Spans whose model had no price, and those models sorted (trace_summaries' twins). */
  unpricedSpanCount: number;
  unpricedModels: string[];
  totalDurationMs: number;
  timeToFirstTokenMs: number | null;
  tokensPerSecond: number | null;
  promptTokens: number | null;
  completionTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  reasoningTokens: number | null;
  hasError: boolean;
  hasAnnotation: boolean | null;

  // Trimmed Attributes map (post-trimAttributesForAnalytics).
  attributes: Record<string, string>;
  /**
   * The `metadata.*` keys the stock widgets read, as columns, from the trimmed map. The fold
   * always sets it; absent, the repository derives the same values from `attributes`.
   */
  metadataColumns?: TraceAnalyticsMetadataColumns;
  /** `LastUsedPromptVersionId`: the managed prompt version the latest prompt span used, or ''. */
  lastUsedPromptVersionId?: string;
  /** `ToolNames`: the tools the trace called, sorted (goose 00143). */
  toolNames?: string[];
  /** `ConversationEnded`: a span set the reserved `langwatch.conversation.ended` (goose 00143). */
  conversationEnded?: boolean;

  /**
   * The persistable-signal verdict. NOT a table column — readers derive it
   * via analytics' has-signal predicate (Q207). Monotonic: readers may
   * filter on the LATEST version's flag alone.
   */
  hasSignal: boolean;

  // ── Read-back state (ADR-066, migration 00056) ─────────────────────────
  // Not analytics columns — these round-trip the fold's working state so
  // store.get() can decode without replaying event_log; the hoisted
  // dimension columns above double as read-back sources for the attribute map.
  /** Spans seen — the MAX_PROCESSED_SPANS cap AND the persistable-signal gate. */
  spanCount: number;
  /** The id set behind HasAnnotation; the row kept only the boolean. */
  annotationIds: string[];
  /** Canonical root span start (0 = none yet); trace-name precedence gate. */
  rootSpanStartTimeMs: number;
  /** Trace name was claimed via the fallback (earliest-span) path. */
  traceNameFromFallback: boolean;
  /** Root metadata was claimed via the fallback path. */
  rootMetadataFromFallback: boolean;
  /** A user rename latched the name against later span-derived clobbering. */
  traceNameUserOverridden: boolean;
  /** The fold's out-of-order checkpoint (distinct from OccurredAt). */
  lastEventOccurredAt: number;
  /** `EvaluationOutcomes` (JSON): the outcomes the fold keeps; absent reads as none. */
  evaluationOutcomes?: Readonly<Record<string, TraceEvaluationOutcome>>;
  /** `EvaluationRowsDigest`: the trace_evaluation_analytics rows last written for this state. */
  evaluationRowsDigest?: string;
}

/**
 * Canonical reserved-attribute keys read off the accumulated attribute map.
 * Match the `dest` values in trace-attribute-accumulation.service.ts:62-87.
 */
const TRACE_ANALYTICS_ATTR_KEYS = {
  USER_ID: "langwatch.user_id",
  CONVERSATION_ID: "gen_ai.conversation.id",
  CUSTOMER_ID: "langwatch.customer_id",
  ORIGIN: "langwatch.origin",
  LABELS: "langwatch.labels",
} as const;

// ─── Lean state type ────────────────────────────────────────────────

/**
 * In-memory accumulator for the slim fold: only what slim's handlers
 * read/write, plus internal bookkeeping that never reaches a column.
 */
export interface TraceAnalyticsData {
  // Keys
  traceId: string;
  /** Count of spans seen; used for the MAX_PROCESSED_SPANS cap + the
   *  persistable-signal check in the store. */
  spanCount: number;

  // Hoisted dims (the projection function reads these straight off state)
  topicId: string | null;
  subTopicId: string | null;
  traceName: string;
  models: string[];

  /**
   * The trace's STORAGE ANCHOR, epoch ms → `OccurredAt`. Seeded once, never
   * moved (ADR-071). Kept separate from `occurredAt` (span-only baseline) —
   * conflating the two once put log-only traces in a reaped TTL partition.
   */
  storageAnchorMs: number;

  // Metric scalars
  /**
   * Span timing baseline, epoch ms: earliest non-synthetic-span start, 0
   * until folded. SPAN-SEEDED ONLY — see `storageAnchorMs` for why not log.
   */
  occurredAt: number;
  totalDurationMs: number;
  totalCost: number | null;
  nonBilledCost: number | null;
  unpricedSpanCount: number;
  unpricedModels: string[];
  totalPromptTokenCount: number | null;
  totalCompletionTokenCount: number | null;
  timeToFirstTokenMs: number | null;
  tokensPerSecond: number | null;
  containsErrorStatus: boolean;

  // Slim-derived from this list at projection time
  annotationIds: string[];

  // Attribute map (post-accumulation, pre-trim — trim runs at projection time)
  attributes: Record<string, string>;

  // ── Internal bookkeeping (never persisted, never projected) ──
  /** Start of the canonical root span. The name-resolution service uses this
   *  to disambiguate which root span wins. */
  rootSpanStartTimeMs?: number;
  /** Latches a user-supplied trace name so a later root-span arrival can't
   *  silently clobber it. */
  traceNameUserOverridden?: boolean;
  /** True when `traceName` was claimed via the fallback path (earliest span,
   *  no real root). Cleared when a real root arrives or a user rename lands. */
  traceNameFromFallback?: boolean;
  /** True when `rootSpanStartTimeMs` was claimed via the fallback path.
   *  Survives a user rename (the name disowns its fallback provenance, but
   *  the metadata stand-in is still in place). */
  rootMetadataFromFallback?: boolean;

  /** Each evaluation's freshest outcome; absent (as in an older release's state) means none. */
  evaluations?: Readonly<Record<string, TraceEvaluationOutcome>>;
  /** The digest of the evaluation rows the last write left; set by the store, never the fold. */
  evaluationRowsDigest?: string;

  /** The tools the trace called and whether its conversation ended; absent while none. */
  toolNames?: string[];
  conversationEnded?: true;

  /** The managed prompt version of the latest prompt span; absent until one is folded. */
  lastUsedPromptVersionId?: string | null;
  /**
   * That span's id and start, which decide the latest (TracePromptAccumulationService). The row
   * keeps only the version, so after a read-back the next prompt span wins, as on trace_summaries.
   */
  lastUsedPromptSpanId?: string | null;
  lastUsedPromptStartTimeMs?: number | null;

  // Auto-managed by AbstractFoldProjection
  createdAt: number;
  updatedAt: number;
  LastEventOccurredAt: number;
}

/** The storage-anchor rule lives in {@link ./services/storage-anchor.ts}, shared with
 * `traceSummary` (ADR-087) so a second copy can't drift. */

// ─── Service composition ────────────────────────────────────────────

/**
 * A single log record's normalized contribution to the slim fold.
 * `log_record_received` builds it from the raw record; `log_contributed`
 * carries the already-lifted fields.
 */
interface LogContribution {
  traceId: string;
  liftedAttributes: Record<string, unknown>;
  nonBillable: boolean;
}

/** Merges a log's lifted attributes into the trace's, leaving fill-only keys already set. */
function mergeLogAttributes({
  merged,
  lifted,
}: {
  merged: Record<string, string>;
  lifted: Record<string, unknown>;
}): void {
  for (const [key, value] of Object.entries(lifted)) {
    if (LOG_FILL_ONLY_KEYS.has(key) && merged[key]) continue;
    merged[key] = String(value);
  }
}

// ─── Fold projection class ──────────────────────────────────────────

/**
 * Slim fold projection. Handlers call the same service CLASSES the
 * trace-summary fold uses, so both folds pick up service logic changes
 * automatically. Slim's role is orchestration only.
 */
export class TraceAnalyticsFoldProjection
  extends AbstractFoldProjection<
    TraceAnalyticsData,
    typeof traceAnalyticsEvents,
    "createdAt",
    "updatedAt",
    "LastEventOccurredAt"
  >
  implements FoldEventHandlers<typeof traceAnalyticsEvents, TraceAnalyticsData>
{
  private readonly traceCanonicalisation: TraceCanonicalisationService;
  private readonly runtime: TraceProjectionRuntimeService;
  readonly name = TRACE_ANALYTICS_PROJECTION_NAME;
  readonly version = TRACE_ANALYTICS_PROJECTION_VERSION_LATEST;
  readonly store: FoldProjectionStore<TraceAnalyticsData>;

  protected readonly events = traceAnalyticsEvents;

  /**
   * Rows round-trip fold state + watermark. Older shapes re-fold once, but
   * pre-storage-anchor rows are decoded to avoid re-anchoring the population.
   */
  override options: FoldProjectionOptions = {
    refoldOnStoreMiss: true,
    trustAbsentMiss: true,
    refoldOnOutOfOrder: false,
    readWindow: { widthMs: TRACE_ANALYTICS_READ_WINDOW_MS, anchorOf: traceFoldReadAnchorMs },
    coalesceMaxBatch: TRACE_ANALYTICS_COALESCE_MAX_BATCH,
    // Order-insensitive (refoldOnOutOfOrder false): a redriven event folds late, not wrong (§9).
    onExhausted: "dead-letter",
  };

  private constructor(deps: {
    store: FoldProjectionStore<TraceAnalyticsData>;
    traceCanonicalisation: TraceCanonicalisationService;
    runtime: TraceProjectionRuntimeService;
  }) {
    super({
      createdAtKey: "createdAt",
      updatedAtKey: "updatedAt",
      LastEventOccurredAtKey: "LastEventOccurredAt",
    });
    this.store = deps.store;
    this.traceCanonicalisation = deps.traceCanonicalisation;
    this.runtime = deps.runtime;
  }

  static create(deps: {
    store: FoldProjectionStore<TraceAnalyticsData>;
    traceCanonicalisation: TraceCanonicalisationService;
    runtime: TraceProjectionRuntimeService;
  }): TraceAnalyticsFoldProjection {
    return new TraceAnalyticsFoldProjection(deps);
  }

  protected initState(): Omit<
    TraceAnalyticsData,
    "createdAt" | "updatedAt" | "LastEventOccurredAt"
  > {
    return {
      traceId: "",
      spanCount: 0,
      topicId: null,
      subTopicId: null,
      traceName: "",
      models: [],
      // Sentinel: 0 means "nothing observed yet". `apply` freezes it on the
      // first contribution carrying a usable business time.
      storageAnchorMs: 0,
      // Sentinel: 0 means "no spans received yet". The timing service uses
      // occurredAt > 0 to decide first-span vs min-of-existing. Using
      // Date.now() here would break the Math.min logic.
      occurredAt: 0,
      totalDurationMs: 0,
      totalCost: null,
      nonBilledCost: null,
      unpricedSpanCount: 0,
      unpricedModels: [],
      totalPromptTokenCount: null,
      totalCompletionTokenCount: null,
      timeToFirstTokenMs: null,
      tokensPerSecond: null,
      containsErrorStatus: false,
      annotationIds: [],
      attributes: {},
      rootSpanStartTimeMs: undefined,
      traceNameUserOverridden: false,
      traceNameFromFallback: false,
      rootMetadataFromFallback: false,
    };
  }

  /**
   * Dispatch, then freeze the storage anchor on the first contribution with
   * a usable business time (ADR-071 step 3). After `super.apply` so a span's
   * own start time wins over the ingest stamp.
   */
  override apply(state: TraceAnalyticsData, event: { type: string }): TraceAnalyticsData {
    const folded = super.apply(state, event);
    if (folded === state) return state;
    const eventOccurredAt = (event as { occurredAt?: unknown }).occurredAt;
    return anchorStorageTime({
      state: folded,
      eventOccurredAtMs: typeof eventOccurredAt === "number" ? eventOccurredAt : undefined,
    });
  }

  handleTraceSpanReceived(event: SpanReceivedEvent, state: TraceAnalyticsData): TraceAnalyticsData {
    const pastCap = state.spanCount >= MAX_PROCESSED_SPANS;

    // A span whose own times cannot be stored throws inside normalization,
    // permanently; leave the state untouched so the trace's other spans fold.
    const storability = spanStorabilityOf({ event, consumer: "traceAnalyticsFold" });
    if (!storability.storable) {
      logger.warn(storability.skip, UNSTORABLE_SPAN_SKIPPED);
      return pastCap ? { ...state, spanCount: state.spanCount + 1 } : state;
    }

    const normalizedSpan = this.runtime.spanNormalization.normalizeSpanReceived({
      tenantId: event.tenantId,
      span: event.data.span,
      resource: event.data.resource,
      instrumentationScope: event.data.instrumentationScope,
    });

    // Past the processing cap only usage and the span columns keep adding up, as in the summary.
    if (pastCap) {
      return {
        ...TraceAnalyticsFoldProjection.applySpanUsageToAnalytics({
          state,
          span: normalizedSpan,
          runtime: this.runtime,
        }),
        ...spanColumnsAfter({ state, span: normalizedSpan }),
      };
    }

    this.runtime.spanNormalization.enrichRagContextIds(normalizedSpan);

    return TraceAnalyticsFoldProjection.applySpanToAnalytics({
      state,
      span: normalizedSpan,
      runtime: this.runtime,
    });
  }

  handleTraceTopicAssigned(
    event: TopicAssignedEvent,
    state: TraceAnalyticsData,
  ): TraceAnalyticsData {
    return {
      ...state,
      topicId: event.data.topicId ?? state.topicId,
      subTopicId: event.data.subtopicId ?? state.subTopicId,
    };
  }

  handleTraceLogRecordReceived(
    event: LogRecordReceivedEvent,
    state: TraceAnalyticsData,
  ): TraceAnalyticsData {
    // Mirrors the trace-summary fold: standalone OTLP logs (no trace
    // context) are accepted on the wire, but skipped here so they don't aggregate per
    // tenant under a single empty aggregateId.
    if (!event.data.traceId || !event.data.spanId) {
      return state;
    }

    const liftedAttributes = this.traceCanonicalisation.canonicalizeLogRecord({
      scopeName: event.data.scopeName,
      body: event.data.body,
      attributes: event.data.attributes,
      resourceAttributes: event.data.resourceAttributes,
    }).attributes;

    return TraceAnalyticsFoldProjection.applyLogContribution({
      state,
      runtime: this.runtime,
      contribution: {
        traceId: event.data.traceId,
        liftedAttributes,
        nonBillable: event.data.resourceAttributes?.[NON_BILLABLE_ATTR] === "true",
      },
    });
  }

  handleTraceLogContributed(
    event: LogContributedEvent,
    state: TraceAnalyticsData,
  ): TraceAnalyticsData {
    return TraceAnalyticsFoldProjection.applyLogContribution({
      state,
      runtime: this.runtime,
      contribution: {
        traceId: event.data.traceId,
        liftedAttributes: event.data.liftedAttributes,
        nonBillable: event.data.nonBillable,
      },
    });
  }

  handleTraceMetricDataPointCorrelated(
    event: MetricDataPointCorrelatedEvent,
    state: TraceAnalyticsData,
  ): TraceAnalyticsData {
    let timeToFirstTokenMs = state.timeToFirstTokenMs;
    if (
      event.data.metricName === "gen_ai.server.time_to_first_token" &&
      event.data.exemplarValue !== null
    ) {
      const ttftMs = event.data.exemplarValue * 1000;
      timeToFirstTokenMs =
        timeToFirstTokenMs === null ? ttftMs : Math.min(timeToFirstTokenMs, ttftMs);
    }

    // Counts exemplar correlations, not metric data points: the canonical
    // datapoint stream is a separate pipeline this fold never sees, so it
    // cannot know how many points a trace's metrics produced.
    const mergedAttributes = { ...state.attributes };
    const correlationCount = parseInt(
      mergedAttributes[METRIC_EXEMPLAR_CORRELATION_COUNT_ATTRIBUTE] ?? "0",
      10,
    );
    mergedAttributes[METRIC_EXEMPLAR_CORRELATION_COUNT_ATTRIBUTE] = String(correlationCount + 1);

    return {
      ...state,
      traceId: state.traceId || event.data.traceId,
      timeToFirstTokenMs,
      attributes: mergedAttributes,
    };
  }

  handleTraceOriginResolved(
    event: OriginResolvedEvent,
    state: TraceAnalyticsData,
  ): TraceAnalyticsData {
    const currentOrigin = state.attributes["langwatch.origin"];
    if (currentOrigin) {
      // Explicit origin already set -- do not override.
      return state;
    }
    return {
      ...state,
      attributes: {
        ...state.attributes,
        "langwatch.origin": event.data.origin,
      },
    };
  }

  handleTraceAnnotationAdded(
    event: AnnotationAddedEvent,
    state: TraceAnalyticsData,
  ): TraceAnalyticsData {
    const ids = state.annotationIds ?? [];
    if (ids.includes(event.data.annotationId)) return state;
    return { ...state, annotationIds: [...ids, event.data.annotationId] };
  }

  handleTraceAnnotationRemoved(
    event: AnnotationRemovedEvent,
    state: TraceAnalyticsData,
  ): TraceAnalyticsData {
    const ids = state.annotationIds ?? [];
    return {
      ...state,
      annotationIds: ids.filter((id) => id !== event.data.annotationId),
    };
  }

  handleTraceAnnotationsBulkSynced(
    event: AnnotationsBulkSyncedEvent,
    state: TraceAnalyticsData,
  ): TraceAnalyticsData {
    const merged = [...new Set([...(state.annotationIds ?? []), ...event.data.annotationIds])];
    return { ...state, annotationIds: merged };
  }

  handleTraceTraceNameChanged(
    event: TraceNameChangedEvent,
    state: TraceAnalyticsData,
  ): TraceAnalyticsData {
    return {
      ...state,
      traceId: state.traceId || event.data.traceId,
      traceName: event.data.newName,
      traceNameUserOverridden: true,
      traceNameFromFallback: false,
    };
  }

  handleTraceEvaluationOutcomeRecorded(
    event: EvaluationOutcomeRecordedEvent,
    state: TraceAnalyticsData,
  ): TraceAnalyticsData {
    const { evaluationId, ...outcome } = event.data;
    const current = state.evaluations?.[evaluationId];
    if (current && !isFresherOutcome({ outcome, than: current })) {
      return state;
    }
    if (!keepsEvaluation({ evaluations: state.evaluations, evaluationId })) return state;
    return {
      ...state,
      traceId: state.traceId || event.aggregateId,
      evaluations: { ...state.evaluations, [evaluationId]: outcome },
    };
  }

  private static readNullableString(value: string | undefined): string | null {
    if (typeof value !== "string" || value.length === 0) return null;
    return value;
  }

  /**
   * Reserved-key cache/reasoning token sums are stamped by the fold via
   * `addReservedTokenSum` — always integer-shaped strings, but defensive
   * parsing keeps the slim row stable against bad upstream data.
   */
  private static readReservedTokenSum(value: string | undefined): number | null {
    if (typeof value !== "string" || value.length === 0) return null;
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed < 0) return null;
    return Math.trunc(parsed);
  }

  /**
   * Labels are stored on the attribute map as JSON string array; parse back
   * for the `Array(String)` column. Defensive: any malformed input → [].
   */
  private static parseLabels(raw: string | undefined): string[] {
    if (typeof raw !== "string" || raw.length === 0) return [];
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed.filter((v): v is string => typeof v === "string");
    } catch {
      return [];
    }
  }

  /**
   * A throwaway `TraceSummaryData`-shaped view over the slim state, for the
   * shared services typed against it. Missing fields get neutral defaults;
   * never persisted.
   */
  private static asTraceSummaryStateView(state: TraceAnalyticsData): TraceSummaryData {
    return {
      traceId: state.traceId,
      spanCount: state.spanCount,
      totalDurationMs: state.totalDurationMs,
      computedIOSchemaVersion: "",
      computedInput: null,
      computedOutput: null,
      timeToFirstTokenMs: state.timeToFirstTokenMs,
      timeToLastTokenMs: null,
      tokensPerSecond: state.tokensPerSecond,
      containsErrorStatus: state.containsErrorStatus,
      containsOKStatus: false,
      errorMessage: null,
      models: state.models,
      totalCost: state.totalCost,
      nonBilledCost: state.nonBilledCost,
      unpricedSpanCount: state.unpricedSpanCount,
      unpricedModels: state.unpricedModels,
      tokensEstimated: false,
      totalPromptTokenCount: state.totalPromptTokenCount,
      totalCompletionTokenCount: state.totalCompletionTokenCount,
      outputFromRootSpan: false,
      outputSpanEndTimeMs: 0,
      blockedByGuardrail: false,
      rootSpanType: null,
      containsAi: false,
      containsPrompt: false,
      selectedPromptId: null,
      selectedPromptSpanId: null,
      selectedPromptStartTimeMs: null,
      lastUsedPromptId: null,
      lastUsedPromptVersionNumber: null,
      lastUsedPromptVersionId: state.lastUsedPromptVersionId ?? null,
      lastUsedPromptSpanId: state.lastUsedPromptSpanId ?? null,
      lastUsedPromptStartTimeMs: state.lastUsedPromptStartTimeMs ?? null,
      topicId: state.topicId,
      subTopicId: state.subTopicId,
      annotationIds: state.annotationIds,
      attributes: state.attributes,
      traceName: state.traceName,
      rootSpanStartTimeMs: state.rootSpanStartTimeMs,
      traceNameUserOverridden: state.traceNameUserOverridden,
      traceNameFromFallback: state.traceNameFromFallback,
      rootMetadataFromFallback: state.rootMetadataFromFallback,
      occurredAt: state.occurredAt,
      createdAt: state.createdAt,
      updatedAt: state.updatedAt,
      LastEventOccurredAt: state.LastEventOccurredAt,
    };
  }

  /**
   * Fold one log contribution: bump reserved log count, merge/mirror
   * attributes. Reads `contribution.liftedAttributes`, NOT mergedAttributes,
   * so cost doesn't double-count across replays.
   */
  private static applyLogContribution({
    state,
    contribution,
    runtime,
  }: {
    state: TraceAnalyticsData;
    contribution: LogContribution;
    runtime: TraceProjectionRuntimeService;
  }): TraceAnalyticsData {
    const mergedAttributes = { ...state.attributes };
    const logCount = parseInt(mergedAttributes["langwatch.reserved.log_record_count"] ?? "0", 10);
    mergedAttributes["langwatch.reserved.log_record_count"] = String(logCount + 1);
    mergeLogAttributes({ merged: mergedAttributes, lifted: contribution.liftedAttributes });

    let models = state.models;
    let totalCost = state.totalCost;
    let nonBilledCost = state.nonBilledCost;
    let totalPromptTokenCount = state.totalPromptTokenCount;
    let totalCompletionTokenCount = state.totalCompletionTokenCount;
    const model = contribution.liftedAttributes["langwatch.model"];
    if (typeof model === "string" && model.length > 0) {
      models = mergeModelsMostRecentFirst({ existing: models, incoming: [model] });
    }
    const cost = Number(contribution.liftedAttributes["langwatch.cost.usd"]);
    if (Number.isFinite(cost) && cost > 0) {
      totalCost = (totalCost ?? 0) + cost;
      if (contribution.nonBillable) {
        nonBilledCost = (nonBilledCost ?? 0) + cost;
      }
    }
    const inputTokens = Number(contribution.liftedAttributes["langwatch.input_tokens"]);
    if (Number.isFinite(inputTokens) && inputTokens > 0) {
      totalPromptTokenCount = (totalPromptTokenCount ?? 0) + inputTokens;
    }
    const outputTokens = Number(contribution.liftedAttributes["langwatch.output_tokens"]);
    if (Number.isFinite(outputTokens) && outputTokens > 0) {
      totalCompletionTokenCount = (totalCompletionTokenCount ?? 0) + outputTokens;
    }

    // Same trace-level model metadata stamp the span path applies, so
    // log-only (Path B) traces also surface `metadata.model`.
    runtime.traceAttributes.stampModelMetadata({
      attributes: mergedAttributes,
      models,
    });

    return {
      ...state,
      traceId: state.traceId || contribution.traceId,
      // `occurredAt` is NOT set here: it is the span timing baseline, span-seeded only. A log's
      // time is platform accept time, not producer business time, and seeding it here would
      // inflate `TotalDurationMs`/`TokensPerSecond` and make latency order-dependent. What a log
      // record anchors is storage — `storageAnchorMs`, frozen separately by `anchorStorageTime`.
      attributes: mergedAttributes,
      models,
      totalCost,
      nonBilledCost,
      totalPromptTokenCount,
      totalCompletionTokenCount,
    };
  }

  /**
   * Does this state describe a trace the PRODUCT should count? True on real
   * telemetry, false for dimension-only signal. `storageAnchorMs` is
   * deliberately NOT a door in analytics' has-signal predicate (Q207).
   */
  static hasPersistableSignal(state: TraceAnalyticsData): boolean {
    if (state.spanCount > 0) return true;
    if (state.occurredAt > 0) return true;
    const raw = state.attributes?.["langwatch.reserved.log_record_count"];
    return typeof raw === "string" && Number(raw) > 0;
  }

  static projectAnalyticsStateToRow({
    state,
    tenantId,
    version,
    now = nowInstant().epochMilliseconds,
  }: {
    state: TraceAnalyticsData;
    tenantId: string;
    version: string;
    /**
     * Fold time, injected for test determinism. A committed anchor
     * implausibly far ahead is re-anchored on write — see
     * `MAX_ANCHOR_FUTURE_SKEW_MS` in {@link ./services/storage-anchor.ts}.
     */
    now?: number;
  }): TraceAnalyticsRow {
    const attrs = state.attributes ?? {};
    const userId = TraceAnalyticsFoldProjection.readNullableString(
      attrs[TRACE_ANALYTICS_ATTR_KEYS.USER_ID],
    );
    const conversationId = TraceAnalyticsFoldProjection.readNullableString(
      attrs[TRACE_ANALYTICS_ATTR_KEYS.CONVERSATION_ID],
    );
    const customerId = TraceAnalyticsFoldProjection.readNullableString(
      attrs[TRACE_ANALYTICS_ATTR_KEYS.CUSTOMER_ID],
    );
    const origin = attrs[TRACE_ANALYTICS_ATTR_KEYS.ORIGIN] ?? "";
    const labels = TraceAnalyticsFoldProjection.parseLabels(
      attrs[TRACE_ANALYTICS_ATTR_KEYS.LABELS],
    );
    const attributes = trimAttributesForAnalytics(attrs);

    return {
      tenantId,
      traceId: state.traceId,
      version,
      // The anchor, not the timing baseline (ADR-071). The fallback chain is a last resort for
      // a state with no usable business time, so the partition column can never be the epoch;
      // each step is validated (`parseClickHouseDateTimeMs` returns 0 on parse failure) rather
      // than trusted. `CreatedAt` is fold time and gets re-stamped on rebuild — accepted since
      // it applies only here and the read-back freezes it after the first write.
      occurredAtMs: firstUsableAnchor({
        candidates: [state.storageAnchorMs, state.createdAt],
        now,
      }),
      earliestSpanStartMs: state.occurredAt,
      createdAtMs: state.createdAt,
      updatedAtMs: state.updatedAt,

      traceName: state.traceName ?? "",
      topicId: state.topicId,
      subTopicId: state.subTopicId,
      userId,
      conversationId,
      customerId,
      origin,
      models: state.models ?? [],
      labels,

      totalCost: state.totalCost,
      nonBilledCost: state.nonBilledCost,
      unpricedSpanCount: state.unpricedSpanCount ?? 0,
      unpricedModels: state.unpricedModels ?? [],
      totalDurationMs: state.totalDurationMs,
      timeToFirstTokenMs: state.timeToFirstTokenMs,
      tokensPerSecond: state.tokensPerSecond,
      promptTokens: state.totalPromptTokenCount,
      completionTokens: state.totalCompletionTokenCount,
      cacheReadTokens: TraceAnalyticsFoldProjection.readReservedTokenSum(
        attrs[RESERVED_CACHE_READ_TOKENS],
      ),
      cacheWriteTokens: TraceAnalyticsFoldProjection.readReservedTokenSum(
        attrs[RESERVED_CACHE_CREATION_TOKENS],
      ),
      reasoningTokens: TraceAnalyticsFoldProjection.readReservedTokenSum(
        attrs[RESERVED_REASONING_TOKENS],
      ),
      hasError: state.containsErrorStatus,
      hasAnnotation: state.annotationIds && state.annotationIds.length > 0 ? true : null,

      attributes,
      metadataColumns: traceAnalyticsMetadataColumns(attributes),
      lastUsedPromptVersionId: state.lastUsedPromptVersionId ?? "",
      toolNames: state.toolNames ?? [],
      conversationEnded: state.conversationEnded === true,

      hasSignal: TraceAnalyticsFoldProjection.hasPersistableSignal(state),

      // Read-back state (ADR-066) — round-trips the fold's working bookkeeping.
      spanCount: state.spanCount,
      annotationIds: state.annotationIds ?? [],
      rootSpanStartTimeMs: state.rootSpanStartTimeMs ?? 0,
      traceNameFromFallback: state.traceNameFromFallback ?? false,
      rootMetadataFromFallback: state.rootMetadataFromFallback ?? false,
      traceNameUserOverridden: state.traceNameUserOverridden ?? false,
      lastEventOccurredAt: state.LastEventOccurredAt,
      evaluationOutcomes: state.evaluations ?? {},
      evaluationRowsDigest: state.evaluationRowsDigest ?? "",
    };
  }

  /**
   * Decode the fold state from its persisted row (ADR-066), inverse of
   * {@link projectAnalyticsStateToRow}. A deserialize, not a rebuild —
   * version-AWARE for one field, see {@link TRACE_ANALYTICS_PROJECTION_VERSION_PRE_SPLIT}.
   */
  static traceAnalyticsStateFromRow(row: TraceAnalyticsRow): TraceAnalyticsData {
    // Start from the trimmed map the row carries — it holds the reserved
    // accumulators (cache/reasoning sums, log_record_count, correlation count)
    // verbatim — then re-inject the hoisted dimension keys from their columns so
    // a dimension a long value trimmed out of the map is still present and
    // faithful for the fold's next read.
    const attributes: Record<string, string> = { ...row.attributes };
    if (row.userId) attributes[TRACE_ANALYTICS_ATTR_KEYS.USER_ID] = row.userId;
    if (row.conversationId)
      attributes[TRACE_ANALYTICS_ATTR_KEYS.CONVERSATION_ID] = row.conversationId;
    if (row.customerId) attributes[TRACE_ANALYTICS_ATTR_KEYS.CUSTOMER_ID] = row.customerId;
    if (row.origin) attributes[TRACE_ANALYTICS_ATTR_KEYS.ORIGIN] = row.origin;
    if (row.labels.length > 0)
      attributes[TRACE_ANALYTICS_ATTR_KEYS.LABELS] = JSON.stringify(row.labels);

    return {
      traceId: row.traceId,
      spanCount: row.spanCount,

      topicId: row.topicId,
      subTopicId: row.subTopicId,
      traceName: row.traceName,
      models: row.models,

      // The anchor comes back frozen: whatever the column holds is what the row
      // was partitioned and TTL'd on, so re-deriving it would be free to move it.
      storageAnchorMs: row.occurredAtMs,
      // …and the timing baseline comes back from its own column, never from the anchor, or a
      // log-only trace would fabricate a span that never arrived. Exception: a pre-split row,
      // where `OccurredAt` already is the `min(span start)` this field wants — see
      // {@link TRACE_ANALYTICS_PROJECTION_VERSION_PRE_SPLIT}.
      occurredAt:
        row.version === TRACE_ANALYTICS_PROJECTION_VERSION_PRE_SPLIT
          ? row.occurredAtMs
          : row.earliestSpanStartMs,
      totalDurationMs: row.totalDurationMs,
      totalCost: row.totalCost,
      nonBilledCost: row.nonBilledCost,
      unpricedSpanCount: row.unpricedSpanCount,
      unpricedModels: row.unpricedModels,
      totalPromptTokenCount: row.promptTokens,
      totalCompletionTokenCount: row.completionTokens,
      timeToFirstTokenMs: row.timeToFirstTokenMs,
      tokensPerSecond: row.tokensPerSecond,
      containsErrorStatus: row.hasError,

      // The id set behind the row's HasAnnotation boolean; a later add/remove
      // re-derives the boolean from it. Only rows at a DECODABLE stamp reach here,
      // and every decodable stamp postdates migration 00056, so the set is the
      // real one, never a column default. Adding a stamp to
      // DECODABLE_PROJECTION_VERSIONS that predates 00056 would break that.
      annotationIds: row.annotationIds,
      attributes,

      // Name-resolution bookkeeping — 0 root time reads back as "no root yet".
      rootSpanStartTimeMs: row.rootSpanStartTimeMs > 0 ? row.rootSpanStartTimeMs : undefined,
      traceNameUserOverridden: row.traceNameUserOverridden,
      traceNameFromFallback: row.traceNameFromFallback,
      rootMetadataFromFallback: row.rootMetadataFromFallback,

      // Absent rather than empty, so a decoded trace without outcomes equals a folded one.
      ...(row.evaluationOutcomes && Object.keys(row.evaluationOutcomes).length > 0
        ? { evaluations: row.evaluationOutcomes }
        : {}),
      ...(row.evaluationRowsDigest ? { evaluationRowsDigest: row.evaluationRowsDigest } : {}),
      ...(row.lastUsedPromptVersionId
        ? { lastUsedPromptVersionId: row.lastUsedPromptVersionId }
        : {}),
      ...presentSpanColumns({
        toolNames: row.toolNames ?? [],
        conversationEnded: row.conversationEnded === true,
      }),

      createdAt: row.createdAtMs,
      updatedAt: row.updatedAtMs,
      LastEventOccurredAt: row.lastEventOccurredAt,
    };
  }

  /** The last-used prompt fields to keep; none until a prompt span has been folded. */
  private static lastUsedPromptOf(
    rollup: ReturnType<TraceProjectionRuntimeService["tracePrompt"]["accumulate"]>,
  ): Pick<
    TraceAnalyticsData,
    "lastUsedPromptVersionId" | "lastUsedPromptSpanId" | "lastUsedPromptStartTimeMs"
  > {
    if (rollup.lastUsedPromptSpanId === null) return {};
    return {
      lastUsedPromptVersionId: rollup.lastUsedPromptVersionId,
      lastUsedPromptSpanId: rollup.lastUsedPromptSpanId,
      lastUsedPromptStartTimeMs: rollup.lastUsedPromptStartTimeMs,
    };
  }

  /** Folds only a span's usage into the analytics state; the past-cap path. */
  static applySpanUsageToAnalytics({
    state,
    span,
    runtime,
  }: {
    state: TraceAnalyticsData;
    span: NormalizedSpan;
    runtime: TraceProjectionRuntimeService;
  }): TraceAnalyticsData {
    const spanCost = runtime.spanCost.estimateAccumulatedSpanCost(span);
    const next = foldSpanUsageIntoTrace({
      state: TraceAnalyticsFoldProjection.asTraceSummaryStateView(state),
      span,
      spanCost,
      spanUnpriced: spanCost <= 0 && runtime.spanCost.isAccumulatedSpanUnpriced(span),
    });

    return {
      ...state,
      spanCount: next.spanCount,
      models: next.models,
      totalCost: next.totalCost,
      nonBilledCost: next.nonBilledCost,
      unpricedSpanCount: next.unpricedSpanCount ?? 0,
      unpricedModels: next.unpricedModels ?? [],
      totalPromptTokenCount: next.totalPromptTokenCount,
      totalCompletionTokenCount: next.totalCompletionTokenCount,
      attributes: next.attributes,
    };
  }

  /**
   * Apply a normalized span to slim state — mirrors `applySpanToSummary` but skips IO
   * accumulation and heavy bookkeeping; of the prompt rollup it keeps the last-used version only.
   * @internal Exported for unit testing.
   */
  static applySpanToAnalytics({
    state,
    span,
    runtime,
  }: {
    state: TraceAnalyticsData;
    span: NormalizedSpan;
    runtime: TraceProjectionRuntimeService;
  }): TraceAnalyticsData {
    // Short-circuit before pricing; the contract fold skips synthetic spans too.
    if (SYNTHETIC_TRACE_SPAN_NAMES.has(span.name)) {
      return state;
    }

    const view = TraceAnalyticsFoldProjection.asTraceSummaryStateView(state);
    const spanCost = runtime.spanCost.estimateAccumulatedSpanCost(span);
    const next = foldSpanIntoTraceAnalytics({
      state: view,
      span,
      spanCost,
      spanUnpriced: spanCost <= 0 && runtime.spanCost.isAccumulatedSpanUnpriced(span),
    });
    const promptRollup = runtime.tracePrompt.accumulate({ state: view, span });

    return {
      ...state,
      traceId: next.traceId,
      spanCount: next.spanCount,
      occurredAt: next.occurredAt,
      totalDurationMs: next.totalDurationMs,
      models: next.models,
      traceName: next.traceName,
      traceNameFromFallback: next.traceNameFromFallback ?? false,
      rootMetadataFromFallback: next.rootMetadataFromFallback ?? false,
      rootSpanStartTimeMs: next.rootSpanStartTimeMs,
      totalCost: next.totalCost,
      nonBilledCost: next.nonBilledCost,
      unpricedSpanCount: next.unpricedSpanCount ?? 0,
      unpricedModels: next.unpricedModels ?? [],
      totalPromptTokenCount: next.totalPromptTokenCount,
      totalCompletionTokenCount: next.totalCompletionTokenCount,
      timeToFirstTokenMs: next.timeToFirstTokenMs,
      tokensPerSecond: next.tokensPerSecond,
      containsErrorStatus: next.containsErrorStatus,
      attributes: next.attributes,
      ...TraceAnalyticsFoldProjection.lastUsedPromptOf(promptRollup),
      ...spanColumnsAfter({ state, span }),
    };
  }
}
