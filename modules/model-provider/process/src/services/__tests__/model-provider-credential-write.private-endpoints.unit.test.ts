/**
 * A save keeps a provider's stored endpoint when it names no keys; an Azure endpoint whose host the
 * organization has since bound is still refused (ADR-203, known gaps).
 * Spec: specs/security/org-private-model-endpoints.feature
 */
import { modelProviderSchema, type ModelProvider } from "@langwatch/model-provider-contract";
import { describe, expect, it } from "vitest";

import { TestModelProviderCatalog } from "../../__tests__/support/model-provider-integration.support.ts";
import { ModelProviderCredentialWriteService } from "../model-provider-credential-write.service.ts";
import { ModelProviderKeysService } from "../model-provider-keys.service.ts";

const binding = { hostname: "llm.internal.acme.test", addresses: ["10.20.1.21"], port: 443 };

const credentials = ModelProviderCredentialWriteService.create({
  credentialPolicy: ModelProviderKeysService.create(),
  catalog: new TestModelProviderCatalog(),
  repository: { hasStoredCredentials: async () => true },
});

function storedAzure(
  customKeys: Record<string, string> = {
    AZURE_OPENAI_API_KEY: "azure-key",
    AZURE_OPENAI_ENDPOINT: "https://llm.internal.acme.test",
  },
): ModelProvider {
  return modelProviderSchema.parse({
    id: "provider_1",
    organizationId: "org_acme",
    provider: "azure",
    name: "Azure",
    enabled: true,
    routingHandle: null,
    scopes: [],
    customModels: [],
    customEmbeddingsModels: [],
    extraHeaders: [],
    rateLimitRpm: null,
    rateLimitTpm: null,
    rateLimitRpd: null,
    fallbackPriorityGlobal: null,
    providerConfig: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    customKeys,
  });
}

describe("given an Azure provider whose stored endpoint host the organization has since bound", () => {
  describe("when an update names no keys", () => {
    /** @scenario "Test Connection and save refuse an Azure endpoint whose host is bound" */
    it("refuses the save rather than keep the endpoint", async () => {
      const save = credentials.credentialsForWrite({
        input: { provider: "azure", enabled: true, organizationId: "org_acme" },
        existing: storedAzure(),
        privateEndpoints: [binding],
      });

      await expect(save).rejects.toMatchObject({ meta: { reason: "endpoint_not_allowed" } });
    });
  });

  describe("when no binding names that host", () => {
    it("keeps the stored keys", async () => {
      const { customKeys } = await credentials.credentialsForWrite({
        input: { provider: "azure", enabled: true, organizationId: "org_acme" },
        existing: storedAzure(),
        privateEndpoints: [],
      });

      expect(customKeys).toEqual(storedAzure().customKeys);
    });
  });
});

describe("given an Azure provider whose stored gateway URL host the organization has since bound", () => {
  describe("when an update names no keys", () => {
    /** @scenario "A kept gateway URL whose host was bound since is refused on save" */
    it("refuses the save rather than keep the gateway URL", async () => {
      const save = credentials.credentialsForWrite({
        input: { provider: "azure", enabled: true, organizationId: "org_acme" },
        existing: storedAzure({
          AZURE_OPENAI_API_KEY: "azure-key",
          AZURE_API_GATEWAY_BASE_URL: "https://llm.internal.acme.test/openai",
        }),
        privateEndpoints: [binding],
      });

      await expect(save).rejects.toMatchObject({
        code: "model_provider_invalid",
        meta: { reason: "endpoint_not_allowed" },
      });
    });
  });
});
