import { createAnthropic } from "@ai-sdk/anthropic";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { PrivateEndpointsHeaders } from "@langwatch/model-provider-contract";
import { nlpInternalSecretHeaders } from "@langwatch/process/nlp-internal-secret";
import type { EmbeddingModel } from "ai";

import { cacheWriteExtractor } from "./chat-cache-usage.rules.ts";
import type { MeterableModel } from "./vercel-provider-usage.rules.ts";

/**
 * The wire a call takes through nlpgo: the OpenAI chat route, or the Anthropic Messages route,
 * which keeps block-level prompt-cache breakpoints and reports cache writes (ADR-249).
 */
export type ExecutionDialect = "chat" | "anthropic_messages";

/** Claude models on Anthropic or Bedrock: the ones the Messages route serves with caching. */
export function speaksAnthropicMessages(model: string): boolean {
  const [providerKey = "", ...rest] = model.split("/");
  const bare = rest.join("/").toLowerCase();
  if (providerKey === "anthropic") return true;
  return providerKey === "bedrock" && bare.includes("claude");
}

/**
 * Whether a row names the model itself. When the cascade's row does not, execution may run on
 * another row of the same provider that does, so the caller must not report this row's id.
 */
export function rowNamesModel({
  row,
  model,
}: {
  row: {
    models?: readonly string[] | null;
    embeddingsModels?: readonly string[] | null;
    customModels: readonly { modelId: string }[];
    customEmbeddingsModels: readonly { modelId: string }[];
  };
  model: string;
}): boolean {
  const bare = model.split("/").slice(1).join("/");
  return (
    row.models?.includes(bare) === true ||
    row.embeddingsModels?.includes(bare) === true ||
    row.customModels.some((candidate) => candidate.modelId === bare) ||
    row.customEmbeddingsModels.some((candidate) => candidate.modelId === bare)
  );
}

/**
 * The handle for prepared parameters: they travel as `x-litellm-*` headers to nlpgo's in-process
 * gateway proxy. Shared by execution and the connection ping so the two cannot drift on how a
 * credential reaches the wire.
 */
export function handleForParameters(input: {
  providerKey: string;
  model: string;
  parameters: Record<string, string>;
  executionProxyBaseUrl: string;
  /** The engine hop's shared credential, as the process resolved it. */
  internalSecret?: string | undefined;
  /** The project's signed private endpoint bindings (ADR-203); none sends no header. */
  privateEndpointsHeaders?: PrivateEndpointsHeaders | undefined;
  /** The chat route unless the caller asked for the Messages route. */
  dialect?: ExecutionDialect | undefined;
  /** A JSON answer's schema is sent as it is; without it the SDK drops the schema. */
  sendsJsonSchema?: boolean | undefined;
}): MeterableModel {
  const headers = {
    ...Object.fromEntries(
      Object.entries(input.parameters).map(([key, value]) => [`x-litellm-${key}`, value]),
    ),
    ...nlpInternalSecretHeaders({ secret: input.internalSecret }),
    ...input.privateEndpointsHeaders,
  };
  if (input.dialect === "anthropic_messages") {
    // nlpgo reads the credential from the x-litellm-* headers; the SDK's own key header is unused.
    const anthropic = createAnthropic({
      apiKey: input.parameters.api_key || "nlpgo",
      baseURL: input.executionProxyBaseUrl,
      headers,
    });
    return anthropic(input.model);
  }
  const vercelProvider = createOpenAICompatible({
    name: input.providerKey,
    apiKey: input.parameters.api_key,
    baseURL: input.executionProxyBaseUrl,
    headers,
    metadataExtractor: cacheWriteExtractor,
    ...(input.sendsJsonSchema ? { supportsStructuredOutputs: true } : {}),
  });

  return vercelProvider(input.model);
}

/** The embeddings handle for prepared parameters, through nlpgo's embeddings proxy route. */
export function embeddingHandleForParameters(input: {
  providerKey: string;
  model: string;
  parameters: Record<string, string>;
  executionProxyBaseUrl: string;
  internalSecret?: string | undefined;
  privateEndpointsHeaders?: PrivateEndpointsHeaders | undefined;
}): EmbeddingModel {
  const provider = createOpenAICompatible({
    name: input.providerKey,
    apiKey: input.parameters.api_key,
    baseURL: input.executionProxyBaseUrl,
    headers: {
      ...Object.fromEntries(
        Object.entries(input.parameters).map(([key, value]) => [`x-litellm-${key}`, value]),
      ),
      ...nlpInternalSecretHeaders({ secret: input.internalSecret }),
      ...input.privateEndpointsHeaders,
    },
  });
  return provider.embeddingModel(input.model);
}
