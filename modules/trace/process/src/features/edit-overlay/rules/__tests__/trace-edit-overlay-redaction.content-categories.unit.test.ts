/**
 * Corrected span attributes read with the same output and system protections as captured ones.
 * @see modules/trace/specs/trace-viewer-protection.feature
 */
import type {
  CategoryVisibility,
  Protections,
  Span,
  TraceEditOverlayPatch,
} from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { applySpanProtections } from "../../../read/rules/trace-read-redaction.rules.ts";
import { redactPatchForViewer } from "../trace-edit-overlay-redaction.rules.ts";

const visible: CategoryVisibility = { canSee: true, restrictVisibleTo: null };
const hidden: CategoryVisibility = { canSee: false, restrictVisibleTo: "Admins" };
const PLACEHOLDER = "[REDACTED] (visible to Admins)";

const FULL: Protections = {
  canSeeCosts: true,
  canSeeCapturedInput: true,
  canSeeCapturedOutput: true,
  contentCategories: { input: visible, output: visible, system: visible, tools: visible },
};
const OUTPUT_HIDDEN: Protections = {
  ...FULL,
  canSeeCapturedOutput: false,
  capturedOutputVisibleTo: "Admins",
  contentCategories: { input: visible, output: hidden, system: visible, tools: visible },
};
const SYSTEM_HIDDEN: Protections = {
  ...FULL,
  contentCategories: { input: visible, output: visible, system: hidden, tools: visible },
};

const QUESTION = [{ role: "user", content: "Which plan suits me?" }];
const PARAMS = {
  gen_ai: {
    request: { model: "gpt-5", temperature: 0.2 },
    system_instructions: "Corrected system prompt",
    input: { messages: QUESTION },
    output: { messages: [{ role: "assistant", content: "Corrected answer" }] },
  },
  "langwatch.output": "Corrected flat answer",
};
const patch: TraceEditOverlayPatch = {
  version: 1,
  spans: [{ spanId: "span-1", name: "renamed", params: PARAMS }],
  deletedSpanIds: [],
} as TraceEditOverlayPatch;

const correctedParams = (protections: Protections) =>
  redactPatchForViewer({ patch, protections }).spans[0]?.params;

const capturedParams = (protections: Protections) =>
  applySpanProtections({
    span: {
      trace_id: "trace-1",
      span_id: "span-1",
      parent_id: null,
      type: "llm",
      name: "captured",
      timestamps: { started_at: 1_000, finished_at: 2_000 },
      params: PARAMS,
    } as Span,
    protections,
    redactions: new Set(),
  }).params;

describe("given a viewer who may read captured input but not output", () => {
  describe("when they read a correction to a span's attributes", () => {
    /** @scenario "Corrected attributes hide output and system text as captured ones do" */
    it("reads each corrected output attribute as the placeholder and keeps the others", () => {
      expect(correctedParams(OUTPUT_HIDDEN)).toEqual({
        gen_ai: {
          request: { model: "gpt-5", temperature: 0.2 },
          system_instructions: "Corrected system prompt",
          input: { messages: QUESTION },
          output: { messages: PLACEHOLDER },
        },
        "langwatch.output": PLACEHOLDER,
      });
    });
  });
});

describe("given a viewer who may read everything but the system prompt", () => {
  describe("when they read a correction to a span's attributes", () => {
    /** @scenario "Corrected attributes hide output and system text as captured ones do" */
    it("reads the corrected system prompt as the placeholder and keeps the others", () => {
      expect(correctedParams(SYSTEM_HIDDEN)).toEqual({
        ...PARAMS,
        gen_ai: { ...PARAMS.gen_ai, system_instructions: PLACEHOLDER },
      });
    });
  });
});

describe.each<[string, Protections]>([
  ["may not read output", OUTPUT_HIDDEN],
  ["may not read the system prompt", SYSTEM_HIDDEN],
  ["may read everything", FULL],
])("given a viewer who %s", (_name, protections) => {
  describe("when the same attributes are captured on one span and corrected on another", () => {
    /** @scenario "Corrected attributes hide output and system text as captured ones do" */
    it("reads the corrected attributes exactly as the captured ones", () => {
      expect(correctedParams(protections)).toEqual(capturedParams(protections));
    });
  });
});

describe("given a viewer who may read everything", () => {
  describe("when they read a correction holding output and system attributes", () => {
    /** @scenario "Corrected attributes hide output and system text as captured ones do" */
    it("hands back the very same correction", () => {
      expect(redactPatchForViewer({ patch, protections: FULL })).toBe(patch);
    });
  });
});

