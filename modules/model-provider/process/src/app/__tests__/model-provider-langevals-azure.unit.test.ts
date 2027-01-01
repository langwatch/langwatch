/**
 * @vitest-environment node
 * @see modules/evaluation/specs/evaluate-api-llm-judge.feature
 */
import type { ModelProvider } from "@langwatch/model-provider-contract";
import { describe, expect, it } from "vitest";

import { UnavailableModelProviderCredentialProbeService } from "../../features/credential-probe/services/unavailable-model-provider-credential-probe.service.ts";
import { MemoryModelProviderRepositories } from "../../repositories/memory/memory.model-provider.repositories.ts";
import { RegistryModelProviderCatalogService } from "../../services/registry-model-provider-catalog.service.ts";
import { UnmanagedModelProviderGatewayService } from "../../services/unmanaged-model-provider-gateway.service.ts";
import { createModelProviderTestApp } from "./model-provider.fixture.ts";

const PROJECT_ID = "project-1";
const KEY = "dummy-azure-key";
const RESOURCE = "https://acme.openai.azure.com";

function row(overrides: Partial<ModelProvider>): ModelProvider {
  return {
    id: "mp_acme-azure",
    organizationId: "organization-1",
    provider: "azure",
    name: "Azure",
    enabled: true,
    routingHandle: null,
    scopes: [{ scopeType: "ORGANIZATION", scopeId: "organization-1" }],
    customKeys: {},
    customModels: [],
    customEmbeddingsModels: [],
    extraHeaders: [],
    rateLimitRpm: null,
    rateLimitTpm: null,
    rateLimitRpd: null,
    fallbackPriorityGlobal: null,
    providerConfig: null,
    createdAt: new Date("2026-12-30T00:00:00.000Z"),
    updatedAt: new Date("2026-12-30T00:00:00.000Z"),
    ...overrides,
  };
}

/** What a judge on Azure is prepared with, beside a second provider and the install's own keys. */
async function judgeEnv(
  customKeys: Record<string, string>,
  installKeys: Record<string, string> = {},
) {
  const repositories = MemoryModelProviderRepositories.create();
  const audit = { userId: null, apiKeyId: null };
  await repositories.providers.create(row({ customKeys }), audit);
  const other = { OPENAI_API_KEY: "dummy-other-provider-key" };
  await repositories.providers.create(
    row({ id: "mp_acme-openai", provider: "openai", name: "OpenAI", customKeys: other }),
    audit,
  );
  const app = createModelProviderTestApp({
    repositories,
    infrastructure: {
      catalog: RegistryModelProviderCatalogService.create({
        managed: UnmanagedModelProviderGatewayService.create(),
        probe: UnavailableModelProviderCredentialProbeService.create(),
        systemProviderEnvironment: installKeys,
        isSaas: false,
      }),
    },
  });
  const model = "azure/gpt-5-mini";
  const { env } = await app.prepareEvaluatorModelEnv({
    projectId: PROJECT_ID,
    model,
    embeddings: false,
  });
  return env;
}

describe("langevals calls for an Azure provider", () => {
  describe("given a saved address with a path", () => {
    /** @scenario "A saved Azure address with a path reaches langevals as it is saved" */
    it.each([
      RESOURCE,
      `${RESOURCE}/openai/deployments/judge`,
      `${RESOURCE}/openai/deployments/judge/chat/completions`,
      `${RESOURCE}/v1`,
      "https://eastus.api.cognitive.microsoft.com",
    ])("sends %s unchanged, with its key and version", async (address) => {
      const env = await judgeEnv({
        AZURE_OPENAI_API_KEY: KEY,
        AZURE_OPENAI_ENDPOINT: address,
        AZURE_OPENAI_API_VERSION: "2024-10-21",
      });

      expect(env).toMatchObject({
        X_LITELLM_model: "azure/gpt-5-mini",
        X_LITELLM_api_base: address,
        X_LITELLM_api_key: KEY,
        X_LITELLM_api_version: "2024-10-21",
      });
    });
  });

  describe("given no key saved", () => {
    /** @scenario "A check whose Azure key is missing or refused fails and asks no other model" */
    it("sends no key of another provider or of the install's other providers", async () => {
      const env = await judgeEnv(
        { AZURE_OPENAI_ENDPOINT: RESOURCE },
        { OPENAI_API_KEY: "dummy-install-key", ANTHROPIC_API_KEY: "dummy-install-key" },
      );

      expect(env.X_LITELLM_api_base).toBe(RESOURCE);
      expect(env).not.toHaveProperty("X_LITELLM_api_key");
      expect(JSON.stringify(env)).not.toMatch(/dummy-(other|install)/);
    });

    /** @scenario "A check whose Azure key is missing or refused fails and asks no other model" */
    it("sends a saved gateway no key of the install, its Azure one included", async () => {
      const env = await judgeEnv(
        { AZURE_API_GATEWAY_BASE_URL: "https://gateway.acme.test/azure" },
        { AZURE_OPENAI_API_KEY: "dummy-install-key" },
      );

      expect(env.X_LITELLM_api_base).toBe("https://gateway.acme.test/azure");
      expect(JSON.stringify(env)).not.toContain("dummy-install");
    });
  });
});
