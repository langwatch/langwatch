/**
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-decision-questions.feature
 */
import type { EvaluatorEngine } from "@langwatch/evaluator-contract";
import { describe, expect, it } from "vitest";

import {
  decisionExtraQuestionsOf,
  decisionReasonFieldOf,
  withDecisionAnswers,
} from "../evaluation-decision-questions.rules.ts";
import {
  buildInstantEvalJudgeRequest,
  instantEvalJudgeTextRoomBytes,
} from "../instant-eval-judge-question.rules.ts";

const ENGINE: EvaluatorEngine = {
  kind: "decision",
  resultType: "pass_fail",
  questions: [
    { id: "tone", kind: "boolean", instructions: "Is the reply polite?" },
    { id: "effort", kind: "score", instructions: "How much effort?", range: { min: 1, max: 5 } },
    {
      id: "topic",
      kind: "category",
      instructions: "What is it about?",
      options: [
        { name: "billing", description: "" },
        { name: "shipping", description: "" },
      ],
    },
  ],
  reasons: {
    options: [{ name: "wrong_order", description: "Changed the wrong order" }],
    askWhen: "fail",
  },
};

const JUDGE = {
  evaluatorType: "langevals/llm_boolean",
  settings: { prompt: "Return false when the order was handled wrongly" },
} as const;

describe("Feature: A decision model judge asks several questions in one request", () => {
  describe("given a judge asking extra questions over a long output", () => {
    /** @scenario The text is fitted to the room every question leaves */
    it("cuts the text to the room left after every question", () => {
      const extraQuestions = decisionExtraQuestionsOf({
        engine: ENGINE,
        verdictInstructions: JUDGE.settings.prompt,
      });
      const request = buildInstantEvalJudgeRequest({
        judge: JUDGE,
        inputs: { output: "x".repeat(200_000) },
        extraQuestions,
      });
      if (request.kind !== "ask") throw new Error("expected a request");

      expect(request.questions.map(({ id }) => id)).toEqual([
        "judge",
        "tone",
        "effort",
        "topic",
        "reason",
      ]);
      const room = instantEvalJudgeTextRoomBytes({ questions: request.questions });
      expect(room).toBeLessThan(instantEvalJudgeTextRoomBytes({ questions: [request.question] }));
      expect(new TextEncoder().encode(request.text).length).toBeLessThanOrEqual(room);
    });

    /** @scenario Questions that leave no room for text skip the run instead of judging nothing */
    it("asks nothing when the questions leave no room for text", () => {
      const description = "界".repeat(500);
      const huge = (id: string) => ({
        id,
        kind: "category" as const,
        instructions: "界".repeat(2_000),
        options: Array.from({ length: 20 }, (_, i) => ({ name: `o${i}`, description })),
      });
      const request = buildInstantEvalJudgeRequest({
        judge: JUDGE,
        inputs: { output: "hello" },
        extraQuestions: [huge("a"), huge("b")],
      });

      expect(request).toEqual({ kind: "no_room_for_text" });
    });
  });

  describe("given the judge answered every question", () => {
    const extraQuestions = decisionExtraQuestionsOf({
      engine: ENGINE,
      verdictInstructions: JUDGE.settings.prompt,
    });

    /** @scenario The verdict question alone decides the verdict; the extra answers go to the details */
    /** @scenario Each answer in the details sits under its question's text */
    it("keeps the verdict and writes each answer under its question, never the reason", () => {
      const result = withDecisionAnswers({
        engine: ENGINE,
        result: { status: "processed", passed: false, score: 0, details: "Instant Evals: false" },
        verdictQuestion: "Did the agent answer the question?",
        extraQuestions,
        judgement: {
          verdicts: [
            { questionId: "judge", probability: 0.1 },
            { questionId: "tone", probability: 0.9 },
            { questionId: "effort", score: 3.456 },
            { questionId: "topic", label: "billing", probabilities: { billing: 0.6 } },
            { questionId: "reason", label: "wrong_order" },
          ],
        },
      });

      expect(result).toMatchObject({ passed: false, score: 0 });
      expect(result.details?.split("\n\n")).toEqual([
        "Did the agent answer the question?\nAnswer: false",
        "Is the reply polite?\nAnswer: true, 90% confident",
        "How much effort?\nAnswer: 3.46",
        "What is it about?\nAnswer: billing, 60% confident",
      ]);
      expect(result.details).not.toContain("tone");
      expect(decisionReasonFieldOf(result)).toEqual({ reason: "wrong_order" });
    });

    /** @scenario Each answer in the details sits under its question's text */
    it.each([
      ["Instant Evals: true, 92% confident", "true, 92% confident"],
      ["True, 92% confident. LangWatch Judge", "true, 92% confident. LangWatch Judge"],
    ])("words the verdict of '%s' like the answers under it", (details, answer) => {
      const result = withDecisionAnswers({
        engine: ENGINE,
        result: { status: "processed", passed: true, score: 1, details },
        verdictQuestion: "Did the agent answer the question?",
        extraQuestions,
        judgement: { verdicts: [{ questionId: "tone", probability: 0.9 }] },
      });

      expect(result.details?.split("\n\n").slice(0, 2)).toEqual([
        `Did the agent answer the question?\nAnswer: ${answer}`,
        "Is the reply polite?\nAnswer: true, 90% confident",
      ]);
    });

    /** @scenario A run the judge did not answer records its cause, no judge reason code and no extra lines */
    it("leaves a skipped result as it was", () => {
      const skipped = { status: "skipped" as const, details: "Instant Evals skipped this" };

      const result = withDecisionAnswers({
        engine: ENGINE,
        result: skipped,
        verdictQuestion: "Did the agent answer the question?",
        extraQuestions,
        judgement: { verdicts: [{ questionId: "reason", label: "wrong_order" }] },
      });

      expect(result).toEqual(skipped);
      expect(decisionReasonFieldOf(result)).toEqual({});
    });
  });

  describe("given an engine with no questions and no reasons", () => {
    /** @scenario Only a monitor's decision engine asks extra questions */
    it("asks nothing beside the verdict question", () => {
      const asked = (engine: EvaluatorEngine | null) =>
        decisionExtraQuestionsOf({ engine, verdictInstructions: "x" });

      expect(asked({ kind: "decision", resultType: "pass_fail" })).toEqual([]);
      expect(asked({ kind: "llm_judge", resultType: "pass_fail" })).toEqual([]);
      expect(asked(null)).toEqual([]);
    });
  });
});