describe("given hidden output that already holds a redaction marker", () => {
  const MASKED = "[REDACTED] wants a refund";
  const marked = {
    version: 1,
    spans: [
      {
        spanId: "span-1",
        params: {
          app: { copy: MASKED, quote: `Said: ${MASKED}`, note: `Shown as ${PLACEHOLDER}` },
        },
      },
    ],
    deletedSpanIds: [],
  } as TraceEditOverlayPatch;
  const read = (capturedText: ReadonlySet<string>) =>
    redactPatchForViewer({ patch: marked, protections: OUTPUT_HIDDEN, capturedText });

  describe("when a viewer who may not read output reads the correction", () => {
    /** @scenario "A copy of hidden text in a correction is hidden too" */
    it("reads each copy of partly masked text as redacted", () => {
      expect(read(new Set([MASKED])).spans[0]?.params).toEqual({
        app: { copy: "[REDACTED]", quote: "[REDACTED]", note: `Shown as ${PLACEHOLDER}` },
      });
    });

    /** @scenario "A copy of hidden text in a correction is hidden too" */
    it("does not look for a text that is a whole placeholder", () => {
      expect(read(new Set(["[REDACTED]", PLACEHOLDER]))).toBe(marked);
    });
  });
});

describe("given a corrected span that repeats output text under attributes of its own", () => {
  const CAPTURED = "Captured answer";
  const repeating = {
    version: 1,
    trace: { input: { value: "Asked after: Corrected answer" } },
    spans: [
      {
        spanId: "span-1",
        input: { type: "text", value: "Asked after: Corrected answer" },
        error: { has_error: true, message: "Refused: Captured answer", stacktrace: [] },
        params: {
          gen_ai: {
            request: { model: "gpt-5" },
            output: { messages: [{ role: "assistant", content: "Corrected answer" }] },
          },
          "gen_ai.completion.0.content": "Corrected flat answer",
          app: {
            captured: "Said: Captured answer",
            corrected: "Corrected answer",
            flat: "Corrected flat answer",
            json: '{"said": "Captured answer", "count": 1}',
            own: '{"count": 1}',
            role: "assistant",
          },
        },
      },
    ],
    deletedSpanIds: [],
  } as TraceEditOverlayPatch;
  const read = (protections: Protections) =>
    redactPatchForViewer({
      patch: repeating,
      protections,
      capturedText: new Set([CAPTURED]),
    });

  describe("when a viewer who may not read output reads the correction", () => {
    /** @scenario "A copy of hidden text in a correction is hidden too" */
    it("reads each copy as redacted and every other attribute as saved", () => {
      expect(read(OUTPUT_HIDDEN).spans[0]?.params).toEqual({
        gen_ai: { request: { model: "gpt-5" }, output: { messages: PLACEHOLDER } },
        "gen_ai.completion.0.content": PLACEHOLDER,
        app: {
          captured: "[REDACTED]",
          corrected: "[REDACTED]",
          flat: "[REDACTED]",
          json: '{"said":"[REDACTED]","count":1}',
          own: '{"count": 1}',
          role: "assistant",
        },
      });
    });

    /** @scenario "A copy of hidden text in a correction is hidden too" */
    it("reads the copies in the corrected input and error as redacted", () => {
      const { trace, spans } = read(OUTPUT_HIDDEN);

      expect(trace?.input).toEqual({ value: "[REDACTED]" });
      expect(spans[0]?.input).toEqual({ type: "text", value: "[REDACTED]" });
      expect(spans[0]?.error?.message).toBe("[REDACTED]");
    });
  });

  describe("when a viewer who may read everything reads it", () => {
    /** @scenario "A copy of hidden text in a correction is hidden too" */
    it("hands back the very same correction", () => {
      expect(read(FULL)).toBe(repeating);
    });
  });
});

