import { isQueueStagingClosed } from "@langwatch/group-queue";
import { createLogger } from "@langwatch/observability";
import type {
  OtlpInstrumentationScope,
  OtlpResource,
  OtlpSpan,
} from "@langwatch/otlp/trace-request";
import { nowInstant } from "@langwatch/time";
import type { PIIRedactionLevel, RecordSpanCommandData } from "@langwatch/trace-contract";
import type { Span as OtelSpan } from "@opentelemetry/api";

import type {
  SpanDedupClaim,
  SpanDedupRef,
  TraceSpanDedupRepository,
  UsageRecordRef,
} from "../../../repositories/trace-span-dedup.repository.ts";
import { TraceRequestUsageService } from "./trace-request-usage.service.ts";

export type SpanIngestionStatus = "collected" | "dropped" | "deduped" | "failed" | "filtered";

export type SpanIngestionResult = {
  status: SpanIngestionStatus;
  error?: string;
};

/** One already-normalized span on its way to the Trace command pipeline. */
export type NormalizedSpanInput = {
  tenantId: string;
  span: OtlpSpan;
  resource: OtlpResource | null;
  instrumentationScope: OtlpInstrumentationScope | null;
  piiRedactionLevel: PIIRedactionLevel;
  otelSpanRef?: OtelSpan;
  /** Only the import door sets it: the recorded span carries the imported mark (ADR-289). */
  imported?: true;
};

/** A span's command, and the usage record it claimed, released if the span fails. */
type PreparedSpan = { data: RecordSpanCommandData; usageRecord: UsageRecordRef | null };

/** A claimed span ready to hand off, at its input position. */
type ReadySpan = { index: number; input: NormalizedSpanInput } & PreparedSpan;

/** Spans claimed per dedup round trip: few enough that each is recorded well inside its claim. */
const DEDUP_BATCH_SIZE = 100;

/** Spans prepared at once: each may claim usage in Redis or upload a payload blob. */
const PREPARE_CONCURRENCY = 16;

/** Spans one request could not hand off because shutdown had closed queue staging. */
type StagingClosedTally = { spans: number; tenantId: string | undefined };

/** The store gave no answer for this span: ingest it, as an unreachable store would. */
const UNANSWERED_CLAIM: SpanDedupClaim = { outcome: "unknown" };

/** One span's hand-off answer from `recordSpans`, at its input position. */
export type RecordSpanOutcome =
  | Readonly<{ status: "recorded" }>
  | Readonly<{ status: "failed"; error: unknown }>;

/** Collection answered fewer spans than it was handed: the missing ones did not land. */
const NO_COLLECTION_ANSWER: SpanIngestionResult = {
  status: "failed",
  error: "The trace pipeline gave no answer for this span",
};

/** The pipeline answered fewer spans than it was handed: the missing ones did not land. */
const NO_HAND_OFF_ANSWER: RecordSpanOutcome = {
  status: "failed",
  error: new Error("The trace pipeline gave no answer for this span"),
};

/**
 * Hands a batch of prepared spans to the pipeline: one answer per span, in order. It is told which
 * traces miss a span that failed before.
 */
export type SpanHandOff = (
  data: readonly RecordSpanCommandData[],
  batch: Readonly<{ failedTraceIds: ReadonlySet<string> }>,
) => Promise<readonly RecordSpanOutcome[]>;

/** The Trace pipeline's one named command handoff. */
export abstract class TraceIngressCommand {
  abstract recordSpan(data: RecordSpanCommandData): Promise<void>;
  /** Hands each span off as `recordSpan` would, in bounded batches; one answer per span. */
  abstract recordSpans(
    data: readonly RecordSpanCommandData[],
  ): Promise<readonly RecordSpanOutcome[]>;
}

/**
 * Which traces a GDPR request erased. Their late spans are declined before any claim, media
 * upload or event, so nothing of an erased trace is stored again (ADR-217 §9).
 */
export abstract class TraceIngressErasures {
  abstract erasedTraceIds(params: {
    tenantId: string;
    traceIds: readonly string[];
  }): Promise<ReadonlySet<string>>;
}

