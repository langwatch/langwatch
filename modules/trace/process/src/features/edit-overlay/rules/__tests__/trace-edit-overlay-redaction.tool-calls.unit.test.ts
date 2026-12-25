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
import { restoreWithheldEdits } from "../trace-edit-overlay-restore.rules.ts";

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
    /** @scenario "A corrected error is withheld" */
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
    /** @scenario "A corrected error is withheld" */
    it("withholds the error all the same", () => {
      const out = redactPatchForViewer({
        patch: errorPatch,
        protections: protectionsFor(hidden),
        toolCalls: { kind: "known", toolSpanIds: new Set(), rootIsToolCall: false },
      });

      expect(out.spans).toEqual([{ spanId: "llm-span", name: "answer" }]);
    });
  });

  describe("when a viewer who can see tool calls reads it", () => {
    /** @scenario "A corrected error is withheld" */
    it("returns the correction itself", () => {
      expect(
        redactPatchForViewer({
          patch: errorPatch,
          protections: protectionsFor(visible),
          toolCalls,
        }),
      ).toBe(errorPatch);
    });
  });
});

describe("given a correction to the trace's own input", () => {
  const tracePatch: TraceEditOverlayPatch = {
    version: 1,
    spans: [],
    deletedSpanIds: [],
    trace: { input: { value: "balance of acct 4471" } },
  };

  describe("when a viewer who cannot see tool calls reads it", () => {
    /** @scenario "A corrected tool call is withheld like a captured one" */
    it("reads the placeholder, since the edit names no span its text came from", () => {
      const out = redactPatchForViewer({
        patch: tracePatch,
        protections: protectionsFor(hidden),
        toolCalls,
      });

      expect(out.trace).toEqual({ input: { value: PLACEHOLDER } });
    });
  });

  describe("when a viewer who can see tool calls reads it", () => {
    /** @scenario "A corrected tool call is withheld like a captured one" */
    it("returns the correction itself", () => {
      expect(
        redactPatchForViewer({
          patch: tracePatch,
          protections: protectionsFor(visible),
          toolCalls,
        }),
      ).toBe(tracePatch);
    });
  });
});

describe("given a correction that gives a span a tool call's id or its tool's name", () => {
  const patchWith = (params: Record<string, unknown>): TraceEditOverlayPatch => ({
    version: 1,
    spans: [
      { spanId: "llm-span", name: "answer", input: { type: "text", value: "acct 4471" }, params },
    ],
    deletedSpanIds: [],
  });
  const spellings = [
    { spelling: "nested", params: { gen_ai: { tool: { call: { id: "c1" } } } } },
    { spelling: "dotted", params: { "gen_ai.tool.call.id": "c1" } },
    { spelling: "bare", params: { tool_call_id: "c1" } },
    { spelling: "tool name", params: { tool: { name: "lookup" } } },
    { spelling: "MCP method", params: { "mcp.method.name": "tools/call" } },
    { spelling: "never-seen vendor", params: { "acme.tool.name": "neverSeen" } },
  ];

  describe("when a viewer who cannot see tool calls reads it", () => {
    /** @scenario "A corrected span tied to a tool call by any of its attributes is withheld" */
    it.each(spellings)("withholds the corrected content for a $spelling key", ({ params }) => {
      const out = redactPatchForViewer({
        patch: patchWith(params),
        protections: protectionsFor(hidden),
        toolCalls,
      });

      expect(out.spans).toEqual([{ spanId: "llm-span", name: "answer" }]);
    });
  });

  describe("when a viewer who can see tool calls reads it", () => {
    /** @scenario "A corrected span tied to a tool call by any of its attributes is withheld" */
    it.each(spellings)("returns the correction itself for a $spelling key", ({ params }) => {
      const saved = patchWith(params);

      expect(
        redactPatchForViewer({ patch: saved, protections: protectionsFor(visible), toolCalls }),
      ).toBe(saved);
    });
  });
});

