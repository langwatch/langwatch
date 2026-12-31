/**
 * The engine a backfill's preview is priced as, from the stored evaluation.
 * @see modules/evaluation/specs/online-evaluation-backfill.feature
 */
import type { EvaluatorEngine } from "@langwatch/evaluator-contract";
import { describe, expect, it } from "vitest";

import { estimateInputOf } from "../evaluation-backfill-price.rules.ts";

const CATEGORY = {
  id: "topic",
  kind: "category",
  instructions: "Which topic?",
  options: [
    { name: "billing", description: "about an invoice" },
    { name: "other", description: "anything else" },
  ],
} as const;

function engineOf(engine: Extract<EvaluatorEngine, { kind: "decision" | "agent" }>) {
  return estimateInputOf({
    monitor: { projectId: "project_1" },
    query: "SELECT * FROM traces",
    byConversation: false,
    resolved: { evaluatorType: "langevals/llm_boolean", evaluatorVersion: 1, engine },
    engine,
    settings: { prompt: "Is it polite?", min: 1, max: 5 },
  }).engine;
}

describe("given a stored evaluation on an agent judge", () => {
  it("is priced as an agent judge with its prompt", () => {
    expect(engineOf({ kind: "agent", resultType: "pass_fail", tools: ["spans"] })).toEqual({
      kind: "agent",
      prompt: "Is it polite?",
    });
  });
});

describe("given a stored evaluation on a Decision model", () => {
  describe("when its backfill is priced from the engine", () => {
    /** @scenario "The preview prices a Decision model by each question it asks" */
    it("names the verdict alone when it asks nothing else", () => {
      expect(engineOf({ kind: "decision", resultType: "score" })).toEqual({
        kind: "decision",
        prompt: "Is it polite?",
        questions: 1,
        resultType: "score",
        range: { min: 1, max: 5 },
      });
    });

    /** @scenario "The preview prices a Decision model by each question it asks" */
    it("names the verdict, each question and the reason in order", () => {
      const engine = engineOf({
        kind: "decision",
        resultType: "pass_fail",
        questions: [{ ...CATEGORY, options: [...CATEGORY.options] }],
        reasons: { options: [{ name: "rude", description: "it insults" }], askWhen: "fail" },
      });

      expect(engine).toMatchObject({
        questions: 3,
        resultType: "pass_fail",
        extraQuestions: [CATEGORY],
        reasons: [{ name: "rude", description: "it insults" }],
      });
    });
  });
});
