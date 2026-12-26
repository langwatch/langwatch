/**
 * @vitest-environment node
 * Deleting a span saves even when an attribute change typed on it can't be stored.
 */
import type { Span, TraceEditOverlayPatch } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { withPlaceholdersResolved } from "../trace-edit-overlay-placeholder.rules.ts";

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
