import { describe, expect, it } from "vitest";

import {
  AVAILABLE_EVALUATORS,
  LANGUAGE_DETECTION,
  RIGHT_LANGUAGE_PROMPT,
  findEvaluatorDefinitions,
  readRetiredEvaluator,
} from "../index.ts";

const MODEL = "langwatch/instant-evals";

function judgeOf(settings?: Record<string, unknown>) {
  const read = readRetiredEvaluator({ evaluatorType: LANGUAGE_DETECTION, settings });
  if (read.kind !== "retired") throw new Error("the id is not in the table");
  return read.judgeOn(MODEL);
}

describe("the retired evaluators table", () => {
  /** @scenario "A retired evaluator is not in the catalogue" */
  it("keeps the old name for a stored row, and lists the evaluator nowhere", () => {
    expect(Object.keys(AVAILABLE_EVALUATORS)).not.toContain(LANGUAGE_DETECTION);
    expect(findEvaluatorDefinitions(LANGUAGE_DETECTION)).toMatchObject([
      { name: "Language Detection", requiredFields: ["output"], optionalFields: ["input"] },
    ]);
  });

  it("answers current for an evaluator that still runs as itself", () => {
    for (const evaluatorType of ["langevals/llm_boolean", "toString"]) {
      expect(readRetiredEvaluator({ evaluatorType, settings: {} })).toEqual({ kind: "current" });
    }
  });

  /** @scenario "A named language is what the question asks for" */
  it("names the language in the question, over the texts the settings compare", () => {
    const outputOnly = judgeOf({ check_for: "output_matches_language", expected_language: "NL" });
    const both = judgeOf({ check_for: "input_matches_output", expected_language: "NL" });

    expect(outputOnly.settings.prompt).toContain("The right language is Dutch.");
    expect(outputOnly.settings.prompt).not.toContain("{{input}}");
    expect(both.settings.prompt).toContain("The right language is Dutch, for both.");
    expect(both.settings.prompt).toContain("{{input}}");
  });

  /** @scenario "The settings no question reads are accepted" */
  it.each([
    undefined,
    { min_words: 40, threshold: 0.9 },
    { check_for: "output_matches_language" },
    { expected_language: "zz" },
    { expected_language: 7 },
  ])("asks the template's question for %j", (settings) => {
    expect(judgeOf(settings)).toEqual({
      evaluatorType: "langevals/llm_boolean",
      settings: { model: MODEL, prompt: RIGHT_LANGUAGE_PROMPT },
      engine: { kind: "decision", resultType: "pass_fail", failOn: ["true"] },
    });
  });
});
