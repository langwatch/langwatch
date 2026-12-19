import {
  findModelProviderDefinition,
  isSecretCredentialField,
  MASKED_KEY_PLACEHOLDER,
  ModelProviderCredentialsRequiredError,
  ModelProviderInvalidError,
  ModelProviderKeyRequiredForNewEndpointError,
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

  /**
   * A stored secret never follows the endpoint: a move that leaves a stored key or header value
   * masked (or the headers out) is refused instead of dropping it; sending [] removes headers.
   * A key field the save leaves out (an Azure gateway switch) is still dropped.
   */
  assertEndpointMoveRetypesSecrets({
    input,
    existing,
  }: {
    input: ModelProviderWriteInput;
    existing: ModelProvider | null;
  }): void {
    if (!existing || input.customKeys === undefined) return;

    const policy = this.options.credentialPolicy;
    const incoming = policy.normalizeKeys(input.provider, input.customKeys) ?? {};
    const stored = existing.customKeys ?? {};
    if (!policy.endpointMoved({ incoming, stored })) return;

    const keyLeftMasked = Object.entries(stored).some(
      ([key, value]) =>
        isSecretCredentialField(key) &&
        typeof value === "string" &&
        value !== "" &&
        (incoming[key] === MASKED_KEY_PLACEHOLDER ||
          (incoming[key] === undefined && endpointFieldRewritten({ incoming, stored }))),
    );
    const headerLeftMasked =
      existing.extraHeaders.length > 0 &&
      (input.extraHeaders == null ||
        input.extraHeaders.some(({ value }) => value === MASKED_KEY_PLACEHOLDER));
    if (keyLeftMasked || headerLeftMasked) {
      throw new ModelProviderKeyRequiredForNewEndpointError({ provider: input.provider });
    }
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

const isEndpointField = (key: string): boolean => /_(BASE_URL|ENDPOINT)$/.test(key);

/** The save names a stored endpoint field again, with another address. */
function endpointFieldRewritten({
  incoming,
  stored,
}: {
  incoming: Record<string, unknown>;
  stored: Record<string, unknown>;
}): boolean {
  return Object.entries(incoming).some(
    ([key, value]) =>
      isEndpointField(key) &&
      typeof stored[key] === "string" &&
      stored[key] !== "" &&
      value !== MASKED_KEY_PLACEHOLDER &&
      (value ?? "") !== stored[key],
  );
}
