/**
 * @vitest-environment node
 * Spec: specs/ai-gateway/guardrails.feature (code and workflow guardrails)
 */
import { describe, expect, it } from "vitest";

import { guardrailDispatchDataOf } from "../guardrail-dispatch-data.rules.ts";

const data = { input: "hello", output: "" };

describe("guardrailDispatchDataOf", () => {
  describe("when a legacy mapping holds a variable named mapping", () => {
    /** @scenario "a guardrail reads a legacy monitor mapping like an online evaluation does" */
    it("migrates it rather than reading it as the current shape", () => {
      const dispatched = guardrailDispatchDataOf({
        evaluatorType: "code/evaluator_1",
        data,
        mappings: { mapping: "trace.input", question: "trace.input" },
      });

      expect(dispatched).toEqual({
        type: "custom",
        data: { input: "hello", output: "", mapping: "hello", question: "hello" },
      });
    });
  });

  describe("when the mapping is in the current shape", () => {
    it("reads the mapped variables from the call", () => {
      const dispatched = guardrailDispatchDataOf({
        evaluatorType: "workflow",
        data,
        mappings: { mapping: { question: { source: "input" } }, expansions: [] },
      });

      expect(dispatched).toEqual({
        type: "custom",
        data: { input: "hello", output: "", question: "hello" },
      });
    });
  });
});
