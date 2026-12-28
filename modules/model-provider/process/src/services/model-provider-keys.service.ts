import {
  MASKED_KEY_PLACEHOLDER,
  isSecretCredentialField,
  modelProviders,
  type ModelProviderDefinition,
} from "@langwatch/model-provider-contract";
import { z } from "zod";

/**
 * Provider-specific credential rules. Encryption belongs to the codec above;
 * this policy normalizes writes against the registry and redacts reads.
 */
export abstract class ModelProviderCredentialPolicy {
  abstract normalizeKeys(
    provider: string,
    value: Record<string, unknown> | null,
  ): Record<string, unknown> | null;
  abstract toMaskedKeys(value: Record<string, unknown> | null): Record<string, unknown> | null;
  /**
   * Whether the provider's registry key schema is met by what `readValue` finds for each of
   * its credential fields: the stored value, or whatever stands in for one. A `MANAGED` marker
   * is no credential: only the managed-provider answer makes a provider managed.
   */
  abstract hasUsableCredentials(input: {
    provider: string;
    readValue: (key: string) => string | null;
  }): boolean;
  abstract maskHeaders(value: { key: string; value: string }[]): { key: string; value: string }[];
}

type Header = { key: string; value: string };

const managedKeysSchema = z.object({ MANAGED: z.string() });
const normalizedKeysSchema = z.record(z.string(), z.unknown());
/** A Bedrock row missing its key pair, which signs as the deployment's own AWS identity. */
const ambientBedrockKeysSchema = z.object({
  AWS_ACCESS_KEY_ID: z.string().nullable().optional(),
  AWS_SECRET_ACCESS_KEY: z.string().nullable().optional(),
  AWS_REGION_NAME: z.string().nullable().optional(),
});

type ModelProviderKeysOptions = {
  /** Accept a Bedrock row with no key pair: only an install serving one organization sets it. */
  allowAmbientBedrockCredentials?: boolean;
};

export class ModelProviderKeysService extends ModelProviderCredentialPolicy {
  private constructor(private readonly options: ModelProviderKeysOptions) {
    super();
  }

  static create(options: ModelProviderKeysOptions = {}): ModelProviderKeysService {
    return new ModelProviderKeysService(options);
  }

  normalizeKeys(
    provider: string,
    value: Record<string, unknown> | null,
  ): Record<string, unknown> | null {
    if (value === null) {
      return null;
    }

    if (provider === "bedrock" && this.options.allowAmbientBedrockCredentials) {
      return ambientBedrockNormalizer.parse(value);
    }
    return getKeysNormalizer(provider).parse(value);
  }

  toMaskedKeys(value: Record<string, unknown> | null): Record<string, unknown> | null {
    if (value === null) {
      return null;
    }

    return Object.fromEntries(
      Object.entries(value).map(([key, field]) => [
        key,
        isSecretCredentialField(key) ? MASKED_KEY_PLACEHOLDER : field,
      ]),
    );
  }

  hasUsableCredentials(input: {
    provider: string;
    readValue: (key: string) => string | null;
  }): boolean {
    if (input.provider === "bedrock" && this.options.allowAmbientBedrockCredentials) {
      return true;
    }
    const definition = providerDefinition(input.provider);
    const found = registryCredentialKeys(definition).flatMap((key) => {
      const value = input.readValue(key);
      return value === null ? [] : [[key, value] as const];
    });

    return definition.keysSchema.validate(Object.fromEntries(found));
  }

  maskHeaders(value: Header[]): Header[] {
    return value.map(({ key }) => ({ key, value: MASKED_KEY_PLACEHOLDER }));
  }
}

const providerRegistry: Record<string, ModelProviderDefinition> = modelProviders;
const keysNormalizers = new Map(
  Object.entries(providerRegistry).map(([provider, definition]) => [
    provider,
    z.union([definition.keysSchema, managedKeysSchema]).pipe(normalizedKeysSchema),
  ]),
);

const ambientBedrockNormalizer = z
  .union([providerDefinition("bedrock").keysSchema, managedKeysSchema, ambientBedrockKeysSchema])
  .pipe(normalizedKeysSchema);

function getKeysNormalizer(provider: string) {
  const normalizer = keysNormalizers.get(provider);
  if (!normalizer) {
    throw new Error(`Unknown model provider: ${provider}`);
  }

  return normalizer;
}

function providerDefinition(provider: string): ModelProviderDefinition {
  const registry: Record<string, ModelProviderDefinition> = modelProviders;
  const definition = registry[provider];
  if (!definition) {
    throw new Error(`Unknown model provider: ${provider}`);
  }

  return definition;
}

function registryCredentialKeys(definition: ModelProviderDefinition): string[] {
  return Object.keys(z.toJSONSchema(definition.keysSchema).properties ?? {});
}
