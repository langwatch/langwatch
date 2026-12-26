/**
 * @see modules/trace/specs/trace-import.feature
 */
import { createTenantId } from "@langwatch/eventing";
import type { OtlpSpan } from "@langwatch/otlp/trace-request";
import { RECORD_SPAN_COMMAND_TYPE, type RecordSpanCommandData } from "@langwatch/trace-contract";
import { IMPORTED_SPAN_ATTRIBUTE, isImportedSpan } from "@langwatch/trace-contract/trace-import";
import { describe, expect, it } from "vitest";

import { EventingRecordSpanAdapter } from "../record-span.commands.ts";
import { recordsTraceFailed } from "../trace-failed.subscriber.ts";

const NOW = Date.UTC(2026, 11, 20, 12);

function spanOf(attributes: OtlpSpan["attributes"] = []): OtlpSpan {
  return {
    traceId: "trace-1",
    spanId: "span-1",
    name: "answer",
    kind: 1,
    startTimeUnixNano: "1000000",
    endTimeUnixNano: "2000000",
    attributes,
    events: [],
    links: [],
    status: { code: 2 },
    droppedAttributesCount: 0,
    droppedEventsCount: 0,
    droppedLinksCount: 0,
  };
}

async function recorded(overrides: Partial<RecordSpanCommandData>, spooled?: OtlpSpan) {
  const handler = EventingRecordSpanAdapter.create({
    piiRedaction: { redact: async () => {} },
    costEnrichment: { enrich: async () => {} },
    tokenEstimation: { estimate: async () => {} },
    // As a rule that drops `langwatch.*` does.
    contentDrop: {
      drop: async (span) => {
        const kept = span.attributes.filter(({ key }) => !key.startsWith("langwatch."));
        const droppedCount = span.attributes.length - kept.length;
        span.attributes = kept;
        return { droppedCount, droppedCategories: [] };
      },
    },
    spool: {
      read: async () =>
        JSON.stringify({ span: spooled, resource: null, instrumentationScope: null }),
      delete: async () => {},
    },
  });
  const [event] = await handler.handle({
    type: RECORD_SPAN_COMMAND_TYPE,
    tenantId: createTenantId("project-1"),
    aggregateId: "trace-1",
    data: {
      tenantId: "project-1",
      span: spanOf(),
      resource: null,
      instrumentationScope: null,
      occurredAt: NOW,
      ...overrides,
    },
  });
  return event!;
}

const mark = { key: IMPORTED_SPAN_ATTRIBUTE, value: { boolValue: true } };

describe("given a sender that writes the imported mark itself", () => {
  describe("when its span is recorded through a normal door", () => {
    /** @scenario "Only the import door can mark a span as imported" */
    it("strips the mark from the span, its resource and a nested map", async () => {
      const nested = {
        key: "langwatch",
        value: {
          kvlistValue: { values: [{ key: "reserved.imported", value: { boolValue: true } }] },
        },
      };

      const event = await recorded({
        span: spanOf([mark, nested]),
        resource: { attributes: [mark] },
      });

      expect(event.data.span.attributes).toEqual([]);
      expect(event.data.resource?.attributes).toEqual([]);
      expect(isImportedSpan(event.data)).toBe(false);
    });
  });
});

describe("given a span of the import door", () => {
  describe("when it is recorded", () => {
    /** @scenario "Only the import door can mark a span as imported" */
    it("carries the mark once, past a sender's own mark, a drop rule and the spool", async () => {
      const plain = await recorded({ imported: true, span: spanOf([mark]) });
      const spooled = await recorded(
        { imported: true, spoolRef: "spool-1" },
        spanOf([{ key: "customer", value: { stringValue: "kept" } }]),
      );

      expect(plain.data.span.attributes).toEqual([mark]);
      expect(spooled.data.span.attributes.map(({ key }) => key)).toEqual([
        "customer",
        IMPORTED_SPAN_ATTRIBUTE,
      ]);
    });
  });

  describe("when its trace has failed", () => {
    /** @scenario "Nothing reacts to an imported trace as news" */
    it("records no trace_failed, where a normal span does", async () => {
      const state = { containsErrorStatus: true, createdAt: NOW };

      const imported = await recorded({ imported: true });
      const normal = await recorded({});

      expect(recordsTraceFailed({ event: imported, state, now: NOW })).toBe(false);
      expect(recordsTraceFailed({ event: normal, state, now: NOW })).toBe(true);
    });
  });
});
