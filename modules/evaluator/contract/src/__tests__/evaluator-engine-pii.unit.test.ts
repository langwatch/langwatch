/**
 * @vitest-environment node
 * @see modules/evaluator/specs/evaluator-engine.feature
 */
import { describe, expect, it } from "vitest";

import {
  evaluatorTypeAliasOfVersion,
  PII_DETECTION_EVALUATOR,
  readEvaluatorEngine,
} from "../index.ts";
import {
  evaluatorTypeAliasOfVersion as previousAliasOfVersion,
  parseStoredEvaluatorEngine as previousParseStored,
  readEvaluatorEngine as previousReadEngine,
} from "./previous-release/evaluator-engine-alias.ts";

const isDecisionModel = () => false;

/** What this release writes for a PII evaluator saved in the online evaluation editor. */
const SAVED_PII = {
  type: "evaluator",
  config: {
    evaluatorType: PII_DETECTION_EVALUATOR,
    settings: { entities: { person: true, email_address: true }, min_threshold: 0.7 },
  },
  engine: { kind: "pii" },
} as const;

describe("Feature: The engine an evaluator judges with, PII", () => {
  describe("given a version a previous release saved with the specialised engine", () => {
    /** @scenario A stored specialised engine naming PII detection reads as the PII engine */
    it("reads the PII engine", () => {
      expect(
        readEvaluatorEngine({
          type: "evaluator",
          config: { evaluatorType: PII_DETECTION_EVALUATOR },
          engine: { kind: "specialised", evaluatorType: PII_DETECTION_EVALUATOR },
          isDecisionModel,
        }),
      ).toEqual({ kind: "engine", engine: { kind: "pii" } });
    });
  });

  describe("given a PII evaluator this release saved", () => {
    /** @scenario A previous release reads a PII evaluator this release saved */
    it("this release reads its PII engine", () => {
      expect(readEvaluatorEngine({ ...SAVED_PII, isDecisionModel })).toEqual({
        kind: "engine",
        engine: { kind: "pii" },
      });
    });

    describe("when the previous release reads it", () => {
      /** @scenario A previous release reads a PII evaluator this release saved */
      it("parses the stored engine as none, without throwing", () => {
        expect(() => previousParseStored(SAVED_PII.engine)).not.toThrow();
        expect(previousParseStored(SAVED_PII.engine)).toBeNull();
      });

      /** @scenario A previous release reads a PII evaluator this release saved */
      it("derives the specialised engine naming PII detection from the config", () => {
        expect(previousReadEngine({ ...SAVED_PII, isDecisionModel })).toEqual({
          kind: "engine",
          engine: { kind: "specialised", evaluatorType: PII_DETECTION_EVALUATOR },
        });
      });

      /** @scenario A previous release reads a PII evaluator this release saved */
      it("runs it as PII detection, the type that dispatches to the PII model", () => {
        expect(previousAliasOfVersion(SAVED_PII)).toEqual({
          kind: "alias",
          evaluatorType: PII_DETECTION_EVALUATOR,
        });
        expect(evaluatorTypeAliasOfVersion(SAVED_PII)).toEqual({
          kind: "alias",
          evaluatorType: PII_DETECTION_EVALUATOR,
        });
      });

      /** @scenario A previous release reads a PII evaluator this release saved */
      it("needs the type in the config, since the engine alone names nothing to it", () => {
        const engineOnly = { type: "evaluator", config: {}, engine: { kind: "pii" } };
        expect(previousAliasOfVersion(engineOnly)).toEqual({ kind: "no_alias" });
        expect(evaluatorTypeAliasOfVersion(engineOnly)).toEqual({
          kind: "alias",
          evaluatorType: PII_DETECTION_EVALUATOR,
        });
      });
    });
  });
});
