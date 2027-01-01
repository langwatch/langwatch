import { HandledError } from "@langwatch/handled-error";
import type { Named } from "@langwatch/module";
/**
 * A virtual key's own provider credential: write-only on every surface. The secret fields map
 * onto the model provider registry's key names, so the gateway translates it like any provider.
 * Spec: modules/gateway/specs/gateway-virtual-key-provider-credential.feature
 */
import { z } from "zod";

export const VIRTUAL_KEY_PROVIDER_CREDENTIAL_KINDS = [
  "anthropic",
  "openai",
  "gemini",
  "openrouter",
  "azure-openai",
  "bedrock",
  "anthropic-compatible",
  "openai-compatible",
] as const;

export const virtualKeyProviderCredentialKindSchema = z.enum(VIRTUAL_KEY_PROVIDER_CREDENTIAL_KINDS);
export type VirtualKeyProviderCredentialKind = z.infer<
  typeof virtualKeyProviderCredentialKindSchema
>;

/** OpenRouter speaks the OpenAI API, so its kind dispatches as an OpenAI-compatible endpoint. */
export const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

/** The model provider type each kind dispatches as, in the gateway's own provider names. */
export const PROVIDER_TYPE_BY_CREDENTIAL_KIND: Record<VirtualKeyProviderCredentialKind, string> = {
  anthropic: "anthropic",
  openai: "openai",
  gemini: "gemini",
  openrouter: "custom",
  "azure-openai": "azure",
  bedrock: "bedrock",
  "anthropic-compatible": "anthropic",
  "openai-compatible": "custom",
};

