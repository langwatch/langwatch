/**
 * What a run refused for its models records for the customer to read.
 *
 * @see specs/scenarios/execution-blocked-by-configuration.feature
 */
import {
  ModelNotConfiguredError,
  ModelRestrictedForFeatureError,
} from "@langwatch/model-provider-contract";
import { describe, expect, it } from "vitest";

import { buildFailureResults, resolveScenarioError, scenarioErrorTitle } from "../index.ts";

const PROJECT_ID = "project_test";

/** The refusal as the run stores it, read back the way the drawer reads it. */
function recordedRefusal(error: Error) {
  const results = buildFailureResults({ cancelled: false, error: error.message });
  return { results, shown: resolveScenarioError(results.error) };
}

describe("given a run refused because a model is not set", () => {
  describe("when the refusal is recorded on the run", () => {
    /** @scenario A run refused for a missing model tells the customer which model to set and where */
    it.each([
      {
        featureKey: "scenarios.user_simulator",
        role: "DEFAULT" as const,
        subject: "the simulated user",
        column: "Default",
      },
      {
        featureKey: "scenarios.judge",
        role: "JUDGE" as const,
        subject: "the judge",
        column: "Judge or Default",
      },
      {
        featureKey: "scenarios.agent_under_test",
        role: "DEFAULT" as const,
        subject: "the prompt being tested",
        column: "Default",
      },
    ])("names $subject and where to set its model", ({ featureKey, role, subject, column }) => {
      const { results, shown } = recordedRefusal(
        new ModelNotConfiguredError({
          featureKey,
          role,
          featureDisplayName: "Scenario model",
          projectId: PROJECT_ID,
        }),
      );

      expect(shown).toEqual({
        code: "scenario_model_not_configured",
        message: `No model is set for ${subject}, so the simulation could not start.`,
        hint: `Go to Settings > Model providers, set a ${column} model under Default models, then run again.`,
      });
      expect(scenarioErrorTitle(shown.code)).toBe("Choose a model first");
      expect(results.reasoning).toBe(shown.message);

      const recorded = JSON.stringify(results);
      expect(recorded).not.toContain(PROJECT_ID);
      expect(recorded).not.toContain(featureKey);
      expect(recorded).not.toContain("role:");
    });
  });
});

describe("given a run refused because its only model is restricted", () => {
  describe("when the refusal is recorded on the run", () => {
    /** @scenario A run refused for a restricted model is not told that no model is set */
    it("says the model is not allowed, not that none is set", () => {
      const { shown } = recordedRefusal(
        new ModelRestrictedForFeatureError({
          featureKey: "scenarios.user_simulator",
          role: "DEFAULT",
          featureDisplayName: "Scenario user simulator",
          projectId: PROJECT_ID,
          restrictedModels: ["openai_codex/gpt-test"],
        }),
      );

      expect(shown.code).toBe("scenario_model_not_allowed_for_surface");
      expect(shown.message).not.toMatch(/no model/i);
    });
  });
});
