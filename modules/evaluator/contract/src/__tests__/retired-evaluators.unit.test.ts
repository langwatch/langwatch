import { describe, expect, it } from "vitest";

import { preconditionMatchInputSchema } from "../evaluation-types.ts";
import {
  AVAILABLE_EVALUATORS,
  evaluatorOwnSettingsOf,
  evaluatorSettingsSchemaFor,
  LANGUAGE_DETECTION,
  RIGHT_LANGUAGE_PROMPT,
  SAME_MEANING_PROMPT,
  findEvaluatorDefinitions,
  readRetiredEvaluator,
  refusedEvaluatorTypeMessage,
  savedEvaluatorSettingsOf,
} from "../index.ts";

const MODEL = "langwatch/instant-evals";

function judgeOf(settings?: Record<string, unknown>, kind: "decision" | "llm_judge" = "decision") {
  const read = readRetiredEvaluator({ evaluatorType: LANGUAGE_DETECTION, settings });
  if (read.kind !== "retired") throw new Error("the id is not in the table");
  return read.judgeOn({ model: MODEL, kind });
}

describe("the retired evaluators table", () => {
  /** @scenario "A retired evaluator is not in the catalogue" */
  it("keeps the old name for a stored row, and lists the evaluator nowhere", () => {
    expect(Object.keys(AVAILABLE_EVALUATORS)).not.toContain(LANGUAGE_DETECTION);
    expect(findEvaluatorDefinitions(LANGUAGE_DETECTION)).toMatchObject([
      { name: "Language Detection", requiredFields: ["output"], optionalFields: ["input"] },
    ]);
  });

  /** @scenario "A retired evaluator with no template says to create a judge" */
  it.each(["ragas/bleu_score", "ragas/rouge_score"])("refuses a new %s", (evaluatorType) => {
    expect(Object.keys(AVAILABLE_EVALUATORS)).not.toContain(evaluatorType);
    expect(refusedEvaluatorTypeMessage(evaluatorType)).toBe(
      `${evaluatorType} is no longer an evaluator. Create an LLM judge with your own question instead.`,
    );
    expect(refusedEvaluatorTypeMessage(LANGUAGE_DETECTION)).toContain("template");
  });

  /** @scenario "The BLEU and ROUGE scores ask whether the two texts say the same" */
  it.each(["ragas/bleu_score", "ragas/rouge_score"])(
    "asks one question for %s",
    (evaluatorType) => {
      const read = readRetiredEvaluator({ evaluatorType, settings: { rouge_type: "rougeL" } });
      if (read.kind !== "retired") throw new Error("expected a retired evaluator");

      expect(read.judgeOn({ model: "openai/gpt-6-luna", kind: "llm_judge" })).toEqual({
        evaluatorType: "langevals/llm_boolean",
        settings: { model: "openai/gpt-6-luna", prompt: SAME_MEANING_PROMPT },
        engine: { kind: "llm_judge", resultType: "pass_fail", failOn: ["false"] },
      });
    },
  );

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

  it("asks a model that is no decision model the same question, failing on the same answer", () => {
    const settings = { check_for: "output_matches_language", expected_language: "NL" };
    const decision = judgeOf(settings);

    expect(judgeOf(settings, "llm_judge")).toEqual({
      ...decision,
      engine: { ...decision.engine, kind: "llm_judge" },
    });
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

  /** @scenario "A check the upgrade has not moved shows its settings in the editor" */
  it("keeps the settings schema, with the defaults they had", () => {
    const lookup = evaluatorSettingsSchemaFor(LANGUAGE_DETECTION);
    if (!lookup.found) throw new Error("the retired id has no settings schema");

    expect(lookup.schema.parse({ expected_language: "FR" })).toEqual({
      check_for: "input_matches_output",
      expected_language: "FR",
      min_words: 7,
      threshold: 0.25,
    });
    expect(lookup.schema.validate({ expected_language: "Klingon" })).toBe(false);
  });

  /** @scenario "A check the upgrade has not moved shows its settings in the editor" */
  it("reads a saved check's settings nested first, then from the top level", () => {
    const evaluatorType = LANGUAGE_DETECTION;
    const topLevel = { evaluatorType, expected_language: "FR" };

    expect(savedEvaluatorSettingsOf({ ...topLevel, settings: {} })).toEqual({
      settings: { expected_language: "FR" },
    });
    expect(savedEvaluatorSettingsOf({ ...topLevel, settings: { min_words: 3 } })).toEqual({
      settings: { min_words: 3 },
    });
    expect(savedEvaluatorSettingsOf({ evaluatorType })).toEqual({});
    expect(evaluatorOwnSettingsOf({ evaluatorType, settings: {} })).toEqual({ kind: "none" });
  });

  /** @scenario "A check the upgrade has not moved can be tried out" */
  it("matches preconditions for a retired id, not for an unknown one", () => {
    const accepts = (evaluatorType: string) =>
      preconditionMatchInputSchema.validate({ evaluatorType, preconditions: [] });

    expect(accepts(LANGUAGE_DETECTION)).toBe(true);
    expect(accepts("custom/abc")).toBe(true);
    expect(accepts("legacy/never_existed")).toBe(false);
  });

  it("leaves the top level of a current evaluator alone", () => {
    const config = { evaluatorType: "langevals/llm_boolean", prompt: "Is it polite?" };

    expect(savedEvaluatorSettingsOf(config)).toEqual({});
  });
});
