import type { Prisma } from "@langwatch/prisma-client/generated";
import { aesEncryption } from "@langwatch/process-stores";
import { describe, expect, it } from "vitest";

import {
  llmsimCustomModels,
  llmsimProviderKeys,
  llmsimRowModels,
  type ModelProviderSeedStore,
  seedModelProvidersFromEnv,
} from "../storage-seed.ts";

describe("given the seed creates a model provider row", () => {
  /** @scenario "The seeded OpenAI provider offers llmsim's error models" */
  it("gives the OpenAI row llmsim's error models when haven marks llmsim", () => {
    const models = llmsimCustomModels({
      provider: "openai",
      environment: { HAVEN_SEED_LLMSIM_MODELS: "1" },
    });
    expect(models?.map((model) => model.modelId)).toEqual(["error-429", "error-500"]);
  });

  /** @scenario "The seeded OpenAI provider offers llmsim's error models" */
  it("adds nothing without the marker or to another provider", () => {
    expect(llmsimCustomModels({ provider: "openai", environment: {} })).toBeUndefined();
    expect(
      llmsimCustomModels({ provider: "anthropic", environment: { HAVEN_SEED_LLMSIM_MODELS: "1" } }),
    ).toBeUndefined();
  });
});

describe("given haven routes models at llmsim", () => {
  const environment = { HAVEN_SEED_LLMSIM_BASE_URL: "http://127.0.0.1:21651" };

  /** @scenario "haven seeds Gemini and Vertex providers at llmsim" */
  it("seeds a Gemini row and a Vertex row whose base_url is llmsim", () => {
    const gemini = llmsimProviderKeys({ provider: "gemini", environment });
    const vertex = llmsimProviderKeys({ provider: "vertex_ai", environment });

    expect(gemini).toMatchObject({ base_url: "http://127.0.0.1:21651" });
    expect(gemini?.GEMINI_API_KEY).toBeTruthy();
    expect(vertex).toMatchObject({
      base_url: "http://127.0.0.1:21651",
      VERTEXAI_PROJECT: expect.any(String),
      VERTEXAI_LOCATION: expect.any(String),
    });
    expect(() => JSON.parse(vertex?.GOOGLE_APPLICATION_CREDENTIALS ?? "")).not.toThrow();
  });

  /** @scenario "haven seeds Gemini and Vertex providers at llmsim" */
  it("seeds a Bedrock row whose base_url is llmsim unless real AWS keys are named", () => {
    expect(llmsimProviderKeys({ provider: "bedrock", environment })).toMatchObject({
      base_url: "http://127.0.0.1:21651",
      AWS_REGION_NAME: expect.any(String),
    });
    expect(
      llmsimProviderKeys({
        provider: "bedrock",
        environment: { ...environment, AWS_ACCESS_KEY_ID: "AKIAREAL" },
      }),
    ).toBeUndefined();
  });

  /** @scenario "haven seeds an OpenRouter provider at llmsim" */
  it("seeds an OpenRouter row at llmsim unless a real OpenRouter key is named", () => {
    expect(llmsimProviderKeys({ provider: "openrouter", environment })).toMatchObject({
      base_url: "http://127.0.0.1:21651",
      OPENROUTER_API_KEY: expect.any(String),
    });
    expect(
      llmsimProviderKeys({
        provider: "openrouter",
        environment: { ...environment, OPENROUTER_API_KEY: "real" },
      }),
    ).toBeUndefined();
  });

  /** @scenario "haven seeds a TypeSafe provider at llmsim for the sign-up AI judge" */
  it("seeds a TypeSafe row at llmsim offering the sign-up screening model", () => {
    expect(llmsimProviderKeys({ provider: "typesafe", environment })).toMatchObject({
      base_url: "http://127.0.0.1:21651",
      TYPESAFE_API_KEY: expect.any(String),
    });
    expect(llmsimRowModels({ provider: "typesafe" })?.map((model) => model.modelId)).toEqual([
      "sign-up-screening",
    ]);
    expect(
      llmsimProviderKeys({
        provider: "typesafe",
        environment: { ...environment, TYPESAFE_API_KEY: "real" },
      }),
    ).toBeUndefined();
  });

  /** @scenario "haven seeds Gemini and Vertex providers at llmsim" */
  it("leaves a developer's own Gemini or Vertex account and every other provider alone", () => {
    expect(
      llmsimProviderKeys({
        provider: "gemini",
        environment: { ...environment, GEMINI_API_KEY: "real" },
      }),
    ).toBeUndefined();
    expect(
      llmsimProviderKeys({
        provider: "vertex_ai",
        environment: { ...environment, GOOGLE_APPLICATION_CREDENTIALS: "{}" },
      }),
    ).toBeUndefined();
    expect(llmsimProviderKeys({ provider: "openai", environment })).toBeUndefined();
    expect(llmsimProviderKeys({ provider: "gemini", environment: {} })).toBeUndefined();
  });
});