const secretField = z.string().trim().min(1).max(8192);
const endpointUrl = z
  .string()
  .trim()
  .url()
  .refine((value) => /^https?:\/\//i.test(value), { message: "must be an http(s) URL" })
  .refine((value) => !hasUserInfo(value), {
    message: "must not carry a user name or password; send the secret in api_key",
  });

/** A URL's user name or password would be read back in clear, so an endpoint carries neither. */
function hasUserInfo(value: string): boolean {
  try {
    const url = new URL(value);
    return url.username !== "" || url.password !== "";
  } catch {
    return false;
  }
}
const modelsField = z
  .array(z.string().trim().min(1).max(256))
  .min(1)
  .max(256)
  .optional()
  .describe(
    "Models this credential serves. They become the key's allowed models when its config names none.",
  );

const apiKeyKind = <K extends VirtualKeyProviderCredentialKind>(kind: K) =>
  z.object({ kind: z.literal(kind), api_key: secretField, models: modelsField }).strict();

const compatibleKind = <K extends VirtualKeyProviderCredentialKind>(kind: K) =>
  z
    .object({
      kind: z.literal(kind),
      base_url: endpointUrl,
      api_key: secretField.optional(),
      models: modelsField,
    })
    .strict();

const openAIBaseUrl = endpointUrl
  .refine((value) => /^https:\/\//i.test(value), { message: "must be an https URL" })
  .optional()
  .describe(
    "The OpenAI address to call, for example https://eu.api.openai.com/v1. Left out, https://api.openai.com.",
  );

const virtualKeyProviderCredentialInputSchemaDefinition = z.discriminatedUnion("kind", [
  apiKeyKind("anthropic"),
  z
    .object({
      kind: z.literal("openai"),
      api_key: secretField,
      base_url: openAIBaseUrl,
      models: modelsField,
    })
    .strict(),
  apiKeyKind("gemini"),
  apiKeyKind("openrouter"),
  z
    .object({
      kind: z.literal("azure-openai"),
      api_key: secretField,
      endpoint: endpointUrl,
      api_version: z.string().trim().min(1).max(64),
      api_gateway_base_url: endpointUrl.optional(),
      models: modelsField,
    })
    .strict(),
  z
    .object({
      kind: z.literal("bedrock"),
      region: z.string().trim().min(1).max(64),
      access_key_id: secretField,
      secret_access_key: secretField,
      session_token: secretField.optional(),
      models: modelsField,
    })
    .strict(),
  compatibleKind("anthropic-compatible"),
  compatibleKind("openai-compatible"),
]);
export interface VirtualKeyProviderCredentialInputSchema extends Named<
  typeof virtualKeyProviderCredentialInputSchemaDefinition
> {}
export const virtualKeyProviderCredentialInputSchema: VirtualKeyProviderCredentialInputSchema =
  virtualKeyProviderCredentialInputSchemaDefinition;
export type VirtualKeyProviderCredentialInput = z.infer<
  typeof virtualKeyProviderCredentialInputSchema
>;

/** What every read shows of a key's own credential: that it is set, never the secret. */
const virtualKeyProviderCredentialSummarySchemaDefinition = z.object({
  kind: virtualKeyProviderCredentialKindSchema,
  baseUrl: z.string().nullable(),
  models: z.array(z.string()).nullable(),
  updatedAt: z.string(),
});
export interface VirtualKeyProviderCredentialSummarySchema extends Named<
  typeof virtualKeyProviderCredentialSummarySchemaDefinition
> {}
export const virtualKeyProviderCredentialSummarySchema: VirtualKeyProviderCredentialSummarySchema =
  virtualKeyProviderCredentialSummarySchemaDefinition;
export type VirtualKeyProviderCredentialSummary = z.infer<
  typeof virtualKeyProviderCredentialSummarySchema
>;

/** The REST read shape of the summary. */
const gatewayVirtualKeyProviderCredentialDtoSchemaDefinition = z
  .object({
    kind: virtualKeyProviderCredentialKindSchema,
    base_url: z.string().nullable(),
    models: z.array(z.string()).nullable(),
    updated_at: z.string(),
  })
  .describe(
    "The key's own provider credential, when it has one. The secret is write-only and never returned.",
  );
export interface GatewayVirtualKeyProviderCredentialDtoSchema extends Named<
  typeof gatewayVirtualKeyProviderCredentialDtoSchemaDefinition
> {}
export const gatewayVirtualKeyProviderCredentialDtoSchema: GatewayVirtualKeyProviderCredentialDtoSchema =
  gatewayVirtualKeyProviderCredentialDtoSchemaDefinition;
export type GatewayVirtualKeyProviderCredentialDto = z.infer<
  typeof gatewayVirtualKeyProviderCredentialDtoSchema
>;

/** A credential in the model provider registry's terms, ready to seal or to dispatch. */
export type VirtualKeyProviderCredentialKeys = {
  kind: VirtualKeyProviderCredentialKind;
  provider: string;
  baseUrl: string | null;
  models: string[] | null;
  customKeys: Record<string, string>;
};

/** Maps the wire input onto the registry's key names for its provider type. */
export function providerCredentialKeysFromInput(
  input: VirtualKeyProviderCredentialInput,
): VirtualKeyProviderCredentialKeys {
  const base = {
    kind: input.kind,
    provider: PROVIDER_TYPE_BY_CREDENTIAL_KIND[input.kind],
    models: input.models ?? null,
  };
  switch (input.kind) {
    case "anthropic":
      return { ...base, baseUrl: null, customKeys: { ANTHROPIC_API_KEY: input.api_key } };
    case "openai":
      return {
        ...base,
        baseUrl: input.base_url ?? null,
        customKeys: {
          OPENAI_API_KEY: input.api_key,
          ...(input.base_url ? { OPENAI_BASE_URL: input.base_url } : {}),
        },
      };
    case "gemini":
      return { ...base, baseUrl: null, customKeys: { GEMINI_API_KEY: input.api_key } };
    case "openrouter":
      return {
        ...base,
        baseUrl: null,
        customKeys: { CUSTOM_BASE_URL: OPENROUTER_BASE_URL, CUSTOM_API_KEY: input.api_key },
      };
    case "azure-openai":
      return {
        ...base,
        baseUrl: input.api_gateway_base_url ?? input.endpoint,
        // An API gateway in front of Azure takes the endpoint's place, as on a model provider.
        customKeys: input.api_gateway_base_url
          ? {
              AZURE_OPENAI_API_KEY: input.api_key,
              AZURE_API_GATEWAY_BASE_URL: input.api_gateway_base_url,
              AZURE_API_GATEWAY_VERSION: input.api_version,
            }
          : {
              AZURE_OPENAI_API_KEY: input.api_key,
              AZURE_OPENAI_ENDPOINT: input.endpoint,
              AZURE_OPENAI_API_VERSION: input.api_version,
            },
      };
    case "bedrock":
      return {
        ...base,
        baseUrl: null,
        customKeys: {
          AWS_ACCESS_KEY_ID: input.access_key_id,
          AWS_SECRET_ACCESS_KEY: input.secret_access_key,
          AWS_REGION_NAME: input.region,
          ...(input.session_token ? { AWS_SESSION_TOKEN: input.session_token } : {}),
        },
      };
    case "anthropic-compatible":
      return {
        ...base,
        baseUrl: input.base_url,
        customKeys: {
          ANTHROPIC_BASE_URL: input.base_url,
          ...(input.api_key ? { ANTHROPIC_API_KEY: input.api_key } : {}),
        },
      };
    case "openai-compatible":
      return {
        ...base,
        baseUrl: input.base_url,
        customKeys: {
          CUSTOM_BASE_URL: input.base_url,
          ...(input.api_key ? { CUSTOM_API_KEY: input.api_key } : {}),
        },
      };
  }
}

/** The summary's REST shape. */
export function toProviderCredentialDto(
  summary: VirtualKeyProviderCredentialSummary,
): GatewayVirtualKeyProviderCredentialDto {
  return {
    kind: summary.kind,
    base_url: summary.baseUrl,
    models: summary.models,
    updated_at: summary.updatedAt,
  };
}

/** The endpoint URLs a credential dials, by the wire field each came from. */
export function providerCredentialEndpoints(
  input: VirtualKeyProviderCredentialInput,
): { field: string; url: string }[] {
  switch (input.kind) {
    case "azure-openai":
      return [
        { field: "endpoint", url: input.endpoint },
        ...(input.api_gateway_base_url
          ? [{ field: "api_gateway_base_url", url: input.api_gateway_base_url }]
          : []),
      ];
    case "openai":
      return input.base_url ? [{ field: "base_url", url: input.base_url }] : [];
    case "anthropic-compatible":
    case "openai-compatible":
      return [{ field: "base_url", url: input.base_url }];
    default:
      return [];
  }
}

/** Refused at write: the gateway's outbound address policy would never dial this endpoint. */
export class VirtualKeyProviderCredentialDestinationRefusedError extends HandledError {
  declare readonly code: "virtual_key_provider_credential_destination_refused";

  constructor({ field }: { field: string }) {
    super(
      "virtual_key_provider_credential_destination_refused",
      `The provider credential's ${field} is not allowed by this instance's outbound address policy`,
      { httpStatus: 400, fault: "customer", meta: { field } },
    );
    this.name = "VirtualKeyProviderCredentialDestinationRefusedError";
  }
}
