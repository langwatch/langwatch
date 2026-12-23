import {
  findModelProviderDefinition,
  ModelProviderCredentialsRequiredError,
  ModelProviderCredentialsUnreadableError,
  ModelProviderInvalidError,
  type ModelProvider,
  type ModelProviderWriteInput,
  type PrivateEndpointBindingWire,
} from "@langwatch/model-provider-contract";

import type { ModelProviderRepository } from "../repositories/model-provider.repository.ts";
import { isUnpinnableBoundEndpoint } from "../rules/private-endpoint-providers.rules.ts";
import { isGivenValue, resolveProviderSecrets } from "../rules/provider-secrets.rules.ts";
import type { ModelProviderCredentialPolicy } from "./model-provider-keys.service.ts";
import type { ModelProviderCatalog } from "./registry-model-provider-catalog.service.ts";

type ModelProviderCredentialWriteOptions = {
  credentialPolicy: ModelProviderCredentialPolicy;
  catalog: ModelProviderCatalog;
  repository: Pick<ModelProviderRepository, "hasStoredCredentials">;
};

/** The credential rules of a write: the keys and headers it stores, and whether it may be on. */
export class ModelProviderCredentialWriteService {
  private constructor(private readonly options: ModelProviderCredentialWriteOptions) {}

  static create(options: ModelProviderCredentialWriteOptions): ModelProviderCredentialWriteService {
    return new ModelProviderCredentialWriteService(options);
  }

  /**
   * A create or an enable flip that would leave the row on with nothing to authenticate with.
   * A managed provider counts, and off the hosted deployment so do its own settings; a stored
   * `MANAGED` marker does not, and a row already on is left alone.
   */
  assertCanBeSwitchedOn(input: { provider: ModelProvider; existing: ModelProvider | null }): void {
    const { provider, existing } = input;
    if (!provider.enabled || existing?.enabled) return;

    const { catalog, credentialPolicy } = this.options;
    const managed = catalog.isManagedProvider({
      organizationId: provider.organizationId,
      provider: provider.provider,
    });
    if (managed) return;

    const usable = credentialPolicy.hasUsableCredentials({
      provider: provider.provider,
      readValue: (key) => catalog.pickSwitchOnValue({ customKeys: provider.customKeys, key }),
    });
    if (!usable) throw new ModelProviderCredentialsRequiredError({ provider: provider.provider });
  }

  /** The keys and headers a write stores: the secrets rule, then the provider's schema. */
  async credentialsForWrite({
    input,
    existing,
    privateEndpoints,
  }: {
    input: ModelProviderWriteInput;
    existing: ModelProvider | null;
    privateEndpoints: readonly PrivateEndpointBindingWire[];
  }): Promise<{
    customKeys: Record<string, unknown> | null;
    extraHeaders: { key: string; value: string }[];
  }> {
    const keysUnchanged = input.customKeys === undefined && !input.clearedSecrets?.length;
    const unreadable = Boolean(
      existing &&
      !keysUnchanged &&
      existing.customKeys === null &&
      (await this.options.repository.hasStoredCredentials(existing.id)),
    );
    const resolved = resolveProviderSecrets({
      write: input,
      stored: existing
        ? { customKeys: existing.customKeys, extraHeaders: existing.extraHeaders, unreadable }
        : null,
    });
    if (keysUnchanged) {
      this.assertRetainedEndpointPinnable({ provider: input.provider, existing, privateEndpoints });
      return resolved;
    }

    const customKeys =
      this.options.credentialPolicy.normalizeKeys(input.provider, resolved.customKeys) ?? {};
    if (unreadable && !Object.values(customKeys).some(isGivenValue)) {
      throw new ModelProviderCredentialsUnreadableError(input.provider);
    }
    await this.options.catalog.assertEndpointAllowed(input.provider, customKeys, privateEndpoints);
    return { customKeys, extraHeaders: resolved.extraHeaders };
  }

  /** A kept Azure or Bedrock endpoint whose host was bound since is refused, as a new one is. */
  private assertRetainedEndpointPinnable({
    provider,
    existing,
    privateEndpoints,
  }: {
    provider: string;
    existing: ModelProvider | null;
    privateEndpoints: readonly PrivateEndpointBindingWire[];
  }): void {
    const endpointKey = findModelProviderDefinition(provider)?.endpointKey;
    const stored = endpointKey ? existing?.customKeys?.[endpointKey] : undefined;
    const endpoint = typeof stored === "string" ? stored.trim() : "";
    if (isUnpinnableBoundEndpoint({ provider, endpoint, privateEndpoints })) {
      throw new ModelProviderInvalidError("The endpoint is not allowed", "endpoint_not_allowed");
    }
  }
}
