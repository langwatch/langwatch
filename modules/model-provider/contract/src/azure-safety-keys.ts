import type { ModelProviderExecution } from "./model-provider.ts";

/** The provider row that holds a project's own Azure Content Safety keys. */
const AZURE_SAFETY_PROVIDER = "azure_safety";

/** A project's Azure Content Safety keys, or that they are not both set. */
export type AzureSafetyKeys =
  | Readonly<{
      kind: "configured";
      credentials: { AZURE_CONTENT_SAFETY_ENDPOINT: string; AZURE_CONTENT_SAFETY_KEY: string };
    }>
  | Readonly<{ kind: "unconfigured" }>;

/**
 * A project's Azure Content Safety keys, from its enabled provider row alone: the install's
 * environment is no fallback.
 * @see specs/evaluators/azure-safety-byok-gating.feature
 */
export function azureSafetyKeysOf(
  providers: Readonly<Record<string, Pick<ModelProviderExecution, "enabled" | "customKeys">>>,
): AzureSafetyKeys {
  const provider = providers[AZURE_SAFETY_PROVIDER];
  const endpoint = provider?.customKeys?.AZURE_CONTENT_SAFETY_ENDPOINT;
  const key = provider?.customKeys?.AZURE_CONTENT_SAFETY_KEY;
  if (!provider?.enabled || !isSet(endpoint) || !isSet(key)) return { kind: "unconfigured" };
  const credentials = { AZURE_CONTENT_SAFETY_ENDPOINT: endpoint, AZURE_CONTENT_SAFETY_KEY: key };
  return { kind: "configured", credentials };
}

function isSet(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}
