/**
 * @vitest-environment node
 * Deleting a span saves even when a change typed on it can't be stored.
 */
import type {
  Protections,
  Span,
  TraceEditOverlayPatch,
  TraceEditSpanPatch,
} from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { withPlaceholdersResolved } from "../trace-edit-overlay-placeholder.rules.ts";
import { restoreWithheldEdits } from "../trace-edit-overlay-restore.rules.ts";

const SHOWN = "[REDACTED] (visible to admins)";
const QUESTION = "what is the refund policy for annual plans";

const span: Span = {
  span_id: "span-1",
  trace_id: "trace-1",
  type: "llm",
  timestamps: { started_at: 1_000, finished_at: 2_000 },
  input: { type: "text", value: QUESTION },
  params: { app: { prompt: QUESTION, tier: "gold" } },
};

/** The draft sends the hidden prompt back as the placeholder the saver was shown. */
function saveOf({
  deletedSpanIds,
  prompt = SHOWN,
}: {
  deletedSpanIds: string[];
  prompt?: string;
}): TraceEditOverlayPatch {
  return {
    version: 1,
    spans: [{ spanId: "span-1", params: { app: { prompt, tier: "silver" } } }],
    deletedSpanIds,
  };
}

function resolve({
  patch,
  stored = null,
  hidden = "app.prompt",
}: {
  patch: TraceEditOverlayPatch;
  stored?: TraceEditOverlayPatch | null;
  hidden?: string;
}) {
  return withPlaceholdersResolved({
    patch,
    stored,
    original: { spans: [span], metadata: {}, input: void 0, output: void 0 },
    hiddenAttributes: [{ pattern: hidden, visibleTo: "admins" }],
  });
}

describe("given an attribute change on a span beside a hidden attribute holding captured input", () => {
  describe("when the span is not deleted", () => {
    /** @scenario "Deleting a span saves even when a change typed on it can't be stored" */
    it("refuses the save, as before", () => {
      expect(() => resolve({ patch: saveOf({ deletedSpanIds: [] }) })).toThrow(
        expect.objectContaining({ code: "trace_edit_hidden_value_unclear" }),
      );
    });
  });

  describe("when the span is deleted", () => {
    /** @scenario "Deleting a span saves even when a change typed on it can't be stored" */
    it("saves the deletion and leaves the change out", () => {
      const result = resolve({ patch: saveOf({ deletedSpanIds: ["span-1"] }) });

      expect(result.deletedSpanIds).toEqual(["span-1"]);
      expect(result.spans).toEqual([]);
      expect(JSON.stringify(result)).not.toContain(QUESTION);
    });

    /** @scenario "Deleting a span saves even when a change typed on it can't be stored" */
    it("keeps the attributes the stored correction already holds", () => {
      const stored: TraceEditOverlayPatch = {
        version: 1,
        spans: [{ spanId: "span-1", name: "renamed", params: { app: { tier: "bronze" } } }],
        deletedSpanIds: [],
      };
      const patch = saveOf({ deletedSpanIds: ["span-1"] });
      patch.spans = [{ ...patch.spans[0]!, name: "renamed" }];

      const result = resolve({ patch, stored });

      expect(result.spans).toEqual([
        { spanId: "span-1", name: "renamed", params: { app: { tier: "bronze" } } },
      ]);
    });
  });
});

describe("given an attribute change on a deleted span that can be stored", () => {
  /** @scenario "Deleting a span saves even when a change typed on it can't be stored" */
  it("keeps the change beside the deletion", () => {
    const result = resolve({
      patch: saveOf({ deletedSpanIds: ["span-1"], prompt: QUESTION }),
      hidden: "nothing.hidden",
    });

    expect(result.spans).toEqual([
      { spanId: "span-1", params: { app: { prompt: QUESTION, tier: "silver" } } },
    ]);
  });
});

const TOOL_RESULT = "9120";
const visible = { canSee: true, restrictVisibleTo: null };
const TOOLS_BARRED: Protections = {
  canSeeCosts: true,
  canSeeCapturedInput: true,
  canSeeCapturedOutput: true,
  contentCategories: {
    input: visible,
    output: visible,
    system: visible,
    tools: { canSee: false, restrictVisibleTo: "admins" },
  },
};

function conversation({ question, result }: { question: string; result: string }) {
  return {
    type: "chat_messages" as const,
    value: [
      { role: "user" as const, content: question },
      { role: "tool" as const, tool_call_id: "c1", content: result },
    ],
  };
}

const CAPTURED = conversation({ question: "my balance?", result: TOOL_RESULT });
/** The question changed, beside the tool result as the saver was shown it. */
const TYPED = conversation({ question: "my balance today?", result: SHOWN });

function contentOf({
  field,
  value,
}: {
  field: "input" | "output";
  value: TraceEditSpanPatch["input"];
}): Omit<TraceEditSpanPatch, "spanId"> {
  return field === "input" ? { input: value } : { output: value };
}

function patchOf({
  spanPatch,
  deletedSpanIds = [],
}: {
  spanPatch: Omit<TraceEditSpanPatch, "spanId">;
  deletedSpanIds?: string[];
}): TraceEditOverlayPatch {
  return { version: 1, spans: [{ spanId: "span-1", ...spanPatch }], deletedSpanIds };
}

