import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { nlpInternalSecretHeaders } from "@langwatch/process/nlp-internal-secret";

import type { MeterableModel } from "./vercel-provider-usage.rules.ts";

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
  /** Sends a structured answer's schema as `json_schema`, which the proxy's lanes enforce. */
  structuredOutputs?: boolean;
}): MeterableModel {
  const headers = {
    ...Object.fromEntries(
      Object.entries(input.parameters).map(([key, value]) => [`x-litellm-${key}`, value]),
    ),
    ...nlpInternalSecretHeaders({ secret: input.internalSecret }),
  };
  const vercelProvider = createOpenAICompatible({
    name: input.providerKey,
    apiKey: input.parameters.api_key,
    baseURL: input.executionProxyBaseUrl,
    headers,
    supportsStructuredOutputs: input.structuredOutputs ?? false,
  });

  return vercelProvider(input.model);
}
