/**
 * @vitest-environment node
 * Spec: specs/ai-gateway/guardrails.feature (code and workflow guardrails)
 */
import { describe, expect, it } from "vitest";

import { guardrailMappedVariablesOf } from "../guardrail-mapped-variables.rules.ts";

const data = { input: "hello", output: "" };

describe("guardrailMappedVariablesOf", () => {
  describe("when a legacy mapping holds a variable named mapping", () => {
    /** @scenario "a guardrail reads a legacy monitor mapping like an online evaluation does" */
    it("migrates it rather than reading it as the current shape", () => {
      const variables = guardrailMappedVariablesOf({
        data,
        mappings: { mapping: "trace.input", question: "trace.input" },
      });

      expect(variables).toEqual({ mapping: "hello", question: "hello" });
    });
  });

  describe("when the mapping is in the current shape", () => {
    it("reads the mapped variables from the call", () => {
      const variables = guardrailMappedVariablesOf({
        data,
        mappings: { mapping: { question: { source: "input" } }, expansions: [] },
      });

      expect(variables).toEqual({ question: "hello" });
    });
  });
});
