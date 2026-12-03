/**
 * Log's reaction to trace's marked chunk (ADR-217, ARCHITECTURE §9.1), over its memory records,
 * its own two pipelines and an in-memory event log.
 * @see modules/trace/specs/trace-removal.feature
 */
import { createHash } from "node:crypto";

import { MemoryEventing } from "@langwatch/eventing/testing";
import {
  type CanonicalLogRecord,
  LOG_TRACE_ERASURE_AGGREGATE_TYPE,
  LOG_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
  LOG_TRACE_ROWS_ERASED_EVENT_TYPE,
} from "@langwatch/log-contract";
import {
  TRACE_ERASURE_CHUNK_ATTEMPTS,
  type TraceErasureTracesMarkedEventData,
} from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { ErasedTraces } from "../../__tests__/support/erased-traces.fixture.ts";
import { LogProcessingAdapter } from "../../eventing/log.pipeline.ts";
import { MemoryCanonicalLogRecordAppendRepository } from "../../repositories/memory/memory.canonical-log-record-append.repository.ts";
import { LogErasedTraceService } from "../log-erased-trace.service.ts";
import { LogTraceErasureService } from "../log-trace-erasure.service.ts";

const marked: TraceErasureTracesMarkedEventData = {
  requestId: "request-1",
  organizationId: "org-1",
  projectId: "project-1",
  requestedByUserId: "user-1",
  traceIds: ["trace-erased"],
  chunk: { index: 0, count: 1 },
};
const delivery = { marked, markedEventId: "event-1", deliveryAttempt: 1 };

interface Seeded {
  tenantId: string;
  traceId: string;
}
const SEEDED: Seeded[] = [
  { tenantId: "project-1", traceId: "trace-erased" },
  { tenantId: "project-1", traceId: "trace-kept" },
  { tenantId: "project-2", traceId: "trace-erased" },
];
const ALL = ["project-1/trace-erased", "project-1/trace-kept", "project-2/trace-erased"];
const OTHERS = ["project-1/trace-kept", "project-2/trace-erased"];

const nameOf = ({ tenantId, traceId }: Seeded): string => `${tenantId}/${traceId}`;
const recordIdOf = (seeded: Seeded): string =>
  createHash("sha256").update(nameOf(seeded)).digest("hex");

const logRecord = (seeded: Seeded): CanonicalLogRecord => ({
  tenantId: seeded.tenantId,
  organizationId: "org-1",
  recordId: recordIdOf(seeded),
  resourceSchemaUrl: "",
  resourceAttributesJson: "[]",
  resourceAttributesFlatJson: "{}",
  resourceAttributeKeys: [],
  resourceDroppedAttributesCount: 0,
  scopeSchemaUrl: "",
  scopeName: "app",
  scopeVersion: "1",
  scopeAttributesJson: "[]",
  scopeAttributeKeys: [],
  scopeDroppedAttributesCount: 0,
  wireTraceId: "",
  wireSpanId: "",
  correlationTraceId: seeded.traceId,
  correlationSpanId: "",
  correlationSource: "claude_synthesized",
  timeUnixNano: "1700000000000000000",
  observedTimeUnixNano: "0",
  timeUnixMs: 1_700_000_000_000,
  severityNumber: 9,
  severityText: "INFO",
  bodyType: "string",
  bodyJson: '{"type":"string","value":"personal data"}',
  bodyText: "personal data",
  attributesJson: "[]",
  attributesFlatJson: "{}",
  attributeKeys: [],
  droppedAttributesCount: 0,
  flags: 0,
  eventName: "api_request",
  providerKind: "claude_code",
  providerEventKind: "model",
  providerEventSequence: "1",
  providerSessionId: "session",
  providerConversationId: "",
  providerPromptId: "",
  piiRedactionLevel: "ESSENTIAL",
  canonicalPayload: "{}",
  canonicalSizeBytes: 2,
  occurredAt: 1_700_000_000_000,
  acceptedAt: 1_700_000_000_000,
});

/** The records' store while it refuses deletes, as an unreachable ClickHouse does. */
class RefusingLogRecords extends MemoryCanonicalLogRecordAppendRepository {
  refuses = true;

  static override create(): RefusingLogRecords {
    return new RefusingLogRecords();
  }

  override async eraseTraces(input: { tenantId: string; traceIds: readonly string[] }) {
    if (this.refuses) throw new Error("ClickHouse refused the delete");
    await super.eraseTraces(input);
  }
}

