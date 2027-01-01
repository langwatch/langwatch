/**
 * A span the correction deletes reads as captured in the drawer: its own
 * corrections stay in the correction for a restore, and show nowhere meanwhile.
 */
import type { SpanDetail, TraceEditOverlayPatch } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import {
  applyOverlayToSpanDetail,
  changedSpanFieldsShown,
} from "../apply-trace-edit-overlay-to-views.ts";

const captured: SpanDetail = {
  spanId: "span-1",
  parentSpanId: null,
  name: "handler",
  type: "llm",
  startTimeMs: 1000,
  endTimeMs: 1500,
  durationMs: 500,
  status: "ok",
  input: "captured question",
  output: "captured answer",
  params: { gen_ai: { usage: { cost: 0.5 } } },
  events: [],
};

const correction = ({ deleted }: { deleted: boolean }): TraceEditOverlayPatch => ({
  version: 1,
  spans: [
    {
      spanId: "span-1",
      name: "renamed step",
      input: { type: "text", value: "corrected question" },
      output: { type: "text", value: "corrected answer" },
      params: { gen_ai: { usage: { cost: 9.99 } } },
    },
  ],
  deletedSpanIds: deleted ? ["span-1"] : [],
});

describe("given a correction that corrects a span and deletes it", () => {
  describe("when the drawer shows that span", () => {
    /** @scenario "Nothing of a deleted span's correction shows while it is deleted" */
    it("shows the span as captured and no field as edited", () => {
      const patch = correction({ deleted: true });

      expect(applyOverlayToSpanDetail({ detail: captured, patch })).toBe(captured);
      expect(changedSpanFieldsShown({ patch, spanId: "span-1" })).toEqual([]);
    });
  });
});

describe("given the same correction once the span is restored", () => {
  describe("when the drawer shows that span", () => {
    /** @scenario "A deleted span keeps its corrections through a save and a restore" */
    it("shows every corrected field again", () => {
      const patch = correction({ deleted: false });

      expect(applyOverlayToSpanDetail({ detail: captured, patch })).toMatchObject({
        name: "renamed step",
        input: "corrected question",
        output: "corrected answer",
        params: { gen_ai: { usage: { cost: 9.99 } } },
      });
      expect(changedSpanFieldsShown({ patch, spanId: "span-1" })).toEqual([
        "name",
        "input",
        "output",
        "params",
      ]);
    });
  });
});
