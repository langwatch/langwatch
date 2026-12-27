/**
 * The requests a page sends, the ceiling it may not send past, and the cells
 * the answers fill.
 * @see modules/instant-eval/specs/instant-eval-pipeline.feature
 */

import {
  InstantEvalQueryBudgetExceededError,
  InstantEvalQuestionsTooLongError,
} from "@langwatch/instant-eval-contract";
import {
  INSTANT_EVAL_CLASSIFIER_LIMITS,
  type InstantEvalVerdict,
} from "@langwatch/instant-eval-judge-contract";
import { describe, expect, it } from "vitest";

import {
  assertInstantEvalPageBudget,
  instantEvalJudgedRows,
  instantEvalJudgedSizeOf,
  instantEvalJudgementUnits,
  instantEvalPageTokenBudget,
} from "../instant-eval-judge-page.rules.ts";
import type { InstantEvalRunQuestion } from "../instant-eval-run-questions.rules.ts";

const LIMITS = INSTANT_EVAL_CLASSIFIER_LIMITS;

function question(overrides: Partial<InstantEvalRunQuestion> = {}): InstantEvalRunQuestion {
  const id = overrides.id ?? "annoyed";

  return {
    id,
    function: "eval_boolean",
    kind: "boolean",
    reads: "probability",
    question: { id, kind: "boolean", instructions: "was the customer annoyed?" },
    ...overrides,
  };
}

describe("given rows whose texts are asked different numbers of questions", () => {
  /** @scenario "A routed query's ceiling comes from its rows and the deployed prices" */
  it("names every request, as a shorter text may go to a dearer model", () => {
    const long = "one long conversation ".repeat(200);
    const { units: requests } = instantEvalJudgedSizeOf({
      units: instantEvalJudgementUnits({
        rows: [{ annoyed: long }, { annoyed: "short", polite: "short" }, { annoyed: "hi" }],
        questions: [question(), question({ id: "polite" })],
        limits: LIMITS,
      }),
      limits: LIMITS,
    });

    expect(requests.map(({ text, questions }) => [text, questions.length])).toEqual([
      [long, 1],
      ["short", 2],
      ["hi", 1],
    ]);
  });
});

describe("given a page whose rows carry the text each question is about", () => {
  describe("when its requests are built", () => {
    /** @scenario "Every question about one text is one classifier request" */
    it("asks every question about one text in a single request", () => {
      const units = instantEvalJudgementUnits({
        rows: [{ annoyed: "the same text", polite: "the same text" }],
        questions: [question(), question({ id: "polite" })],
        limits: LIMITS,
      });

      expect(units).toHaveLength(1);
      expect(units[0]?.questions.map((one) => one.id)).toEqual(["annoyed", "polite"]);
    });

    /** @scenario "Questions about different texts are separate requests" */
    it("sends a request per text when the questions are about different ones", () => {
      const units = instantEvalJudgementUnits({
        rows: [{ annoyed: "the conversation", polite: "the last answer" }],
        questions: [question(), question({ id: "polite" })],
        limits: LIMITS,
      });

      expect(units.map((unit) => unit.text)).toEqual(["the conversation", "the last answer"]);
    });

    /** @scenario "A row whose extraction found no text is not sent" */
    it("skips a row whose extraction found no text, which has nothing to judge", () => {
      const units = instantEvalJudgementUnits({
        rows: [{ annoyed: "" }, { annoyed: "a conversation" }],
        questions: [question()],
        limits: LIMITS,
      });

      expect(units.map((unit) => unit.rowIndex)).toEqual([1]);
    });

    /** @scenario "A page whose questions leave no room for text is refused before anything is sent" */
    it("refuses once when the questions leave no room for any text", () => {
      expect(() =>
        instantEvalJudgementUnits({
          rows: [{ annoyed: "a conversation" }],
          questions: [
            question({
              question: { id: "annoyed", kind: "boolean", instructions: "x".repeat(400_000) },
            }),
          ],
          limits: LIMITS,
        }),
      ).toThrow(InstantEvalQuestionsTooLongError);
    });
  });
});

describe("given a page that would send more text than its own rows could carry", () => {
  describe("when the page is checked against its ceiling", () => {
    /** @scenario "A page that would send more text than its rows could carry is refused before anything is sent" */
    it("refuses before anything is sent", () => {
      // Two questions about two different texts, each the size of the judge's
      // whole state: one row's worth of budget, two rows' worth of sending.
      const rows = [{ annoyed: "x".repeat(400_000), polite: "y".repeat(400_000) }];
      const units = instantEvalJudgementUnits({
        rows,
        questions: [question(), question({ id: "polite" })],
        limits: LIMITS,
      });

      expect(() =>
        assertInstantEvalPageBudget({
          units,
          budget: instantEvalPageTokenBudget({ rows: rows.length, limits: LIMITS }),
          limits: LIMITS,
        }),
      ).toThrow(InstantEvalQueryBudgetExceededError);
    });
  });
});

describe("given a page some of whose questions were answered", () => {
  describe("when the rows are written", () => {
    /** @scenario "Each verdict lands in its own column and unanswered rows are named" */
    it("puts each verdict in its own column and names the rows left unanswered", () => {
      const verdict: InstantEvalVerdict = { questionId: "annoyed", probability: 0.7 };

      const judged = instantEvalJudgedRows({
        rows: [
          { TraceId: "t1", annoyed: "one" },
          { TraceId: "t2", annoyed: "two" },
          { TraceId: "t3", annoyed: "" },
        ],
        questions: [question()],
        cells: new Map([[0, new Map([["annoyed", verdict]])]]),
      });

      expect(judged.rows).toEqual([
        { TraceId: "t1", annoyed: 0.7 },
        { TraceId: "t2", annoyed: null },
        { TraceId: "t3", annoyed: null },
      ]);
      // The third row had no text to judge, so its null is the extraction's,
      // not a stop's.
      expect(judged.unjudgedRows).toEqual([1]);
    });

    /** @scenario "A question the classifier declined is null and does not make its row unjudged" */
    it("leaves a declined question null without calling its row unjudged", () => {
      const judged = instantEvalJudgedRows({
        rows: [{ TraceId: "t1", annoyed: "one" }],
        questions: [question()],
        cells: new Map([[0, new Map([["annoyed", null]])]]),
      });

      expect(judged.rows).toEqual([{ TraceId: "t1", annoyed: null }]);
      expect(judged.unjudgedRows).toEqual([]);
    });
  });
});
