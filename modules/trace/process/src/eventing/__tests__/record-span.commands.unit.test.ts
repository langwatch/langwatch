import { createTenantId, type Command } from "@langwatch/eventing";
import { processCommandBatch } from "@langwatch/eventing/testing";
import { type OtlpSpan } from "@langwatch/otlp/trace-request";
import {
  RECORD_SPAN_COMMAND_TYPE,
  type RecordSpanCommandData,
  type SpanReceivedEvent,
} from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import {
  type TraceSpanContentDrop,
  type TraceSpanCostEnrichment,
  type TraceSpanPiiRedaction,
  type TraceSpanTokenEstimation,
  EventingRecordSpanAdapter,
  type RecordSpanCommandOptions,
} from "../record-span.commands.ts";

function createSpan(attributes: OtlpSpan["attributes"]): OtlpSpan {
  return {
    traceId: "trace-1",
    spanId: "span-1",
    name: "test-span",
    kind: 1,
    startTimeUnixNano: { low: 0, high: 0 },
    endTimeUnixNano: { low: 0, high: 0 },
    attributes,
    events: [],
    links: [],
    status: { message: null, code: null },
    droppedAttributesCount: 0,
    droppedEventsCount: 0,
    droppedLinksCount: 0,
  };
}

function createCommand(attributes: OtlpSpan["attributes"]): Command<RecordSpanCommandData> {
  const data: RecordSpanCommandData = {
    tenantId: "project-123",
    span: createSpan(attributes),
    resource: null,
    instrumentationScope: null,
    occurredAt: Date.now(),
  };
  return {
    tenantId: createTenantId("project-123"),
    aggregateId: "trace-1",
    type: RECORD_SPAN_COMMAND_TYPE,
    data,
  };
}

function createOptions(mutatingPiiRedact: (span: OtlpSpan) => void): RecordSpanCommandOptions {
  const piiRedaction: TraceSpanPiiRedaction = {
    redact: async ({ spans }) => {
      for (const { span } of spans) mutatingPiiRedact(span);
    },
  };
  const costEnrichment: TraceSpanCostEnrichment = { enrich: async () => undefined };
  const tokenEstimation: TraceSpanTokenEstimation = { estimate: async () => undefined };
  const contentDrop: TraceSpanContentDrop = {
    drop: async () => ({ droppedCount: 0, droppedCategories: [] }),
  };
  return { piiRedaction, costEnrichment, tokenEstimation, contentDrop };
}

describe("EventingRecordSpanAdapter", () => {
  describe("given a redaction pass that mutates the span it is handed", () => {
    /** @scenario "Does not mutate original command data" */
    it("does not mutate the original command data", async () => {
      const command = createCommand([{ key: "gen_ai.prompt", value: { stringValue: "original" } }]);
      const originalValue = command.data.span.attributes[0]!.value.stringValue;
      const options = createOptions((span) => {
        span.attributes[0]!.value.stringValue = "[REDACTED]";
      });
      const handler = EventingRecordSpanAdapter.create(options);

      await handler.handle(command);

      expect(command.data.span.attributes[0]!.value.stringValue).toBe(originalValue);
    });
  });

  describe("given a coalesced batch of three spans of one trace", () => {
    /** @scenario "A coalesced batch of a trace's spans is redacted in one pass" */
    it("asks PII redaction once with every span and stores one event per span", async () => {
      const redactions: string[][] = [];
      const options = createOptions(() => undefined);
      const handler = EventingRecordSpanAdapter.create({
        ...options,
        piiRedaction: {
          redact: async ({ spans }) => {
            redactions.push(spans.map(({ span }) => span.spanId));
            for (const { span } of spans) span.attributes[0]!.value.stringValue = "[REDACTED]";
          },
        },
      });
      const payloads = ["span-a", "span-b", "span-c"].map((spanId) => {
        const command = createCommand([{ key: "gen_ai.prompt", value: { stringValue: "Ana" } }]);
        return { ...command.data, span: { ...command.data.span, spanId } };
      });
      const stored: SpanReceivedEvent[] = [];

      await processCommandBatch({
        payloads,
        commandType: RECORD_SPAN_COMMAND_TYPE,
        commandSchema: EventingRecordSpanAdapter.schema,
        handler,
        getAggregateId: (payload) => EventingRecordSpanAdapter.getAggregateId(payload),
        storeEventsFn: async (events) => {
          stored.push(...(events as SpanReceivedEvent[]));
        },
        aggregateType: "trace",
        commandName: "recordSpan",
        pipelineName: "trace-processing",
      });

      expect(redactions).toEqual([["span-a", "span-b", "span-c"]]);
      expect(stored.map((event) => event.data.span.spanId)).toEqual(["span-a", "span-b", "span-c"]);
      expect(stored.map((event) => event.data.span.attributes[0]?.value.stringValue)).toEqual([
        "[REDACTED]",
        "[REDACTED]",
        "[REDACTED]",
      ]);
    });
  });

  describe("given a span the platform records without a bill", () => {
    /** @scenario "A span the platform added to a trace is not billed" */
    it("carries the mark to its event, and leaves it off any other span's", async () => {
      const handler = EventingRecordSpanAdapter.create(createOptions(() => undefined));
      const command = createCommand([]);

      const [marked] = await handler.handle({
        ...command,
        data: { ...command.data, unbilled: true },
      });
      const [plain] = await handler.handle(command);

      expect(marked?.data.unbilled).toBe(true);
      expect(plain?.data).not.toHaveProperty("unbilled");
    });
  });

  describe("given a span carrying a user-submitted reserved attribute", () => {
    /** @scenario "Strips user-submitted langwatch.reserved.* attributes from spans" */
    it("strips langwatch.reserved.* attributes from the emitted span", async () => {
      const command = createCommand([
        {
          key: "langwatch.reserved.pii_redaction_status",
          value: { stringValue: "true" },
        },
        { key: "gen_ai.prompt", value: { stringValue: "hello" } },
      ]);
      const options = createOptions(() => undefined);
      const handler = EventingRecordSpanAdapter.create(options);

      const [event] = await handler.handle(command);

      const emittedAttributes = event!.data.span.attributes;
      expect(
        emittedAttributes.find((a) => a.key === "langwatch.reserved.pii_redaction_status"),
      ).toBeUndefined();
      expect(emittedAttributes.find((a) => a.key === "gen_ai.prompt")).toBeDefined();
    });
  });
});
