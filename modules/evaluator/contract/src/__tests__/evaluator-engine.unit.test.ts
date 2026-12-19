/**
 * @vitest-environment node
 * @see modules/evaluator/specs/evaluator-engine.feature
 */
import { describe, expect, it } from "vitest";

import {
  deriveEvaluatorEngine,
  engineRunsCode,
  evaluatorTypeAliasOfEngine,
  evaluatorTypeAliasOfVersion,
  judgeEngineOnSettings,
  parseStoredEvaluatorEngine,
  queryEngineOfSettings,
  readEvaluatorEngine,
  RULE_BASED_EVALUATOR_TYPES,
  AVAILABLE_EVALUATORS,
  type EvaluatorEngine,
} from "../index.ts";

const DECISION_MODEL = "langwatch/decision-1";
const isDecisionModel = (model: string) => model === DECISION_MODEL;

function engineOf(input: { type: string; config: unknown }) {
  return deriveEvaluatorEngine({ ...input, isDecisionModel });
}

const derived = (engine: EvaluatorEngine) => ({ kind: "derived", engine });
const alias = (evaluatorType: string) => ({ kind: "alias", evaluatorType });
const read = (engine: EvaluatorEngine) => ({ kind: "engine", engine });

describe("Feature: The engine an evaluator judges with", () => {
  describe("given evaluators saved before engines existed", () => {
    /** @scenario Each legacy evaluator maps onto one engine */
    it("maps the three LLM judges onto the LLM judge by result", () => {
      expect(
        engineOf({ type: "evaluator", config: { evaluatorType: "langevals/llm_boolean" } }),
      ).toEqual(derived({ kind: "llm_judge", resultType: "pass_fail" }));
      expect(
        engineOf({ type: "evaluator", config: { evaluatorType: "langevals/llm_score" } }),
      ).toEqual(derived({ kind: "llm_judge", resultType: "score" }));
      expect(
        engineOf({ type: "evaluator", config: { evaluatorType: "langevals/llm_category" } }),
      ).toEqual(derived({ kind: "llm_judge", resultType: "category" }));
    });

    /** @scenario Each legacy evaluator maps onto one engine */
    it("maps an LLM judge on a decision model onto the decision engine", () => {
      expect(
        engineOf({
          type: "evaluator",
          config: {
            evaluatorType: "langevals/llm_category",
            settings: { model: DECISION_MODEL },
          },
        }),
      ).toEqual(derived({ kind: "decision", resultType: "category" }));
    });

    /** @scenario Each legacy evaluator maps onto one engine */
    it("maps any other built-in check onto the specialised engine naming it", () => {
      expect(
        engineOf({ type: "evaluator", config: { evaluatorType: "langevals/exact_match" } }),
      ).toEqual(derived({ kind: "specialised", evaluatorType: "langevals/exact_match" }));
    });

    /** @scenario Each legacy evaluator maps onto one engine */
    it("maps PII detection onto the PII engine", () => {
      expect(
        engineOf({ type: "evaluator", config: { evaluatorType: "presidio/pii_detection" } }),
      ).toEqual(derived({ kind: "pii" }));
    });

    /** @scenario Each legacy evaluator maps onto one engine */
    it("maps code onto inline code and a workflow onto workflow code", () => {
      expect(engineOf({ type: "code", config: { code: "x" } })).toEqual(
        derived({
          kind: "code",
          source: "inline",
        }),
      );
      expect(engineOf({ type: "workflow", config: {} })).toEqual(
        derived({
          kind: "code",
          source: "workflow",
        }),
      );
    });
  });

  describe("given an engine", () => {
    /** @scenario The legacy evaluator type is derived back from the engine */
    it("derives the legacy type an LLM judge or decision engine reads as", () => {
      expect(
        evaluatorTypeAliasOfEngine({ engine: { kind: "llm_judge", resultType: "pass_fail" } }),
      ).toEqual(alias("langevals/llm_boolean"));
      expect(
        evaluatorTypeAliasOfEngine({ engine: { kind: "decision", resultType: "score" } }),
      ).toEqual(alias("langevals/llm_score"));
      expect(
        evaluatorTypeAliasOfEngine({ engine: { kind: "llm_judge", resultType: "category" } }),
      ).toEqual(alias("langevals/llm_category"));
    });

    /** @scenario The legacy evaluator type is derived back from the engine */
    it("derives the check a specialised engine names and the code addresses", () => {
      expect(
        evaluatorTypeAliasOfEngine({
          engine: { kind: "specialised", evaluatorType: "langevals/exact_match" },
        }),
      ).toEqual(alias("langevals/exact_match"));
      expect(evaluatorTypeAliasOfEngine({ engine: { kind: "pii" } })).toEqual(
        alias("presidio/pii_detection"),
      );
      expect(
        evaluatorTypeAliasOfEngine({
          engine: { kind: "code", source: "inline" },
          evaluatorId: "evaluator_1",
        }),
      ).toEqual(alias("code/evaluator_1"));
      expect(
        evaluatorTypeAliasOfEngine({
          engine: { kind: "code", source: "workflow" },
          workflowId: "workflow_1",
        }),
      ).toEqual(alias("custom/workflow_1"));
    });

    /** @scenario The legacy evaluator type is derived back from the engine */
    it("has no legacy type for an agent engine", () => {
      expect(
        evaluatorTypeAliasOfEngine({ engine: { kind: "agent", resultType: "pass_fail" } }),
      ).toEqual({ kind: "no_alias" });
    });

    /** @scenario The legacy evaluator type is derived back from the engine */
    it("round-trips every legacy built-in type through its engine", () => {
      for (const evaluatorType of [
        "langevals/llm_boolean",
        "langevals/llm_score",
        "langevals/llm_category",
        "langevals/exact_match",
        "openai/moderation",
      ]) {
        const mapped = engineOf({ type: "evaluator", config: { evaluatorType } });
        if (mapped.kind !== "derived") throw new Error(`${evaluatorType} maps onto no engine`);
        expect(evaluatorTypeAliasOfEngine({ engine: mapped.engine })).toEqual(alias(evaluatorType));
      }
    });
  });

  describe("given an evaluator whose legacy type the catalogue does not hold", () => {
    /** @scenario An unknown legacy evaluator type maps onto no engine */
    it("maps onto no engine and names the type", () => {
      expect(
        deriveEvaluatorEngine({
          type: "evaluator",
          config: { evaluatorType: "langevals/retired_check" },
          isDecisionModel,
        }),
      ).toEqual({ kind: "unknown_evaluator_type", evaluatorType: "langevals/retired_check" });
      expect(deriveEvaluatorEngine({ type: "evaluator", config: {}, isDecisionModel })).toEqual({
        kind: "unknown_evaluator_type",
        evaluatorType: null,
      });
    });
  });

  describe("given an evaluator whose config names a key every object inherits", () => {
    /** @scenario A name every object inherits is no evaluator type */
    it("maps onto no engine and names the type", () => {
      for (const evaluatorType of ["constructor", "toString", "__proto__"]) {
        expect(engineOf({ type: "evaluator", config: { evaluatorType } })).toEqual({
          kind: "unknown_evaluator_type",
          evaluatorType,
        });
      }
    });
  });

  describe("given an LLM judge saved with its model at the top level of its config", () => {
    /** @scenario A judge saved with its model at the top level of its config reads that model */
    it("maps onto the decision engine when that model is a decision model", () => {
      expect(
        engineOf({
          type: "evaluator",
          config: { evaluatorType: "langevals/llm_boolean", settings: {}, model: DECISION_MODEL },
        }),
      ).toEqual(derived({ kind: "decision", resultType: "pass_fail" }));
    });

    /** @scenario A judge saved with its model at the top level of its config reads that model */
    it("reads the nested model when the nested settings name one", () => {
      expect(
        engineOf({
          type: "evaluator",
          config: {
            evaluatorType: "langevals/llm_boolean",
            settings: { model: "openai/gpt-6-luna" },
            model: DECISION_MODEL,
          },
        }),
      ).toEqual(derived({ kind: "llm_judge", resultType: "pass_fail" }));
    });
  });

  describe("given a judge engine and the settings a run hands the judge", () => {
    /** @scenario A run records the judge engine its effective settings dispatch */
    it("records the engine the effective model dispatches", () => {
      const judge: EvaluatorEngine = { kind: "llm_judge", resultType: "score" };
      const decision: EvaluatorEngine = { kind: "decision", resultType: "score" };

      expect(
        judgeEngineOnSettings({
          engine: judge,
          settings: { model: DECISION_MODEL },
          isDecisionModel,
        }),
      ).toEqual(decision);
      expect(
        judgeEngineOnSettings({
          engine: decision,
          settings: { model: "openai/gpt-6-luna" },
          isDecisionModel,
        }),
      ).toEqual(judge);
      expect(judgeEngineOnSettings({ engine: decision, settings: null, isDecisionModel })).toEqual(
        judge,
      );
    });

    /** @scenario A run records the judge engine its effective settings dispatch */
    it("records any other engine as it is", () => {
      const specialised: EvaluatorEngine = {
        kind: "specialised",
        evaluatorType: "langevals/exact_match",
      };
      expect(
        judgeEngineOnSettings({
          engine: specialised,
          settings: { model: DECISION_MODEL },
          isDecisionModel,
        }),
      ).toEqual(specialised);
    });
  });

  describe("given a version written before engines were recorded", () => {
    /** @scenario A version without an engine reads the engine its legacy fields name */
    it("reads the engine its legacy fields map onto", () => {
      expect(
        readEvaluatorEngine({
          type: "evaluator",
          config: { evaluatorType: "langevals/llm_boolean", settings: { model: DECISION_MODEL } },
          engine: null,
          isDecisionModel,
        }),
      ).toEqual(read({ kind: "decision", resultType: "pass_fail" }));
    });
  });

  describe("given a stored engine the legacy fields no longer name", () => {
    /** @scenario A stored engine the legacy fields no longer name is stale */
    it("reads the engine the legacy fields name", () => {
      expect(
        readEvaluatorEngine({
          type: "evaluator",
          config: { evaluatorType: "langevals/llm_boolean", settings: { model: DECISION_MODEL } },
          engine: { kind: "llm_judge", resultType: "pass_fail" },
          isDecisionModel,
        }),
      ).toEqual(read({ kind: "decision", resultType: "pass_fail" }));
    });

    /** @scenario A stored engine the legacy fields no longer name is stale */
    it("keeps a stored engine that has no legacy type to disagree with", () => {
      expect(
        readEvaluatorEngine({
          type: "evaluator",
          config: {},
          engine: { kind: "agent", resultType: "score" },
          isDecisionModel,
        }),
      ).toEqual(read({ kind: "agent", resultType: "score" }));
    });
  });

  describe("given a stored engine of a kind this release does not know", () => {
    /** @scenario A stored engine this release cannot read is ignored */
    it("parses as no engine and the legacy fields decide", () => {
      const stored = { kind: "telepathy", strength: 9 };
      expect(parseStoredEvaluatorEngine(stored)).toBeNull();
      expect(
        readEvaluatorEngine({
          type: "evaluator",
          config: { evaluatorType: "langevals/exact_match" },
          engine: stored,
          isDecisionModel,
        }),
      ).toEqual(read({ kind: "specialised", evaluatorType: "langevals/exact_match" }));
    });

    /** @scenario A stored engine this release cannot read is ignored */
    it("drops fields it does not know on a kind it knows", () => {
      expect(
        parseStoredEvaluatorEngine({ kind: "llm_judge", resultType: "score", examples: ["x"] }),
      ).toEqual({ kind: "llm_judge", resultType: "score" });
    });
  });

  describe("given the type a version runs as", () => {
    /** @scenario The legacy evaluator type is derived back from the engine */
    it("prefers the legacy name, then the engine alias, then none", () => {
      expect(
        evaluatorTypeAliasOfVersion({
          type: "evaluator",
          config: { evaluatorType: "langevals/exact_match" },
          engine: { kind: "llm_judge", resultType: "score" },
        }),
      ).toEqual(alias("langevals/exact_match"));
      expect(
        evaluatorTypeAliasOfVersion({ type: "code", config: {}, evaluatorId: "evaluator_1" }),
      ).toEqual(alias("code/evaluator_1"));
      expect(
        evaluatorTypeAliasOfVersion({ type: "workflow", config: {}, workflowId: "workflow_2" }),
      ).toEqual(alias("custom/workflow_2"));
      expect(
        evaluatorTypeAliasOfVersion({
          type: "evaluator",
          config: {},
          engine: { kind: "agent", resultType: "pass_fail" },
        }),
      ).toEqual({ kind: "no_alias" });
    });
  });

  describe("engineRunsCode()", () => {
    /** @scenario A built-in check that follows fixed rules reads as code, not a model */
    it("reads rule-based built-in checks and code as code, and models as models", () => {
      for (const evaluatorType of [
        "langevals/exact_match",
        "langevals/valid_format",
        "langevals/competitor_blocklist",
        "langevals/basic",
        "ragas/bleu_score",
        "ragas/rouge_score",
        "ragas/context_f1",
        "ragas/context_precision",
        "ragas/context_recall",
      ]) {
        expect(engineRunsCode({ kind: "specialised", evaluatorType })).toBe(true);
      }
      expect(engineRunsCode({ kind: "pii" })).toBe(false);
      expect(
        engineRunsCode({ kind: "specialised", evaluatorType: "lingua/language_detection" }),
      ).toBe(false);
      expect(engineRunsCode({ kind: "code", source: "inline" })).toBe(true);
      expect(engineRunsCode({ kind: "code", source: "workflow" })).toBe(true);
      expect(engineRunsCode({ kind: "llm_judge", resultType: "pass_fail" })).toBe(false);
      expect(engineRunsCode({ kind: "decision", resultType: "score" })).toBe(false);
      expect(engineRunsCode(queryEngineOfSettings({}))).toBe(false);
    });

    it("names only checks the catalogue ships", () => {
      for (const evaluatorType of RULE_BASED_EVALUATOR_TYPES) {
        expect(Object.hasOwn(AVAILABLE_EVALUATORS, evaluatorType)).toBe(true);
      }
    });
  });
});
