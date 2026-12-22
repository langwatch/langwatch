/**
 * A correction to a tool call is withheld from a viewer the tools category is hidden from.
 * @see modules/trace/specs/trace-viewer-protection.feature
 */
import type {
  CategoryVisibility,
  Protections,
  TraceEditOverlayPatch,
} from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { redactPatchForViewer } from "../trace-edit-overlay-redaction.rules.ts";

const visible: CategoryVisibility = { canSee: true, restrictVisibleTo: null };
const hidden: CategoryVisibility = { canSee: false, restrictVisibleTo: "Admins" };
const PLACEHOLDER = "[REDACTED] (visible to Admins)";

function protectionsFor(tools: CategoryVisibility): Protections {
  return {
    canSeeCosts: true,
    canSeeCapturedInput: true,
    canSeeCapturedOutput: true,
    contentCategories: { input: visible, output: visible, system: visible, tools },
  };
}

const CONVERSATION = [{ role: "tool", tool_call_id: "c1", content: "9120" }];
const patch: TraceEditOverlayPatch = {
  version: 1,
  spans: [
    {
      spanId: "tool-span",
      name: "lookup",
      input: { type: "json", value: { account: 4471 } },
      output: { type: "text", value: "9120" },
    },
    {
      spanId: "llm-span",
      input: { type: "chat_messages", value: CONVERSATION },
      output: { type: "text", value: "Your balance is fine." },
    },
  ],
  deletedSpanIds: [],
} as TraceEditOverlayPatch;
const toolCalls = {
  kind: "known",
  toolSpanIds: new Set(["tool-span"]),
  rootIsToolCall: false,
} as const;

describe("given a viewer who can see input and output but not tool calls", () => {
  describe("when the correction edits a tool span and a model call's conversation", () => {
    /** @scenario "A corrected tool call is withheld like a captured one" */
    it("withholds the tool span's content and hides tool turns in the conversation", () => {
      const out = redactPatchForViewer({ patch, protections: protectionsFor(hidden), toolCalls });

      expect(out.spans).toEqual([
        { spanId: "tool-span", name: "lookup" },
        {
          spanId: "llm-span",
          input: {
            type: "chat_messages",
            value: [{ role: "tool", tool_call_id: "c1", content: PLACEHOLDER }],
          },
          output: { type: "text", value: "Your balance is fine." },
        },
      ]);
    });
  });

  describe("when the caller cannot say which spans are tool calls", () => {
    /** @scenario "A corrected tool call is withheld like a captured one" */
    it("withholds every corrected span content, keeping structural edits", () => {
      const out = redactPatchForViewer({ patch, protections: protectionsFor(hidden) });

      expect(out.spans).toEqual([{ spanId: "tool-span", name: "lookup" }]);
    });
  });
});

describe("given a viewer who can see tool calls", () => {
  describe("when the correction edits a tool span", () => {
    /** @scenario "Visible tool calls are left as captured" */
    it("returns the correction unchanged", () => {
      expect(redactPatchForViewer({ patch, protections: protectionsFor(visible) })).toBe(patch);
    });
  });
});

describe("given a viewer who cannot see tool calls and a correction with no tool turns", () => {
  describe("when the correction edits a model call's reply", () => {
    /** @scenario "A corrected tool call is withheld like a captured one" */
    it("returns the correction itself, so saving never mistakes it for withheld", () => {
      const replyOnly = {
        version: 1,
        spans: [{ spanId: "llm-span", output: { type: "text", value: "Fine." } }],
        deletedSpanIds: [],
      } as TraceEditOverlayPatch;

      expect(
        redactPatchForViewer({ patch: replyOnly, protections: protectionsFor(hidden), toolCalls }),
      ).toBe(replyOnly);
    });
  });
});

describe("given a correction that adds tool attributes to a span captured without them", () => {
  describe("when a viewer who cannot see tool calls reads it", () => {
    /** @scenario "A corrected tool call is withheld like a captured one" */
    it("withholds the corrected span content as a tool call's", () => {
      const out = redactPatchForViewer({
        patch: {
          version: 1,
          spans: [
            {
              spanId: "llm-span",
              params: { gen_ai: { tool: { call: { arguments: "acct 4471", result: "9120" } } } },
            },
          ],
          deletedSpanIds: [],
        } as TraceEditOverlayPatch,
        protections: protectionsFor(hidden),
        toolCalls,
      });

      expect(JSON.stringify(out)).not.toMatch(/4471|9120/);
    });
  });
});

describe("given a correction to the error of a model call", () => {
  const errorPatch = {
    version: 1,
    spans: [
      {
        spanId: "llm-span",
        name: "answer",
        error: { has_error: true, message: "lookup failed: acct 4471", stacktrace: [] },
      },
    ],
    deletedSpanIds: [],
  } as TraceEditOverlayPatch;

  describe("when a viewer who cannot see tool calls reads it in a trace with a tool call", () => {
    /** @scenario "A corrected error that may repeat a tool's is withheld" */
    it("withholds the error, keeping the corrected name", () => {
      const out = redactPatchForViewer({
        patch: errorPatch,
        protections: protectionsFor(hidden),
        toolCalls,
      });

      expect(out.spans).toEqual([{ spanId: "llm-span", name: "answer" }]);
    });
  });

  describe("when the trace has no tool call", () => {
    /** @scenario "A corrected error that may repeat a tool's is withheld" */
    it("returns the correction unchanged", () => {
      expect(
        redactPatchForViewer({
          patch: errorPatch,
          protections: protectionsFor(hidden),
          toolCalls: { kind: "known", toolSpanIds: new Set(), rootIsToolCall: false },
        }),
      ).toBe(errorPatch);
    });
  });
});
