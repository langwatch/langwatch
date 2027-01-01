/**
 * @see modules/model-provider/specs/model-save-check.feature
 */
import {
  modelIdsThatLeftTheCatalogue,
  modelIdsWithShutdownDate,
  type ModelProviderApi,
  type ModelProviderExecution,
  type ModelsToSave,
} from "@langwatch/model-provider-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ModelProviderSaveCheckService } from "../model-provider-save-check.service.ts";

const STOPPED = "openai/gpt-5";
const STOPS_SOON = "openai/gpt-4.1-mini";

type Row = Partial<
  Pick<ModelProviderExecution, "enabled" | "customKeys" | "customModels" | "models">
>;

const OWN_ADDRESS = { OPENAI_BASE_URL: "https://llm.acme.example/v1" };
const GPT_5 = { id: "gpt-5", label: "GPT-5", type: "chat" as const };

/** The project's own OpenAI row, and the one of its organisation that lists custom models. */
const check = ({
  provider = "openai",
  row = {},
  otherRow,
  ...input
}: Partial<ModelsToSave> & { provider?: string; row?: Row; otherRow?: Row }) =>
  ModelProviderSaveCheckService.create({
    modelProviders: createApiFixture<ModelProviderApi>({
      getExecutionProviders: async () => ({
        [provider]: createApiFixture<ModelProviderExecution>({
          provider,
          enabled: true,
          customKeys: { OPENAI_API_KEY: "test" },
          models: [],
          embeddingsModels: [],
          customModels: [],
          customEmbeddingsModels: [],
          ...row,
        }),
      }),
      findRowServingModel: async ({ model }) =>
        otherRow?.customModels?.some(({ id }) => id === model)
          ? createApiFixture<ModelProviderExecution>({
              provider,
              enabled: true,
              customKeys: null,
              customEmbeddingsModels: [],
              ...otherRow,
            })
          : null,
    }),
  }).check({ projectId: "project-1", models: [], savedModels: [], ...input });

