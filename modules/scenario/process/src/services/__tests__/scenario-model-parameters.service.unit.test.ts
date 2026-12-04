/**
 * Which prepared model parameters a scenario run accepts as configured.
 * @see specs/scenarios/model-params-error-feedback.feature
 */
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { ScenarioModelParametersService } from "../scenario-model-parameters.service.ts";

const prepareWith = (params: Record<string, string>) =>
  ScenarioModelParametersService.create(
    createApiFixture<ModelProviderApi>({
      findProviderForProject: async () => null,
      prepareExecution: async () => params,
    }),
  ).prepare({ projectId: "project-1", model: "vertex_ai/gemini-2.5-pro" });

describe("ScenarioModelParametersService", () => {
  /** @scenario "A Vertex AI model with no stored service account is accepted" */
  it("accepts a Vertex model that names a project but carries no service account", async () => {
    const params = {
      model: "vertex_ai/gemini-2.5-pro",
      vertex_project: "acme-ai",
      vertex_location: "us-central1",
    };

    await expect(prepareWith(params)).resolves.toEqual({ success: true, params });
  });

  /** @scenario "A Vertex AI model with no stored service account is accepted" */
  it("still asks for a key when a non-Vertex model carries none", async () => {
    await expect(prepareWith({ model: "openai/gpt-5-mini" })).resolves.toMatchObject({
      success: false,
      reason: "missing_params",
    });
  });
});