describe("given a seeded llmsim Vertex or Bedrock row", () => {
  /** @scenario "haven seeds Gemini and Vertex providers at llmsim" */
  it("offers a custom model, since the catalogue lists none for either", () => {
    expect(llmsimRowModels({ provider: "vertex_ai" })?.map((model) => model.modelId)).toEqual([
      "gemini-2.5-flash",
    ]);
    expect(llmsimRowModels({ provider: "bedrock" })?.map((model) => model.modelId)).toEqual([
      "anthropic.claude-3-5-sonnet-20240620-v1:0",
    ]);
    expect(llmsimRowModels({ provider: "gemini" })).toBeUndefined();
  });
});

describe("given haven runs the storage seed for a stack whose llm lane names no TypeSafe key", () => {
  /** @scenario "haven seeds a TypeSafe provider at llmsim for the sign-up AI judge" */
  it("stores a TypeSafe row at llmsim offering the sign-up screening model", async () => {
    const rows: Prisma.ModelProviderUpsertArgs["create"][] = [];
    const store: ModelProviderSeedStore = {
      modelProvider: {
        upsert: async ({ where, create }) => {
          rows.push(create);
          return { id: where.id ?? "" };
        },
      },
      modelProviderScope: { upsert: async () => ({}) },
    };
    const encryption = aesEncryption(new Uint8Array(32).fill(7));

    await seedModelProvidersFromEnv({
      prisma: store,
      environment: { HAVEN_SEED_LLMSIM_BASE_URL: "http://127.0.0.1:21651" },
      organizationId: "org-1",
      encryption,
    });

    const typesafe = rows.find((row) => row.provider === "typesafe");
    expect(typesafe?.customModels).toEqual([
      expect.objectContaining({ modelId: "sign-up-screening" }),
    ]);
    const sealed = typesafe?.customKeys;
    expect(typeof sealed).toBe("string");
    expect(JSON.parse(encryption.decrypt(typeof sealed === "string" ? sealed : ""))).toMatchObject({
      base_url: "http://127.0.0.1:21651",
    });
  });
});

describe("given haven runs the storage seed for a stack whose llm lane names no OpenRouter key", () => {
  /** @scenario "haven seeds an OpenRouter provider at llmsim" */
  it("stores an OpenRouter row whose base_url is llmsim", async () => {
    const rows: Prisma.ModelProviderUpsertArgs["create"][] = [];
    const store: ModelProviderSeedStore = {
      modelProvider: {
        upsert: async ({ where, create }) => {
          rows.push(create);
          return { id: where.id ?? "" };
        },
      },
      modelProviderScope: { upsert: async () => ({}) },
    };
    const encryption = aesEncryption(new Uint8Array(32).fill(7));

    await seedModelProvidersFromEnv({
      prisma: store,
      environment: { HAVEN_SEED_LLMSIM_BASE_URL: "http://127.0.0.1:21651" },
      organizationId: "org-1",
      encryption,
    });

    const sealed = rows.find((row) => row.provider === "openrouter")?.customKeys;
    expect(typeof sealed).toBe("string");
    expect(JSON.parse(encryption.decrypt(typeof sealed === "string" ? sealed : ""))).toMatchObject({
      OPENROUTER_API_KEY: expect.any(String),
      base_url: "http://127.0.0.1:21651",
    });
  });
});
