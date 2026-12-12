/**
 * @vitest-environment node
 *
 * @see specs/scenarios/execution-blocked-by-configuration.feature
 */
import {
  ModelRestrictedForFeatureError,
  type ModelProviderApi,
  type ModelProviderResolution,
} from "@langwatch/model-provider-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { ScenarioExecutionLookupService } from "../../../../services/scenario-execution-lookup.service.ts";
import type { ScenarioService } from "../../../../services/scenario.service.ts";
import { ScenarioPrefetchModelResolutionService } from "../scenario-prefetch-model-resolution.service.ts";

const PROJECT_ID = "project_test";
const FALLBACK_MODEL = "openai/gpt-5-mini";

const httpAdapter = {
  type: "http" as const,
  agentId: "agent_test",
  url: "https://agent.example.com",
  method: "POST",
  headers: [],
  secrets: {},
};

function resolutionOf(model: string): ModelProviderResolution {
  return {
    model,
    source: "role_default",
    scope: "project",
    feature: {
      key: "scenarios.user_simulator",
      role: "DEFAULT",
      displayName: "Scenario simulator",
      description: "",
    },
  };
}

/** The real lookup service over a project with no default read, and a fake feature resolver. */
function serviceWithResolver({
  resolveModelForFeature,
}: {
  resolveModelForFeature: ModelProviderApi["resolveModelForFeature"];
}) {
  const lookups = ScenarioExecutionLookupService.create({
    scenarios: createApiFixture<ScenarioService>(),
    projects: createApiFixture<ProjectApi>(),
    modelProviders: createApiFixture<ModelProviderApi>({
      findResolvedDefault: async () => null,
      resolveModelForFeature,
    }),
  });
  return ScenarioPrefetchModelResolutionService.create({ lookups });
}

const resolveRun = (service: ScenarioPrefetchModelResolutionService) =>
  service.resolve({
    projectId: PROJECT_ID,
    adapter: httpAdapter,
    scenario: { simulatorModel: null, judgeModel: null },
    plan: undefined,
  });

describe("given a project with no default model for scenarios", () => {
  describe("when the model-provider resolver still finds a usable model", () => {
    /** @scenario A project with no default model runs on the model the resolver finds */
    it("runs the simulator and judge on that model and does not refuse", async () => {
      const asked: string[] = [];
      const service = serviceWithResolver({
        resolveModelForFeature: async ({ featureKey }) => {
          asked.push(featureKey);
          return resolutionOf(FALLBACK_MODEL);
        },
      });

      const result = await resolveRun(service);

      expect(result).toEqual({
        success: true,
        adapter: undefined,
        simulator: FALLBACK_MODEL,
        judge: FALLBACK_MODEL,
      });
      expect(asked).toEqual(["scenarios.user_simulator", "scenarios.judge"]);
    });
  });

  describe("when the resolver finds only a model restricted for the feature", () => {
    /** @scenario A project whose only models are restricted for a scenario feature gets the run refused, logged as a warning */
    it("refuses the run with the restriction message, as a configuration block", async () => {
      const restricted = new ModelRestrictedForFeatureError({
        featureKey: "scenarios.user_simulator",
        role: "DEFAULT",
        featureDisplayName: "Scenario simulator",
        projectId: PROJECT_ID,
        restrictedModels: ["openai_codex/gpt-test"],
      });
      const service = serviceWithResolver({
        resolveModelForFeature: async () => {
          throw restricted;
        },
      });

      const result = await resolveRun(service);

      expect(result).toEqual({
        success: false,
        result: { success: false, error: restricted.message, reason: "model_not_configured" },
      });
    });
  });
});
