import type { Protections } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import type { StoredTraceSpan } from "../../../../repositories/span-storage.repository.ts";
import {
  type PromptStudioSpanRow,
  promptStudioRowFromStoredSpan,
  derivePromptStudioSpan,
} from "../trace-legacy-prompt-studio-span.rules.ts";

function row({
  spanId,
  parentSpanId = null,
  startTime,
  attributes = {},
}: {
  spanId: string;
  parentSpanId?: string | null;
  startTime: number;
  attributes?: Record<string, unknown>;
}): PromptStudioSpanRow {
  return {
    SpanId: spanId,
    TraceId: "trace-1",
    ParentSpanId: parentSpanId,
    SpanName: spanId,
    SpanAttributes: attributes,
    StartTime: startTime,
    EndTime: startTime + 10,
    DurationMs: 10,
    StatusCode: 1,
    StatusMessage: null,
  };
}

const llm = { "langwatch.span.type": "llm" };

/** A viewer who may read the whole conversation; the gate is covered by the spans transport. */
const VISIBLE: Protections = { canSeeCapturedInput: true, canSeeCapturedOutput: true };

describe("derivePromptStudioSpan()", () => {
  describe("when the requested span is not in the trace", () => {
    it("returns undefined", () => {
      expect(
        derivePromptStudioSpan({
          protections: VISIBLE,
          rows: [row({ spanId: "a", startTime: 1, attributes: llm })],
          spanId: "missing",
        }),
      ).toBeUndefined();
    });
  });

  describe("when the requested span is not an llm span", () => {
    it("loads its closest descendant llm before a later sibling", () => {
      const result = derivePromptStudioSpan({
        protections: VISIBLE,
        rows: [
          row({ spanId: "root", startTime: 0 }),
          row({ spanId: "compile", parentSpanId: "root", startTime: 1 }),
          row({
            spanId: "sibling-llm",
            parentSpanId: "root",
            startTime: 2,
            attributes: llm,
          }),
          row({ spanId: "wrapper", parentSpanId: "compile", startTime: 3 }),
          row({
            spanId: "child-llm",
            parentSpanId: "wrapper",
            startTime: 4,
            attributes: llm,
          }),
        ],
        spanId: "compile",
      });

      expect(result?.spanId).toBe("child-llm");
    });

    it("skips a sibling llm that started before it and falls back to the earliest llm", () => {
      const result = derivePromptStudioSpan({
        protections: VISIBLE,
        rows: [
          row({ spanId: "earlier-llm", startTime: 1, attributes: llm }),
          row({ spanId: "compile", startTime: 5 }),
          row({
            spanId: "nested-llm",
            parentSpanId: "earlier-llm",
            startTime: 2,
            attributes: llm,
          }),
        ],
        spanId: "compile",
      });

      expect(result?.spanId).toBe("earlier-llm");
    });
  });

  describe("when the llm span carries no prompt reference", () => {
    it("takes the reference from the span that compiled the prompt before it", () => {
      const result = derivePromptStudioSpan({
        protections: VISIBLE,
        rows: [
          row({ spanId: "root", startTime: 0 }),
          row({
            spanId: "compile",
            parentSpanId: "root",
            startTime: 1,
            attributes: {
              "langwatch.prompt.handle": "pizza-prompt",
              "langwatch.prompt.version.number": "3",
            },
          }),
          row({
            spanId: "call",
            parentSpanId: "root",
            startTime: 2,
            attributes: { ...llm, "gen_ai.request.model": "gpt-5-mini" },
          }),
        ],
        spanId: "call",
      });

      expect(result?.llmConfig.model).toBe("gpt-5-mini");
      expect(result?.promptHandle).toBe("pizza-prompt");
    });
  });
});

describe("given a rule on an attribute the playground loads", () => {
  const open = (...patterns: string[]) =>
    derivePromptStudioSpan({
      protections: {
        ...VISIBLE,
        hiddenAttributes: patterns.map((pattern) => ({ pattern, visibleTo: "Admins" })),
      },
      rows: [
        row({ spanId: "root", startTime: 0 }),
        row({
          spanId: "compile",
          parentSpanId: "root",
          startTime: 1,
          attributes: {
            "langwatch.prompt.handle": "pizza-prompt",
            "langwatch.prompt.version.number": "3",
          },
        }),
        row({
          spanId: "call",
          parentSpanId: "root",
          startTime: 2,
          attributes: {
            ...llm,
            "gen_ai.request.model": "model-1",
            "gen_ai.system": "acme-ai",
          },
        }),
      ],
      spanId: "call",
    });

  /** @scenario "The prompt playground opens a span without its restricted attributes" */
  it("leaves out the model, the vendor and the prompt, each by its own rule", () => {
    expect(open("metadata.model")?.llmConfig.model).not.toBe("model-1");
    expect(open("metadata.model")?.promptHandle).toBe("pizza-prompt");
    expect(JSON.stringify(open("gen_ai.system"))).not.toContain("acme-ai");
    expect(open("langwatch.prompt.*")?.promptHandle ?? null).toBeNull();
    expect(open("langwatch.prompt.*")?.llmConfig.model).toBe("model-1");
  });
});

describe("promptStudioRowFromStoredSpan()", () => {
  describe("when the stored attributes hold number-like strings", () => {
    const stored: StoredTraceSpan = {
      spanId: "llm-1",
      traceId: "trace-1",
      parentSpanId: null,
      name: "llm",
      spanAttributes: {
        "langwatch.span.type": "llm",
        "gen_ai.request.seed": "0042",
        "gen_ai.request.temperature": "1.50",
        "custom.flag": "true",
        "custom.json": '{ "a": 1 }',
      },
      startTimeUnixMs: 1,
      endTimeUnixMs: 11,
      durationMs: 10,
      statusCode: 1,
      statusMessage: null,
    };

    it("keeps every stored string unchanged", () => {
      expect(promptStudioRowFromStoredSpan(stored).SpanAttributes).toEqual({
        "langwatch.span.type": "llm",
        "gen_ai.request.seed": "0042",
        "gen_ai.request.temperature": "1.50",
        "custom.flag": "true",
        "custom.json": '{ "a": 1 }',
      });
    });

    it("hands the stored strings on to the llm config", () => {
      const result = derivePromptStudioSpan({
        protections: VISIBLE,
        rows: [promptStudioRowFromStoredSpan(stored)],
        spanId: "llm-1",
      });

      expect(result?.llmConfig.seed).toBe("0042");
      expect(result?.llmConfig.temperature).toBe("1.50");
    });
  });
});
