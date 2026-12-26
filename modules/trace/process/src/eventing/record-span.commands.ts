import {
  type Command,
  type CommandHandler,
  createTenantId,
  defineCommandSchema,
  EventUtils,
  type TenantId,
} from "@langwatch/eventing";
import { createLogger } from "@langwatch/observability";
import {
  instrumentationScopeSchema,
  resourceSchema,
  spanSchema,
  type OtlpResource,
  type OtlpSpan,
} from "@langwatch/otlp/trace-request";
import {
  DEFAULT_PII_REDACTION_LEVEL,
  RECORD_SPAN_COMMAND_TYPE,
  recordSpanCommandDataSchema,
  SPAN_RECEIVED_EVENT_TYPE,
  SPAN_RECEIVED_EVENT_VERSION_LATEST,
  type RecordSpanCommandData,
  type SpanReceivedEvent,
  type PIIRedactionLevel,
  TRUNCATED_ATTRIBUTES_KEY,
} from "@langwatch/trace-contract";
import { importedSpanAttribute } from "@langwatch/trace-contract/trace-import";
import { SpanKind } from "@opentelemetry/api";
import { getLangWatchTracer } from "langwatch";
import { z } from "zod";

import {
  recordedSpanKey,
  type TraceRecordedSpanRepository,
} from "../features/ingestion/repositories/trace-recorded-span.repository.ts";
import {
  attributesWithVerifiedMarks,
  type VerifiedEntry,
} from "../features/span/rules/span-verified-mark.rules.ts";
import { clonePayload } from "../rules/payload-clone.rules.ts";

const nestedValueSchema = z.union([
  z.object({
    kvlistValue: z.object({ values: z.array(z.object({ key: z.string(), value: z.unknown() })) }),
  }),
  z.object({ arrayValue: z.object({ values: z.array(z.unknown()) }) }),
]);

/** An OTLP map's or array's children, keyed as normalisation flattens them; none for a scalar. */
function nestedValuesOf(value: unknown): { key: string; value: unknown }[] {
  const parsed = nestedValueSchema.safeParse(value);
  if (!parsed.success) return [];
  if ("kvlistValue" in parsed.data) return parsed.data.kvlistValue.values;
  return parsed.data.arrayValue.values.map((child, index) => ({
    key: String(index),
    value: child,
  }));
}
import {
  capOversizedAttributes,
  MAX_RECORDED_ATTRIBUTE_VALUE_BYTES,
} from "../rules/trace-attribute-cap.rules.ts";

/** One span of a batch to redact in place, at the level its ingest resolved. */
export type TraceSpanToRedact = {
  span: OtlpSpan;
  resource: OtlpResource | null;
  piiRedactionLevel: PIIRedactionLevel;
};

/** Redacts one tenant's spans in place: a coalesced batch of one trace arrives as one call. */
export interface TraceSpanPiiRedaction {
  redact(input: { spans: TraceSpanToRedact[]; tenantId: TenantId }): Promise<void>;
}

export interface TraceSpanCostEnrichment {
  enrich(span: OtlpSpan, tenantId: string): Promise<void>;
}

export interface TraceSpanTokenEstimation {
  estimate(span: OtlpSpan, tenantId: string): Promise<void>;
}

type TraceSpanContentDropResult = {
  droppedCount: number;
  droppedCategories: string[];
};

export interface TraceSpanContentDrop {
  drop(span: OtlpSpan, projectId: string): Promise<TraceSpanContentDropResult>;
}

/**
 * ADR-201 §4: the entries a span's signature verifies, with their signed values; never rejects,
 * empty when unverified. Reads the span before its first await, so later steps may change it.
 */
export interface TraceSpanSignatureVerification {
  verifiedEntries(input: { span: OtlpSpan; projectId: string }): Promise<VerifiedEntry[]>;
}

export type TraceSpanSpoolIdentity = {
  spoolRef: string;
  projectId: string;
  traceId: string;
  spanId: string;
};

/** Transient oversized-command storage. The event log remains authoritative. */
export interface TraceSpanSpool {
  read(identity: TraceSpanSpoolIdentity): Promise<string>;
  delete(identity: TraceSpanSpoolIdentity): Promise<void>;
}

