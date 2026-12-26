/**
 * Spans the coding-agent log join changed pass the content rules again; the plan window's preview
 * is cut neither from what the join added nor twice from what it left alone.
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

const PLACEHOLDER = "[REDACTED] (visible to Admins)";
const visible = { canSee: true, restrictVisibleTo: null };
const toolsHidden: Protections = {
  ...protections,
  contentCategories: {
    input: visible,
    output: visible,
    system: visible,
    tools: { canSee: false, restrictVisibleTo: "Admins" },
  },
};

describe("given a span past the visibility window, already protected once", () => {
  describe("when the log join adds its input and leaves its output alone", () => {
    const readAgain = ({ input, viewer }: { input: Span["input"]; viewer: Protections }) => {
      const [once] = protectSpans({ spans: [oldSpan()], protections: viewer, spanProtection });
      const joined = { ...once!, input } as Span;
      const [again] = protectEnrichedSpans({
        spans: [joined],
        original: [once!],
        protections: viewer,
        spanProtection,
      });

      return { once: once!, joined, again: again! };
    };

    /** @scenario "Content joined from coding-agent logs is not cut to the plan's preview" */
    it("reads as joined when no rule hides anything, its teaser not cut again", () => {
      const input: Span["input"] = { type: "text", value: "y".repeat(3_000) };
      const { once, joined, again } = readAgain({ input, viewer: protections });

      expect(once.output).not.toEqual(oldSpan().output);
      expect(again).toEqual(joined);
    });

    /** @scenario "Content joined from coding-agent logs passes the same protections" */
    it("still hides the added input's tool result from a viewer who cannot see tool calls", () => {
      const input: Span["input"] = {
        type: "chat_messages",
        value: [
          { role: "user", content: "y".repeat(3_000) },
          { role: "tool", content: "balance 4471" },
        ],
      };

      expect(readAgain({ input, viewer: toolsHidden }).again.input?.value).toEqual([
        { role: "user", content: "y".repeat(3_000) },
        { role: "tool", content: PLACEHOLDER },
      ]);
    });

    /** @scenario "Content joined from coding-agent logs passes the same protections" */
    it("still hides the added input from a viewer who cannot see captured input", () => {
      const input: Span["input"] = { type: "text", value: "the private repo" };
      const viewer = { ...protections, canSeeCapturedInput: false };

      expect(readAgain({ input, viewer }).again.input?.value).toBe("[REDACTED]");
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
