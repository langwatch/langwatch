/**
 * Which model a connection ping runs, and how a refused generation is read.
 * Spec: specs/model-providers/credential-validation.feature
 */
import {
  getModelsForProvider,
  isPickableCatalogModel,
  isShutDownModel,
  type Model,
} from "@langwatch/model-provider-contract";
import { describe, expect, it } from "vitest";

import {
  ensureGatewayV1BaseUrl,
  classifyPingRefusal,
  findPingModels,
  UNPINGABLE_CREDENTIALS,
} from "../provider-ping.rules.ts";

const chatModel = (id: string): Model => ({ id, label: id, type: "chat" });

const cheapestOpenAiChat = () =>
  getModelsForProvider("openai")
    .filter((model) => model.mode === "chat" && isPickableCatalogModel(model.id))
    .reduce((a, b) => (a.pricing.inputCostPerToken <= b.pricing.inputCostPerToken ? a : b));

describe("given a chat provider", () => {
  describe("when the model to ping is picked", () => {
    /** @scenario "A chat provider is proven by a generation, not by a listing" */
    it("takes the cheapest chat model the catalogue lists for it", () => {
      const [first] = findPingModels({ provider: "openai", customModels: [] });
      expect(`openai/${first}`).toBe(cheapestOpenAiChat().id);
    });

    /** @scenario A Mistral connection test pings a model Mistral's own API serves */
    it("pings a Mistral row on a catalogue model Mistral serves, by its bare id", () => {
      const models = findPingModels({ provider: "mistral", customModels: [] });

      expect(models.length).toBeGreaterThan(0);
      expect(models).not.toContain("mistral-nemo");
      const catalogued = new Set(
        getModelsForProvider("mistral").map((model) => model.id.slice(model.id.indexOf("/") + 1)),
      );
      expect(models.every((model) => catalogued.has(model))).toBe(true);
      expect(models.every((model) => isPickableCatalogModel(`mistralai/${model}`))).toBe(true);
    });

    /** @scenario "The connection test never pings a model its provider shut down" */
    it("skips the models its provider shut down and the batch-priced tiers", () => {
      const picked = findPingModels({ provider: "openai", customModels: [] });
      expect(picked.filter((id) => isShutDownModel(`openai/${id}`))).toEqual([]);
      expect(picked.filter((id) => id.endsWith(":batch"))).toEqual([]);
      expect(picked).toContain("gpt-6-luna");
    });

    it("matches the bare and the prefixed ids a row stores, once each", () => {
      const bare = cheapestOpenAiChat().id.split("/").slice(1).join("/");
      const row = (id: string) => ({ provider: "openai", customModels: [chatModel(id)] });
      expect(findPingModels(row(bare))).toEqual([bare]);
      expect(findPingModels(row(`openai/${bare}`))).toEqual([bare]);
      expect(findPingModels(row("gpt-5"))).toEqual(["gpt-5"]);
      expect(findPingModels(row("openai/gpt-5"))).toEqual(["gpt-5"]);
    });

    /** @scenario "The connection test never pings a model that answers in audio or images" */
    it("skips catalogue models that answer in audio or images", () => {
      const byId = new Map(
        getModelsForProvider("gemini").map((model) => [
          model.id.split("/").slice(1).join("/"),
          model,
        ]),
      );
      const picked = findPingModels({ provider: "gemini", customModels: [] });
      expect(picked.length).toBeGreaterThan(0);
      for (const id of picked) {
        expect(byId.get(id)?.supportsAudioOutput ?? false).toBe(false);
        expect(byId.get(id)?.supportsImageOutput ?? false).toBe(false);
      }
    });

    it("leaves out a model the row names that answers in audio, keeping its unknown models", () => {
      const row = {
        provider: "gemini",
        customModels: [chatModel("lyria-3-clip-preview"), chatModel("my-tuned-model")],
      };
      expect(findPingModels(row)).toEqual(["my-tuned-model"]);
    });

    it("falls to the row's own custom model when the catalogue knows none", () => {
      const row = { provider: "custom", customModels: [chatModel("my-model")] };
      expect(findPingModels(row)).toEqual(["my-model"]);
    });
  });
});

describe("given a provider with no chat model anywhere", () => {
  /** @scenario "A provider with no chat model to name reports as unchecked" */
  it("names no model to ping", () => {
    expect(findPingModels({ provider: "custom", customModels: [] })).toEqual([]);
  });
});

describe("given a refused generation", () => {
  /** @scenario "An account with no credit left is reported as out of credit" */
  it("reads a quota refusal as out of credit", () => {
    expect(classifyPingRefusal({ status: 429, body: "insufficient_quota" })).toBe("credit");
  });

  /** @scenario "A plan over its usage limit is reported as such" */
  it("reads a plan limit as a usage limit rather than a bad key", () => {
    expect(classifyPingRefusal({ status: 429, body: "usage_limit_reached" })).toBe("usage_limit");
  });

  it("reads a 401 as a refused key", () => {
    expect(classifyPingRefusal({ status: 401, body: "" })).toBe("auth");
  });

  it("attributes a refusal it cannot place to the provider", () => {
    expect(classifyPingRefusal({ status: 500, body: "boom" })).toBe("other");
  });
});

describe("given a credential the probe could not read", () => {
  /** @scenario "A row whose credential could not be read is not pinged" */
  it("names both outcomes the caller must stop at", () => {
    expect(UNPINGABLE_CREDENTIALS).toEqual(["no_credential", "credential_masked"]);
  });
});

describe("ensureGatewayV1BaseUrl", () => {
  describe("given a gateway address", () => {
    it("ends it in /v1 exactly once", () => {
      expect(ensureGatewayV1BaseUrl("http://gw-internal:5563/")).toBe("http://gw-internal:5563/v1");
      expect(ensureGatewayV1BaseUrl("https://gw.example/v1")).toBe("https://gw.example/v1");
    });
  });
});
