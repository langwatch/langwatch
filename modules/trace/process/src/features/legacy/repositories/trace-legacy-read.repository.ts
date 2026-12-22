import type { Authorization } from "@langwatch/authorization";
import type { RetentionDaysProvider } from "@langwatch/clickhouse-client";
import type {
  Event,
  NormalizedSpan,
  ProjectedAnnotation,
  Protections,
  CustomersAndLabelsResult,
  DistinctFieldNamesResult,
  PromptStudioSpanResult,
  TopicCountsResult,
  TraceSummaryData,
  AggregationFiltersInput,
  GetAllTracesForProjectInput,
  GetAllTracesForProjectOptions,
  SpanAnalyticsFloor,
  TraceSummaryListOptions,
  TraceSummaryListQuery,
  TraceSummaryPage,
  ThreadTraceIds,
} from "@langwatch/trace-contract";

import type { ClickHouseEvaluationRunRow } from "../../../rules/trace-evaluation-mapping.rules.ts";
import type { ResolvedTraceSpans } from "../../../services/trace-offload-resolution.service.ts";

/**
 * Upper bound on spans returned per trace by the spans-join read path: high enough not to
 * truncate a real agentic trace while still bounding a pathologically large one's payload. A
 * trace that reaches it may be truncated, so it is logged and may hold an unread tool call.
 */
export const MAX_SPANS_PER_TRACE = 10_000;

/**
 * Resolves offloaded blob refs for a single trace's normalized spans (ADR-021 decision B:
 * read-time recompute). When present, called after fetching spans but before mapping them to
 * legacy Span.
 */
export type ResolveTraceSpansFn = (
  projectId: string,
  normalizedSpans: NormalizedSpan[],
) => Promise<ResolvedTraceSpans>;

/**
 * Resolves offloaded blob refs for a whole result set in one bounded pass, so a bulk read
 * (getTracesWithSpans, enrichTracesWithSpans) streams event_log reads instead of fanning out
 * per trace. Falls back to {@link ResolveTraceSpansFn} when absent.
 */
export type ResolveTraceSpansBatchFn = (
  projectId: string,
  spansPerTrace: NormalizedSpan[][],
) => Promise<ResolvedTraceSpans[]>;

/** The span_analytics floor a legacy list's filters read by; the unknown floor when none apply. */
export type SpanAnalyticsFloorFor = (
  filters: GetAllTracesForProjectInput["filters"],
) => Promise<SpanAnalyticsFloor>;

/**
 * Partition-key bound for multi-trace reads: earliest and latest occurrence
 * time (epoch ms) in the requested set. A one-trace caller passes an exact
 * point range (from===to); the store widens it by its own safety margin.
 */
interface TraceOccurredAtRange {
  from: number;
  to: number;
}

/** One stored trace as the store holds it: its summary row and its spans, unmapped. */
export type TraceLegacyRow = { summary: TraceSummaryData; spans: NormalizedSpan[] };

/** One list page as the store holds it; the mapping service turns it into the page's traces. */
export type TraceLegacyPage = {
  summaries: TraceSummaryData[];
  totalHits: number;
  scrollId?: string | undefined;
  /** Updated axis only: the upper bound this scroll covered, in epoch ms. */
  updatedThrough?: number | undefined;
  /** The page's spans by trace id, read only where spans or full IO were asked for. */
  spans: Map<string, TraceLegacyRow>;
  evaluations: ClickHouseEvaluationRunRow[];
  events?: Map<string, Event[]> | undefined;
  annotations?: Map<string, ProjectedAnnotation[]> | undefined;
};

/** How much of each thread a read takes, newest traces first. */
export type ThreadReadLimits = {
  maxTraces?: number | undefined;
  /** Stored span bytes each thread may read, newest traces first; the newest always is. */
  maxBytesPerThread?: number | undefined;
};

/** The tenant's retention policy, which widens the span read's floor past the platform default. */
type TraceLegacySpanFloor = { retentionDays: RetentionDaysProvider | undefined };

/**
 * Every read the legacy trace surface makes against the stored trace summaries
 * and spans. The store behind it is chosen at the composition root, so the
 * service that orchestrates a read never names one.
 */
export abstract class TraceLegacyReadRepository {
  abstract listAllTracesForProject(
    params: TraceLegacySpanFloor & {
      input: GetAllTracesForProjectInput;
      protections: Protections;
      options: GetAllTracesForProjectOptions;
      /** The own-only proof the span, evaluation and event reads go through. */
      ownRead: Authorization;
      /** Where span_analytics is complete; absent or null, span types come from stored_spans. */
      spanAnalyticsFloor?: SpanAnalyticsFloor | null;
    },
  ): Promise<TraceLegacyPage>;

  abstract findTraceSummaries(
    query: TraceSummaryListQuery,
    options?: TraceSummaryListOptions,
  ): Promise<TraceSummaryPage>;

  abstract findCustomersAndLabels(
    input: AggregationFiltersInput,
  ): Promise<CustomersAndLabelsResult>;

  abstract findDistinctFieldNames(
    projectId: string,
    startDate: number,
    endDate: number,
  ): Promise<DistinctFieldNamesResult>;

  abstract findTopicCounts(input: AggregationFiltersInput): Promise<TopicCountsResult>;

  abstract findTracesByThreadId(
    params: TraceLegacySpanFloor & {
      authorization: Authorization;
      projectId: string;
      threadId: string;
    },
  ): Promise<TraceLegacyRow[]>;

  abstract findTracesWithSpans(
    params: TraceLegacySpanFloor & {
      authorization: Authorization;
      projectId: string;
      traceIds: string[];
      occurredAt?: TraceOccurredAtRange | undefined;
    },
  ): Promise<TraceLegacyRow[]>;

  abstract findTracesWithSpansByThreadIds(
    params: TraceLegacySpanFloor &
      ThreadReadLimits & { authorization: Authorization; projectId: string; threadIds: string[] },
  ): Promise<TraceLegacyRow[]>;

  /** The named threads' trace ids, one list per thread, oldest first; keys only, no content. */
  abstract findTraceIdsByThreadIds(params: {
    authorization: Authorization;
    projectId: string;
    threadIds: string[];
    maxTraces?: number | undefined;
  }): Promise<ThreadTraceIds[]>;

  abstract resolveTraceIdByPrefix(params: {
    projectId: string;
    prefix: string;
    occurredAt: TraceOccurredAtRange;
    limit?: number;
  }): Promise<string[]>;

  /** The traces holding a span with this id since the retention floor; at most `limit`. */
  abstract resolveTraceIdsBySpanId(params: {
    authorization: Authorization;
    projectId: string;
    spanId: string;
    retentionDays: RetentionDaysProvider | undefined;
    limit: number;
  }): Promise<string[]>;

  /** The traces a scenario run produced (`scenario.run_id`) inside the window; at most `limit`. */
  abstract resolveTraceIdsByScenarioRunId(params: {
    authorization: Authorization;
    projectId: string;
    scenarioRunId: string;
    occurredAt: TraceOccurredAtRange;
    limit: number;
  }): Promise<string[]>;

  /**
   * The trace built from its stored spans alone, for a trace whose summary is not written yet;
   * empty when no span of it is stored inside the retention floor.
   */
  abstract findTraceFromStoredSpans(
    params: TraceLegacySpanFloor & {
      authorization: Authorization;
      projectId: string;
      traceId: string;
    },
  ): Promise<TraceLegacyRow[]>;

  abstract findSpanForPromptStudio(params: {
    projectId: string;
    spanId: string;
    protections: Protections;
  }): Promise<PromptStudioSpanResult | null>;
}
