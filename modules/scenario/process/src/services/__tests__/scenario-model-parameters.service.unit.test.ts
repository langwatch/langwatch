/**
 * Which prepared model parameters a scenario run accepts as configured.
 * @see specs/scenarios/model-params-error-feedback.feature
 */
import {
  ModelProviderInvalidError,
  type ModelProviderApi,
} from "@langwatch/model-provider-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { ScenarioModelParametersService } from "../scenario-model-parameters.service.ts";

const VERTEX_MODEL = "vertex_ai/gemini-2.5-pro";

const prepareWith = (params: Record<string, string> | Error) =>
  ScenarioModelParametersService.create(
    createApiFixture<ModelProviderApi>({
      findProviderForProject: async () => null,
      prepareExecution: async () => {
        if (params instanceof Error) throw params;
        return params;
      },
    }),
  ).prepare({
    projectId: "project-1",
    model: params instanceof Error ? VERTEX_MODEL : (params.model ?? VERTEX_MODEL),
  });

describe("ScenarioModelParametersService", () => {
  /** @scenario "A Vertex AI model with no stored service account runs only when the deployment opts in" */
  it("fails before the run with the message asking for a service account key", async () => {
    const message =
      "This Vertex AI provider has no service account key: save a service account key on the provider in Settings > Model Providers.";

    await expect(prepareWith(new ModelProviderInvalidError(message))).resolves.toMatchObject({
      success: false,
      message,
    });
  });

  /** @scenario "A Vertex AI model with no stored service account runs only when the deployment opts in" */
  it("accepts a Vertex model that names a project but carries no service account once opted in", async () => {
    const params = {
      model: VERTEX_MODEL,
      vertex_project: "acme-ai",
      vertex_location: "us-central1",
    };

    await expect(prepareWith(params)).resolves.toEqual({ success: true, params });
  });

  /** @scenario "A Vertex AI model with no stored service account runs only when the deployment opts in" */
  it("accepts a Vertex model that carries a service account", async () => {
    const params = {
      model: VERTEX_MODEL,
      vertex_credentials: '{"type":"service_account"}',
      vertex_project: "acme-ai",
      vertex_location: "us-central1",
    };

    await expect(prepareWith(params)).resolves.toEqual({ success: true, params });
  });

  /** @scenario "A Vertex AI model with no stored service account runs only when the deployment opts in" */
  it("still asks for a key when a non-Vertex model carries none", async () => {
    await expect(prepareWith({ model: "openai/gpt-5-mini" })).resolves.toMatchObject({
      success: false,
      reason: "missing_params",
    });
  });
});