describe("given a correction to trace metadata with a tool's arguments, result and error", () => {
  const stored: TraceEditOverlayPatch = {
    version: 1,
    spans: [],
    deletedSpanIds: [],
    trace: {
      metadata: {
        plan: "pro",
        labels: ["billing"],
        tool_input: "acct 4471",
        error: "lookup failed: acct 4471",
        history: CONVERSATION,
      },
    },
  };

  describe("when a viewer who cannot see tool calls reads it", () => {
    /** @scenario "Tool content in corrected trace metadata is hidden like captured metadata" */
    it.each([
      { read: "knows the tool spans", facts: toolCalls },
      { read: "cannot tell the tool spans", facts: undefined },
    ])("hides them and every custom field when the read $read", ({ facts }) => {
      const out = redactPatchForViewer({
        patch: stored,
        protections: protectionsFor(hidden),
        toolCalls: facts,
      });

      expect(out.trace?.metadata).toEqual({
        plan: PLACEHOLDER,
        labels: ["billing"],
        tool_input: PLACEHOLDER,
        error: PLACEHOLDER,
        history: PLACEHOLDER,
      });
    });
  });

  describe("when a viewer who can see tool calls reads it", () => {
    /** @scenario "Tool content in corrected trace metadata is hidden like captured metadata" */
    it("returns the correction unchanged", () => {
      expect(
        redactPatchForViewer({ patch: stored, protections: protectionsFor(visible), toolCalls }),
      ).toBe(stored);
    });
  });

  describe("when a viewer who cannot see tool calls saves an edit to another key", () => {
    /** @scenario "A saved correction keeps the metadata edits the saver was never shown" */
    it("keeps their edit and the stored tool values, never a placeholder", () => {
      const view = { protections: protectionsFor(hidden), toolCalls };
      const readable = redactPatchForViewer({ patch: stored, ...view });

      const saved = restoreWithheldEdits({
        incoming: {
          ...readable,
          trace: { metadata: { ...readable.trace?.metadata, labels: ["billing", "urgent"] } },
        },
        stored,
        ...view,
      });

      expect(saved.trace?.metadata).toEqual({
        ...stored.trace?.metadata,
        labels: ["billing", "urgent"],
      });
    });

    /** @scenario "A second save keeps every edit sent beside a hidden stored value" */
    it("stores the value they typed over a hidden key", () => {
      const view = { protections: protectionsFor(hidden), toolCalls };
      const readable = redactPatchForViewer({ patch: stored, ...view });

      const saved = restoreWithheldEdits({
        incoming: {
          ...readable,
          trace: { metadata: { ...readable.trace?.metadata, plan: "basic" } },
        },
        stored,
        ...view,
      });

      expect(saved.trace?.metadata).toEqual({ ...stored.trace?.metadata, plan: "basic" });
    });
  });
});

describe("given a viewer who cannot see tool calls saving over a corrected tool turn", () => {
  const view = { protections: protectionsFor(hidden), toolCalls };
  const readable = redactPatchForViewer({ patch, ...view });
  const shownLlm = readable.spans.find((span) => span.spanId === "llm-span")!;
  const refusalOf = (incoming: TraceEditOverlayPatch) => {
    try {
      restoreWithheldEdits({ incoming, stored: patch, ...view });
      return null;
    } catch (error) {
      return error;
    }
  };

  /** @scenario "A second save keeps every edit sent beside a hidden stored value" */
  it("keeps the stored conversation when it is sent back as shown", () => {
    const saved = restoreWithheldEdits({ incoming: readable, stored: patch, ...view });

    expect(saved.spans.find((span) => span.spanId === "llm-span")?.input).toEqual(
      patch.spans[1]?.input,
    );
  });

  /** @scenario "A second save keeps every edit sent beside a hidden stored value" */
  it.each<[string, TraceEditOverlayPatch["spans"][number], string]>([
    [
      "a tool span's output",
      { spanId: "tool-span", output: { type: "text", value: "0" } },
      "output",
    ],
    ["a changed conversation", { ...shownLlm, input: { type: "text", value: "mine" } }, "input"],
  ])("refuses %s typed over what was hidden, naming only the field", (_case, span, field) => {
    const refusal = refusalOf({ ...readable, spans: [span] });

    expect(refusal).toMatchObject({ code: "trace_edit_hidden_value_unclear", meta: { field } });
    expect(JSON.stringify(refusal)).not.toMatch(/9120|4471/);
  });
});

describe("given a correction holding tool data shaped like a chat message", () => {
  const forged = { role: "user", content: "acct 4471" };
  const saved = {
    version: 1,
    spans: [
      {
        spanId: "llm-span",
        input: { type: "json", value: { tool_input: forged } },
        output: { type: "text", value: JSON.stringify({ tool_result: forged }) },
        params: { app: { last_call: forged }, history: JSON.stringify([forged]) },
      },
    ],
    deletedSpanIds: [],
    trace: { metadata: { last_call: forged } },
  } as TraceEditOverlayPatch;

  /** @scenario "Tool data shaped like a chat message is hidden" */
  it("hides it from a viewer who cannot see tool calls", () => {
    const out = redactPatchForViewer({
      patch: saved,
      protections: protectionsFor(hidden),
      toolCalls,
    });

    expect(out.spans).toHaveLength(1);
    expect(JSON.stringify(out)).not.toContain("4471");
  });

  /** @scenario "Tool data shaped like a chat message is hidden" */
  it("returns the correction itself to a viewer who can see tool calls", () => {
    expect(
      redactPatchForViewer({ patch: saved, protections: protectionsFor(visible), toolCalls }),
    ).toBe(saved);
  });
});