const spooledRecordSpanSchema = z.object({
  span: spanSchema,
  resource: resourceSchema.nullable(),
  instrumentationScope: instrumentationScopeSchema.nullable(),
});

/**
 * Error names the spool's storage raises for an empty address: the stored-object byte layer
 * (`StoredObjectNotFoundError`, `ObjectNotFoundError`) and S3's `NoSuchKey` on the v1 path.
 * Matched by name, since the error crosses the adapter that implements the spool port.
 */
const MISSING_SPOOL_OBJECT_ERROR_NAMES: ReadonlySet<string> = new Set([
  "StoredObjectNotFoundError",
  "ObjectNotFoundError",
  "NoSuchKey",
]);

function isMissingSpoolObject(error: unknown): boolean {
  return error instanceof Error && MISSING_SPOOL_OBJECT_ERROR_NAMES.has(error.name);
}

export const RECORD_SPAN_DEDUPLICATION = {
  makeId: (payload: RecordSpanCommandData) =>
    `${payload.tenantId}:${payload.span.traceId}:${payload.span.spanId}`,
  ttlMs: 30_000,
  extend: true,
  replace: true,
} as const;

/** A span past its reading and capping, waiting for redaction and enrichment. */
type PreparedSpan = {
  command: Command<RecordSpanCommandData>;
  tenantId: TenantId;
  commandData: RecordSpanCommandData;
  span: OtlpSpan;
  resource: OtlpResource | null;
  piiRedactionLevel: PIIRedactionLevel;
  verifiedEntries: Promise<VerifiedEntry[]>;
};

export type RecordSpanCommandOptions = {
  piiRedaction: TraceSpanPiiRedaction;
  costEnrichment: TraceSpanCostEnrichment;
  tokenEstimation: TraceSpanTokenEstimation;
  contentDrop: TraceSpanContentDrop;
  spool?: TraceSpanSpool;
  /** Absent where commands are only sent, never handled. */
  recordedSpans?: Pick<TraceRecordedSpanRepository, "findRecordedAts">;
  /** Absent, no span is marked verified: the safe direction (ADR-201 §4, no forged mark). */
  signatures?: TraceSpanSignatureVerification;
};

/** Turns one prepared raw span into Trace's one durable aggregate event. */
export class EventingRecordSpanAdapter implements CommandHandler<
  Command<RecordSpanCommandData>,
  SpanReceivedEvent
