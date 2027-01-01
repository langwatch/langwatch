import type { Authorization } from "@langwatch/authorization";

import type { Span, Trace } from "../../trace-format.schemas.ts";
import type { TraceDateField } from "../../trace-legacy-read.types.ts";
import type {
  TraceLegacyListInput,
  TraceSummaryListOptions,
  TraceSummaryListQuery,
  TraceSummaryPage,
  TracesForProjectResult,
} from "../../trace-read.contract.ts";
import type { TracePageSizeBound } from "../../trace.errors.ts";
import type { CompiledProjection } from "../ingest/trace-projection.types.ts";

export type TraceListTracesInput = {
  query: TraceLegacyListInput;
  protections: unknown;
  options?: {
    downloadMode?: boolean;
    includeSpans?: boolean;
    resolveBlobs?: boolean;
    scrollId?: string | null;
    /** Which timestamp `startDate`/`endDate` filters on; the v1 REST search's own axis choice. */
    dateField?: TraceDateField;
    /** A compiled `select` projection, applied by the read rather than reshaped after it. */
    projection?: CompiledProjection["plan"];
    /** The v1 REST search's compiled query-language filter, ANDed into the read. */
    filterWhere?: { sql: string; params: Record<string, unknown> };
    /** The proof `filterWhere`'s tenant markers expand into (ADR-177 block C). */
    authorization?: Authorization;
    /** Refuse above this plan bound instead of clamping; a spans read takes the spans bound. */
    refuseAbove?: TracePageSizeBound;
  };
};

export type TraceFindTraceInput = {
  projectId: string;
  traceId: string;
  protections: unknown;
  withEditOverlay?: boolean;
};

export type TraceReadTracesWithSpansInput = {
  projectId: string;
  traceIds: string[];
  protections: unknown;
  occurredAt?: { from: number; to: number };
  withEditOverlay?: boolean;
  /** One named trace may be answered from a copy read within the last minute, if unchanged. */
  allowsRecentCopy?: boolean;
};

export type TraceReadTracesWithSpansPreviewInput = {
  projectId: string;
  traceIds: string[];
  protections: unknown;
  withEditOverlay?: boolean;
};

export type TraceReadOrderedSpansInput = {
  projectId: string;
  traceId: string;
  protections: unknown;
};

export type TraceReadThreadTracesInput = {
  projectId: string;
  threadId: string;
  protections: unknown;
};

export type TraceReadThreadsTracesInput = {
  projectId: string;
  threadIds: string[];
  protections: unknown;
  withEditOverlay?: boolean;
  maxTraces?: number;
  maxBytesPerThread?: number;
  startedBeforeMs?: number;
};

export type TraceReadThreadsTraceIdsInput = {
  projectId: string;
  threadIds: string[];
  maxTraces?: number;
};

/** One thread's trace ids, oldest first. */
export type ThreadTraceIds = {
  threadId: string;
  traceIds: string[];
};

export type TraceReadSampleTracesInput = {
  query: TraceLegacyListInput;
  protections: unknown;
  pageSize: number;
};

export abstract class TraceContentReadService {
  abstract listTraces(input: TraceListTracesInput): Promise<TracesForProjectResult>;
  abstract listTraceSummaries(input: {
    query: TraceSummaryListQuery;
    options?: TraceSummaryListOptions;
  }): Promise<TraceSummaryPage>;
  abstract findTrace(input: TraceFindTraceInput): Promise<Trace | undefined>;
  abstract readTracesWithSpans(input: TraceReadTracesWithSpansInput): Promise<Trace[]>;
  abstract readTracesWithSpansPreview(
    input: TraceReadTracesWithSpansPreviewInput,
  ): Promise<Trace[]>;
  abstract readOrderedSpansForTrace(input: TraceReadOrderedSpansInput): Promise<Span[]>;
  abstract readThreadTraces(input: TraceReadThreadTracesInput): Promise<Trace[]>;
  /** `maxTraces` is the ceiling across every thread asked for, not per thread. */
  abstract readThreadsTraces(input: TraceReadThreadsTracesInput): Promise<Trace[]>;
  /** `maxTraces` is the ceiling across every thread asked for, not per thread. */
  abstract readThreadsTraceIds(input: TraceReadThreadsTraceIdsInput): Promise<ThreadTraceIds[]>;
  abstract readSampleTraces(input: TraceReadSampleTracesInput): Promise<Trace[]>;
}

/** Full trace content for a named viewer read, after the viewer's protections apply. */
export type TraceViewerReadInput = Readonly<{
  projectId: string;
  userId: string;
  traceIds: readonly string[];
}>;

/** The Trace-owned viewer read used by browser and review surfaces. */
export abstract class TraceViewerService {
  abstract readForViewer(input: TraceViewerReadInput): Promise<Trace[]>;
}
