/**
 * @see ADR-097
 * The trace span a settled realtime voice session leaves, via the shared ingestion seam.
 */
import type { GatewayRealtimeSessionRecord, SpendUsage } from "@langwatch/gateway-contract";
import { createLogger } from "@langwatch/observability";
import { epochMsToOtlpNanos } from "@langwatch/otlp/trace-request";
import type { Instant } from "@langwatch/time";
import { DEFAULT_PII_REDACTION_LEVEL } from "@langwatch/trace-contract";

import {
  lateReportSpanAttributes,
  lateReportSpanId,
  settlementSpanAttributes,
  settlementSpanId,
  unreportedSpanAttributes,
} from "../../../rules/gateway-realtime-settlement-span.rules.ts";

const logger = createLogger("langwatch:gateway:realtime-settlement-span");

/** The span name a settled voice session appears under in the trace explorer. */
const SPAN_NAME = "realtime.session.settled";

/**
 * Writes one already-normalized span (the gateway's voice-settlement span)
 * through the same seam OTLP and REST route through, so its dedup gate makes
 * a resent webhook write the span once rather than adding a second cost.
 */
export interface GatewaySpanIngestion {
  ingestNormalizedSpan(input: {
    tenantId: string;
    span: {
      traceId: string;
      spanId: string;
      name: string;
      kind: number;
      startTimeUnixNano: string;
      endTimeUnixNano: string;
      attributes: unknown[];
      events: unknown[];
      links: unknown[];
      status: { message: string | null; code: number | null };
      droppedAttributesCount: number;
      droppedEventsCount: number;
      droppedLinksCount: number;
    };
    resource: null;
    instrumentationScope: null;
    piiRedactionLevel: string;
  }): Promise<void>;
}

export class GatewayRealtimeSettlementSpanService {
  static create(): GatewayRealtimeSettlementSpanService {
    return new GatewayRealtimeSettlementSpanService();
  }

  private constructor() {}

  /** Records what a voice session used, in the trace the mint opened. */
  async recordRealtimeSessionSpan(params: {
    session: GatewayRealtimeSessionRecord;
    usage: SpendUsage;
    costNanoUsd: number;
    unpricedModel?: string | undefined;
    durationMs: number;
    occurredAt: Instant;
    spanIngestion?: GatewaySpanIngestion | undefined;
  }): Promise<void> {
    const endMs = params.occurredAt.epochMilliseconds;

    await this.ingest({
      session: params.session,
      spanId: settlementSpanId(params.session.id),
      startMs: Math.max(0, endMs - Math.max(0, params.durationMs)),
      endMs,
      attributes: settlementSpanAttributes(params),
      spanIngestion: params.spanIngestion,
    });
  }

  /**
   * Marks a session that closed with no usage reported. When the call ended is not known, so
   * the span sits at the mint and lengthens the trace by nothing.
   */
  async recordUnreportedSessionSpan(params: {
    session: GatewayRealtimeSessionRecord;
    spanIngestion?: GatewaySpanIngestion | undefined;
  }): Promise<void> {
    const mintedMs = params.session.mintedAt.epochMilliseconds;

    await this.ingest({
      session: params.session,
      spanId: settlementSpanId(params.session.id),
      startMs: mintedMs,
      endMs: mintedMs,
      attributes: unreportedSpanAttributes(params),
      spanIngestion: params.spanIngestion,
    });
  }

  /** Records one report of a session whose settlement span already said its usage was missing. */
  async recordLateReportSpan(params: {
    session: GatewayRealtimeSessionRecord;
    reportKey: string;
    usage: SpendUsage;
    costNanoUsd: number;
    unpricedModel?: string | undefined;
    /** How long the caller says the call ran; zero when it did not say. */
    durationMs: number;
    spanIngestion?: GatewaySpanIngestion | undefined;
  }): Promise<void> {
    const startMs = params.session.mintedAt.epochMilliseconds;

    await this.ingest({
      session: params.session,
      spanId: lateReportSpanId({ sessionId: params.session.id, reportKey: params.reportKey }),
      startMs,
      endMs: startMs + Math.max(0, params.durationMs),
      attributes: lateReportSpanAttributes(params),
      spanIngestion: params.spanIngestion,
    });
  }

  /**
   * Writes one span into the trace the mint opened. Never throws: the money is already on the
   * spend record, so a failure here costs a visible number rather than a charge, and raising
   * would roll back an already-accepted settlement.
   */
  private async ingest(params: {
    session: GatewayRealtimeSessionRecord;
    spanId: string;
    startMs: number;
    endMs: number;
    attributes: unknown[];
    /** Absent on a deployment with no trace storage, where there is no trace to write into. */
    spanIngestion: GatewaySpanIngestion | undefined;
  }): Promise<void> {
    const { session } = params;
    // No trace means the mint predates the trace id being carried, or the
    // request arrived with no trace context. Inventing a trace here would put a
    // cost in the explorer under an id nothing else references.
    if (!session.traceId) {
      return;
    }

    try {
      // ingestNormalizedSpan, not the raw command — the seam both OTLP and REST
      // collectors route through, whose (tenant, trace, span) dedup gate makes
      // a resent webhook or retried usage report write this span once, not
      // twice. `traceIngestion`, not `traces`: App.traces is a read-only TraceModule,
      // and reaching for traces?.collection silently no-ops with no span written.
      if (!params.spanIngestion) {
        return;
      }

      await params.spanIngestion.ingestNormalizedSpan({
        tenantId: session.projectId,
        span: {
          traceId: session.traceId,
          spanId: params.spanId,
          name: SPAN_NAME,
          kind: 3,
          startTimeUnixNano: epochMsToOtlpNanos(params.startMs),
          endTimeUnixNano: epochMsToOtlpNanos(params.endMs),
          attributes: params.attributes,
          events: [],
          links: [],
          status: { message: null, code: null },
          droppedAttributesCount: 0,
          droppedEventsCount: 0,
          droppedLinksCount: 0,
        },
        resource: null,
        instrumentationScope: null,
        piiRedactionLevel: DEFAULT_PII_REDACTION_LEVEL,
      });
    } catch (error) {
      logger.warn(
        { error, sessionId: session.id },
        "a voice session settled but its cost was not written to the trace; the spend record is unaffected",
      );
    }
  }
}
