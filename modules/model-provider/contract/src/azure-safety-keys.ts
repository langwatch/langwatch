import type { ModelProviderExecution } from "./model-provider.ts";

/** The provider row that holds a project's own Azure Content Safety keys. */
const AZURE_SAFETY_PROVIDER = "azure_safety";

/**
 * A project's Azure Content Safety keys, from its enabled provider row alone: the install's
 * environment is no fallback. Undefined when they are not both set.
 * @see specs/evaluators/azure-safety-byok-gating.feature
 */
export function azureSafetyKeysOf(
  providers: Readonly<Record<string, Pick<ModelProviderExecution, "enabled" | "customKeys">>>,
): { AZURE_CONTENT_SAFETY_ENDPOINT: string; AZURE_CONTENT_SAFETY_KEY: string } | undefined {
  const provider = providers[AZURE_SAFETY_PROVIDER];
  const endpoint = provider?.customKeys?.AZURE_CONTENT_SAFETY_ENDPOINT;
  const key = provider?.customKeys?.AZURE_CONTENT_SAFETY_KEY;
  if (!provider?.enabled || !isSet(endpoint) || !isSet(key)) return undefined;
  return { AZURE_CONTENT_SAFETY_ENDPOINT: endpoint, AZURE_CONTENT_SAFETY_KEY: key };
}

function isSet(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}
