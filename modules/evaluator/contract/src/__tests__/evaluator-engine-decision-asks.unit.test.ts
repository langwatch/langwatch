/**
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-decision-questions.feature
 */
import { describe, expect, it } from "vitest";

import {
  askedScoreRangeOf,
  decisionAsksCheckOf,
  decisionAsksOf,
  type EvaluatorEngine,
  evaluatorEngineSchema,
  judgeEngineOnSettings,
  readEvaluatorEngine,
  storedEvaluatorEngineSchema,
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

  /** @scenario "A stored question scored 0 to 100 keeps running, and only a save refuses it" */
  /** @scenario "No request asks a score question on more than ten levels" */
  it("reads a stored 0 to 100 question whole, which a save refuses", () => {
    const wide = evaluatorEngineSchema.parse(onLevels(0, 100));

    expect(storedEvaluatorEngineSchema.parse(wide)).toEqual(wide);
    expect(
      readEvaluatorEngine({
        type: "evaluator",
        config: configOn(DECISION_MODEL),
        engine: wide,
        isDecisionModel,
      }),
    ).toEqual({ kind: "engine", engine: wide });
    expect(decisionAsksCheckOf({ resultType: "pass_fail", ...decisionAsksOf(wide) })).toEqual({
      kind: "refused",
      message: "Question effort scores on 2 to 10 whole levels.",
    });
  });

  /** @scenario "No request asks a score question on more than ten levels" */
  it("asks 2 to 10 levels as they are and any other range on ten", () => {
    const ten = { min: 1, max: 10 };

    expect(askedScoreRangeOf({ min: 0, max: 1 })).toEqual({ min: 0, max: 1 });
    expect(askedScoreRangeOf({ min: 3, max: 12 })).toEqual({ min: 3, max: 12 });
    expect(askedScoreRangeOf({ min: 1, max: 11 })).toEqual(ten);
    expect(askedScoreRangeOf({ min: 0, max: 10_000_000 })).toEqual(ten);
    expect(askedScoreRangeOf({ min: 4, max: 4 })).toEqual(ten);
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
