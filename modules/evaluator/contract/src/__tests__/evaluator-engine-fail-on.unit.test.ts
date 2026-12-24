/**
 * @vitest-environment node
 * @see modules/evaluator/specs/evaluator-engine.feature
 */
import { describe, expect, it } from "vitest";

import { proposeJudgeAnswers, readEvaluatorEngine } from "../index.ts";

const DECISION_MODEL = "langwatch/decision-1";
const isDecisionModel = (model: string) => model === DECISION_MODEL;
const SOLVED_OR_NOT = [
  { name: "solved", description: "" },
  { name: "unsolved", description: "" },
];

describe("Feature: The engine an evaluator judges with, failing answers", () => {
  describe("given a stored LLM judge engine marking unsolved as failing", () => {
    const engine = { kind: "llm_judge", resultType: "category", failOn: ["unsolved"] };

    describe("when a previous release moved its model to a decision model", () => {
      /** @scenario A stored judge engine keeps its failing answers when the legacy fields name its result */
      it("reads the decision engine with the stored failing answers", () => {
        expect(
          readEvaluatorEngine({
            type: "evaluator",
            config: {
              evaluatorType: "langevals/llm_category",
              settings: { model: DECISION_MODEL, categories: SOLVED_OR_NOT },
            },
            engine,
            isDecisionModel,
          }),
        ).toEqual({
          kind: "engine",
          engine: { kind: "decision", resultType: "category", failOn: ["unsolved"] },
        });
      });
    });

    describe("when a sync from its source replaced the categories with solved and escalated", () => {
      /** @scenario A stored judge engine keeps its failing answers when the legacy fields name its result */
      it("reads the judge without the answer it can no longer give", () => {
        const categories = [
          { name: "solved", description: "" },
          { name: "escalated", description: "" },
        ];
        expect(
          readEvaluatorEngine({
            type: "evaluator",
            config: {
              evaluatorType: "langevals/llm_category",
              settings: { model: "openai/x", categories },
            },
            engine,
            isDecisionModel,
          }),
        ).toEqual({ kind: "engine", engine: { kind: "llm_judge", resultType: "category" } });
      });
    });

    describe("when the legacy fields now name another result type", () => {
      /** @scenario A stored judge engine keeps its failing answers when the legacy fields name its result */
      it("reads the derived engine, without the stale failing answers", () => {
        expect(
          readEvaluatorEngine({
            type: "evaluator",
            config: { evaluatorType: "langevals/llm_boolean", settings: { model: "openai/x" } },
            engine,
            isDecisionModel,
          }),
        ).toEqual({ kind: "engine", engine: { kind: "llm_judge", resultType: "pass_fail" } });
      });
    });
  });

  describe("given category prompts that name their answers", () => {
    /** @scenario The editor proposes the answers a category prompt names */
    it("proposes a bullet or numbered list, in order and without repeats", () => {
      expect(
        proposeJudgeAnswers({
          prompt:
            "Classify the reply.\n- solved: the agent fixed it\n- unsolved: it did not\n* `escalated` - handed to a person\n- solved",
        }),
      ).toEqual(["solved", "unsolved", "escalated"]);
      expect(proposeJudgeAnswers({ prompt: "Pick:\n1. billing\n2) shipping" })).toEqual([
        "billing",
        "shipping",
      ]);
    });

    /** @scenario The editor proposes the answers a category prompt names */
    it("proposes the answers of 'one of a, b or c'", () => {
      expect(
        proposeJudgeAnswers({ prompt: "Answer with one of positive, neutral or negative." }),
      ).toEqual(["positive", "neutral", "negative"]);
    });

    /** @scenario The editor proposes the answers a category prompt names */
    it("proposes quoted words when nothing else names the answers", () => {
      expect(
        proposeJudgeAnswers({
          prompt: 'Label it "on_topic" when it stays on topic, else "off_topic"',
        }),
      ).toEqual(["on_topic", "off_topic"]);
    });

    /** @scenario The editor proposes the answers a category prompt names */
    it("proposes none for a prompt that names no answers", () => {
      expect(proposeJudgeAnswers({ prompt: "Is the answer polite?" })).toEqual([]);
    });
  });
});