/** A span of an erased trace: declined on purpose, so the sender does not retry it. */
const ERASED_TRACE_SPAN: SpanIngestionResult = { status: "filtered" };

/** Optional edge/blob preparation, composed by the application when enabled. */
export abstract class TraceIngressPayload {
  abstract prepare(data: RecordSpanCommandData): Promise<RecordSpanCommandData>;
}

/**
 * The span-collection half of ingestion: dedup, payload prep, command
 * handoff. Split from the ingestion service at the worker conversion,
 * since its coding-agent span filter is unreachable from a worker's path.
 */
export class TraceSpanCollectionService {
  private readonly logger = createLogger("langwatch:trace-processing:span-collection");
  private readonly usage: TraceRequestUsageService;

  private constructor(
    private readonly options: {
      dedup: TraceSpanDedupRepository;
      commands: TraceIngressCommand;
      erasures: TraceIngressErasures;
      payloads?: TraceIngressPayload;
    },
  ) {
    this.usage = TraceRequestUsageService.create({ dedup: options.dedup });
  }

  static create(options: {
    dedup: TraceSpanDedupRepository;
    commands: TraceIngressCommand;
    erasures: TraceIngressErasures;
    payloads?: TraceIngressPayload;
  }): TraceSpanCollectionService {
    return new TraceSpanCollectionService(options);
  }

  async ingestNormalizedSpan(input: NormalizedSpanInput): Promise<SpanIngestionResult> {
    const [isErased] = await this.erasedOf([input]);
    if (isErased) return ERASED_TRACE_SPAN;
    const ref = spanDedupRefOf(input);
    const [claim = UNANSWERED_CLAIM] = await this.options.dedup.claimProcessing([ref]);
    const closed: StagingClosedTally = { spans: 0, tenantId: input.tenantId };
    try {
      const result = await this.collectClaimed({ input, claim, closed });
      if (result.status === "collected") await this.options.dedup.confirmProcessed([ref]);
      return result;
    } finally {
      this.reportStagingClosed(closed);
    }
  }

  /**
   * Spans in order, claimed and confirmed per batch rather than per span. A caller with a hand-off
   * of its own needs whole traces in it, so its spans are one batch, which it claims itself.
   */
  async ingestNormalizedSpans(
    inputs: readonly NormalizedSpanInput[],
    { handOff }: { handOff?: SpanHandOff } = {},
  ): Promise<SpanIngestionResult[]> {
    const results: SpanIngestionResult[] = [];
    const closed: StagingClosedTally = { spans: 0, tenantId: inputs[0]?.tenantId };
    const batchSize = handOff ? Math.max(inputs.length, 1) : DEDUP_BATCH_SIZE;
    try {
      for (let start = 0; start < inputs.length; start += batchSize) {
        const batch = inputs.slice(start, start + batchSize);
        results.push(...(await this.collectBatch({ inputs: batch, closed, handOff })));
      }
    } finally {
      this.reportStagingClosed(closed);
    }
    return results;
  }

  /** A batch's spans of erased traces answered at once; the rest collected as one batch. */
  private async collectBatch({
    inputs,
    closed,
    handOff,
  }: {
    inputs: readonly NormalizedSpanInput[];
    closed: StagingClosedTally;
    handOff: SpanHandOff | undefined;
  }): Promise<SpanIngestionResult[]> {
    const erased = await this.erasedOf(inputs);
    const kept = inputs.filter((_, index) => !erased[index]);
    const collected = await this.collectKept({ inputs: kept, closed, handOff });
    let next = 0;
    return inputs.map((_, index) =>
      erased[index] ? ERASED_TRACE_SPAN : (collected[next++] ?? NO_COLLECTION_ANSWER),
    );
  }

