/**
 * @see modules/evaluation/specs/online-evaluation-code-engine.feature
 */
import { describe, expect, it } from "vitest";

import { templateEngineCheckOf, type EvaluatorEngine } from "../evaluator-engine.ts";

describe("Feature: An online evaluation runs inline code as its code engine", () => {
  describe("given an engine that is workflow code", () => {
    /** @scenario A template refuses workflow-backed code */
    it("is refused as a template's engine, saying a template's code runs inline", () => {
      const check = templateEngineCheckOf({ kind: "code", source: "workflow" });

      expect(check.kind).toBe("refused");
      if (check.kind !== "refused") throw new Error("unreachable");
      expect(check.message).toContain("runs inline");
    });
  });

  describe("given an engine that is inline code, an LLM judge or a specialised check", () => {
    const engines: EvaluatorEngine[] = [
      { kind: "code", source: "inline" },
      { kind: "llm_judge", resultType: "pass_fail" },
      { kind: "specialised", evaluatorType: "langevals/exact_match" },
    ];

    /** @scenario A template accepts inline code and every other engine */
    it.each(engines.map((engine) => [engine.kind, engine] as const))(
      "allows %s as a template's engine",
      (_kind, engine) => {
        expect(templateEngineCheckOf(engine)).toEqual({ kind: "allowed" });
      },
    );
  });
});
