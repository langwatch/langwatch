/**
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-deterministic.feature
 */
import { describe, expect, it } from "vitest";

import {
  evaluatorTypeAliasOfEngine,
  evaluatorTypeAliasOfVersion,
  parseStoredEvaluatorEngine,
  QUERY_EVALUATOR_TYPE,
  queryEngineOfSettings,
  readEvaluatorEngine,
} from "../index.ts";

const isDecisionModel = () => false;

describe("the query engine", () => {
  describe("given an evaluator whose config names langwatch/query", () => {
    /** @scenario The engine is read from the evaluator's config */
    it("reads the result type and column from its settings", () => {
      const reading = readEvaluatorEngine({
        type: "evaluator",
        config: {
          evaluatorType: QUERY_EVALUATOR_TYPE,
          settings: { resultType: "score", column: "repeats" },
        },
        isDecisionModel,
      });

      expect(reading).toEqual({
        kind: "engine",
        engine: { kind: "query", resultType: "score", column: "repeats", failOnMatch: true },
      });
    });

    /** @scenario The engine is read from the evaluator's config */
    it("keeps the readable settings when one is unreadable", () => {
      expect(
        queryEngineOfSettings({ resultType: "score", column: "", failOnMatch: false }),
      ).toEqual({ kind: "query", resultType: "score", column: "matched", failOnMatch: false });
    });

    /** @scenario The engine is read from the evaluator's config */
    it("keeps a match that passes", () => {
      expect(queryEngineOfSettings({ column: "found", failOnMatch: false })).toEqual({
        kind: "query",
        resultType: "matched",
        column: "found",
        failOnMatch: false,
      });
    });
  });

  describe("given a stored engine of kind query with no other fields", () => {
    /** @scenario A stored query engine with no fields reads as Matched on the column matched */
    it("reads Matched or No match on the column matched, failing on a match", () => {
      expect(parseStoredEvaluatorEngine({ kind: "query" })).toEqual({
        kind: "query",
        resultType: "matched",
        column: "matched",
        failOnMatch: true,
      });
    });
  });

  describe("given the legacy type of a query engine", () => {
    /** @scenario The query engine's legacy type is langwatch/query */
    it("is langwatch/query, from the engine and from the version", () => {
      expect(evaluatorTypeAliasOfEngine({ engine: queryEngineOfSettings({}) })).toEqual({
        kind: "alias",
        evaluatorType: QUERY_EVALUATOR_TYPE,
      });
      expect(
        evaluatorTypeAliasOfVersion({ type: "evaluator", config: {}, engine: { kind: "query" } }),
      ).toEqual({ kind: "alias", evaluatorType: QUERY_EVALUATOR_TYPE });
    });
  });
});
