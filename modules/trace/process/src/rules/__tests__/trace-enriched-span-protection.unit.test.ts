/**
 * Spans the coding-agent log join changed are protected again; content it left alone keeps the
 * protection it already had, so a visibility-window teaser is not cut twice.
 * @see modules/trace/specs/trace-viewer-protection.feature
 */
import type { Protections, Span } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { traceReadMapperPorts } from "../trace-read-mapper-ports.rules.ts";
import { protectEnrichedSpans, protectSpans } from "../trace-read-mappers.rules.ts";

const spanProtection = traceReadMapperPorts.spanProtection;
const protections: Protections = {
  canSeeCosts: true,
  canSeeCapturedInput: true,
  canSeeCapturedOutput: true,
  visibilityCutoffMs: 10_000,
};

function oldSpan(): Span {
  return {
    span_id: "llm-span",
    trace_id: "trace-1",
    type: "llm",
    output: { type: "text", value: "x".repeat(3_000) },
    timestamps: { started_at: 1_000, finished_at: 2_000 },
  } as Span;
}

describe("given a span past the visibility window, already protected once", () => {
  describe("when the log join adds its input and leaves its output alone", () => {
    /** @scenario "Hidden tool calls are redacted on the tool-call span" */
    it("keeps the output's existing teaser and protects the added input", () => {
      const [once] = protectSpans({ spans: [oldSpan()], protections, spanProtection });
      const joined = { ...once!, input: { type: "text", value: "y".repeat(3_000) } } as Span;

      const [again] = protectEnrichedSpans({
        spans: [joined],
        original: [once!],
        protections,
        spanProtection,
      });

      expect(again!.output).toEqual(once!.output);
      expect(JSON.stringify(again!.input?.value).length).toBeLessThan(3_000);
    });
  });

  describe("when the log join leaves the span unchanged", () => {
    /** @scenario "Hidden tool calls are redacted on the tool-call span" */
    it("returns the span as it was", () => {
      const [once] = protectSpans({ spans: [oldSpan()], protections, spanProtection });
      const original = [once!];

      expect(
        protectEnrichedSpans({ spans: [once!], original, protections, spanProtection })[0],
      ).toBe(once);
    });
  });
});
