/**
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-decision-questions.feature
 */
import { describe, expect, it } from "vitest";

import {
  type EvaluatorEngine,
  evaluatorEngineSchema,
  judgeEngineOnSettings,
  readEvaluatorEngine,
} from "../index.ts";

const DECISION_MODEL = "langwatch/decision-1";
const isDecisionModel = (model: string) => model === DECISION_MODEL;
const STORED: EvaluatorEngine = {
  kind: "decision",
  resultType: "pass_fail",
  questions: [{ id: "tone", kind: "boolean", instructions: "Is the reply polite?" }],
  reasons: {
    options: [{ name: "wrong_order", description: "Changed the wrong order" }],
    askWhen: "fail",
  },
};

const configOn = (model: string) => ({
  evaluatorType: "langevals/llm_boolean",
  settings: { model, prompt: "Handled right?" },
});

describe("given an engine whose score question names its levels", () => {
  const onLevels = (min: number, max: number) => ({
    ...STORED,
    questions: [{ id: "effort", kind: "score", instructions: "Effort?", range: { min, max } }],
  });

  /** @scenario "No request asks a score question on more than ten levels" */
  it("takes 2 to 10 levels and refuses more, wherever an engine is sent", () => {
    expect(evaluatorEngineSchema.validate(onLevels(1, 10))).toBe(true);
    expect(evaluatorEngineSchema.validate(onLevels(1, 11))).toBe(false);
    expect(evaluatorEngineSchema.validate(onLevels(0, 10_000_000))).toBe(false);
    expect(evaluatorEngineSchema.validate(onLevels(4, 4))).toBe(false);
  });
});

describe("Feature: A decision model judge's questions and reasons are read with its engine", () => {
  describe("given a version whose stored engine is the decision engine with a question and reasons", () => {
    describe("when the legacy fields still name a decision model", () => {
      /** @scenario A stored decision engine keeps its questions while its model stays a decision model */
      it("reads the question and the reasons with it", () => {
        expect(
          readEvaluatorEngine({
            type: "evaluator",
            config: configOn(DECISION_MODEL),
            engine: STORED,
            isDecisionModel,
          }),
        ).toEqual({ kind: "engine", engine: STORED });
      });

      /** @scenario A stored decision engine keeps its questions while its model stays a decision model */
      it("keeps them when a previous release also stored failing answers it derived without them", () => {
        expect(
          readEvaluatorEngine({
            type: "evaluator",
            config: configOn(DECISION_MODEL),
            engine: { ...STORED, failOn: ["true"] },
            isDecisionModel,
          }),
        ).toEqual({ kind: "engine", engine: { ...STORED, failOn: ["true"] } });
      });
    });

    describe("when the legacy fields now name another model", () => {
      /** @scenario A stored decision engine keeps its questions while its model stays a decision model */
      it("reads the LLM judge engine without them", () => {
        expect(
          readEvaluatorEngine({
            type: "evaluator",
            config: configOn("openai/gpt-6-luna"),
            engine: STORED,
            isDecisionModel,
          }),
        ).toEqual({ kind: "engine", engine: { kind: "llm_judge", resultType: "pass_fail" } });
      });

      /** @scenario A stored decision engine keeps its questions while its model stays a decision model */
      it("runs a monitor overriding the model as the LLM judge, without them", () => {
        expect(
          judgeEngineOnSettings({
            engine: STORED,
            settings: { model: "openai/gpt-6-luna" },
            isDecisionModel,
          }),
        ).toEqual({ kind: "llm_judge", resultType: "pass_fail" });
        expect(
          judgeEngineOnSettings({
            engine: STORED,
            settings: { model: DECISION_MODEL },
            isDecisionModel,
          }),
        ).toEqual(STORED);
      });
    });
  });
});
