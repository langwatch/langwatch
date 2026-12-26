/**
 * @see modules/trace/specs/trace-import.feature
 */
import { type Command, createTenantId } from "@langwatch/eventing";
import { RECORD_SPAN_COMMAND_TYPE, type RecordSpanCommandData } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { MemoryTraceRecordedSpanRepository } from "../../repositories/memory/memory.trace-recorded-span.repository.ts";
import { EventingRecordSpanAdapter } from "../record-span.commands.ts";

const TENANT = "project-1";
const FIRST = Date.UTC(2026, 11, 20, 12);
const LATER = FIRST + 2 * 60 * 60 * 1000;

function commandOf({
  spanId,
  occurredAt,
  imported = true,
}: {
  spanId: string;
  occurredAt: number;
  imported?: boolean;
}): Command<RecordSpanCommandData> {
  return {
    type: RECORD_SPAN_COMMAND_TYPE,
    tenantId: createTenantId(TENANT),
    aggregateId: "trace-1",
    data: {
      tenantId: TENANT,
      span: {
        traceId: "trace-1",
        spanId,
        name: "answer",
        kind: 1,
        startTimeUnixNano: "1000000",
        endTimeUnixNano: "2000000",
        attributes: [],
        events: [],
        links: [],
        status: {},
        droppedAttributesCount: 0,
        droppedEventsCount: 0,
        droppedLinksCount: 0,
      },
      resource: null,
      instrumentationScope: null,
      occurredAt,
      ...(imported ? { imported: true } : {}),
    },
  };
}

/** The span ids that got an event, after `span-1` was recorded by a first request. */
async function recordedBy(commands: Command<RecordSpanCommandData>[]) {
  const recordedSpans = MemoryTraceRecordedSpanRepository.create();
  recordedSpans.seed({
    tenantId: TENANT,
    traceId: "trace-1",
    spanId: "span-1",
    recordedAt: FIRST,
  });
  const redacted: string[] = [];
  const handler = EventingRecordSpanAdapter.create({
    piiRedaction: {
      redact: async ({ spans }) => void redacted.push(...spans.map(({ span }) => span.spanId)),
    },
    costEnrichment: { enrich: async () => {} },
    tokenEstimation: { estimate: async () => {} },
    contentDrop: { drop: async () => ({ droppedCount: 0, droppedCategories: [] }) },
    recordedSpans,
  });
  const events = await handler.handleBatch(commands);
  return { events: events.map((each) => each.map(({ data }) => data.span.spanId)), redacted };
}

describe("given an imported span that an earlier request recorded", () => {
  describe("when a later request imports its trace again", () => {
    /** @scenario "A span imported twice is recorded once" */
    it("records only the span that was missing, and prepares no other", async () => {
      const { events, redacted } = await recordedBy([
        commandOf({ spanId: "span-1", occurredAt: LATER }),
        commandOf({ spanId: "span-2", occurredAt: LATER }),
      ]);

      expect(events).toEqual([[], ["span-2"]]);
      expect(redacted).toEqual(["span-2"]);
    });
  });

  describe("when one batch holds a new span twice", () => {
    /** @scenario "A span imported twice is recorded once" */
    it("records it once", async () => {
      const { events } = await recordedBy([
        commandOf({ spanId: "span-2", occurredAt: FIRST }),
        commandOf({ spanId: "span-2", occurredAt: LATER }),
      ]);

      expect(events).toEqual([["span-2"], []]);
    });
  });

  describe("when the command that recorded it is retried", () => {
    /** @scenario "A span imported twice is recorded once" */
    it("answers its event again, for the projections that did not get it", async () => {
      const { events } = await recordedBy([commandOf({ spanId: "span-1", occurredAt: FIRST })]);

      expect(events).toEqual([["span-1"]]);
    });
  });

  describe("when a normal door sends the span", () => {
    /** @scenario "A span imported twice is recorded once" */
    it("records it as before", async () => {
      const { events } = await recordedBy([
        commandOf({ spanId: "span-1", occurredAt: LATER, imported: false }),
      ]);

      expect(events).toEqual([["span-1"]]);
    });
  });
});
