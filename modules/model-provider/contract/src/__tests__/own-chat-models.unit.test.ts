/** @see modules/evaluator/specs/retired-evaluators.feature */
import {
  isEndingFor,
  isShutDownFor,
  modelProviders,
  type ModelProviderExecution,
  modelShutdownOf,
  ownChatModelsOf,
  pickServedModelMetadata,
  upcomingShutdownFor,
} from "@langwatch/model-provider-contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Row = Pick<
  ModelProviderExecution,
  "enabled" | "isSystem" | "customKeys" | "customModels" | "serverAddress"
>;

const row = (overrides: Partial<Row>): Row => ({
  enabled: true,
  isSystem: false,
  customKeys: null,
  customModels: [],
  ...overrides,
});
const chat = (id: string) => ({ id, label: id, type: "chat" as const });

const keyed = (key: string) => row({ customKeys: { [key]: "test-key" } });
const OPENAI = row({ customKeys: { OPENAI_API_KEY: "test-key" } });
const ANTHROPIC = row({ customKeys: { ANTHROPIC_API_KEY: "test-key" } });
const GROQ_MODELS = ["house-model", "openai/gpt-oss-120b", "openai/gpt-oss-20b"];
const MISTRAL = row({ customKeys: { MISTRAL_API_KEY: "test-key" } });
const XAI = row({ customKeys: { XAI_API_KEY: "test-key" } });
const AWS = { AWS_ACCESS_KEY_ID: "test-id", AWS_SECRET_ACCESS_KEY: "test-key" };
const OWN_ADDRESS = { CUSTOM_API_KEY: "k", CUSTOM_BASE_URL: "https://inference.acme.test/v1" };
const OPENAI_ADDRESS = { OPENAI_BASE_URL: "https://inference.acme.test/v1" };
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
    why: "with an address and no key, which the server's key would fill in",
    rows: {
      custom: row({
        customKeys: { CUSTOM_BASE_URL: OWN_ADDRESS.CUSTOM_BASE_URL },
        customModels: [chat("house-model")],
      }),
      openai: row({ customKeys: OPENAI_ADDRESS, customModels: [chat("house-model")] }),
      azure: { ...AZURE, customKeys: { AZURE_OPENAI_ENDPOINT: "https://acme.openai.azure.com" } },
    },
  },
  {
    why: "with only a model that takes no tools",
    rows: {
      custom: row({ customKeys: OWN_ADDRESS, customModels: [chat("gemini/gemma-3-4b-it")] }),
    },
  },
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
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date("2026-12-30T12:00:00Z"), toFake: ["Date"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  describe("given one provider switched on with the project's own key", () => {
    it.each([
      { provider: "openai", from: OPENAI, model: "openai/gpt-6-luna" },
      { provider: "anthropic", from: ANTHROPIC, model: "anthropic/claude-haiku-5-5" },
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
      const customKeys = { OPENAI_API_KEY: "test-key", ...OPENAI_ADDRESS };
      const customModels = [chat("house-model")];

      expect(ownChatModelsOf({ openai: row({ customKeys, customModels }) })).toEqual([
        "openai/house-model",
      ]);
    });
  });

  describe("given models of different prices", () => {
    const pick = (provider: string, ids: string[]) =>
      ownChatModelsOf({
        [provider]: row({
          customKeys: { bedrock: AWS, custom: OWN_ADDRESS }[provider] ?? AZURE.customKeys,
          customModels: ids.map(chat),
        }),
      });

    /** @scenario "The model picked for a project is its provider's cheapest current one" */
    it.each([
      { from: OPENAI, model: "openai/gpt-6-luna" },
      { from: ANTHROPIC, model: "anthropic/claude-haiku-5-5" },
      { from: keyed("GEMINI_API_KEY"), model: "gemini/gemini-3.5-flash-lite" },
      { from: keyed("DEEPSEEK_API_KEY"), model: "deepseek/deepseek-v4.1-flash" },
      { from: MISTRAL, model: "mistral/mistral-5-nano" },
      { from: XAI, model: "xai/grok-build-0.1" },
      { from: keyed("DOUBLEWORD_API_KEY"), model: "doubleword/deepseek-ai/DeepSeek-V4-Flash-0731" },
    ])("takes $model, which judges and lasts", ({ from, model }) => {
      const provider = model.split("/")[0] ?? model;
      const parameters = pickServedModelMetadata(model)?.supportedParameters;

      expect(ownChatModelsOf({ [provider]: from })).toEqual([model]);
      expect(parameters).toEqual(expect.arrayContaining(["tools", "tool_choice"]));
      expect(modelShutdownOf({ modelId: model, today: "2027-01-29" }).isShutDown).toBe(false);
    });

    /** @scenario "The model picked for a project is its provider's cheapest current one" */
    it("takes the cheapest listed model, in whatever order they are listed", () => {
      const ids = ["opus-5-5", "sonnet-5-5", "haiku-5-5"].map(
        (name) => `eu.anthropic.claude-${name}-v1:0`,
      );

      expect(pick("bedrock", ids)).toEqual(["bedrock/eu.anthropic.claude-haiku-5-5-v1:0"]);
      expect(pick("bedrock", ids.toReversed())).toEqual(pick("bedrock", ids));
    });

    /** @scenario "The model picked for a project is its provider's cheapest current one" */
    it("reads the price of a model listed on a host the catalogue does not know", () => {
      const rows = { groq: { ...keyed("GROQ_API_KEY"), customModels: GROQ_MODELS.map(chat) } };

      expect(ownChatModelsOf(rows)).toEqual(["groq/openai/gpt-oss-20b"]);
    });

    /** @scenario "The model picked for a project is its provider's cheapest current one" */
    it("leaves out a listed model its own vendor ends in January, unless it is the only one", () => {
      const listed = (ids: string[], keys: Row["customKeys"] = {}) => {
        const customKeys = { OPENAI_API_KEY: "test-key", ...keys };
        return ownChatModelsOf({ openai: row({ customKeys, customModels: ids.map(chat) }) }).at(-1);
      };
      const both = ["gpt-4o-mini", "gpt-6.1-terra"];

      expect(listed(both)).toBe("openai/gpt-6.1-terra");
      expect(listed(both, { OPENAI_BASE_URL: "https://api.openai.com/v1/" })).toBe(
        "openai/gpt-6.1-terra",
      );
      expect(listed(["gpt-4o-mini"])).toBe("openai/gpt-4o-mini");
      expect(listed(both, OPENAI_ADDRESS)).toBe("openai/gpt-4o-mini");
    });

    /** @scenario "The model picked for a project is its provider's cheapest current one" */
    it.each([
      { provider: "azure", cheap: "gpt-4o-mini", dear: "gpt-6.1-sol" },
      { provider: "custom", cheap: "openai/gpt-4o-mini", dear: "openai/gpt-6.1-sol" },
    ])(
      "keeps the cheap model on $provider, whose dates are its own",
      ({ provider, cheap, dear }) => {
        expect(pick(provider, [dear, cheap])).toEqual([`${provider}/${cheap}`]);
      },
    );

    /** @scenario "The model picked for a project is its provider's cheapest current one" */
    it("takes a model that ends soon where the only other one takes no tools", () => {
      expect(pick("custom", ["gemini/gemma-3-4b-it", "openai/gpt-4o-mini"])).toEqual([
        "custom/openai/gpt-4o-mini",
      ]);
    });

    /** @scenario "The model picked for a project is its provider's cheapest current one" */
    it("leaves out a cheaper model that takes no tools", () => {
      expect(pick("custom", ["gemini/gemma-3-4b-it", "openai/gpt-6-luna"])).toEqual([
        "custom/openai/gpt-6-luna",
      ]);
    });
  });

  describe("given an Azure gateway saved without a key", () => {
    it("picks its model, as it is never sent the server's key", () => {
      const customKeys = { AZURE_API_GATEWAY_BASE_URL: "https://gateway.acme.test/azure" };

      expect(ownChatModelsOf({ azure: { ...AZURE, customKeys } })).toEqual(["azure/gpt-6-luna"]);
    });
  });

  describe("given several of them", () => {
    /** @scenario "The model picked for a project is always the same" */
    it("answers the same in whatever order they are read, catalogue models first", () => {
      const rows = { azure: AZURE, mistral: MISTRAL, anthropic: ANTHROPIC };
      const turned = Object.fromEntries(Object.entries(rows).toReversed());

      expect(ownChatModelsOf(rows)).toEqual([
        "anthropic/claude-haiku-5-5",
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

describe("isShutDownFor", () => {
  const model = "openai/gpt-4";
  const customModels = [chat("gpt-4")];

  /** @scenario "A project whose default model cannot be called uses a provider it switched on" */
  it("is true for a model its provider shut down, also where the project lists it", () => {
    const customKeys = { OPENAI_API_KEY: "test-key" };

    expect(isShutDownFor({ model, providers: { openai: row({ customKeys }) } })).toBe(true);
    expect(isShutDownFor({ model, providers: { openai: row({ customKeys, customModels }) } })).toBe(
      true,
    );
  });

  /** @scenario "A default model behind the project's own address keeps its own dates" */
  it("is false for one behind the project's own address, listed there or not", () => {
    for (const listed of [customModels, []]) {
      const openai = row({ customKeys: OPENAI_ADDRESS, customModels: listed });

      expect(isShutDownFor({ model, providers: { openai } })).toBe(false);
    }
  });

  /** @scenario "A vendor's own address, regional or not, keeps the vendor's dates" */
  it.each([
    { model, field: "OPENAI_BASE_URL", address: "https://api.openai.com/v1" },
    { model, field: "OPENAI_BASE_URL", address: "https://eu.api.openai.com/v1" },
    { model, field: "OPENAI_BASE_URL", address: "https://US.api.openai.com" },
    {
      model: "anthropic/claude-opus-4-1",
      field: "ANTHROPIC_BASE_URL",
      address: "https://api.anthropic.com",
    },
    {
      model: "mistral/devstral-2512",
      field: "MISTRAL_BASE_URL",
      address: "https://api.eu.mistral.ai/v1",
    },
  ])("is true at $address, the vendor's own", ({ model, field, address }) => {
    const provider = model.split("/")[0] ?? "";
    const saved = row({ customKeys: { [field]: address } });

    expect(isShutDownFor({ model, providers: { [provider]: saved } })).toBe(true);
    expect(
      isShutDownFor({ model, providers: { [provider]: row({ serverAddress: address }) } }),
    ).toBe(true);
  });

  it.each(["https://api.openai.com.acme.test/v1", "https://acme.test/api.openai.com"])(
    "is false at %s, which only looks like the vendor's",
    (address) => {
      const openai = row({ customKeys: { OPENAI_BASE_URL: address } });

      expect(isShutDownFor({ model, providers: { openai } })).toBe(false);
    },
  );

  /** @scenario "A default model behind the project's own address keeps its own dates" */
  it("reads the server's address where the row saves none", () => {
    const serverAddress = OPENAI_ADDRESS.OPENAI_BASE_URL;
    const saved = { OPENAI_API_KEY: "k", OPENAI_BASE_URL: "https://eu.api.openai.com/v1" };

    expect(isShutDownFor({ model, providers: { openai: row({ serverAddress }) } })).toBe(false);
    expect(
      isShutDownFor({ model, providers: { openai: row({ serverAddress, customKeys: saved }) } }),
    ).toBe(true);
  });
});

describe("a model that ends soon", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date("2026-12-30T12:00:00Z"), toFake: ["Date"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each<{ model: string; rows: Record<string, Row>; isEnding: boolean }>([
    { model: "openai/gpt-4o-mini", rows: { openai: OPENAI }, isEnding: true },
    { model: "openai/gpt-6-luna", rows: { openai: OPENAI }, isEnding: false },
    { model: "azure/gpt-4o-mini", rows: { azure: AZURE }, isEnding: false },
    {
      model: "openai/gpt-4o-mini",
      rows: { openai: row({ customKeys: OPENAI_ADDRESS }) },
      isEnding: false,
    },
  ])("is $isEnding for $model on its provider", ({ model, rows, isEnding }) => {
    const upcoming = upcomingShutdownFor({ model, providers: rows });

    expect(isEndingFor({ model, providers: rows })).toBe(isEnding);
    expect(upcoming).toEqual(
      isEnding ? { isUpcoming: true, date: "2027-01-14" } : { isUpcoming: false },
    );
  });
});
