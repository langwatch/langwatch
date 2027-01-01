/**
 * @vitest-environment node
 * @see modules/gateway/specs/gateway-virtual-key-provider-credential.feature
 */
import {
  providerCredentialKeysFromInput,
  virtualKeyProviderCredentialInputSchema,
} from "@langwatch/gateway-contract";
import { describe, expect, it } from "vitest";

const map = (input: unknown) =>
  providerCredentialKeysFromInput(virtualKeyProviderCredentialInputSchema.parse(input));

describe("providerCredentialKeysFromInput", () => {
  /** @scenario Every kind maps onto the model provider fields the gateway already translates */
  it("lands each kind on its provider type and the registry's key names", () => {
    expect(map({ kind: "anthropic", api_key: "a" })).toMatchObject({
      provider: "anthropic",
      customKeys: { ANTHROPIC_API_KEY: "a" },
    });
    expect(map({ kind: "openai", api_key: "o" })).toMatchObject({
      provider: "openai",
      customKeys: { OPENAI_API_KEY: "o" },
    });
    expect(map({ kind: "gemini", api_key: "g" })).toMatchObject({
      provider: "gemini",
      customKeys: { GEMINI_API_KEY: "g" },
    });
    expect(map({ kind: "openrouter", api_key: "r" })).toMatchObject({
      provider: "custom",
      customKeys: { CUSTOM_BASE_URL: "https://openrouter.ai/api/v1", CUSTOM_API_KEY: "r" },
    });
    expect(
      map({
        kind: "azure-openai",
        api_key: "z",
        endpoint: "https://acme.openai.azure.com",
        api_version: "2025-01-01",
      }),
    ).toMatchObject({
      provider: "azure",
      customKeys: {
        AZURE_OPENAI_API_KEY: "z",
        AZURE_OPENAI_ENDPOINT: "https://acme.openai.azure.com",
        AZURE_OPENAI_API_VERSION: "2025-01-01",
      },
    });
    expect(
      map({
        kind: "azure-openai",
        api_key: "z",
        endpoint: "https://acme.openai.azure.com",
        api_version: "2025-01-01",
        api_gateway_base_url: "https://apim.acme.example",
      }).customKeys,
    ).toEqual({
      AZURE_OPENAI_API_KEY: "z",
      AZURE_API_GATEWAY_BASE_URL: "https://apim.acme.example",
      AZURE_API_GATEWAY_VERSION: "2025-01-01",
    });
    expect(
      map({ kind: "bedrock", region: "eu-west-1", access_key_id: "id", secret_access_key: "s" }),
    ).toMatchObject({
      provider: "bedrock",
      customKeys: {
        AWS_ACCESS_KEY_ID: "id",
        AWS_SECRET_ACCESS_KEY: "s",
        AWS_REGION_NAME: "eu-west-1",
      },
    });
    expect(
      map({ kind: "anthropic-compatible", base_url: "https://llm.acme.example", api_key: "k" }),
    ).toMatchObject({
      provider: "anthropic",
      baseUrl: "https://llm.acme.example",
      customKeys: { ANTHROPIC_BASE_URL: "https://llm.acme.example", ANTHROPIC_API_KEY: "k" },
    });
    expect(map({ kind: "openai-compatible", base_url: "https://llm.acme.example" })).toMatchObject({
      provider: "custom",
      baseUrl: "https://llm.acme.example",
      customKeys: { CUSTOM_BASE_URL: "https://llm.acme.example" },
    });
  });

  it("refuses a compatible kind without a base URL and a base URL that is not http(s)", () => {
    expect(virtualKeyProviderCredentialInputSchema.validate({ kind: "openai-compatible" })).toBe(
      false,
    );
    expect(
      virtualKeyProviderCredentialInputSchema.validate({
        kind: "anthropic-compatible",
        base_url: "file:///etc/passwd",
      }),
    ).toBe(false);
  });

  /** @scenario A credential endpoint never carries a user name or password */
  it("refuses an endpoint URL that carries a user name or password", () => {
    for (const base_url of [
      "https://alice:hunter2@llm.acme.example/v1",
      "https://alice@llm.acme.example/v1",
    ]) {
      expect(
        virtualKeyProviderCredentialInputSchema.validate({ kind: "openai-compatible", base_url }),
      ).toBe(false);
    }
    expect(
      virtualKeyProviderCredentialInputSchema.validate({
        kind: "azure-openai",
        api_key: "z",
        endpoint: "https://alice:hunter2@acme.openai.azure.com",
        api_version: "2025-01-01",
      }),
    ).toBe(false);
  });

  /** @scenario An OpenAI address is an https URL without a user name or password */
  it("takes an https OpenAI address, defaults to none, and refuses any other URL", () => {
    expect(
      map({ kind: "openai", api_key: "o", base_url: "https://eu.api.openai.com/v1" }),
    ).toMatchObject({
      provider: "openai",
      baseUrl: "https://eu.api.openai.com/v1",
      customKeys: { OPENAI_API_KEY: "o", OPENAI_BASE_URL: "https://eu.api.openai.com/v1" },
    });
    expect(map({ kind: "openai", api_key: "o" })).toMatchObject({
      baseUrl: null,
      customKeys: { OPENAI_API_KEY: "o" },
    });
    for (const base_url of [
      "http://eu.api.openai.com/v1",
      "https://alice:hunter2@eu.api.openai.com/v1",
      "https://alice@eu.api.openai.com/v1",
      "eu.api.openai.com",
    ]) {
      expect(
        virtualKeyProviderCredentialInputSchema.validate({
          kind: "openai",
          api_key: "o",
          base_url,
        }),
      ).toBe(false);
    }
  });
});