describe("ModelProviderSaveCheckService", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-23T09:00:00Z") });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** @scenario A new save on a model that was shut down is refused */
  it("refuses a model that was shut down, naming the day and what to use instead", async () => {
    await expect(check({ models: [STOPS_SOON, STOPPED] })).rejects.toMatchObject({
      code: "model_shut_down",
      httpStatus: 422,
      meta: { model: STOPPED, shutDownOn: "2026-12-11", replacement: "openai/gpt-6.2-sol" },
    });
  });

  /** @scenario A new save on a model that was shut down is refused */
  it("refuses one that left our model list, with what to use instead", async () => {
    await expect(check({ models: ["openai/gpt-4-turbo-preview"] })).rejects.toMatchObject({
      code: "model_shut_down",
      meta: { shutDownOn: "2026-03-26", replacement: "openai/gpt-6.2-sol" },
    });
  });

  /** @scenario A prompt saved on a model that was shut down carries a warning */
  it("warns in the past tense when the save asks not to be refused", async () => {
    const models = [STOPPED, STOPS_SOON];

    await expect(check({ models, whenShutDown: "warn" })).resolves.toEqual([
      {
        code: "model_shut_down",
        message:
          "GPT-5 shut down on 11 December 2026. Pick another model, for example openai/gpt-6.2-sol.",
        model: STOPPED,
        shutDownOn: "2026-12-11",
        replacement: "openai/gpt-6.2-sol",
      },
      expect.objectContaining({ code: "model_shutting_down", model: STOPS_SOON }),
    ]);
    await expect(
      check({ models: [STOPPED], savedModels: [STOPPED], whenShutDown: "warn" }),
    ).resolves.toEqual([]);
  });

  /** @scenario A new save on a model that shuts down within 30 days carries a warning */
  it("warns once about a model that shuts down within 30 days", async () => {
    await expect(check({ models: [STOPS_SOON, STOPS_SOON, "openai/gpt-6-luna"] })).resolves.toEqual(
      [
        {
          code: "model_shutting_down",
          message:
            "GPT-4.1 Mini shuts down on 14 January 2027. Pick another model before then, for example openai/gpt-6-luna.",
          model: STOPS_SOON,
          shutDownOn: "2027-01-14",
          replacement: "openai/gpt-6-luna",
        },
      ],
    );
  });

  /** @scenario An item keeps the model it already has */
  it("says nothing about a model the item already had, and refuses a change to one", async () => {
    const savedModels = [STOPPED, STOPS_SOON];

    await expect(check({ models: savedModels, savedModels })).resolves.toEqual([]);
    await expect(check({ models: [STOPPED], savedModels: [STOPS_SOON] })).rejects.toMatchObject({
      code: "model_shut_down",
    });
  });

  /** @scenario A model is judged by what it is, however its id is written */
  it.each([
    "anthropic/claude-opus-4.1",
    "anthropic/claude-opus-4-1",
    "anthropic/claude-opus-4",
    "anthropic/claude-sonnet-4",
    "anthropic/claude-sonnet-4-20250514",
    "anthropic/claude-3.5-haiku",
    "anthropic/claude-3.5-sonnet",
    "anthropic/claude-3-5-sonnet",
    "mistralai/mistral-large-2411",
    "openai/gpt-5:batch",
  ])("refuses %s, by the id as it was written", async (model) => {
    await expect(check({ models: [model] })).rejects.toMatchObject({
      code: "model_shut_down",
      meta: { model },
    });
  });

  /** @scenario A model is judged by what it is, however its id is written */
  it("finds the date of every model that has one, by the id it is kept under", async () => {
    vi.setSystemTime(new Date("2100-01-01T09:00:00Z"));
    for (const model of [...modelIdsWithShutdownDate, ...modelIdsThatLeftTheCatalogue]) {
      await expect(check({ models: [model] }), model).rejects.toMatchObject({
        code: "model_shut_down",
        meta: { model },
      });
    }
  });

  /** @scenario A model is judged by what it is, however its id is written */
  it.each([
    { saved: "anthropic/claude-opus-4-1", written: "anthropic/claude-opus-4.1" },
    { saved: "mistral/devstral-2512", written: "mistralai/devstral-2512" },
    { saved: "openai/gpt-5", written: "openai/gpt-5:batch" },
    { saved: "anthropic/claude-sonnet-4-20250514", written: "anthropic/claude-sonnet-4" },
  ])("takes $written for the $saved an item already had", async ({ saved, written }) => {
    await expect(check({ models: [written], savedModels: [saved] })).resolves.toEqual([]);
  });

  /** @scenario Only the provider's own API is judged */
  it.each([
    {
      why: "the provider calls the customer's own address",
      row: { customKeys: { OPENAI_BASE_URL: "https://llm.acme.example/v1" } },
      models: [STOPPED, STOPS_SOON],
    },
    {
      why: "an admin added it as a custom model",
      row: { customModels: [{ id: "gpt-5", label: "GPT-5", type: "chat" as const }] },
      models: [STOPPED],
    },
    { why: "it is Azure's or Bedrock's", models: ["azure/gpt-5", "bedrock/openai.gpt-5"] },
  ])("lets it through when $why", async ({ row, models }) => {
    await expect(check({ models, ...(row ? { row } : {}) })).resolves.toEqual([]);
  });

  /** @scenario The provider row that serves the model decides */
  it("lets a model through that another row serves as a custom one", async () => {
    const otherRow = { customKeys: OWN_ADDRESS, customModels: [GPT_5] };

    await expect(check({ models: [STOPPED], otherRow })).resolves.toEqual([]);
  });

  /** @scenario The provider row that serves the model decides */
  it("refuses one that another row lists from the provider's regional address", async () => {
    const otherRow = {
      customKeys: { OPENAI_BASE_URL: "https://eu.api.openai.com/v1" },
      customModels: [GPT_5],
    };

    await expect(
      check({ models: [STOPPED], row: { customKeys: OWN_ADDRESS }, otherRow }),
    ).rejects.toMatchObject({ code: "model_shut_down" });
  });

  /** @scenario The provider row that serves the model decides */
  it("stays on the selected row when that one has the model built in", async () => {
    const models = [STOPPED];
    const atVendor = { models: ["gpt-5"] };
    const otherRow = { customKeys: OWN_ADDRESS, customModels: [GPT_5] };

    await expect(check({ models, row: atVendor, otherRow })).rejects.toMatchObject({
      code: "model_shut_down",
    });
    await expect(
      check({ models, row: { ...atVendor, customKeys: OWN_ADDRESS }, otherRow }),
    ).resolves.toEqual([]);
  });

  /** @scenario The provider row that serves the model decides */
  it.each([
    { models: ["openai/gpt-5:batch"], provider: "openai", row: { customModels: [GPT_5] } },
    {
      models: ["mistralai/devstral-2512"],
      provider: "mistral",
      row: { customKeys: { MISTRAL_BASE_URL: "https://llm.acme.example/v1" } },
    },
  ])("lets $models through for the $provider row that serves it", async (input) => {
    await expect(check(input)).resolves.toEqual([]);
    await expect(check({ ...input, row: {} })).rejects.toMatchObject({ code: "model_shut_down" });
  });

  /** @scenario Only the provider's own API is judged */
  it.each([
    {
      why: "at a regional address",
      row: { customKeys: { OPENAI_BASE_URL: "https://eu.api.openai.com/v1" } },
    },
    {
      why: "at a regional address whose saving added it as a custom model",
      row: {
        customKeys: { OPENAI_BASE_URL: "https://eu.api.openai.com/v1" },
        customModels: [{ id: "gpt-5", label: "gpt-5", type: "chat" as const }],
      },
    },
    {
      why: "when the provider at the customer's own address is switched off",
      row: { enabled: false, customKeys: { OPENAI_BASE_URL: "https://llm.acme.example/v1" } },
    },
  ])("refuses it $why", async ({ row }) => {
    await expect(check({ models: [STOPPED], row })).rejects.toMatchObject({
      code: "model_shut_down",
    });
  });
});
