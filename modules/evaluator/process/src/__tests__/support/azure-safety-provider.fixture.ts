import type { ModelProviderExecution } from "@langwatch/model-provider-contract";

/** The enabled provider row of a project that set its own Azure Content Safety keys. */
export const AZURE_SAFETY_PROVIDER: ModelProviderExecution = {
  id: "provider-azure-safety",
  organizationId: "organization-1",
  provider: "azure_safety",
  name: "Azure Safety",
  enabled: true,
  routingHandle: null,
  scopes: [{ scopeType: "PROJECT", scopeId: "project-1" }],
  customKeys: {
    AZURE_CONTENT_SAFETY_ENDPOINT: "https://acme.cognitiveservices.azure.com",
    AZURE_CONTENT_SAFETY_KEY: "key",
  },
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
  models: null,
  embeddingsModels: null,
  isSystem: false,
  embeddingsUnsupported: false,
};
