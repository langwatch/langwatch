/**
 * @see modules/evaluator/specs/ragas-judges.feature
 */
import { describe, expect, it } from "vitest";

import {
  asksJudgeModel,
  optionalPromptVariablesOf,
  promptConditionCheckOf,
  promptVariablesOf,
  RAGAS_FACTUAL_CORRECTNESS,
  RAGAS_FAITHFULNESS,
  RAGAS_RESPONSE_CONTEXT_PRECISION,
  RAGAS_RESPONSE_CONTEXT_RECALL,
  RAGAS_RESPONSE_RELEVANCY,
  RAGAS_RUBRICS_BASED_SCORING,
  RAGAS_SQL_QUERY_EQUIVALENCE,
  RAGAS_SUMMARIZATION_SCORE,
  ragasJudgesOf,
  settledPromptOf,
} from "../index.ts";

function judgeOf({
  evaluatorType,
  settings = {},
}: {
  evaluatorType: string;
  settings?: Record<string, unknown>;
}) {
  const [judge] = ragasJudgesOf({ evaluatorType, settings });
  if (!judge) throw new Error(`${evaluatorType} has no judge`);
  return judge;
}

/** The prompt as a run with values for these fields reads it. */
function promptFor({ evaluatorType, has }: { evaluatorType: string; has: string[] }): string {
  const { prompt } = judgeOf({ evaluatorType }).settings;
  return settledPromptOf({ prompt, hasValue: (name) => has.includes(name) });
}

const rubricJudge = (settings?: Record<string, unknown>) =>
  judgeOf({ evaluatorType: RAGAS_RUBRICS_BASED_SCORING, ...(settings ? { settings } : {}) });

