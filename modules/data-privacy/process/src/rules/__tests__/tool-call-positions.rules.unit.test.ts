import type { OtlpSpan } from "@langwatch/otlp/trace-request";
import { describe, expect, it } from "vitest";

import { stepKindOf } from "../tool-call-positions.rules.ts";

/** Spec: modules/data-privacy/specs/span-content-drop.feature */

const ZERO = { low: 0, high: 0 };

function mastraModelStep(parentSpanId: string | null): OtlpSpan {
  return {
    traceId: "0af7651916cd43dd8448eb211c80319c",
    spanId: "b7ad6b7169203331",
    parentSpanId,
    name: "step: 0",
    kind: 1,
    startTimeUnixNano: ZERO,
    endTimeUnixNano: ZERO,
    attributes: [{ key: "mastra.span.type", value: { stringValue: "model_step" } }],
    events: [],
    links: [],
    status: {},
    droppedAttributesCount: 0,
    droppedEventsCount: 0,
    droppedLinksCount: 0,
  };
}

describe("stepKindOf", () => {
  describe("given a Mastra model step", () => {
    describe("when it has a parent", () => {
      /** @scenario "A step is typed with its parent, as the stored trace types it" */
      it("is a model step, as the stored trace types it", () => {
        expect(stepKindOf(mastraModelStep("00f067aa0ba902b7"))).toBe("model");
      });
    });

    describe("when it has no parent", () => {
      /** @scenario "A step is typed with its parent, as the stored trace types it" */
      it("is not a model step, since the stored trace reads it as an evaluation", () => {
        expect(stepKindOf(mastraModelStep(null))).toBe("other");
      });
    });
  });
});
