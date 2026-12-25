/**
 * Protections-parameterized coding-agent transcript read; derived from the same spans and
 * logs as other trace reads.
 */

import type { Authorization } from "@langwatch/authorization";
import {
  buildCodingAgentTranscript,
  type CodingAgentTranscript,
} from "@langwatch/coding-agent-contract";
import type {
  Protections,
  Span,
  SpanDetail,
  SpanReadTruncation,
  TraceLogRecordDto,
} from "@langwatch/trace-contract";

import type { TraceLogRecordReadRow } from "#app/trace.app";

import {
  gateTraceLogVisibility,
  mapSpansToDetailDtos,
  type TraceDerivedAttrPrefixes,
  type TraceReadMapperMembers,
} from "../../../rules/trace-read-mappers.rules.ts";
import { spanReadTruncationOf } from "../../../rules/trace-span-read-limits.rules.ts";

/**
 * The ports this read needs that Trace does not own. Free of the metadata
 * schema's type parameters on purpose: threading generics through just to
 * discard them would force the REST caller to name types it doesn't have.
 */
export type TracesReadMembers = Readonly<{
  /** The plan's visibility window for one project; a null cutoff is an unbounded window. */
  getVisibilityWindow(projectId: string): Promise<{ visibilityCutoffMs: number | null }>;
  /** The mapping and redaction ports the shared read mappers take. */
  mappers: TraceReadMapperMembers;
  /** The two ingest-derived content attribute prefixes. */
  derivedAttrPrefixes: TraceDerivedAttrPrefixes;
}>;

/** The span, log and transcript reads this service stands on; the trace app answers them. */
type TraceTranscriptReads = Readonly<{
  readSpansWithTotal(input: {
    authorization: Authorization;
    traceId: string;
    occurredAtMs?: number;
    visibilityCutoffMs?: number | null;
  }): Promise<{ spans: Span[]; total: number }>;
  enrichSpansFromCodingAgentLogs(input: {
    projectId: string;
    traceId: string;
    spans: Span[];
    occurredAtMs?: number;
  }): Promise<Span[]>;
  readTraceLogRecords(input: {
    projectId: string;
    traceId: string;
    occurredAtMs?: number;
  }): Promise<TraceLogRecordReadRow[]>;
}>;

/**
 * Load one trace's spans, enriched and REDACTED. Extracted so `spansFull`
 * and `codingAgentTranscript` cannot drift apart — content that skipped
 * this pass would bypass the data-privacy policy, so there's exactly one way in.
 */
async function loadSpansFullWithProtections({
  reads,
  ports,
  projectId,
  authorization,
  traceId,
  occurredAtMs,
  protections,
}: {
  reads: TraceTranscriptReads;
  ports: TracesReadMembers;
  projectId: string;
  authorization: Authorization;
  traceId: string;
  occurredAtMs?: number;
  protections: Protections;
}): Promise<{ spans: SpanDetail[]; truncation: SpanReadTruncation | null }> {
  const { spans: storedSpans, total } = await reads.readSpansWithTotal({
    authorization,
    traceId,
    occurredAtMs,
    visibilityCutoffMs: (await ports.getVisibilityWindow(projectId)).visibilityCutoffMs,
  });
  // Claude Code's real `llm_request` spans carry tokens + `request_id` but NO
  // message content, which lives in the trace's OTLP log records. Join it on
  // BEFORE protections run, so the joined content goes through the same
  // redaction pass as any other span content rather than bypassing it.
  const spans = await reads.enrichSpansFromCodingAgentLogs({
    projectId,
    traceId,
    spans: storedSpans,
    ...(occurredAtMs !== undefined ? { occurredAtMs } : {}),
  });

  return {
    spans: mapSpansToDetailDtos({ spans, protections, ports: ports.mappers }),
    truncation: spanReadTruncationOf({ shown: storedSpans.length, total }),
  };
}

/** Load one trace's log records, gated by the viewer's visibility exactly as `traceLogs` does. */
async function loadTraceLogsWithProtections({
  reads,
  ports,
  projectId,
  traceId,
  occurredAtMs,
  protections,
}: {
  reads: TraceTranscriptReads;
  ports: TracesReadMembers;
  projectId: string;
  traceId: string;
  occurredAtMs?: number;
  protections: Protections;
}): Promise<TraceLogRecordDto[]> {
  const { visibilityCutoffMs } = await ports.getVisibilityWindow(projectId);
  const rows = await reads.readTraceLogRecords({ projectId, traceId, occurredAtMs });
  return rows.map((row) =>
    gateTraceLogVisibility({
      row: {
        spanId: row.spanId,
        timeUnixMs: row.timeUnixMs,
        body: row.body,
        attributes: row.attributes,
        resourceAttributes: row.resourceAttributes,
        scopeName: row.scopeName,
        scopeVersion: row.scopeVersion,
      },
      protections,
      visibilityCutoffMs,
      derivedAttrPrefixes: ports.derivedAttrPrefixes,
    }),
  );
}

/** The transcript read both the `codingAgentTranscript` procedure and the REST route stand on. */
export class TraceTranscriptReadService {
  private constructor() {}

  static create(): TraceTranscriptReadService {
    return new TraceTranscriptReadService();
  }

  /**
   * Transcript read shared by the `codingAgentTranscript` procedure and
   * the REST route. The REST caller authenticates with a project API key,
   * so both doors run identical span/log loads through the same redaction.
   */
  async readCodingAgentTranscript({
    reads,
    ports,
    projectId,
    authorization,
    traceId,
    occurredAtMs,
    protections,
  }: {
    reads: TraceTranscriptReads;
    ports: TracesReadMembers;
    projectId: string;
    authorization: Authorization;
    traceId: string;
    occurredAtMs?: number;
    protections: Protections;
  }): Promise<CodingAgentTranscript & { truncation?: SpanReadTruncation }> {
    const args = { reads, ports, projectId, authorization, traceId, occurredAtMs, protections };
    const [{ spans, truncation }, logs] = await Promise.all([
      loadSpansFullWithProtections(args),
      loadTraceLogsWithProtections(args),
    ]);

    const transcript = buildCodingAgentTranscript({
      spans,
      logs: logs.map((row) => ({
        timestampMs: row.timeUnixMs,
        attributes: row.attributes,
        resourceAttributes: row.resourceAttributes,
        serviceName: row.resourceAttributes["service.name"] ?? null,
      })),
    });
    // Added only when spans were cut, so an uncut transcript's answer is unchanged.
    return truncation === null ? transcript : { ...transcript, truncation };
  }
}
