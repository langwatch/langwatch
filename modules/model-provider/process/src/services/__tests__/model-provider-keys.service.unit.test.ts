import { MASKED_KEY_PLACEHOLDER } from "@langwatch/model-provider-contract";
import { describe, expect, it } from "vitest";
import { ZodError } from "zod";

import { ModelProviderKeysService } from "../model-provider-keys.service.ts";

const policy = ModelProviderKeysService.create();

describe("ModelProviderKeysService maskApiKeys", () => {
  /** @scenario "API key masking when editing existing provider" */
  it("masks the API key and leaves the base URL visible", () => {
    const result = policy.toMaskedKeys({
      OPENAI_API_KEY: "sk-actual-key",
      OPENAI_BASE_URL: "https://api.openai.com",
    });

    expect(result?.OPENAI_API_KEY).toBe(MASKED_KEY_PLACEHOLDER);
    expect(result?.OPENAI_BASE_URL).toBe("https://api.openai.com");
  });
});

// The read side of the same policy: every tRPC/REST response carrying a provider row goes
// through `toMaskedKeys`/`maskHeaders` first — the guarantee a credential never reaches a browser.
describe("ModelProviderKeysService read masking", () => {
  const storedCredentials: Record<string, Record<string, string>> = {
    openai: {
      OPENAI_API_KEY: "sk-plaintext-secret-123",
      OPENAI_BASE_URL: "https://api.openai.com/v1",
    },
    bedrock: {
      AWS_ACCESS_KEY_ID: "AKIAEXAMPLE",
      AWS_SECRET_ACCESS_KEY: "aws-secret-access-key-456",
      AWS_REGION_NAME: "us-east-1",
    },
    azure: {
      AZURE_OPENAI_API_KEY: "azure-subscription-key-789",
      AZURE_OPENAI_ENDPOINT: "https://example.openai.azure.com",
    },
    custom: {
      CUSTOM_API_KEY: "custom-plaintext-key",
      CUSTOM_BASE_URL: "https://llm.internal.example.com/v1",
    },
  };

  describe("when a stored credential set is read back", () => {
    /** @scenario "Credential fields are secret unless the registry declares them public" */
    it("replaces every secret field with the placeholder", () => {
      const masked = Object.values(storedCredentials).map((keys) => policy.toMaskedKeys(keys));

      expect(masked).toEqual([
        {
          OPENAI_API_KEY: MASKED_KEY_PLACEHOLDER,
          OPENAI_BASE_URL: "https://api.openai.com/v1",
        },
        {
          AWS_ACCESS_KEY_ID: MASKED_KEY_PLACEHOLDER,
          AWS_SECRET_ACCESS_KEY: MASKED_KEY_PLACEHOLDER,
          AWS_REGION_NAME: "us-east-1",
        },
        {
          AZURE_OPENAI_API_KEY: MASKED_KEY_PLACEHOLDER,
          AZURE_OPENAI_ENDPOINT: "https://example.openai.azure.com",
        },
        {
          CUSTOM_API_KEY: MASKED_KEY_PLACEHOLDER,
          CUSTOM_BASE_URL: "https://llm.internal.example.com/v1",
        },
      ]);
    });

    it("leaves no plaintext secret anywhere in the masked output", () => {
      const serialized = JSON.stringify(
        Object.values(storedCredentials).map((keys) => policy.toMaskedKeys(keys)),
      );

      for (const secret of [
        "sk-plaintext-secret-123",
        "aws-secret-access-key-456",
        "azure-subscription-key-789",
        "custom-plaintext-key",
      ]) {
        expect(serialized).not.toContain(secret);
      }
    });

    it("answers null for a row that stores no credentials rather than an empty set", () => {
      expect(policy.toMaskedKeys(null)).toBeNull();
    });
  });

  describe("when extra headers are read back", () => {
    it("keeps every header name and drops every value", () => {
      expect(
        policy.maskHeaders([
          { key: "Authorization", value: "Bearer header-bearer-secret-012" },
          { key: "X-Tenant", value: "tenant-42" },
        ]),
      ).toEqual([
        { key: "Authorization", value: MASKED_KEY_PLACEHOLDER },
        // Masked too: a header this side cannot classify is treated as secret.
        { key: "X-Tenant", value: MASKED_KEY_PLACEHOLDER },
      ]);
    });
  });
});

describe("ModelProviderKeysService Bedrock keys", () => {
  const keyPair = { AWS_ACCESS_KEY_ID: "AKIAEXAMPLE", AWS_SECRET_ACCESS_KEY: "secret" };

  describe("given an install that serves many organizations", () => {
    const keys = ModelProviderKeysService.create();

    /** @scenario "A Bedrock provider is saved only with its own access key pair" */
    it("refuses a row with no access key pair", () => {
      expect(() => keys.normalizeKeys("bedrock", { AWS_REGION_NAME: "eu-central-1" })).toThrow(
        ZodError,
      );
      expect(() =>
        keys.normalizeKeys("bedrock", {
          AWS_ACCESS_KEY_ID: "AKIAEXAMPLE",
          AWS_SECRET_ACCESS_KEY: " ",
        }),
      ).toThrow(ZodError);
      expect(keys.hasUsableCredentials({ provider: "bedrock", readValue: () => null })).toBe(false);
    });

    /** @scenario "A Bedrock provider is saved only with its own access key pair" */
    it("accepts a row with its access key pair", () => {
      expect(
        keys.normalizeKeys("bedrock", { ...keyPair, AWS_REGION_NAME: "eu-central-1" }),
      ).toEqual({
        ...keyPair,
        AWS_REGION_NAME: "eu-central-1",
      });
    });

    /** @scenario "A managed Bedrock row is saved without a key pair" */
    it("accepts a managed row, whose session the platform mints", () => {
      expect(keys.normalizeKeys("bedrock", { MANAGED: "true" })).toEqual({ MANAGED: "true" });
    });
  });

  describe("given a single-organization install that opted in to its own AWS identity", () => {
    const keys = ModelProviderKeysService.create({ allowAmbientBedrockCredentials: true });

    /** @scenario "A single-organization install may save a Bedrock provider with no key pair" */
    it("accepts a row with only a region", () => {
      expect(keys.normalizeKeys("bedrock", { AWS_REGION_NAME: "eu-central-1" })).toEqual({
        AWS_REGION_NAME: "eu-central-1",
      });
      expect(keys.normalizeKeys("bedrock", keyPair)).toEqual(keyPair);
    });
  });
});
