/**
 * @see modules/evaluator/specs/ragas-judges.feature
 */
import { describe, expect, it } from "vitest";

import {
  promptVariablesOf,
  RAGAS_RUBRICS_BASED_SCORING,
  RAGAS_SQL_QUERY_EQUIVALENCE,
  ragasJudgesOf,
} from "../index.ts";

function judgeOf({
  evaluatorType,
  settings = {},
  readsExpectedOutput = false,
}: {
  evaluatorType: string;
  settings?: Record<string, unknown>;
  readsExpectedOutput?: boolean;
}) {
  const [judge] = ragasJudgesOf({ evaluatorType, settings, readsExpectedOutput });
  if (!judge) throw new Error(`${evaluatorType} has no judge`);
  return judge;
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
      expect(promptVariablesOf(settings.prompt)).toEqual(["input", "output"]);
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
    it("names the expected output only for a run that has one", () => {
      const evaluatorType = RAGAS_RUBRICS_BASED_SCORING;
      const withOne = judgeOf({ evaluatorType, readsExpectedOutput: true });

      expect(promptVariablesOf(withOne.settings.prompt)).toContain("expected_output");
      expect(promptVariablesOf(rubricJudge().settings.prompt)).not.toContain("expected_output");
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

  describe.each([RAGAS_RUBRICS_BASED_SCORING, RAGAS_SQL_QUERY_EQUIVALENCE])(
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

  /** @scenario Another evaluator has no RAGAS judge */
  it.each(["ragas/bleu_score", "ragas/response_relevancy", "langevals/llm_score"])(
    "reads none for %s",
    (evaluatorType) => {
      expect(ragasJudgesOf({ evaluatorType, settings: {}, readsExpectedOutput: true })).toEqual([]);
    },
  );
});
