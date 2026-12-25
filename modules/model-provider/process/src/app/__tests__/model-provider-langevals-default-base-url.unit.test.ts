/**
 * @vitest-environment node
 * @see specs/model-providers/mistral-provider.feature
 */
import type { ModelProvider } from "@langwatch/model-provider-contract";
import { describe, expect, it } from "vitest";

import { MemoryModelProviderRepositories } from "../../repositories/memory/memory.model-provider.repositories.ts";
import { createModelProviderTestApp } from "./model-provider.fixture.ts";

const EU_ENDPOINT = "https://api.eu.mistral.ai/v1";
const PROJECT_ID = "project-1";
const ROW_ID = "mp_acme-mistral";

function row(overrides: Partial<ModelProvider>): ModelProvider {
  return {
    id: ROW_ID,
    organizationId: "organization-1",
    provider: "mistral",
    name: "Mistral",
    enabled: true,
    routingHandle: null,
    scopes: [{ scopeType: "ORGANIZATION", scopeId: "organization-1" }],
    customKeys: { MISTRAL_API_KEY: "dummy-mistral-key" },
    customModels: [],
    customEmbeddingsModels: [],
    extraHeaders: [],
    rateLimitRpm: null,
    rateLimitTpm: null,
    rateLimitRpd: null,
    fallbackPriorityGlobal: null,
    providerConfig: null,
    createdAt: new Date("2026-12-22T00:00:00.000Z"),
    updatedAt: new Date("2026-12-22T00:00:00.000Z"),
    ...overrides,
  };
}

async function appWith(saved: ModelProvider) {
  const repositories = MemoryModelProviderRepositories.create();
  await repositories.providers.create(saved, { userId: null, apiKeyId: null });
  return createModelProviderTestApp({ repositories });
}

/** The base URL each langevals call kind is prepared with: judge, embeddings, clustering. */
async function langevalsBaseUrls(saved: ModelProvider) {
  const app = await appWith(saved);
  const judge = await app.prepareEvaluatorModelEnv({
    projectId: PROJECT_ID,
    model: "mistral/mistral-5-nano",
    embeddings: false,
  });
  const embeddings = await app.prepareEvaluatorModelEnv({
    projectId: PROJECT_ID,
    model: "mistral/mistral-embed",
    embeddings: true,
  });
  const clustering = await app.prepareLangevalsExecution({
    projectId: PROJECT_ID,
    model: "mistral/mistral-5-nano",
  });
  const clusteringEmbeddings = await app.prepareLangevalsExecution({
    projectId: PROJECT_ID,
    model: "mistral/mistral-embed",
  });
  const byRowId = await app.prepareLangevalsExecution({
    projectId: PROJECT_ID,
    model: `${ROW_ID}/mistral-5-nano`,
  });
  return {
    judge: judge.env.X_LITELLM_api_base,
    embeddings: embeddings.env.X_LITELLM_EMBEDDINGS_api_base,
    clustering: clustering.parameters.api_base,
    clusteringEmbeddings: clusteringEmbeddings.parameters.api_base,
    byRowId: byRowId.parameters.api_base,
  };
}

const everyCall = (baseUrl: string) => ({
  judge: baseUrl,
  embeddings: baseUrl,
  clustering: baseUrl,
  clusteringEmbeddings: baseUrl,
  byRowId: baseUrl,
});

describe("langevals calls for a Mistral provider", () => {
  describe("given no base URL saved", () => {
    /** @scenario "A langevals call for a Mistral provider without a base URL goes to the EU endpoint" */
    it.each([
      ["no base URL key", { MISTRAL_API_KEY: "dummy-mistral-key" }],
      ["an empty base URL", { MISTRAL_API_KEY: "dummy-mistral-key", MISTRAL_BASE_URL: "" }],
      ["a null base URL", { MISTRAL_API_KEY: "dummy-mistral-key", MISTRAL_BASE_URL: null }],
    ])("sends every call to the EU endpoint with %s", async (_case, customKeys) => {
      expect(await langevalsBaseUrls(row({ customKeys }))).toEqual(everyCall(EU_ENDPOINT));
    });
  });

  describe("given a saved base URL", () => {
    /** @scenario "A langevals call for a Mistral provider keeps its saved base URL" */
    it("sends every call to the saved base URL", async () => {
      const saved = row({
        customKeys: {
          MISTRAL_API_KEY: "dummy-mistral-key",
          MISTRAL_BASE_URL: "https://mistral.acme.test/v1",
        },
      });

      expect(await langevalsBaseUrls(saved)).toEqual(everyCall("https://mistral.acme.test/v1"));
    });
  });
});

describe("langevals calls for another provider", () => {
  /** @scenario "A langevals call for another provider is left as it was" */
  it("gives an OpenAI provider without a base URL none", async () => {
    const app = await appWith(
      row({
        id: "provider-openai",
        provider: "openai",
        name: "OpenAI",
        customKeys: { OPENAI_API_KEY: "sk-dummy" },
      }),
    );

    const call = await app.prepareLangevalsExecution({
      projectId: PROJECT_ID,
      model: "openai/gpt-5-mini",
    });

    expect(call).toEqual({
      parameters: { model: "openai/gpt-5-mini", api_key: "sk-dummy" },
      headers: {},
    });
  });
});
