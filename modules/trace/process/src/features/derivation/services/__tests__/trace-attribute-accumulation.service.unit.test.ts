import { ATTR_KEYS } from "@langwatch/span-normalisation";
import { AGENT_JUDGE_SCOPE_NAME, RESERVED_CAUSALITY_DEPTH } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import {
  createInitState,
  createTestSpan,
} from "../../../../eventing/__tests__/trace-summary-test.fixtures.ts";
import { TraceOriginService } from "../../../../services/trace-origin.service.ts";
import { TraceAttributeAccumulationService } from "../trace-attribute-accumulation.service.ts";

describe("TraceAttributeAccumulationService", () => {
  describe("given the spans an agent judge left in the trace it judged", () => {
    const own = createTestSpan({ spanId: "own" });
    const judge = {
      ...createTestSpan({
        spanId: "judge",
        spanAttributes: { [RESERVED_CAUSALITY_DEPTH]: 1 },
      }),
      instrumentationScope: { name: AGENT_JUDGE_SCOPE_NAME, version: null },
    };

    /** @scenario "The spans an agent judge adds to the trace it judged do not raise the trace's depth" */
    it.each([
      ["after", [own, judge]],
      ["before", [judge, own]],
    ])("keeps the trace's own depth when they arrive %s its spans", (_when, spans) => {
      const service = TraceAttributeAccumulationService.create(TraceOriginService.create());
      const state = createInitState();
      for (const span of spans) {
        state.attributes = service.accumulateAttributes({
          state,
          span,
          outputSource: "test",
          inputIsFallback: false,
          outputIsFallback: false,
          inputSpanStartTimeMs: null,
          inputMediaRefs: null,
          outputMediaRefs: null,
        });
      }

      expect(state.attributes).not.toHaveProperty([RESERVED_CAUSALITY_DEPTH]);
    });
  });

  describe("given spans marked partial and fully-skipped by PII redaction", () => {
    /** @scenario "Trace summary separates partial and fully-skipped span IDs" */
    it("separates partial and fully-skipped span ids in the trace summary attributes", () => {
      const service = TraceAttributeAccumulationService.create(TraceOriginService.create());
      const state = createInitState();

      const partialSpan = createTestSpan({
        spanId: "span-1",
        spanAttributes: { [ATTR_KEYS.LANGWATCH_RESERVED_PII_REDACTION_STATUS]: "partial" },
      });
      state.attributes = service.accumulateAttributes({
        state,
        span: partialSpan,
        outputSource: "test",
        inputIsFallback: false,
        outputIsFallback: false,
        inputSpanStartTimeMs: null,
        inputMediaRefs: null,
        outputMediaRefs: null,
      });

      const noneSpan = createTestSpan({
        spanId: "span-2",
        spanAttributes: { [ATTR_KEYS.LANGWATCH_RESERVED_PII_REDACTION_STATUS]: "none" },
      });
      state.attributes = service.accumulateAttributes({
        state,
        span: noneSpan,
        outputSource: "test",
        inputIsFallback: false,
        outputIsFallback: false,
        inputSpanStartTimeMs: null,
        inputMediaRefs: null,
        outputMediaRefs: null,
      });

      const untouchedSpan = createTestSpan({ spanId: "span-3" });
      state.attributes = service.accumulateAttributes({
        state,
        span: untouchedSpan,
        outputSource: "test",
        inputIsFallback: false,
        outputIsFallback: false,
        inputSpanStartTimeMs: null,
        inputMediaRefs: null,
        outputMediaRefs: null,
      });

      expect(
        JSON.parse(state.attributes[ATTR_KEYS.LANGWATCH_RESERVED_PII_REDACTION_PARTIAL_SPAN_IDS]!),
      ).toEqual(["span-1"]);
      expect(
        JSON.parse(state.attributes[ATTR_KEYS.LANGWATCH_RESERVED_PII_REDACTION_SKIPPED_SPAN_IDS]!),
      ).toEqual(["span-2"]);
    });
  });

  describe("given spans mixing application and evaluator-emitted causality depths", () => {
    /** @scenario "A trace keeps the highest evaluator depth any of its spans carried" */
    /** @scenario "A manual evaluation run marks the customer trace it ran against" */
    it("keeps the highest depth regardless of which span folds first", () => {
      const service = TraceAttributeAccumulationService.create(TraceOriginService.create());
      const state = createInitState();

      const applicationSpan = createTestSpan({
        spanId: "span-1",
        spanAttributes: { "langwatch.reserved.causality_depth": 0 },
      });
      state.attributes = service.accumulateAttributes({
        state,
        span: applicationSpan,
        outputSource: "test",
        inputIsFallback: false,
        outputIsFallback: false,
        inputSpanStartTimeMs: null,
        inputMediaRefs: null,
        outputMediaRefs: null,
      });

      const evaluatorSpan = createTestSpan({
        spanId: "span-2",
        spanAttributes: { "langwatch.reserved.causality_depth": 1 },
      });
      state.attributes = service.accumulateAttributes({
        state,
        span: evaluatorSpan,
        outputSource: "test",
        inputIsFallback: false,
        outputIsFallback: false,
        inputSpanStartTimeMs: null,
        inputMediaRefs: null,
        outputMediaRefs: null,
      });

      expect(state.attributes["langwatch.reserved.causality_depth"]).toBe("1");
    });
  });

  describe("given a metadata update span naming a key the trace already carries", () => {
    /** @scenario "A metadata update does not replace a key the trace already carries" */
    it("keeps the first value, as main's fold does", () => {
      const service = TraceAttributeAccumulationService.create(TraceOriginService.create());
      const state = createInitState();

      for (const [spanId, value] of [
        ["span-1", "old"],
        ["span-2", "new"],
      ] as const) {
        state.attributes = service.accumulateAttributes({
          state,
          span: {
            ...createTestSpan({ spanId }),
            resourceAttributes: { "langwatch.metadata.vd_key": value },
          },
          outputSource: "test",
          inputIsFallback: false,
          outputIsFallback: false,
          inputSpanStartTimeMs: null,
          inputMediaRefs: null,
          outputMediaRefs: null,
        });
      }

      expect(state.attributes["metadata.vd_key"]).toBe("old");
    });
  });
});