/** The placeholder check, with the tool result in the captured span only. */
function resolveOverCaptured({
  patch,
  stored = null,
}: {
  patch: TraceEditOverlayPatch;
  stored?: TraceEditOverlayPatch | null;
}) {
  return withPlaceholdersResolved({
    patch,
    stored,
    original: {
      spans: [{ ...span, input: CAPTURED, output: CAPTURED }],
      metadata: {},
      input: void 0,
      output: void 0,
    },
    hiddenAttributes: void 0,
    toolsHidden: true,
  });
}

/** The restore step, with the hidden value in the stored correction. */
function restoreOverStored({
  patch,
  stored,
  protections = TOOLS_BARRED,
}: {
  patch: TraceEditOverlayPatch;
  stored: TraceEditOverlayPatch;
  protections?: Protections;
}) {
  return restoreWithheldEdits({
    incoming: patch,
    stored,
    protections,
    toolCalls: { kind: "known", toolSpanIds: new Set<string>(), rootIsToolCall: false },
  });
}

describe.each(["input", "output"] as const)(
  "given a change typed on a span's %s beside a hidden tool result",
  (field) => {
    describe("when the span is deleted and only the captured span holds the result", () => {
      /** @scenario "A deleted span saves without an input or output change that can't be stored" */
      it("saves the deletion and leaves the change out", () => {
        const result = resolveOverCaptured({
          patch: patchOf({
            spanPatch: contentOf({ field, value: TYPED }),
            deletedSpanIds: ["span-1"],
          }),
        });

        expect(result.deletedSpanIds).toEqual(["span-1"]);
        expect(result.spans).toEqual([]);
      });

      /** @scenario "A deleted span saves without an input or output change that can't be stored" */
      it("keeps what was stored for it and the rename typed beside it", () => {
        const corrected = { type: "text" as const, value: "corrected" };

        const result = resolveOverCaptured({
          patch: patchOf({
            spanPatch: { name: "renamed", ...contentOf({ field, value: TYPED }) },
            deletedSpanIds: ["span-1"],
          }),
          stored: patchOf({ spanPatch: contentOf({ field, value: corrected }) }),
        });

        expect(result.spans).toEqual([{ spanId: "span-1", name: "renamed", [field]: corrected }]);
      });
    });

    describe("when the span is deleted and the stored correction holds the result", () => {
      /** @scenario "A deleted span saves without an input or output change that can't be stored" */
      it("keeps the stored value and the rename typed beside it", () => {
        const result = restoreOverStored({
          patch: patchOf({
            spanPatch: { name: "renamed", ...contentOf({ field, value: TYPED }) },
            deletedSpanIds: ["span-1"],
          }),
          stored: patchOf({ spanPatch: contentOf({ field, value: CAPTURED }) }),
        });

        expect(result.deletedSpanIds).toEqual(["span-1"]);
        expect(result.spans).toEqual([{ spanId: "span-1", name: "renamed", [field]: CAPTURED }]);
      });
    });

    describe("when the span is not deleted", () => {
      /** @scenario "A deleted span saves without an input or output change that can't be stored" */
      it("refuses the save in both places, naming the field", () => {
        const patch = patchOf({ spanPatch: contentOf({ field, value: TYPED }) });
        const refusal = expect.objectContaining({
          code: "trace_edit_hidden_value_unclear",
          meta: { field },
        });

        expect(() => resolveOverCaptured({ patch })).toThrow(refusal);
        expect(() =>
          restoreOverStored({
            patch,
            stored: patchOf({ spanPatch: contentOf({ field, value: CAPTURED }) }),
          }),
        ).toThrow(refusal);
      });
    });
  },
);

describe("given an attribute change on a span whose stored attributes are all hidden", () => {
  const INPUT_BARRED: Protections = {
    canSeeCosts: true,
    canSeeCapturedInput: false,
    canSeeCapturedOutput: true,
  };
  const storedParams = { app: { prompt: QUESTION, tier: "bronze" } };
  const typedParams = { app: { tier: "silver" } };

  function restoreParams({ deletedSpanIds }: { deletedSpanIds: string[] }) {
    return restoreOverStored({
      patch: patchOf({ spanPatch: { params: typedParams }, deletedSpanIds }),
      stored: patchOf({ spanPatch: { params: storedParams } }),
      protections: INPUT_BARRED,
    });
  }

  describe("when the span is deleted", () => {
    /** @scenario "Deleting a span saves even when a change typed on it can't be stored" */
    it("saves the deletion and keeps the stored attributes exactly", () => {
      const result = restoreParams({ deletedSpanIds: ["span-1"] });

      expect(result.deletedSpanIds).toEqual(["span-1"]);
      expect(result.spans).toEqual([{ spanId: "span-1", params: storedParams }]);
    });
  });

  describe("when the span is not deleted", () => {
    /** @scenario "Deleting a span saves even when a change typed on it can't be stored" */
    it("refuses the save, naming the attributes", () => {
      expect(() => restoreParams({ deletedSpanIds: [] })).toThrow(
        expect.objectContaining({
          code: "trace_edit_hidden_value_unclear",
          meta: { field: "params" },
        }),
      );
    });
  });
});
