import { findModelProviderDefinition } from "@langwatch/model-provider-contract";

/** Endpoint fields beside `endpointKey`: an Azure API gateway takes the endpoint's place. */
const GATEWAY_ENDPOINT_FIELDS: Readonly<Record<string, readonly string[]>> = {
  azure: ["AZURE_API_GATEWAY_BASE_URL"],
};

/** Every endpoint a provider's saved keys send its calls to, trimmed, empty ones left out. */
export function savedProviderEndpoints({
  provider,
  customKeys,
}: {
  provider: string;
  customKeys: Record<string, unknown> | null | undefined;
}): string[] {
  const endpointKey = findModelProviderDefinition(provider)?.endpointKey;
  const fields = [
    ...(endpointKey ? [endpointKey] : []),
    ...(GATEWAY_ENDPOINT_FIELDS[provider] ?? []),
  ];

  return fields
    .map((field) => customKeys?.[field])
    .filter((value): value is string => typeof value === "string")
    .map((value) => value.trim())
    .filter((value) => value !== "");
}
