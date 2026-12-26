/**
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-review.feature
 */
import { JUDGE_EXAMPLE_TEXT_MAX } from "@langwatch/evaluator-contract";
import { describe, expect, it } from "vitest";

import { ANN, BEN, PROJECT_ID, runOf, setUpReviews } from "./evaluation-review.fixture.ts";

const ASKED = { projectId: PROJECT_ID, evaluatorId: "evaluator-judge" };

const resultOf = (name: string, overrides: Parameters<typeof runOf>[0] = {}) =>
  runOf({
    evaluationId: `evaluation-${name}`,
    traceId: `trace-${name}`,
    inputs: { output: `Reply ${name}`, contexts: ["Our policy"] },
    ...overrides,
  });

const correctionOf = (name: string, note = "") => ({
  projectId: PROJECT_ID,
  evaluationId: `evaluation-${name}`,
  correction: { passed: false },
  note,
});

describe("Feature: The corrections an evaluator's editor picks examples from", () => {
  describe("given corrections of its results by two people, and of another evaluator's", () => {
    const runs = [
      resultOf("a"),
      resultOf("b"),
      resultOf("other", { evaluatorId: "monitor-other" }),
    ];

    /** @scenario "The corrections of an evaluator's results are listed as examples" */
    it("answers its own, newest first, each with the judged text, the answer and the note", async () => {
      const { corrections, correctionLists } = setUpReviews({ runs });
      const first = await corrections.correct(correctionOf("a", "It mocks the customer"), ANN);
      const second = await corrections.correct(correctionOf("b"), BEN);
      await corrections.correct(correctionOf("other"), ANN);

      const { examples } = await correctionLists.getCorrections(ASKED, ANN);

      expect(examples).toEqual([
        {
          annotationId: second.annotationId,
          variables: { output: "Reply b", contexts: '["Our policy"]' },
          expected: { passed: false },
          note: "",
        },
        {
          annotationId: first.annotationId,
          variables: { output: "Reply a", contexts: '["Our policy"]' },
          expected: { passed: false },
          note: "It mocks the customer",
        },
      ]);
    });

    /** @scenario "Corrections whose text cannot be read are not offered as examples" */
    it.each([
      { hidden: "the text", access: { readsContent: false } },
      { hidden: "tool calls alone", access: { readsTools: false } },
    ])("answers none to a person who may not see $hidden", async ({ access }) => {
      const { corrections, correctionLists } = setUpReviews({ runs, ...access });
      await corrections.correct(correctionOf("a"), ANN);

      expect(await correctionLists.getCorrections(ASKED, ANN)).toEqual({ examples: [] });
    });

    it("refuses while online evaluations are off", async () => {
      const { correctionLists } = setUpReviews({ runs, editorOn: false });

      await expect(correctionLists.getCorrections(ASKED, ANN)).rejects.toMatchObject({
        code: "online_evaluations_editor_not_enabled",
      });
    });
  });

  describe("given a corrected result whose inputs are gone, and one with a long text", () => {
    /** @scenario "Corrections whose text cannot be read are not offered as examples" */
    it("leaves the first out and cuts the second to what an example keeps", async () => {
      const long = { output: "x".repeat(JUDGE_EXAMPLE_TEXT_MAX * 2) };
      const { corrections, correctionLists } = setUpReviews({
        runs: [resultOf("gone", { inputs: null }), resultOf("long", { inputs: long })],
      });
      await corrections.correct(correctionOf("gone"), ANN);
      await corrections.correct(correctionOf("long"), ANN);

      const { examples } = await correctionLists.getCorrections(ASKED, ANN);

      expect(examples).toHaveLength(1);
      expect(examples[0]?.variables.output).toHaveLength(JUDGE_EXAMPLE_TEXT_MAX);
    });
  });
});
