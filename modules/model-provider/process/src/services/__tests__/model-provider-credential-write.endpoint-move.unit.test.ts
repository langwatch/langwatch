/**
 * A stored header value never follows the endpoint to a new address, even on a row whose keys
 * can no longer be read.
 * Spec: specs/model-providers/provider-configuration.feature
 */
import {
  MASKED_KEY_PLACEHOLDER,
  modelProviderSchema,
  type ModelProvider,
} from "@langwatch/model-provider-contract";
import { describe, expect, it } from "vitest";

import { TestModelProviderCatalog } from "../../__tests__/support/model-provider-integration.support.ts";
import { ModelProviderCredentialWriteService } from "../model-provider-credential-write.service.ts";
import { ModelProviderKeysService } from "../model-provider-keys.service.ts";

const credentials = ModelProviderCredentialWriteService.create({
  credentialPolicy: ModelProviderKeysService.create(),
  catalog: new TestModelProviderCatalog(),
  repository: { hasStoredCredentials: async () => true },
});

function storedAzureWithUnreadableKeys(): ModelProvider {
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
    extraHeaders: [{ key: "x-acme", value: "header-secret" }],
    rateLimitRpm: null,
    rateLimitTpm: null,
    rateLimitRpd: null,
    fallbackPriorityGlobal: null,
    providerConfig: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    customKeys: null,
  });
}

describe("given an Azure row whose keys cannot be read but whose header is stored", () => {
  describe("when a save names an endpoint and leaves the header masked", () => {
    /** @scenario Moving an Azure provider to a new endpoint asks for the key again instead of dropping it */
    it("refuses the save rather than dropping the header", () => {
      expect(() =>
        credentials.assertEndpointMoveRetypesSecrets({
          input: {
            provider: "azure",
            enabled: true,
            organizationId: "org_acme",
            customKeys: {
              AZURE_OPENAI_API_KEY: "sk-new",
              AZURE_OPENAI_ENDPOINT: "https://acme-b.openai.azure.com",
            },
            extraHeaders: [{ key: "x-acme", value: MASKED_KEY_PLACEHOLDER }],
          },
          existing: storedAzureWithUnreadableKeys(),
        }),
      ).toThrow(expect.objectContaining({ code: "model_provider_key_required_for_new_endpoint" }));
    });
  });
});