describe("given a corrected input or output that may hold a system message", () => {
  const SYSTEM = { role: "system", content: "Corrected system prompt" };
  const CONVERSATION = [SYSTEM, ...QUESTION];
  const REPLY = { type: "text", value: "Corrected answer" };
  const spanWith = (edits: Record<string, unknown>) =>
    ({
      version: 1,
      spans: [{ spanId: "span-1", name: "renamed", ...edits }],
      deletedSpanIds: [],
    }) as TraceEditOverlayPatch;
  const read = (saved: TraceEditOverlayPatch, protections: Protections) =>
    redactPatchForViewer({ patch: saved, protections });

  describe.each<[string, unknown]>([
    ["messages", { type: "chat_messages", value: CONVERSATION }],
    [
      "a developer message",
      { type: "chat_messages", value: [{ ...SYSTEM, role: "developer" }, ...QUESTION] },
    ],
    ["messages inside an object", { type: "json", value: { request: { messages: CONVERSATION } } }],
    ["JSON text", { type: "text", value: JSON.stringify(CONVERSATION) }],
    ["JSON text inside an object", { type: "json", value: { body: JSON.stringify(CONVERSATION) } }],
  ])("when it holds one as %s", (_shape, held) => {
    /** @scenario "A corrected input or output holding a system message is withheld" */
    it("withholds that value alone from a viewer who may not read the system prompt", () => {
      expect(read(spanWith({ input: held, output: REPLY }), SYSTEM_HIDDEN)).toEqual(
        spanWith({ output: REPLY }),
      );
      expect(read(spanWith({ input: REPLY, output: held }), SYSTEM_HIDDEN)).toEqual(
        spanWith({ input: REPLY }),
      );
    });

    /** @scenario "A corrected input or output holding a system message is withheld" */
    it("hands the very same correction to a viewer who may read everything", () => {
      const saved = spanWith({ input: held, output: held });

      expect(read(saved, FULL)).toBe(saved);
    });
  });

  describe("when the trace's own input or output holds one as JSON text", () => {
    const held = { value: JSON.stringify(CONVERSATION) };
    const reply = { value: "Corrected answer" };
    const saved = (trace: TraceEditOverlayPatch["trace"]) => ({ ...spanWith({}), trace });

    /** @scenario "A corrected input or output holding a system message is withheld" */
    it("withholds that value alone", () => {
      expect(read(saved({ input: held, output: reply }), SYSTEM_HIDDEN).trace).toEqual({
        output: reply,
      });
      expect(read(saved({ input: reply, output: held }), SYSTEM_HIDDEN).trace).toEqual({
        input: reply,
      });
    });

    /** @scenario "A corrected input or output holding a system message is withheld" */
    it("hands the very same correction to a viewer who may read everything", () => {
      const correction = saved({ input: held, output: held });

      expect(read(correction, FULL)).toBe(correction);
    });
  });

  describe("when it holds none", () => {
    /** @scenario "A corrected input or output holding a system message is withheld" */
    it("hands back the very same correction", () => {
      const saved = {
        ...spanWith({
          input: { type: "chat_messages", value: QUESTION },
          output: { type: "text", value: "The system role is not used here" },
        }),
        trace: { input: { value: JSON.stringify(QUESTION) } },
      };

      expect(read(saved, SYSTEM_HIDDEN)).toBe(saved);
    });
  });
});

/** Deeper than a recursive walk can go, whatever stack the test runs on. */
const LEVELS = 50_000;
const nested = (value: unknown): Record<string, unknown> => {
  let node: unknown = value;
  for (let level = 0; level < LEVELS; level++) node = { part: node };
  return node as Record<string, unknown>;
};

describe("given a correction nested far deeper than a read looks into", () => {
  const SECRET = "Only admins may read this";
  const readParams = (protections: Protections, params: Record<string, unknown>) =>
    redactPatchForViewer({
      patch: {
        version: 1,
        spans: [{ spanId: "span-1", name: "renamed", params }],
        deletedSpanIds: [],
      },
      protections,
    }).spans[0];

  describe("when a viewer who may not read output reads it", () => {
    /** @scenario "A very deeply nested correction still reads, its deepest part hidden" */
    it.each([
      ["as records", nested(SECRET)],
      ["as text", `${'{"part":'.repeat(LEVELS)}"${SECRET}"${"}".repeat(LEVELS)}`],
    ])("hides the output held %s and each copy of it", (_shape, output) => {
      const span = readParams(OUTPUT_HIDDEN, {
        "gen_ai.completion": output,
        "app.copy": `They said: ${SECRET}`,
        "app.deep_copy": nested(SECRET),
        "app.kept": "plain",
      });

      expect(span?.name).toBe("renamed");
      expect(span?.params).toMatchObject({
        "gen_ai.completion": PLACEHOLDER,
        "app.copy": "[REDACTED]",
        "app.kept": "plain",
      });
      expect(JSON.stringify(span)).not.toContain(SECRET);
    });
  });

  describe("when part of it is hidden from the viewer by another rule", () => {
    /** @scenario "A very deeply nested correction still reads, its deepest part hidden" */
    it.each<[string, Protections, unknown]>([
      ["the system prompt", SYSTEM_HIDDEN, { role: "system", content: SECRET }],
      [
        "an attribute",
        { ...FULL, hiddenAttributes: [{ pattern: "*.secret", visibleTo: "Admins" }] },
        { secret: SECRET },
      ],
    ])("hides %s and keeps the other values", (_rule, protections, hiddenValue) => {
      const span = readParams(protections, {
        "app.deep": nested(hiddenValue),
        "app.kept": "plain",
      });

      expect(span?.params).toMatchObject({ "app.kept": "plain" });
      expect(JSON.stringify(span)).not.toContain(SECRET);
    });
  });

  describe("when a viewer who may read everything reads it", () => {
    /** @scenario "A very deeply nested correction still reads, its deepest part hidden" */
    it("reads it as saved", () => {
      const params = { "gen_ai.completion": nested(SECRET) };

      expect(readParams(FULL, params)?.params).toBe(params);
    });
  });
});