  /** Per input, whether its trace was erased: one lookup per tenant of the batch. */
  private async erasedOf(inputs: readonly NormalizedSpanInput[]): Promise<boolean[]> {
    const traceIdsByTenant = new Map<string, Set<string>>();
    for (const { tenantId, span } of inputs) {
      const traceIds = traceIdsByTenant.get(tenantId) ?? new Set<string>();
      traceIds.add(span.traceId);
      traceIdsByTenant.set(tenantId, traceIds);
    }
    const erasedByTenant = new Map(
      await Promise.all(
        [...traceIdsByTenant].map(
          async ([tenantId, traceIds]) =>
            [
              tenantId,
              await this.options.erasures.erasedTraceIds({ tenantId, traceIds: [...traceIds] }),
            ] as const,
        ),
      ),
    );
    return inputs.map(
      ({ tenantId, span }) => erasedByTenant.get(tenantId)?.has(span.traceId) ?? false,
    );
  }

  /**
   * One claim round trip, the claimed spans prepared 16 at a time and handed off together, one
   * confirmation for those the pipeline took. A failed span releases its claim, so a resend
   * reaches the pipeline under the same identity (specs/span-admission-batch-hand-off.feature).
   */
  private async collectKept({
    inputs,
    closed,
    handOff,
  }: {
    inputs: readonly NormalizedSpanInput[];
    closed: StagingClosedTally;
    handOff: SpanHandOff | undefined;
  }): Promise<SpanIngestionResult[]> {
    if (inputs.length === 0) return [];
    const claims = handOff
      ? []
      : await this.options.dedup.claimProcessing(inputs.map(spanDedupRefOf));
    const results: SpanIngestionResult[] = [];
    const failures: Promise<void>[] = [];
    const ready = await this.prepareClaimed({ inputs, claims, results, failures, closed });

    const failed = inputs.filter((_, index) => results[index]?.status === "failed");
    const outcomes = await this.handOff({
      data: ready.map(({ data }) => data),
      failedTraceIds: new Set(failed.map(({ span }) => span.traceId)),
      handOff,
    });
    const recorded: SpanDedupRef[] = [];
    for (const [offset, { index, input, usageRecord }] of ready.entries()) {
      const outcome = outcomes[offset] ?? NO_HAND_OFF_ANSWER;
      if (outcome.status === "recorded") {
        results[index] = { status: "collected" };
        recorded.push(spanDedupRefOf(input));
        continue;
      }
      results[index] = this.failedSpan({ input, error: outcome.error, closed });
      if (claims[index]?.outcome === "acquired") failures.push(this.releaseClaim(input));
      if (usageRecord) failures.push(this.usage.release({ record: usageRecord }));
    }
    await Promise.all(failures);
    if (!handOff) await this.options.dedup.confirmProcessed(recorded);
    return results;
  }

  /** The prepared spans handed off in one call; a call that throws fails every one of them. */
  private async handOff({
    data,
    failedTraceIds,
    handOff = (spans) => this.options.commands.recordSpans(spans),
  }: {
    data: readonly RecordSpanCommandData[];
    failedTraceIds: ReadonlySet<string>;
    handOff: SpanHandOff | undefined;
  }): Promise<readonly RecordSpanOutcome[]> {
    if (data.length === 0) return [];
    try {
      return await handOff(data, { failedTraceIds });
    } catch (error) {
      return data.map(() => ({ status: "failed", error }));
    }
  }

  /** The claimed spans prepared {@link PREPARE_CONCURRENCY} at a time, in input order. */
  private async prepareClaimed({
    inputs,
    claims,
    results,
    failures,
    closed,
  }: {
    inputs: readonly NormalizedSpanInput[];
    claims: readonly SpanDedupClaim[];
    results: SpanIngestionResult[];
    failures: Promise<void>[];
    closed: StagingClosedTally;
  }): Promise<ReadySpan[]> {
    const prepared: (ReadySpan | null)[] = [];
    for (let start = 0; start < inputs.length; start += PREPARE_CONCURRENCY) {
      const slice = inputs.slice(start, start + PREPARE_CONCURRENCY);
      const answers = await Promise.all(
        slice.map((input, offset) =>
          this.prepareClaimedSpan({
            index: start + offset,
            input,
            claims,
            results,
            failures,
            closed,
          }),
        ),
      );
      prepared.push(...answers);
    }
    return prepared.filter((span) => span !== null);
  }

