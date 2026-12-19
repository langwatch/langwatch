import {
  findModelProviderDefinition,
  ModelProviderCredentialsRequiredError,
  ModelProviderInvalidError,
  type ModelProvider,
  type ModelProviderWriteInput,
  type PrivateEndpointBindingWire,
} from "@langwatch/model-provider-contract";

import type { ModelProviderRepository } from "../repositories/model-provider.repository.ts";
import { isUnpinnableBoundEndpoint } from "../rules/private-endpoint-providers.rules.ts";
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

  headersForWrite({
    input,
    existing,
  }: {
    input: ModelProviderWriteInput;
    existing: ModelProvider | null;
  }): { key: string; value: string }[] {
    const policy = this.options.credentialPolicy;
    const endpointMoved = policy.endpointMoved({
      incoming:
        input.customKeys === undefined
          ? null
          : policy.normalizeKeys(input.provider, input.customKeys),
      stored: existing?.customKeys ?? null,
    });
    if (input.extraHeaders === undefined) {
      return endpointMoved ? [] : (existing?.extraHeaders ?? []);
    }

    return policy.mergeHeaders({
      incoming: input.extraHeaders ?? [],
      stored: existing?.extraHeaders ?? [],
      endpointMoved,
    });
  }

  /** The keys a write stores, merged with the stored ones; the endpoint checked over bindings. */
  async keysForWrite({
    input,
    existing,
    privateEndpoints,
  }: {
    input: ModelProviderWriteInput;
    existing: ModelProvider | null;
    privateEndpoints: readonly PrivateEndpointBindingWire[];
  }): Promise<{ customKeys: Record<string, unknown> | null }> {
    if (input.customKeys === undefined) {
      this.assertRetainedEndpointPinnable({ provider: input.provider, existing, privateEndpoints });
      return { customKeys: existing?.customKeys ?? null };
    }

    const normalized = this.options.credentialPolicy.normalizeKeys(
      input.provider,
      input.customKeys,
    );
    const storedCredentialsAreUnreadable =
      existing &&
      existing.customKeys === null &&
      (await this.options.repository.hasStoredCredentials(existing.id));
    this.options.credentialPolicy.assertCredentialsCanBeSaved({
      provider: input.provider,
      incoming: normalized,
      stored: existing?.customKeys ?? null,
      storedCredentialsUnreadable: Boolean(storedCredentialsAreUnreadable),
    });

    const merged = this.options.credentialPolicy.merge({
      incoming: normalized,
      stored: existing?.customKeys ?? null,
    });
    await this.options.catalog.assertEndpointAllowed(input.provider, merged, privateEndpoints);
    return { customKeys: merged };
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
