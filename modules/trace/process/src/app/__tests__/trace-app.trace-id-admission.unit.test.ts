/**
 * @vitest-environment node
 * Tracked events, metadata writes and other modules' spans refuse a trace id that cannot name a
 * trace before any span is recorded. Spec: specs/traces/trace-id-must-address-a-trace.feature
 */
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { RecordSpanCommandData } from "@langwatch/trace-contract";
import { describe, expect, it, vi } from "vitest";

import type { TraceLegacyRead } from "../../services/trace-viewer.service.ts";
import { TraceModule, type TraceAppDependencies } from "../trace.app.ts";

type TraceSpanIngestRecord = NonNullable<TraceAppDependencies["spanIngest"]>["recordSpan"];

function app() {
  const recordSpan = vi.fn<TraceSpanIngestRecord>(async () => void 0);
  const module = TraceModule.fromDependencies(
    createApiFixture<TraceAppDependencies>({
      traces: createApiFixture<TraceAppDependencies["traces"]>({
        read: createApiFixture<TraceLegacyRead>(),
      }),
      spanIngest: createApiFixture<NonNullable<TraceAppDependencies["spanIngest"]>>({ recordSpan }),
    }),
  );
  return { module, recordSpan };
}

const NOW = Date.now();
const BAD_TRACE_IDS = [["  "], ["trace\u0000abc"], [""]] as const;

function spanUnder(traceId: string): RecordSpanCommandData {
  return {
    tenantId: "project-1",
    span: {
      traceId,
      spanId: "0123456789abcdef",
      name: "settlement",
      kind: 3,
      startTimeUnixNano: `${NOW}000000`,
      endTimeUnixNano: `${NOW}000000`,
      attributes: [],
      events: [],
      links: [],
      status: { message: null, code: null },
      droppedAttributesCount: 0,
      droppedEventsCount: 0,
      droppedLinksCount: 0,
    },
    resource: null,
    instrumentationScope: null,
    occurredAt: NOW,
  };
}

describe("TraceModule.trackEventFromRequest", () => {
  describe.each(BAD_TRACE_IDS)("when the event's trace id is %j", (traceId) => {
    /** @scenario "A tracked event whose trace id is blank or holds a NUL byte is refused" */
    it("refuses it as an invalid tracked event and records no span", async () => {
      const { module, recordSpan } = app();
      const raw = JSON.stringify({
        trace_id: traceId,
        event_type: "thumbs_up_down",
        metrics: { vote: 1 },
      });

      await expect(
        module.trackEventFromRequest({ projectId: "project-1", raw }),
      ).rejects.toMatchObject({ code: "tracked_event_invalid" });
      expect(recordSpan).not.toHaveBeenCalled();
    });
  });
});

describe("TraceModule.updateTraceMetadata", () => {
  describe.each(BAD_TRACE_IDS)("when the trace id is %j", (traceId) => {
    /** @scenario "Metadata cannot be written to a trace id that is blank or holds a NUL byte" */
    it("refuses it as invalid input and records no span", async () => {
      const { module, recordSpan } = app();

      await expect(
        module.updateTraceMetadata({
          projectId: "project-1",
          traceId,
          metadata: { labels: ["checked"] },
        }),
      ).rejects.toMatchObject({ code: "validation_error" });
      expect(recordSpan).not.toHaveBeenCalled();
    });
  });
});

describe("TraceModule.recordSpan", () => {
  describe.each(BAD_TRACE_IDS)("when another module's span names trace %j", (traceId) => {
    /** @scenario "Another module cannot record a span under a blank or NUL trace id" */
    it("refuses it as invalid input and records nothing", async () => {
      const { module, recordSpan } = app();

      await expect(module.recordSpan(spanUnder(traceId))).rejects.toMatchObject({
        code: "validation_error",
      });
      expect(recordSpan).not.toHaveBeenCalled();
    });
  });

  describe("when the span's trace id names a trace", () => {
    it("records it", async () => {
      const { module, recordSpan } = app();

      await module.recordSpan(spanUnder("0123456789abcdef0123456789abcdef"));

      expect(recordSpan).toHaveBeenCalledOnce();
    });
  });
});

describe("TraceModule.recordCapturedSpan", () => {
  describe.each(BAD_TRACE_IDS)("when the captured span names trace %j", (traceId) => {
    /** @scenario "Another module cannot record a span under a blank or NUL trace id" */
    it("refuses it as invalid input and records nothing", async () => {
      const { module, recordSpan } = app();

      await expect(
        module.recordCapturedSpan({
          projectId: "project-1",
          span: {
            type: "span",
            span_id: "span-1",
            trace_id: traceId,
            timestamps: { started_at: NOW, finished_at: NOW },
          },
          customMetadata: {},
          userId: "user-1",
          occurredAt: NOW,
        }),
      ).rejects.toMatchObject({ code: "validation_error" });
      expect(recordSpan).not.toHaveBeenCalled();
    });
  });
});