  /** One span: held elsewhere is deduped; a failed prepare answers it and releases its claim. */
  private async prepareClaimedSpan({
    index,
    input,
    claims,
    results,
    failures,
    closed,
  }: {
    index: number;
    input: NormalizedSpanInput;
    claims: readonly SpanDedupClaim[];
    results: SpanIngestionResult[];
    failures: Promise<void>[];
    closed: StagingClosedTally;
  }): Promise<ReadySpan | null> {
    const claim = claims[index] ?? UNANSWERED_CLAIM;
    if (claim.outcome === "held") {
      results[index] = { status: "deduped" };
      return null;
    }
    try {
      return { index, input, ...(await this.prepareCommand(input)) };
    } catch (error) {
      results[index] = this.failedSpan({ input, error, closed });
      if (claim.outcome === "acquired") failures.push(this.releaseClaim(input));
      return null;
    }
  }

  /**
   * The command one span becomes: its usage record claimed, then the optional edge/blob
   * preparation. A preparation that throws releases the usage record it claimed.
   */
  private async prepareCommand(input: NormalizedSpanInput): Promise<PreparedSpan> {
    const usage = await this.usage.claim(input);
    const commandData: RecordSpanCommandData = {
      tenantId: input.tenantId,
      span: usage.span,
      resource: input.resource,
      instrumentationScope: input.instrumentationScope,
      piiRedactionLevel: input.piiRedactionLevel,
      occurredAt: nowInstant().epochMilliseconds,
      ...(input.imported ? { imported: true } : {}),
    };
    try {
      const data = this.options.payloads
        ? await this.options.payloads.prepare(commandData)
        : commandData;
      return { data, usageRecord: usage.acquired };
    } catch (error) {
      if (usage.acquired) await this.usage.release({ record: usage.acquired });
      throw error;
    }
  }

  private async releaseClaim(input: NormalizedSpanInput): Promise<void> {
    await this.options.dedup.releaseOnFailure(spanDedupRefOf(input));
  }

  /**
   * A span the pipeline did not take, noted on the request span and logged. One refused because
   * shutdown closed queue staging is counted instead: the request logs those once, at warn.
   */
  private failedSpan({
    input,
    error,
    closed,
  }: {
    input: NormalizedSpanInput;
    error: unknown;
    closed: StagingClosedTally;
  }): SpanIngestionResult {
    input.otelSpanRef?.addEvent("span_ingestion_error", {
      "error.type": error instanceof Error ? error.name : typeof error,
      "tenant.id": input.tenantId,
    });
    if (isQueueStagingClosed(error)) {
      closed.spans += 1;
    } else {
      this.logger.error(
        { error, tenantId: input.tenantId, traceId: input.span.traceId, spanId: input.span.spanId },
        "Error dispatching span to the trace processing pipeline",
      );
    }
    return {
      status: "failed",
      error: error instanceof Error ? error.message : String(error),
    };
  }

  /** The client retries a refused request against a pod still serving, so this is a warning. */
  private reportStagingClosed(closed: StagingClosedTally): void {
    if (closed.spans === 0) return;
    this.logger.warn(
      { tenantId: closed.tenantId, spans: closed.spans },
      "Spans refused: shutdown closed queue staging before this request finished",
    );
  }

  private async collectClaimed({
    input,
    claim,
    closed,
  }: {
    input: NormalizedSpanInput;
    claim: SpanDedupClaim;
    closed: StagingClosedTally;
  }): Promise<SpanIngestionResult> {
    if (claim.outcome === "held") {
      return { status: "deduped" };
    }
    let usageRecord: UsageRecordRef | null = null;
    try {
      const prepared = await this.prepareCommand(input);
      usageRecord = prepared.usageRecord;
      await this.options.commands.recordSpan(prepared.data);
      return { status: "collected" };
    } catch (error) {
      if (claim.outcome === "acquired") await this.releaseClaim(input);
      if (usageRecord) await this.usage.release({ record: usageRecord });
      return this.failedSpan({ input, error, closed });
    }
  }
}

/** A span's dedup identity: its id within its trace and tenant. */
function spanDedupRefOf(input: NormalizedSpanInput): SpanDedupRef {
  return { tenantId: input.tenantId, traceId: input.span.traceId, spanId: input.span.spanId };
}
