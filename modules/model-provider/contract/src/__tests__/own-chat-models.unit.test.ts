/** @see modules/evaluator/specs/retired-evaluators.feature */
import {
  modelProviders,
  type ModelProviderExecution,
  ownChatModelsOf,
} from "@langwatch/model-provider-contract";
import { describe, expect, it } from "vitest";

type Row = Pick<ModelProviderExecution, "enabled" | "isSystem" | "customKeys" | "customModels">;

const row = (overrides: Partial<Row>): Row => ({
  enabled: true,
  isSystem: false,
  customKeys: null,
  customModels: [],
  ...overrides,
});
const chat = (id: string) => ({ id, label: id, type: "chat" as const });

const OPENAI = row({ customKeys: { OPENAI_API_KEY: "test-key" } });
const ANTHROPIC = row({ customKeys: { ANTHROPIC_API_KEY: "test-key" } });
const MISTRAL = row({ customKeys: { MISTRAL_API_KEY: "test-key" } });
const XAI = row({ customKeys: { XAI_API_KEY: "test-key" } });
const AWS = { AWS_ACCESS_KEY_ID: "test-id", AWS_SECRET_ACCESS_KEY: "test-key" };
const AZURE = row({
  customKeys: {
    AZURE_OPENAI_API_KEY: "test-key",
    AZURE_OPENAI_ENDPOINT: "https://acme.openai.azure.com",
  },
  customModels: [
    { ...chat("text-embedding-3-small"), type: "embedding" },
    chat("gpt-6.1-terra"),
    chat("gpt-6-luna"),
  ],
});

const NOT_OWN: { why: string; rows: Record<string, Row> }[] = [
  { why: "switched off", rows: { openai: { ...OPENAI, enabled: false } } },
  { why: "set up by the server", rows: { openai: { ...OPENAI, isSystem: true } } },
  { why: "saved without a key", rows: { openai: row({ customModels: [chat("gpt-6-luna")] }) } },
  { why: "with an empty key", rows: { openai: row({ customKeys: { OPENAI_API_KEY: " " } }) } },
  {
    why: "managed by LangWatch",
    rows: {
      bedrock: row({ customKeys: { MANAGED: "true", ...AWS }, customModels: [chat("a")] }),
    },
  },
  {
    why: "on the server's AWS identity",
    rows: {
      bedrock: row({ customKeys: { AWS_REGION_NAME: "eu-west-1" }, customModels: [chat("a")] }),
    },
  },
  { why: "with no chat model", rows: { voyage: row({ customKeys: { VOYAGE_API_KEY: "k" } }) } },
  { why: "with no model listed", rows: { azure: { ...AZURE, customModels: [] } } },
  {
    why: "for decisions only",
    rows: { inception: row({ customKeys: { INCEPTION_API_KEY: "test-key" } }) },
  },
];

describe("ownChatModelsOf", () => {
  describe("given one provider switched on with the project's own key", () => {
    it.each([
      { provider: "openai", from: OPENAI, model: "openai/gpt-6-luna" },
      { provider: "anthropic", from: ANTHROPIC, model: "anthropic/claude-sonnet-5-5" },
      { provider: "mistral", from: MISTRAL, model: "mistral/mistral-5-nano" },
      { provider: "azure", from: AZURE, model: "azure/gpt-6-luna" },
    ])("picks the small model of $provider", ({ provider, from, model }) => {
      expect(ownChatModelsOf({ [provider]: from })[0]).toBe(model);
    });

    it("picks a small Claude on Bedrock, and the first listed model where none is known", () => {
      const customModels = [
        chat("eu.anthropic.claude-opus-5-5-v1:0"),
        chat("eu.anthropic.claude-sonnet-5-5-v1:0"),
      ];
      const known = row({ customKeys: AWS, customModels });
      const unknown = row({ customKeys: AWS, customModels: [chat("acme.one"), chat("acme.two")] });

      expect(ownChatModelsOf({ bedrock: known })).toEqual([
        "bedrock/eu.anthropic.claude-sonnet-5-5-v1:0",
      ]);
      expect(ownChatModelsOf({ bedrock: unknown })).toEqual(["bedrock/acme.one"]);
    });

    it("picks a chat model the catalogue lists for a provider with no pinned one", () => {
      expect(ownChatModelsOf({ xai: XAI })).toEqual([expect.stringMatching(/^xai\//)]);
    });

    it("picks a listed model where the address is the project's own", () => {
      const customKeys = { OPENAI_BASE_URL: "https://inference.acme.test/v1" };
      const customModels = [chat("house-model")];

      expect(ownChatModelsOf({ openai: row({ customKeys, customModels }) })).toEqual([
        "openai/house-model",
      ]);
    });
  });

  describe("given several of them", () => {
    /** @scenario "The model picked for a project is always the same" */
    it("answers the same in whatever order they are read, catalogue models first", () => {
      const rows = { azure: AZURE, mistral: MISTRAL, anthropic: ANTHROPIC };
      const turned = Object.fromEntries(Object.entries(rows).toReversed());

      expect(ownChatModelsOf(rows)).toEqual([
        "anthropic/claude-sonnet-5-5",
        "mistral/mistral-5-nano",
        "azure/gpt-6-luna",
      ]);
      expect(ownChatModelsOf(turned)).toEqual(ownChatModelsOf(rows));
    });
  });

  describe("given a key that is not the project's own", () => {
    /** @scenario "A key that is not the project's own is never used" */
    it.each(NOT_OWN)("uses none $why", ({ rows }) => {
      expect(ownChatModelsOf(rows)).toEqual([]);
    });

    /** @scenario "A key that is not the project's own is never used" */
    it("never uses a coding assistant's own sign-in", () => {
      const customKeys = Object.fromEntries(
        ["CODEX_ACCESS_TOKEN", "CODEX_REFRESH_TOKEN", "CODEX_ACCOUNT_ID"].map((key) => [key, "k"]),
      );
      const customModels = [chat("gpt-5.6-terra")];

      expect(modelProviders.openai_codex.restrictedToFeatureKeys).not.toHaveLength(0);
      expect(ownChatModelsOf({ openai_codex: row({ customKeys, customModels }) })).toEqual([]);
    });
  });
});