describe("ragasJudgesOf", () => {
  describe("given a rubric", () => {
    /** @scenario A rubric becomes a score judge with the rubric in its prompt */
    it("scores from 1 to the number of levels, each listed by its number", () => {
      const { evaluatorType, engine, settings } = rubricJudge({
        rubrics: [
          { description: "Wrong" },
          { description: "Partly right" },
          { description: "Right" },
        ],
      });

      expect(evaluatorType).toBe("langevals/llm_score");
      expect(engine).toEqual({ kind: "llm_judge", resultType: "score" });
      expect(settings).toMatchObject({ min: 1, max: 3 });
      expect(settings.prompt).toContain("1: Wrong\n2: Partly right\n3: Right");
      expect(promptVariablesOf(settings.prompt)).toEqual(["input", "output", "expected_output"]);
    });

    /** @scenario A rubric that names no levels uses the five it always had */
    it.each([{}, { rubrics: [] }, { rubrics: "none" }])(
      "reads the default levels for %j",
      (saved) => {
        const { settings } = rubricJudge(saved);

        expect(settings).toMatchObject({ min: 1, max: 5 });
        expect(settings.prompt).toContain("1: The response is incorrect, irrelevant.");
        expect(settings.prompt).toContain("5: The response fully answers the question");
      },
    );

    /** @scenario A rubric reads the expected output only when there is one */
    it("has a reference answer only for a run with an expected output", () => {
      const evaluatorType = RAGAS_RUBRICS_BASED_SCORING;
      const withOne = promptFor({ evaluatorType, has: ["input", "output", "expected_output"] });
      const without = promptFor({ evaluatorType, has: ["input", "output"] });

      expect(withOne).toContain(
        "{{output}}\n\n# Reference answer\n{{expected_output}}\n\n# Rubric\n1: ",
      );
      expect(without).toContain("{{output}}\n\n# Rubric\n1: ");
      expect(without).not.toContain("expected_output");
    });
  });

  describe("given two SQL queries to compare", () => {
    /** @scenario SQL equivalence becomes a pass or fail judge */
    it("fails on false and reads the schema and both queries", () => {
      const { evaluatorType, engine, settings } = judgeOf({
        evaluatorType: RAGAS_SQL_QUERY_EQUIVALENCE,
      });

      expect(evaluatorType).toBe("langevals/llm_boolean");
      expect(engine).toEqual({ kind: "llm_judge", resultType: "pass_fail", failOn: ["false"] });
      expect(promptVariablesOf(settings.prompt)).toEqual([
        "expected_contexts",
        "expected_output",
        "output",
      ]);
      expect(settings.skip_when_missing).toEqual(["expected_contexts"]);
    });
  });

  describe("given an evaluator that scores a list", () => {
    /** @scenario Faithfulness is the share of claims the contexts support */
    it("scores the share of claims, and reads the question only when there is one", () => {
      const evaluatorType = RAGAS_FAITHFULNESS;
      const judge = judgeOf({ evaluatorType });
      const asked = promptFor({ evaluatorType, has: ["input", "output", "contexts"] });
      const noInput = promptFor({ evaluatorType, has: ["output", "contexts"] });

      expect(judge.evaluatorType).toBe("langevals/llm_score");
      expect(judge.engine).toEqual({ kind: "llm_judge", resultType: "score" });
      expect(judge.settings.score_from_list).toBe("share");
      expect(promptVariablesOf(judge.settings.prompt)).toEqual(["input", "contexts", "output"]);
      expect(asked).toContain("support.\n\n# Question\n{{input}}\n\n# Contexts\n{{contexts}}");
      expect(noInput).toContain("support.\n\n# Contexts\n{{contexts}}");
    });

    /** @scenario Faithfulness skips an answer that does not know, unless told not to */
    it("skips an I don't know by default", () => {
      const evaluatorType = RAGAS_FAITHFULNESS;
      const off = judgeOf({ evaluatorType, settings: { autodetect_dont_know: false } });

      expect(judgeOf({ evaluatorType }).settings.skip_dont_know).toBe(true);
      expect(off.settings).not.toHaveProperty("skip_dont_know");
    });

    /** @scenario Factual correctness keeps its mode, atomicity and coverage */
    it("keeps the saved mode, atomicity and coverage", () => {
      const evaluatorType = RAGAS_FACTUAL_CORRECTNESS;
      const { settings: byDefault } = judgeOf({ evaluatorType });
      const { settings: saved } = judgeOf({
        evaluatorType,
        settings: { mode: "precision", atomicity: "high", coverage: "high" },
      });

      expect(byDefault.score_from_list).toBe("f1");
      expect(byDefault.prompt).toContain("A claim of the expected answer passes");
      expect(byDefault.prompt).toContain("Keep a sentence as one claim");
      expect(byDefault.prompt).toContain("List the main claims only");
      expect(saved.score_from_list).toBe("precision");
      expect(saved.prompt).not.toContain("A claim of the expected answer passes");
      expect(saved.prompt).toContain("Split a sentence into one claim for each fact");
      expect(saved.prompt).toContain("List every claim");
    });

    /** @scenario Response context recall lists the sentences of the expected answer */
    it("reads the expected answer and not the output for context recall", () => {
      const { settings } = judgeOf({ evaluatorType: RAGAS_RESPONSE_CONTEXT_RECALL });

      expect(settings.score_from_list).toBe("share");
      expect(promptVariablesOf(settings.prompt)).toEqual(["input", "contexts", "expected_output"]);
    });

    /** @scenario Response context precision reads one answer */
    it.each([
      { has: ["input", "contexts", "output", "expected_output"], answer: "expected_output" },
      { has: ["input", "contexts", "output"], answer: "output" },
    ])("judges the contexts by $answer", ({ has, answer }) => {
      const evaluatorType = RAGAS_RESPONSE_CONTEXT_PRECISION;
      const { settings } = judgeOf({ evaluatorType });
      const prompt = promptFor({ evaluatorType, has });

      expect(settings.score_from_list).toBe("average_precision");
      expect(promptVariablesOf(prompt)).toEqual(["input", "contexts", answer]);
      expect(settings.skip_when_missing).toEqual([["expected_output", "output"]]);
    });

    /** @scenario Summarization asks questions of the summary */
    it("asks questions of the source and the summary", () => {
      const { settings } = judgeOf({ evaluatorType: RAGAS_SUMMARIZATION_SCORE });

      expect(settings.score_from_list).toBe("coverage_and_brevity");
      expect(promptVariablesOf(settings.prompt)).toEqual(["contexts", "output"]);
      expect(settings.prompt).toContain("take its main subjects");
    });
  });

  describe.each([RAGAS_RUBRICS_BASED_SCORING, RAGAS_SQL_QUERY_EQUIVALENCE, RAGAS_FAITHFULNESS])(
    "given the saved settings of %s",
    (evaluatorType) => {
      /** @scenario The model the customer picked stays */
      it("keeps the model, and names none when none was picked", () => {
        const picked = judgeOf({ evaluatorType, settings: { model: "openai/gpt-5-mini" } });

        expect(picked.settings.model).toBe("openai/gpt-5-mini");
        expect(judgeOf({ evaluatorType }).settings).not.toHaveProperty("model");
      });

      /** @scenario The token limit stays a skip */
      it("skips over the saved limit, or over the one it always had", () => {
        const limited = judgeOf({ evaluatorType, settings: { max_tokens: 500 } });

        expect(limited.settings).toMatchObject({ max_tokens: 500, over_max_tokens: "skip" });
        expect(judgeOf({ evaluatorType }).settings).toMatchObject({
          max_tokens: 2048,
          over_max_tokens: "skip",
        });
      });
    },
  );

  /** @scenario No ported judge needs to know what a run carries */
  it.each([
    { evaluatorType: RAGAS_FAITHFULNESS, optional: ["input"] },
    { evaluatorType: RAGAS_RUBRICS_BASED_SCORING, optional: ["expected_output"] },
    { evaluatorType: RAGAS_RESPONSE_CONTEXT_PRECISION, optional: ["expected_output", "output"] },
    { evaluatorType: RAGAS_RESPONSE_CONTEXT_RECALL, optional: [] },
    { evaluatorType: RAGAS_FACTUAL_CORRECTNESS, optional: [] },
    { evaluatorType: RAGAS_SUMMARIZATION_SCORE, optional: [] },
    { evaluatorType: RAGAS_SQL_QUERY_EQUIVALENCE, optional: [] },
    { evaluatorType: RAGAS_RESPONSE_RELEVANCY, optional: [] },
  ])("$evaluatorType can go without $optional", ({ evaluatorType, optional }) => {
    const { prompt } = judgeOf({ evaluatorType }).settings;

    expect(optionalPromptVariablesOf(prompt)).toEqual(optional);
    expect(promptConditionCheckOf(prompt)).toEqual({ kind: "closed" });
  });

  /** @scenario Response relevancy asks how well the answer addresses the question */
  it("scores relevancy from 0 to 1 on the question and the answer", () => {
    const { evaluatorType, settings } = judgeOf({
      evaluatorType: RAGAS_RESPONSE_RELEVANCY,
      settings: { model: "openai/gpt-6-luna", embeddings_model: "openai/text-embedding-ada-002" },
    });

    expect(evaluatorType).toBe("langevals/llm_score");
    expect(settings).toMatchObject({ model: "openai/gpt-6-luna", min: 0, max: 1 });
    expect(settings).not.toHaveProperty("embeddings_model");
    expect(promptVariablesOf(settings.prompt)).toEqual(["input", "output"]);
  });

  /** @scenario Another evaluator has no RAGAS judge */
  it.each(["ragas/bleu_score", "ragas/context_recall", "langevals/llm_score"])(
    "reads none for %s",
    (evaluatorType) => {
      expect(ragasJudgesOf({ evaluatorType, settings: {} })).toEqual([]);
    },
  );

  /** @scenario A RAGAS evaluator and a retired check count as answered by a judge model */
  it.each([
    { evaluatorType: "langevals/llm_boolean", asks: true },
    { evaluatorType: RAGAS_FAITHFULNESS, asks: true },
    { evaluatorType: "langevals/off_topic", asks: true },
    { evaluatorType: "langevals/exact_match", asks: false },
    { evaluatorType: "ragas/bleu_score", asks: true },
    { evaluatorType: "langevals/basic", asks: false },
  ])("$evaluatorType asks a judge model: $asks", ({ evaluatorType, asks }) => {
    expect(asksJudgeModel(evaluatorType)).toBe(asks);
  });
});
