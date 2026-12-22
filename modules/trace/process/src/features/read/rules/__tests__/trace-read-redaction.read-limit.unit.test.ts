/**
 * A read that came back as full as it can may have left a tool call out, so an error in it may be
 * that tool's. @see modules/trace/specs/trace-viewer-protection.feature
 */
import type { Protections, Span, Trace } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { MAX_DERIVATION_SPANS } from "../../../../repositories/span-storage.repository.ts";
import { traceReadMapperPorts } from "../../../../rules/trace-read-mapper-ports.rules.ts";
import { mapSpansToDetailDtos } from "../../../../rules/trace-read-mappers.rules.ts";
import { MAX_SPANS_PER_TRACE } from "../../../legacy/repositories/trace-legacy-read.repository.ts";
import { applyTraceProtections, traceToolCallFacts } from "../trace-read-redaction.rules.ts";

const PLACEHOLDER = "[REDACTED] (visible to Admins)";
const ERROR_TEXT = "acct 4471 missing";
const VISIBLE = { canSee: true, restrictVisibleTo: null };

function viewer({ seesTools }: { seesTools: boolean }): Protections {
  return {
    canSeeCapturedInput: true,
    canSeeCapturedOutput: true,
    contentCategories: {
      input: VISIBLE,
      output: VISIBLE,
      system: VISIBLE,
      tools: { canSee: seesTools, restrictVisibleTo: "Admins" },
    },
  };
}

/** Spans as one read returned them, earliest first: a failed parent, and no tool call. */
function spansRead(count: number): Span[] {
  return Array.from({ length: count }, (_, index): Span => ({
    span_id: `span-${index}`,
    trace_id: "trace-1",
    type: "span",
    timestamps: { started_at: index, finished_at: index + 1 },
    ...(index === 0
      ? {
          error: { has_error: true, message: ERROR_TEXT, stacktrace: [`at ${ERROR_TEXT}`] },
          params: { exception: { message: ERROR_TEXT } },
        }
      : {}),
  }));
}

function legacyTrace(count: number): Trace {
  return {
    trace_id: "trace-1",
    project_id: "project-1",
    metadata: {},
    timestamps: { started_at: 1_000, inserted_at: 2_000, updated_at: 2_000 },
    error: { has_error: true, message: ERROR_TEXT, stacktrace: [] },
    spans: spansRead(count),
  };
}

describe("given a read of a trace's spans that returned no tool call", () => {
  describe.each([
    ["hit its limit, for a viewer who cannot see tool calls", 0, false, PLACEHOLDER],
    ["stayed below its limit, for the same viewer", 1, false, ERROR_TEXT],
    ["hit its limit, for a viewer who can see tool calls", 0, true, ERROR_TEXT],
  ])("when the read %s", (_read, below, seesTools, shown) => {
    const protections = viewer({ seesTools });

    /** @scenario "A tool's error repeated by the spans above it is hidden" */
    it("reads the parent's error text as that allows in the full-span and transcript reads", () => {
      const [parent] = mapSpansToDetailDtos({
        spans: spansRead(MAX_DERIVATION_SPANS - below),
        protections,
        ports: traceReadMapperPorts,
      });

      expect(parent?.error?.message).toBe(shown);
      expect(parent?.params).toEqual({ exception: { message: shown } });
    });

    /** @scenario "A tool's error repeated by the spans above it is hidden" */
    it("reads the parent's and the trace's error text as that allows in the legacy read", () => {
      const trace = applyTraceProtections(legacyTrace(MAX_SPANS_PER_TRACE - below), protections);

      expect(trace.error?.message).toBe(shown);
      expect(trace.spans?.[0]?.error?.message).toBe(shown);
      expect(trace.spans?.[0]?.params).toEqual({ exception: { message: shown } });
    });
  });

  describe("when a correction asks which of its spans are tool calls", () => {
    /** @scenario "A corrected error that may repeat a tool's is withheld" */
    it.each([
      ["cannot say after a full read", 0, "unknown"],
      ["can say after a read below its limit", 1, "known"],
    ])("%s", (_answer, below, kind) => {
      expect(traceToolCallFacts(legacyTrace(MAX_SPANS_PER_TRACE - below)).kind).toBe(kind);
    });
  });
});
