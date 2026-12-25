/**
 * Tool calls hidden with no audience named, which is how LangWatchQL hydration asks for them.
 * @see modules/trace/specs/trace-viewer-protection.feature
 */
import type { Protections, Trace } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { applyTraceProtections } from "../trace-read-redaction.rules.ts";

const VISIBLE = { canSee: true, restrictVisibleTo: null };

const TOOLS_HIDDEN: Protections = {
  canSeeCapturedInput: true,
  canSeeCapturedOutput: true,
  contentCategories: {
    input: VISIBLE,
    output: VISIBLE,
    system: VISIBLE,
    tools: { canSee: false, restrictVisibleTo: null },
  },
};

const ORDER_TRACE: Trace = {
  trace_id: "trace-1",
  project_id: "project-1",
  metadata: {},
  timestamps: { started_at: 1_000, inserted_at: 2_000, updated_at: 2_000 },
  spans: [
    {
      span_id: "tool-span",
      trace_id: "trace-1",
      type: "tool",
      name: "get_order",
      output: { type: "json", value: { status: "shipped" } },
      timestamps: { started_at: 1_000, finished_at: 2_000 },
    },
  ],
};

describe("given a viewer who cannot see tool calls, with no audience named", () => {
  describe("when a tool span returned JSON", () => {
    it("replaces the whole output with a text placeholder", () => {
      const [tool] = applyTraceProtections(ORDER_TRACE, TOOLS_HIDDEN).spans ?? [];

      expect(tool?.output).toEqual({
        type: "text",
        value: "[REDACTED] (visible to members of this project)",
      });
    });
  });
});
