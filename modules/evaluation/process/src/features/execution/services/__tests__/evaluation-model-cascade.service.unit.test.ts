/** @see modules/evaluation/specs/online-evaluation-topic-clustering.feature */
import {
  type ModelProviderApi,
  ModelNotConfiguredError,
  ModelRestrictedForFeatureError,
} from "@langwatch/model-provider-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { EvaluationModelCascadeService } from "../evaluation-model-cascade.service.ts";

const NAMING = "analytics.topic_clustering_llm";
const missing = {
  featureKey: NAMING,
  role: "FAST" as const,
  featureDisplayName: "Topic clustering",
  projectId: "project-1",
};

function modelToCall(resolve: ModelProviderApi["resolveModelForFeature"]) {
  return EvaluationModelCascadeService.create(
    createApiFixture<ModelProviderApi>({ resolveModelForFeature: resolve }),
  ).findModelToCall({ projectId: "project-1", featureKey: NAMING });
}

describe("the model a feature's call runs on", () => {
  /** @scenario "The budgets are asked for the model the grouping would call" */
  it("is the one the call itself resolves", async () => {
    const model = await modelToCall(async () => ({
      model: "openai/gpt-6-luna",
      source: "role_default",
      scope: "organization",
      feature: {
        key: NAMING,
        role: "FAST",
        displayName: "Topic clustering",
        description: "Names the topics",
      },
    }));

    expect(model).toBe("openai/gpt-6-luna");
  });

  /** @scenario "The budgets are asked for the model the grouping would call" */
  it.each([
    ["none is set", new ModelNotConfiguredError(missing)],
    [
      "every one set may not run it",
      new ModelRestrictedForFeatureError({ ...missing, restrictedModels: ["openai_codex/gpt-6"] }),
    ],
  ])("is none when %s", async (_title, refusal) => {
    await expect(
      modelToCall(async () => {
        throw refusal;
      }),
    ).resolves.toBeNull();
  });

  it("passes on any other failure", async () => {
    const failure = new Error("connection lost");

    await expect(
      modelToCall(async () => {
        throw failure;
      }),
    ).rejects.toBe(failure);
  });
});