> {
  static readonly schema = defineCommandSchema(
    RECORD_SPAN_COMMAND_TYPE,
    recordSpanCommandDataSchema,
    "Command to record a span in the trace processing pipeline",
  );

  private static readonly RESERVED_ATTRIBUTE_PREFIX = "langwatch.reserved.";
  /** Never holds the verified prefix: only verification at ingest writes a mark (ADR-201 §4). */
  static readonly RESERVED_ATTRIBUTE_PASSTHROUGH: ReadonlySet<string> = new Set([
    "langwatch.reserved.causality_depth",
    "langwatch.reserved.skip_token_accumulation",
  ]);

  private readonly tracer = getLangWatchTracer("langwatch.trace-processing.record-span");
  private readonly logger = createLogger("langwatch:trace-processing:record-span");

  private constructor(private readonly options: RecordSpanCommandOptions) {}

  static create(options: RecordSpanCommandOptions): EventingRecordSpanAdapter {
    return new EventingRecordSpanAdapter(options);
  }

  async handle(command: Command<RecordSpanCommandData>): Promise<SpanReceivedEvent[]> {
    const [events] = await this.handleBatch([command]);
    return events ?? [];
  }

  /** A coalesced batch of one trace's spans: their PII redaction goes out as one call. */
  async handleBatch(
    commands: readonly Command<RecordSpanCommandData>[],
  ): Promise<SpanReceivedEvent[][]> {
    const [first] = commands;
    return this.tracer.withActiveSpan(
      "EventingRecordSpanAdapter.handle",
      {
        kind: SpanKind.INTERNAL,
        attributes: {
          "command.type": first?.type ?? RECORD_SPAN_COMMAND_TYPE,
          "command.aggregate_id": first?.aggregateId ?? "",
          "tenant.id": first?.tenantId ?? "",
          "command.count": commands.length,
        },
      },
      async () => this.recordAll(commands),
    );
  }

  async cleanupAfterStore(command: Command<RecordSpanCommandData>): Promise<void> {
    const spoolRef = command.data.spoolRef;
    if (!spoolRef || !this.options.spool) {
      return;
    }

    await this.options.spool
      .delete({
        spoolRef,
        projectId: command.tenantId,
        traceId: command.data.span.traceId,
        spanId: command.data.span.spanId,
      })
      .catch((error: unknown) => {
        this.logger.warn(
          {
            spoolRef,
            error,
          },
          "Best-effort spool deletion failed; lifecycle policy will clean up",
        );
      });
  }

  static getAggregateId(payload: RecordSpanCommandData): string {
    return payload.span.traceId;
  }

  static getSpanAttributes(
    payload: RecordSpanCommandData,
  ): Record<string, string | number | boolean> {
    return {
      "payload.trace.id": payload.span.traceId,
      "payload.span.id": payload.span.spanId,
    };
  }

  static makeJobId(payload: RecordSpanCommandData): string {
    return `${payload.tenantId}:${payload.span.traceId}:${payload.span.spanId}`;
  }

  private async recordAll(
    commands: readonly Command<RecordSpanCommandData>[],
  ): Promise<SpanReceivedEvent[][]> {
    const repeated = await this.repeatedImports(commands);
    const prepared: (PreparedSpan | null)[] = [];
    for (const command of commands) {
      prepared.push(repeated.has(command) ? null : await this.prepare(command));
    }
    const byTenant = new Map<TenantId, PreparedSpan[]>();
    for (const each of prepared) {
      if (each) byTenant.set(each.tenantId, [...(byTenant.get(each.tenantId) ?? []), each]);
    }
    for (const spans of byTenant.values()) await this.enrich(spans);
    const events: SpanReceivedEvent[][] = [];
    for (const each of prepared) events.push(each ? await this.finish(each) : []);
    return events;
  }

  /**
   * The imported spans an earlier command recorded: their tokens and cost are in the trace
   * already, and the live projections would add them again (ADR-289). A retry of the command
   * that recorded them is let through by its time, since its projections may still wait.
   */
  private async repeatedImports(
    commands: readonly Command<RecordSpanCommandData>[],
  ): Promise<ReadonlySet<Command<RecordSpanCommandData>>> {
    const { recordedSpans } = this.options;
    const repeated = new Set<Command<RecordSpanCommandData>>();
    if (!recordedSpans) return repeated;
    const byTenant = new Map<string, Command<RecordSpanCommandData>[]>();
    for (const command of commands) {
      if (!command.data.imported) continue;
      byTenant.set(command.tenantId, [...(byTenant.get(command.tenantId) ?? []), command]);
    }
    for (const [tenantId, imported] of byTenant) {
      const recordedAts = await recordedSpans.findRecordedAts({
        tenantId,
        spans: imported.map(({ data }) => data.span),
      });
      const seen = new Set<string>();
      for (const command of imported) {
        const { traceId, spanId } = command.data.span;
        const key = recordedSpanKey({ tenantId, traceId, spanId });
        const known = recordedAts.get(key)?.includes(command.data.occurredAt) === false;
        if (known || seen.has(key)) repeated.add(command);
        seen.add(key);
      }
    }
    return repeated;
  }

  /** The span read, cloned, stripped and capped, with its signature check started. */
  private async prepare(command: Command<RecordSpanCommandData>): Promise<PreparedSpan | null> {
    const tenantId = createTenantId(command.tenantId);
    const commandData = await this.resolveCommandData(command);
    if (!commandData) return null;
    const traceId = commandData.span.traceId;
    const spanId = commandData.span.spanId;

    this.logger.debug({ tenantId, traceId, spanId }, "Handling record span command");

    const span = clonePayload(commandData.span);
    const resource = commandData.resource ? clonePayload(commandData.resource) : null;

    this.stripReservedAttributes(span, resource);
    // Read off the stripped span before any later step rewrites a signed value.
    const verifiedEntries = this.verifiedEntriesOf({ span, projectId: command.tenantId });
    this.capAttributes({ span, resource, tenantId, traceId, spanId });

    const piiRedactionLevel = commandData.piiRedactionLevel ?? DEFAULT_PII_REDACTION_LEVEL;
    return { command, tenantId, commandData, span, resource, piiRedactionLevel, verifiedEntries };
  }

  /** PII redaction for all the tenant's spans at once, beside each span's cost and tokens. */
  private async enrich(spans: readonly PreparedSpan[]): Promise<void> {
    const [first] = spans;
    if (!first) return;
    const [piiResult, ...enrichments] = await Promise.allSettled([
      this.options.piiRedaction.redact({
        spans: spans.map(({ span, resource, piiRedactionLevel }) => ({
          span,
          resource,
          piiRedactionLevel,
        })),
        tenantId: first.tenantId,
      }),
      ...spans.flatMap(({ span, command }) => [
        this.options.costEnrichment.enrich(span, command.tenantId),
        this.options.tokenEstimation.estimate(span, command.tenantId),
      ]),
    ]);

    enrichments.forEach((result, index) =>
      this.reportNonCriticalFailure(
        result,
        index % 2 === 0
          ? "Cost enrichment failed, continuing without cost data"
          : "Token estimation failed, continuing without estimated tokens",
      ),
    );
    if (piiResult.status === "rejected") {
      this.logger.error(
        { error: piiResult.reason },
        "PII redaction failed, aborting span processing to prevent PII leak",
      );
      throw piiResult.reason instanceof Error
        ? piiResult.reason
        : new Error(String(piiResult.reason));
    }
  }

  /** Content dropped, verified marks set, and the span's one durable event. */
  private async finish({
    command,
    tenantId,
    commandData,
    span,
    resource,
    piiRedactionLevel,
    verifiedEntries,
  }: PreparedSpan): Promise<SpanReceivedEvent[]> {
    const traceId = commandData.span.traceId;
    const spanId = commandData.span.spanId;

    const dropResult = await this.options.contentDrop.drop(span, command.tenantId);
    if (dropResult.droppedCount > 0) {
      this.logger.debug(
        {
          tenantId,
          traceId,
          spanId,
          droppedCount: dropResult.droppedCount,
          droppedCategories: dropResult.droppedCategories,
        },
        "Dropped span content per data-privacy policy",
      );
    }

    // Last, on the span as stored: a signed value redacted, capped or dropped above earns no mark.
    span.attributes = attributesWithVerifiedMarks({
      attributes: span.attributes,
      verified: await verifiedEntries,
    });
    // After the strip and the drop rules: only the command's own flag writes it (ADR-289).
    if (commandData.imported) span.attributes = [...span.attributes, importedSpanAttribute()];

    const spanReceivedEvent = EventUtils.createEvent<SpanReceivedEvent>({
      aggregateType: "trace",
      aggregateId: traceId,
      tenantId,
      type: SPAN_RECEIVED_EVENT_TYPE,
      version: SPAN_RECEIVED_EVENT_VERSION_LATEST,
      data: {
        span,
        resource,
        instrumentationScope: commandData.instrumentationScope,
        piiRedactionLevel,
      },
      metadata: { traceId, spanId },
      occurredAt: commandData.occurredAt,
      idempotencyKey: recordedSpanKey({ tenantId: command.tenantId, traceId, spanId }),
    });

    this.logger.debug(
      {
        tenantId,
        traceId,
        spanId,
        spanReceivedEventId: spanReceivedEvent.id,
      },
      "Emitting the durable raw span event",
    );

    return [spanReceivedEvent];
  }

  /**
   * The command with its spooled span read back, or null when the spool object is gone
   * (deleted once the event is stored, or expired). No retry can rebuild it, so the command
   * completes with nothing to record instead of landing in the dead letters.
   */
  private async resolveCommandData(
    command: Command<RecordSpanCommandData>,
  ): Promise<RecordSpanCommandData | null> {
    const spoolRef = command.data.spoolRef;
    if (!spoolRef) {
      return command.data;
    }
    if (!this.options.spool) {
      throw new Error(
        `ADR-022: command carries spoolRef "${spoolRef}" but this handler has no blobStore configured to reconstitute the span. Refusing to emit a span with cleared attributes (would be permanent data loss in event_log).`,
      );
    }

    const identity = {
      spoolRef,
      projectId: command.tenantId,
      traceId: command.data.span.traceId,
      spanId: command.data.span.spanId,
    };
    let serialized: string;
    try {
      serialized = await this.options.spool.read(identity);
    } catch (error) {
      if (!isMissingSpoolObject(error)) throw error;
      this.logger.warn(
        { ...identity, errorName: (error as Error).name },
        "Spooled span object is gone; recording nothing (a redelivery after the span was stored, or an object that expired before the worker read it)",
      );
      return null;
    }
    const spooled = spooledRecordSpanSchema.parse(JSON.parse(serialized));

    return {
      ...command.data,
      span: spooled.span,
      resource: spooled.resource,
      instrumentationScope: spooled.instrumentationScope,
    };
  }

  private capAttributes({
    span,
    resource,
    tenantId,
    traceId,
    spanId,
  }: {
    span: OtlpSpan;
    resource: OtlpResource | null;
    tenantId: string;
    traceId: string;
    spanId: string;
  }): void {
    const cappedAttributeCount = capOversizedAttributes(
      span,
      resource,
      MAX_RECORDED_ATTRIBUTE_VALUE_BYTES,
    );
    if (cappedAttributeCount === 0) {
      return;
    }

    this.logger.warn(
      { tenantId, traceId, spanId, cappedAttributeCount },
      "Capped oversized span attribute value(s) before ingestion",
    );
  }

  /** Started alongside the other enrichments; a failure leaves the span unverified. */
  private verifiedEntriesOf({
    span,
    projectId,
  }: {
    span: OtlpSpan;
    projectId: string;
  }): Promise<VerifiedEntry[]> {
    const { signatures } = this.options;
    if (!signatures) return Promise.resolve([]);
    return signatures.verifiedEntries({ span, projectId }).catch((error) => {
      this.logger.warn({ error }, "Signature verification failed, span stays unverified");
      return [];
    });
  }

  private reportNonCriticalFailure(result: PromiseSettledResult<void>, message: string): void {
    if (result.status === "rejected") {
      this.logger.warn({ error: result.reason }, message);
    }
  }

  /**
   * Whether an attribute lands under the reserved prefix once its nested values are flattened to
   * dotted keys, as normalisation does: a `langwatch` map holding `reserved.verified.k` forges one.
   */
  private static reachesReserved({ path, value }: { path: string; value: unknown }): boolean {
    const prefix = EventingRecordSpanAdapter.RESERVED_ATTRIBUTE_PREFIX;
    if (path.startsWith(prefix)) {
      return !EventingRecordSpanAdapter.RESERVED_ATTRIBUTE_PASSTHROUGH.has(path);
    }
    if (!prefix.startsWith(`${path}.`)) return false;
    const children = nestedValuesOf(value);
    return children.some((child) =>
      EventingRecordSpanAdapter.reachesReserved({
        path: `${path}.${child.key}`,
        value: child.value,
      }),
    );
  }

  private stripReservedAttributes(span: OtlpSpan, resource: OtlpResource | null): void {
    const strip = (attributes: OtlpSpan["attributes"]): OtlpSpan["attributes"] =>
      attributes.filter((attribute) => {
        const reserved =
          EventingRecordSpanAdapter.reachesReserved({
            path: attribute.key,
            value: attribute.value,
          }) || attribute.key === TRUNCATED_ATTRIBUTES_KEY;
        if (!reserved) {
          return true;
        }

        this.logger.warn(
          { attributeKey: attribute.key },
          "Stripped a user-submitted reserved attribute",
        );
        return false;
      });

    span.attributes = strip(span.attributes);
    for (const event of span.events) {
      event.attributes = strip(event.attributes);
    }
    for (const link of span.links) {
      link.attributes = strip(link.attributes);
    }
    if (resource) {
      resource.attributes = strip(resource.attributes);
    }
  }
}