/** Three records received through log_processing, and the erasure over the same log. */
async function received({
  records = MemoryCanonicalLogRecordAppendRepository.create(),
}: { records?: MemoryCanonicalLogRecordAppendRepository } = {}) {
  const eventing = MemoryEventing.create();
  const erasedTraces = new ErasedTraces();
  const service = LogTraceErasureService.create({ rows: records });
  const processing = LogProcessingAdapter.create({
    repository: records,
    erasure: service,
    defaultRetentionDays: 30,
    erasedTraces: LogErasedTraceService.create({ traces: erasedTraces.api }),
    logCommandShardCount: 1,
  }).build();
  const { commands } = eventing.runtime.register(processing);
  for (const seeded of SEEDED) await commands.recordLogRecord.send(logRecord(seeded));

  service.bindRecordEvents(eventing.ownEventStore(processing.metadata));
  service.connect(eventing.runtime.register(service.pipeline).commands);

  const left = async () => {
    const streams = await Promise.all(
      SEEDED.map(async (seeded) => {
        const events = await eventing.eventsOf({
          tenantId: seeded.tenantId,
          aggregateType: "log",
          aggregateId: recordIdOf(seeded),
        });
        return events.map(() => nameOf(seeded));
      }),
    );
    return {
      records: records
        .records()
        .map(({ tenantId, correlationTraceId: traceId }) => nameOf({ tenantId, traceId })),
      events: streams.flat(),
    };
  };
  const facts = () =>
    eventing.eventsOf({
      tenantId: "project-1",
      aggregateType: LOG_TRACE_ERASURE_AGGREGATE_TYPE,
      aggregateId: "request-1",
    });
  /** A record whose command was already queued at the deletion, folded after it. */
  const receiveLate = async () => {
    erasedTraces.deleteForever({ projectId: "project-1", traceId: "trace-erased" });
    await commands.recordLogRecord.send(logRecord(SEEDED[0]!));
  };
  return { service, left, facts, receiveLate };
}

const erasedFact = {
  type: LOG_TRACE_ROWS_ERASED_EVENT_TYPE,
  data: {
    requestId: "request-1",
    organizationId: "org-1",
    projectId: "project-1",
    chunkIndex: 0,
    erasedTraceCount: 1,
  },
};

describe("LogTraceErasureService", () => {
  describe("when trace marks a chunk of a project's traces", () => {
    /** @scenario The background job erases the trace's rows from storage */
    it("leaves no record or event of them, keeps every other, and records the chunk", async () => {
      const { service, left, facts } = await received();
      expect(await left()).toEqual({ records: ALL, events: ALL });

      await service.eraseMarkedTraces(delivery);

      expect(await left()).toEqual({ records: OTHERS, events: OTHERS });
      expect(await facts()).toMatchObject([erasedFact]);
    });

    it("changes nothing and records no second fact when the chunk is delivered again", async () => {
      const { service, left, facts } = await received();
      await service.eraseMarkedTraces(delivery);

      await service.eraseMarkedTraces(delivery);

      expect(await left()).toEqual({ records: OTHERS, events: OTHERS });
      expect(await facts()).toMatchObject([erasedFact]);
    });
  });

  describe("when a record was still queued at the deletion", () => {
    /** @scenario A log record still queued when its trace was deleted is not stored */
    it("leaves no row and no event of it after the erasure", async () => {
      const { service, left, receiveLate } = await received();
      await service.eraseMarkedTraces(delivery);

      await receiveLate();

      expect(await left()).toEqual({ records: OTHERS, events: OTHERS });
    });
  });

  describe("when a retry marks the chunk for other owners only", () => {
    it("erases nothing and records nothing", async () => {
      const { service, left, facts } = await received();

      await service.eraseMarkedTraces({
        ...delivery,
        marked: { ...marked, owners: ["someone-else"] },
      });

      expect(await left()).toEqual({ records: ALL, events: ALL });
      expect(await facts()).toEqual([]);
    });
  });

  describe("when the process holds no event store that erases", () => {
    it("throws and keeps the records rather than recording erased", async () => {
      const { service, left, facts } = await received();
      service.bindRecordEvents(undefined);

      await expect(service.eraseMarkedTraces(delivery)).rejects.toThrow(/event store that erases/);

      expect(await left()).toEqual({ records: ALL, events: ALL });
      expect(await facts()).toEqual([]);
    });
  });

  describe("when the delete fails with retries left", () => {
    it("throws and records nothing, and the retry finishes the chunk", async () => {
      const records = RefusingLogRecords.create();
      const { service, left, facts } = await received({ records });

      await expect(service.eraseMarkedTraces(delivery)).rejects.toThrow(
        "ClickHouse refused the delete",
      );
      expect(await left()).toEqual({ records: ALL, events: OTHERS });
      expect(await facts()).toEqual([]);

      records.refuses = false;
      await service.eraseMarkedTraces({ ...delivery, deliveryAttempt: 2 });

      expect(await left()).toEqual({ records: OTHERS, events: OTHERS });
      expect(await facts()).toMatchObject([erasedFact]);
    });
  });

  describe("when the delete fails on the last delivery", () => {
    it("records the chunk failed with the reason", async () => {
      const { service, facts } = await received({ records: RefusingLogRecords.create() });

      await service.eraseMarkedTraces({
        ...delivery,
        deliveryAttempt: TRACE_ERASURE_CHUNK_ATTEMPTS,
      });

      expect(await facts()).toMatchObject([
        {
          type: LOG_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
          data: {
            requestId: "request-1",
            organizationId: "org-1",
            projectId: "project-1",
            chunkIndex: 0,
            traceIds: ["trace-erased"],
            markedEventId: "event-1",
            reason: "ClickHouse refused the delete",
          },
        },
      ]);
    });
  });
});
