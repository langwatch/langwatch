/** A project's provider rows, as `getExecutionProviders` answers them. */
import type { ModelProviderExecution } from "@langwatch/model-provider-contract";

const ROW: Omit<ModelProviderExecution, "provider" | "id" | "name"> = {
  organizationId: "organization-1",
  enabled: true,
  routingHandle: null,
  scopes: [],
  customKeys: null,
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

const chat = (id: string) => ({ id, label: id, type: "chat" as const });

function rowsOf(rows: Record<string, Partial<ModelProviderExecution>>) {
  return Object.fromEntries(
    Object.entries(rows).map(([provider, row]): [string, ModelProviderExecution] => [
      provider,
      { ...ROW, id: provider, provider, name: provider, ...row },
    ]),
  );
}

export const ownAzure = rowsOf({
  azure: {
    customKeys: {
      AZURE_OPENAI_API_KEY: "test-key",
      AZURE_OPENAI_ENDPOINT: "https://acme.openai.azure.com",
    },
    customModels: [chat("gpt-6.1-terra"), chat("gpt-6-luna")],
  },
});

export const ownAnthropic = rowsOf({
  anthropic: { customKeys: { ANTHROPIC_API_KEY: "test-key" } },
});

export const ownBedrock = rowsOf({
  bedrock: {
    customKeys: { AWS_ACCESS_KEY_ID: "test-id", AWS_SECRET_ACCESS_KEY: "test-key" },
    customModels: [
      chat("eu.anthropic.claude-opus-5-5-v1:0"),
      chat("eu.anthropic.claude-sonnet-5-5-v1:0"),
    ],
  },
});

/** OpenAI as the server offers it: on, and on no key of the project's own. */
export const serverOpenAi = rowsOf({ openai: { isSystem: true } });

export const openAiOff = rowsOf({
  openai: { enabled: false, customKeys: { OPENAI_API_KEY: "test-key" } },
});

/** OpenAI on its own address in Europe, listing a model it shut down. */
export const openAiInEurope = rowsOf({
  openai: {
    customKeys: { OPENAI_API_KEY: "test-key", OPENAI_BASE_URL: "https://eu.api.openai.com/v1" },
    customModels: [chat("gpt-5-mini")],
  },
});

const OWN_ADDRESS = { OPENAI_BASE_URL: "https://inference.acme.test/v1" };

/** The project's own address, which serves a model under a name OpenAI shut down. */
export const ownProxy = rowsOf({
  openai: { customKeys: OWN_ADDRESS, customModels: [chat("gpt-5-mini")] },
});

/** The same address, saved with no list of what it serves. */
export const ownProxyWithoutList = rowsOf({ openai: { customKeys: OWN_ADDRESS } });
