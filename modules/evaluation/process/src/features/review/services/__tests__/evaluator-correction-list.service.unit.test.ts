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

      const { examples, hasMore } = await correctionLists.getCorrections(ASKED, ANN);

      expect(hasMore).toBe(false);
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
      { hidden: "an attribute", access: { hiddenAttributes: ["acme.*"] } },
    ])("answers none to a person who may not see $hidden", async ({ access }) => {
      const { corrections, correctionLists } = setUpReviews({ runs, ...access });
      await corrections.correct(correctionOf("a"), ANN);

      expect(await correctionLists.getCorrections(ASKED, ANN)).toEqual({
        examples: [],
        hasMore: false,
      });
    });

    it("refuses while online evaluations are off", async () => {
      const { correctionLists } = setUpReviews({ runs, editorOn: false });

      await expect(correctionLists.getCorrections(ASKED, ANN)).rejects.toMatchObject({
        code: "online_evaluations_editor_not_enabled",
      });
    });
  });

  describe("given more corrections than are listed", () => {
    const named = (name: string, count: number) =>
      Array.from({ length: count }, (_, index) => `${name}-${index}`);
    const listAfter = async (names: string[]) => {
      const runs = names.map((name) =>
        resultOf(name, name.startsWith("other") ? { evaluatorId: "monitor-other" } : {}),
      );
      const { corrections, correctionLists } = setUpReviews({ runs });
      for (const name of names) await corrections.correct(correctionOf(name), ANN);
      const { examples, hasMore } = await correctionLists.getCorrections(ASKED, ANN);
      return { texts: examples.map(({ variables }) => variables.output), hasMore };
    };

    /** @scenario "Corrections left out of the list are said to be" */
    it("lists its newest 30 and says there are more", async () => {
      const all = await listAfter(named("own", 30));
      const cut = await listAfter(named("own", 31));

      expect(all).toMatchObject({ hasMore: false, texts: { length: 30 } });
      expect(cut).toMatchObject({ hasMore: true, texts: { length: 30 } });
      expect(cut.texts).not.toContain("Reply own-0");
    });

    /** @scenario "Corrections left out of the list are said to be" */
    it("says there are more when the project's newest 200 leave its own out", async () => {
      expect(await listAfter(["own-0", ...named("other", 199)])).toEqual({
        texts: ["Reply own-0"],
        hasMore: false,
      });
      expect(await listAfter(["own-0", ...named("other", 200)])).toEqual({
        texts: [],
        hasMore: true,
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
