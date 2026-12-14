/**
 * @vitest-environment node
 * Model resolution chain for runs.
 */

import { findAliasTarget, findFeatureByKey } from "@langwatch/model-provider-contract";
import { describe, expect, it, vi } from "vitest";

import {
  JUDGE_MODEL_FEATURE_KEY,
  resolveRunModels,
  SIMULATOR_MODEL_FEATURE_KEY,
  withPlanModels,
  withResolvedModels,
} from "../features/run/run-models.ts";

/** Answers every feature key with a name that says which key was asked. */
function projectDefaults() {
  return vi.fn(async (featureKey: string) => `default-for/${featureKey}`);
}

describe("the models a run resolves", () => {
  describe("when the run plan names a model", () => {
    /** @scenario "A run plan that names a model resolves that model" */
    it("takes the plan's model over the case's own", async () => {
      const resolveFeatureModel = projectDefaults();

      const models = await resolveRunModels({
        plan: { simulatorModel: "openai/gpt-5-mini" },
        scenario: { simulatorModel: "openai/gpt-5-mini" },
        resolveFeatureModel,
      });

      expect(models.simulatorModel).toBe("openai/gpt-5-mini");
      expect(resolveFeatureModel).not.toHaveBeenCalledWith(SIMULATOR_MODEL_FEATURE_KEY);
    });
  });

  describe("when the run plan names no model", () => {
    /** @scenario "A scenario answers when its run plan names no model" */
    it("takes the case's own model", async () => {
      const resolveFeatureModel = projectDefaults();

      const models = await resolveRunModels({
        plan: { judgeModel: null },
        scenario: { judgeModel: "anthropic/claude-sonnet-4" },
        resolveFeatureModel,
      });

      expect(models.judgeModel).toBe("anthropic/claude-sonnet-4");
      expect(resolveFeatureModel).not.toHaveBeenCalledWith(JUDGE_MODEL_FEATURE_KEY);
    });
  });

  describe("when neither the plan nor the case names a model", () => {
    /**
     * @scenario "The project default answers when neither the plan nor the scenario names a model"
     */
    it("reads the project default of each role", async () => {
      const models = await resolveRunModels({
        plan: {},
        scenario: {},
        resolveFeatureModel: projectDefaults(),
      });

      expect(models).toEqual({
        simulatorModel: `default-for/${SIMULATOR_MODEL_FEATURE_KEY}`,
        judgeModel: `default-for/${JUDGE_MODEL_FEATURE_KEY}`,
      });
    });
  });

  describe("when the project's Judge column is set", () => {
    /** @scenario "A scenario run judges with the Judge model" */
    it("judges with the model the Judge role's feature resolves", async () => {
      const resolveFeatureModel = vi.fn(async (featureKey: string) =>
        findFeatureByKey(featureKey)[0]?.role === "JUDGE"
          ? "anthropic/judge-pick"
          : "openai/default",
      );

      const models = await resolveRunModels({ plan: {}, scenario: {}, resolveFeatureModel });

      expect(models.judgeModel).toBe("anthropic/judge-pick");
      expect(models.simulatorModel).toBe("openai/default");
    });
  });

  describe("when the model named is a latest alias", () => {
    // The registry moves, so the expected concrete id comes from the same
    // resolver the picker reads, not from a value written down here.
    const simulatorAlias = "openai/latest";
    const judgeAlias = "anthropic/latest-mini";

    it("has a concrete model for each alias in the registry", () => {
      expect(findAliasTarget(simulatorAlias)[0]).toBeTruthy();
      expect(findAliasTarget(judgeAlias)[0]).toBeTruthy();
    });

    /** @scenario "A latest alias expands where the run models resolve" */
    it("expands the plan's alias to the concrete model", async () => {
      const models = await resolveRunModels({
        plan: { simulatorModel: simulatorAlias },
        scenario: {},
        resolveFeatureModel: projectDefaults(),
      });

      expect(models.simulatorModel).toBe(findAliasTarget(simulatorAlias)[0]);
      expect(models.simulatorModel).not.toBe(simulatorAlias);
    });

    /** @scenario "A latest alias resolves to the concrete model the run is stamped with" */
    it("expands the case's own alias to the concrete model", async () => {
      const models = await resolveRunModels({
        plan: { judgeModel: null },
        scenario: { judgeModel: judgeAlias },
        resolveFeatureModel: projectDefaults(),
      });

      expect(models.judgeModel).toBe(findAliasTarget(judgeAlias)[0]);
      expect(models.judgeModel).not.toBe(judgeAlias);
    });

    it("leaves a concrete model id unchanged", async () => {
      const models = await resolveRunModels({
        plan: { simulatorModel: "openai/gpt-5-mini" },
        scenario: {},
        resolveFeatureModel: projectDefaults(),
      });

      expect(models.simulatorModel).toBe("openai/gpt-5-mini");
    });
  });
});

describe("the resolved-model entries of the reserved namespace", () => {
  describe("when both models resolved", () => {
    it("names both", () => {
      expect(
        withResolvedModels({
          simulatorModel: "openai/gpt-5-mini",
          judgeModel: "openai/gpt-5",
        }),
      ).toEqual({
        resolvedSimulatorModel: "openai/gpt-5-mini",
        resolvedJudgeModel: "openai/gpt-5",
      });
    });
  });

  describe("when no model resolved", () => {
    it("writes nothing at all", () => {
      expect(withResolvedModels(undefined)).toEqual({});
    });
  });
});

describe("the plan-pick entries of the reserved namespace", () => {
  describe("when a launch names its simulator, judge and target models", () => {
    it("records all three", () => {
      expect(
        withPlanModels({
          simulatorModel: "openai/gpt-6-luna",
          judgeModel: "openai/gpt-6-luna",
          targetModel: "openai/gpt-6-luna",
        }),
      ).toEqual({
        simulatorModel: "openai/gpt-6-luna",
        judgeModel: "openai/gpt-6-luna",
        targetModel: "openai/gpt-6-luna",
      });
    });
  });

  describe("when a plan names none", () => {
    it("records nothing, so the run reads as one with no plan pick", () => {
      expect(withPlanModels({ simulatorModel: null, judgeModel: undefined })).toEqual({});
    });
  });
});
