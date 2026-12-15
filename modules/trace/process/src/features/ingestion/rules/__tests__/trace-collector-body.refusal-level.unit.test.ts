/**
 * @vitest-environment node
 * Every body the collector refuses with a 400 is the sender's mistake: each refusal logs at
 * warn, so none of them raises a New Error Signature alert.
 */
import type * as observabilityModule from "@langwatch/observability";
import { createTestLogger } from "@langwatch/test-harness";
import type { Span } from "@langwatch/trace-contract";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as traceIdAdmissionRules from "../trace-id-admission.rules.ts";

const testLog = createTestLogger();
vi.mock("@langwatch/observability", async (importOriginal) => ({
  ...(await importOriginal<typeof observabilityModule>()),
  createLogger: () => testLog.logger,
}));

// Counts how often the trace id rule runs, passing every call through.
const verdicts = vi.hoisted(() => ({ calls: 0 }));
vi.mock("../trace-id-admission.rules.ts", async (importOriginal) => {
  const original = await importOriginal<typeof traceIdAdmissionRules>();
  return {
    ...original,
    traceIdVerdictOf: (input: Parameters<typeof original.traceIdVerdictOf>[0]) => {
      verdicts.calls++;
      return original.traceIdVerdictOf(input);
    },
  };
});

const { findEvaluationRejection, findSpanRejection, resolveTraceId } =
  await import("../trace-collector-body.rules.ts");

const NOW_SECONDS = Math.floor(Date.now() / 1000);

/** A span the schema accepts: only the trace id and the timestamps vary between cases. */
function span(input: { spanId: string; traceId: string; timestamps?: Span["timestamps"] }): Span {
  const now = Date.now();
  return {
    type: "span",
    span_id: input.spanId,
    trace_id: input.traceId,
    timestamps: input.timestamps ?? { started_at: now, finished_at: now },
  };
}

function expectRefusedAtWarn(rejection: unknown) {
  expect(rejection).toMatchObject({ rejected: true, status: 400 });
  expect(testLog.lines.filter((line) => line.level === 40)).not.toEqual([]);
  expect(testLog.lines.filter((line) => line.level >= 50)).toEqual([]);
}

beforeEach(() => {
  testLog.lines.length = 0;
});

describe("given a body the collector refuses", () => {
  describe("when an evaluation has no passed, score or label", () => {
    /** @scenario Every collector refusal logs at warning level */
    it("logs the refusal at warn, never error", () => {
      const body = { evaluations: [{ id: "eval-1", name: "check" }] };

      expectRefusedAtWarn(findEvaluationRejection(body, "project_1"));
    });
  });

  describe("when an evaluation's timestamps are in seconds", () => {
    /** @scenario Every collector refusal logs at warning level */
    it("logs the refusal at warn, never error", () => {
      const body = {
        evaluations: [
          {
            id: "eval-1",
            name: "check",
            passed: true,
            timestamps: { started_at: NOW_SECONDS, finished_at: NOW_SECONDS },
          },
        ],
      };

      expectRefusedAtWarn(findEvaluationRejection(body, "project_1"));
    });
  });

  describe("when no span carries a trace id", () => {
    /** @scenario Every collector refusal logs at warning level */
    it("logs the refusal at warn, never error", () => {
      const spans = [span({ spanId: "span-1", traceId: "" })];

      expectRefusedAtWarn(resolveTraceId(spans, { projectId: "project_1", nullableTraceId: null }));
    });
  });

  describe("when the spans belong to different traces", () => {
    /** @scenario Every collector refusal logs at warning level */
    it("logs the refusal at warn, never error", () => {
      const spans = [
        span({ spanId: "span-1", traceId: "trace-1" }),
        span({ spanId: "span-2", traceId: "trace-2" }),
      ];

      expectRefusedAtWarn(
        resolveTraceId(spans, { projectId: "project_1", nullableTraceId: "trace-1" }),
      );
    });
  });

  describe("when a span's timestamps are in seconds", () => {
    /** @scenario Every collector refusal logs at warning level */
    it("logs the refusal at warn, never error", () => {
      const spans = [
        span({
          spanId: "span-1",
          traceId: "trace-1",
          timestamps: { started_at: NOW_SECONDS, finished_at: NOW_SECONDS },
        }),
      ];

      expectRefusedAtWarn(findSpanRejection(spans, { projectId: "project_1", traceId: "trace-1" }));
    });
  });
  describe("when a span's trace id holds a NUL byte", () => {
    /** @scenario "Each refused request is logged once with its counts by reason" */
    it("refuses it at warn with one line naming the entry and the reason", () => {
      const spans = [span({ spanId: "span-1", traceId: "trace\u0000abc" })];

      expectRefusedAtWarn(
        resolveTraceId(spans, { projectId: "project_1", nullableTraceId: "trace\u0000abc" }),
      );
      expect(testLog.lines.findLine("warn", "trace id cannot name a trace")).toMatchObject({
        entry: "collector",
        projectId: "project_1",
        refused: { nul_byte: 1 },
      });
    });
  });

  describe("when spans' trace ids name no trace for different reasons", () => {
    /** @scenario "Each refused request is logged once with its counts by reason" */
    it("logs one line counting the spans each reason refused", () => {
      const spans = [
        span({ spanId: "span-1", traceId: "trace\u0000abc" }),
        span({ spanId: "span-2", traceId: "   " }),
        span({ spanId: "span-3", traceId: "trace\u0000abc" }),
      ];

      expectRefusedAtWarn(resolveTraceId(spans, { projectId: "project_1", nullableTraceId: null }));
      const refusals = testLog.lines.filter((line) =>
        line.msg?.includes("trace id cannot name a trace"),
      );
      expect(refusals).toHaveLength(1);
      expect(refusals[0]).toMatchObject({ refused: { nul_byte: 2, blank: 1 } });
    });
  });

  describe("when the body names no trace id and the first span's own is empty", () => {
    /** @scenario "Each refused request is logged once with its counts by reason" */
    it("still logs one line counting every span's reason", () => {
      const spans = [
        span({ spanId: "span-1", traceId: "" }),
        span({ spanId: "span-2", traceId: "a\u0000b" }),
      ];

      expectRefusedAtWarn(resolveTraceId(spans, { projectId: "project_1", nullableTraceId: null }));
      expect(testLog.lines.findLine("warn", "trace id cannot name a trace")).toMatchObject({
        refused: { blank: 1, nul_byte: 1 },
      });
    });
  });
});

describe("given a body whose trace id is made of zeros", () => {
  /** @scenario "A collector trace id made of zeros is still accepted" */
  it("resolves it as the trace id, since a free-form id has no zero rule", () => {
    const spans = [span({ spanId: "span-1", traceId: "0" })];

    expect(resolveTraceId(spans, { projectId: "project_1", nullableTraceId: "0" })).toBe("0");
  });
});

describe("given a body whose spans inherit a long trace id", () => {
  it("judges the id once, not once per span", () => {
    const traceId = "t".repeat(1024 * 1024);
    const spans = Array.from({ length: 200 }, (_, index) =>
      span({ spanId: `span-${index}`, traceId }),
    );
    verdicts.calls = 0;

    expect(resolveTraceId(spans, { projectId: "project_1", nullableTraceId: traceId })).toBe(
      traceId,
    );
    expect(verdicts.calls).toBe(1);
  });
});
