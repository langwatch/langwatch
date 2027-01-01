/**
 * A provider lists the catalogue models filed under its vendor's id, and a model picked from
 * that list reads its catalogue entry.
 * Spec: specs/model-providers/provider-catalogue-vendors.feature
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { allModelOptions } from "../../model-options.ts";
import { modelProviders, type ModelProviderEditorValue } from "../../model-provider-registry.ts";
import { getModelMetadataForFrontend } from "../../model-provider.compatibility.ts";
import { defaultChatModelOf, modelSelectionFrom } from "../../model-selection.ts";
import {
  findModelById,
  getAllModels,
  getPickableProviderModelOptions,
  getProviderModelOptions,
  isChatSurfaceCatalogModel,
  pickModelMetadata,
  pickServedModelMetadata,
  servedModelIdOf,
} from "../model-catalog.ts";
import {
  modelShutdownOf,
  modelsShutDownWithin,
  upcomingModelShutdownOf,
} from "../model-shutdowns.ts";
import { buildProviderOnboardingDefaultPlan } from "../onboarding-defaults.ts";

const offered = ({
  providers,
  mode,
}: {
  providers: ModelProviderEditorValue[];
  mode: "chat" | "embedding";
}): { value: string; isCustom?: boolean }[] =>
  modelSelectionFrom({ providers, options: allModelOptions, mode, featureKey: undefined })
    .selectOptions;

/** Checked against the providers' docs on 2026-12-27; a catalogue sync changing them fails here. */
const REVIEWED_MISTRAL_CHAT = [
  "codestral-2508",
  "ministral-14b-2512",
  "ministral-3b-2512",
  "ministral-8b-2512",
  "mistral-5-flash",
  "mistral-5-nano",
  "mistral-large",
  "mistral-large-2512",
  "mistral-large-4-0",
  "mistral-medium-3-5",
  "mistral-small-2603",
];
const REVIEWED_EMBEDDINGS = [
  "codestral-embed-2505",
  "mistral-embed-2312",
  "voyage-3.5",
  "voyage-3.5-lite",
  "voyage-4",
  "voyage-4-large",
  "voyage-4-lite",
  "voyage-code-4",
];

const REVIEWED_ON = "2026-12-27";

const valuesOf = (options: { value: string }[]): string[] => options.map(({ value }) => value);

/** Lower case, no punctuation, no trailing "ai": "mistralai", "mistral" and "x-ai" read alike. */
const companyOf = (id: string): string =>
  id
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .replace(/ai$/, "");

describe("provider catalogue vendors", () => {
  describe("when the Mistral provider's chat models are listed", () => {
    /** @scenario A Mistral provider lists its catalogue chat models */
    it("lists Mistral 5 Nano and Mistral 5 Flash by their bare ids", () => {
      const chat = valuesOf(getPickableProviderModelOptions("mistral", "chat"));

      expect(chat).toContain("mistral-5-nano");
      expect(chat).toContain("mistral-5-flash");
      expect(chat.some((id) => id.includes("/"))).toBe(false);
    });
  });

  describe("when the Voyage provider's embedding models are listed", () => {
    /** @scenario A Voyage provider lists the embedding models of both its vendor ids */
    it("lists the models of voyageai and voyage once each", () => {
      const embeddings = valuesOf(getProviderModelOptions("voyage", "embedding"));

      expect(embeddings).toContain("voyage-4");
      expect(embeddings).toContain("voyage-3.5");
      expect(new Set(embeddings).size).toBe(embeddings.length);
    });
  });

  describe("when a chat picker is opened with an enabled Mistral provider", () => {
    /** @scenario A chat model picker offers an enabled Mistral provider's catalogue models */
    it("offers its catalogue models under the provider id", () => {
      const ids = valuesOf(
        offered({ providers: [{ provider: "mistral", enabled: true }], mode: "chat" }),
      );

      expect(ids).toContain("mistral/mistral-5-nano");
      expect(ids).toContain("mistral/mistral-5-flash");
      expect(ids.some((id) => id.startsWith("mistralai/"))).toBe(false);
    });

    /** @scenario A picker offers no aggregator name the provider's own API does not serve */
    it("leaves out the aggregator names Mistral serves under another id", () => {
      const ids = valuesOf(
        offered({ providers: [{ provider: "mistral", enabled: true }], mode: "chat" }),
      );

      expect(ids).not.toContain("mistral/mistral-nemo");
      expect(ids).not.toContain("mistral/mixtral-8x22b-instruct");
      expect(ids).not.toContain("mistral/pixtral-large-2502");
      expect(ids).not.toContain("mistral/voxtral-small-24b-2507");
      expect(ids).toContain("mistral/mistral-large-2512");
    });

    /** @scenario The provider's own model list narrows the catalogue's Mistral models */
    it("offers only the catalogue ids the key's own model list carries", () => {
      const ids = valuesOf(
        offered({
          providers: [
            {
              provider: "mistral",
              enabled: true,
              servedModels: ["mistral-5-nano", "mistral-large-2512", "open-mistral-nemo"],
            },
          ],
          mode: "chat",
        }),
      ).filter((id) => id.startsWith("mistral/"));

      expect(ids.toSorted()).toEqual(["mistral/mistral-5-nano", "mistral/mistral-large-2512"]);
    });
  });

  describe("when an embeddings picker is opened with an enabled Voyage provider", () => {
    /** @scenario An embeddings picker offers an enabled Voyage provider's catalogue models */
    it("offers the models of both vendor ids once each under the provider id", () => {
      const ids = valuesOf(
        offered({ providers: [{ provider: "voyage", enabled: true }], mode: "embedding" }),
      );

      expect(ids.filter((id) => id === "voyage/voyage-4")).toHaveLength(1);
      expect(ids.filter((id) => id === "voyage/voyage-3.5")).toHaveLength(1);
      expect(ids).not.toContain("voyage/voyage-multimodal-3.5");
    });
  });

  describe("when a Mistral provider saved a catalogue model as a custom one", () => {
    /** @scenario A custom model with a catalogue model's id is offered once */
    it("offers it once, as the custom model", () => {
      const options = offered({
        providers: [
          {
            provider: "mistral",
            enabled: true,
            customModels: [{ modelId: "mistral-5-nano", displayName: "Nano", mode: "chat" }],
          },
        ],
        mode: "chat",
      }).filter((option) => option.value === "mistral/mistral-5-nano");

      expect(options).toHaveLength(1);
      expect(options[0]?.isCustom).toBe(true);
    });
  });

  describe("when a chat picker judges an id by its catalogue entry", () => {
    /** @scenario A chat picker reads a mapped provider's entry and no other provider's */
    it("finds mistral/ ids under mistralai and leaves Azure deployment names alone", () => {
      expect(isChatSurfaceCatalogModel("openai/gpt-audio")).toBe(false);
      expect(isChatSurfaceCatalogModel("azure/gpt-audio")).toBe(true);
      expect(findModelById("mistral/mistral-5-nano")).toHaveLength(1);
      expect(isChatSurfaceCatalogModel("mistral/mistral-5-nano")).toBe(true);
      expect(isChatSurfaceCatalogModel("mistral/voxtral-small-24b-2507")).toBe(true);
    });
  });

  describe("when the catalogue is synced again", () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date(`${REVIEWED_ON}T12:00:00Z`));
    });
    afterEach(() => vi.useRealTimers());

    /** @scenario The models Mistral and Voyage pickers offer are a reviewed set */
    it("offers exactly the reviewed Mistral and Voyage ids", () => {
      const chat = valuesOf(getPickableProviderModelOptions("mistral", "chat"));
      const embeddings = [
        ...valuesOf(getPickableProviderModelOptions("mistral", "embedding")),
        ...valuesOf(getPickableProviderModelOptions("voyage", "embedding")),
      ];

      expect(chat.toSorted()).toEqual(REVIEWED_MISTRAL_CHAT);
      expect(embeddings.toSorted()).toEqual(REVIEWED_EMBEDDINGS);
    });
  });

  describe("when a Mistral model's shutdown day is looked up by the id a picker offers", () => {
    /** @scenario A Mistral model past its shutdown day is not offered, and one close to it says when */
    it("finds the day Mistral's docs give for the mistral/ id", () => {
      expect(modelShutdownOf({ modelId: "mistral/devstral-2512", today: REVIEWED_ON })).toEqual({
        isShutDown: true,
        date: "2026-07-31",
      });
      expect(
        modelShutdownOf({ modelId: "mistral/mistral-large-2407", today: REVIEWED_ON }),
      ).toEqual({ isShutDown: true, date: "2025-03-30" });
      expect(
        upcomingModelShutdownOf({ modelId: "mistral/codestral-2508", today: REVIEWED_ON }),
      ).toEqual({ isUpcoming: true, date: "2026-12-31" });
      expect(
        modelShutdownOf({ modelId: "mistral/mistral-5-flash", today: REVIEWED_ON }).isShutDown,
      ).toBe(false);
    });

    /** @scenario A Mistral model past its shutdown day is not offered, and one close to it says when */
    it("lists a Mistral model shutting down by the id a project saves", () => {
      const within = modelsShutDownWithin({ days: 30, today: REVIEWED_ON });

      expect(within).toContainEqual({
        modelId: "mistral/codestral-2508",
        date: "2026-12-31",
        isShutDown: false,
      });
      expect(within.some(({ modelId }) => modelId.startsWith("mistralai/"))).toBe(false);
    });
  });

  describe("when a project whose only provider is Mistral needs a default chat model", () => {
    /** @scenario A project with only Mistral starts on a current Mistral model */
    it("starts on Mistral 5 Nano, the fast tier", () => {
      expect(
        defaultChatModelOf({
          resolved: undefined,
          providers: [{ provider: "mistral", enabled: true }],
        }),
      ).toEqual({ status: "found", model: "mistral/mistral-5-nano" });
    });
  });

  describe("when a model picked as mistral/mistral-5-nano reads its metadata", () => {
    /** @scenario A model picked from a provider's list reads its catalogue entry */
    it("answers with the entry filed under mistralai", () => {
      expect(servedModelIdOf("mistral/mistral-5-nano")).toBe("mistralai/mistral-5-nano");
      expect(pickServedModelMetadata("voyage/voyage-4")).not.toBeNull();
      expect(pickModelMetadata("mistral/mistral-5-nano")?.contextLength).toBeGreaterThan(0);
      expect(findModelById("mistral/mistral-5-nano")[0]?.id).toBe("mistralai/mistral-5-nano");
      expect(getModelMetadataForFrontend()["mistral/mistral-5-nano"]?.id).toBe(
        "mistralai/mistral-5-nano",
      );
    });
  });

  describe("when a Voyage provider's default embedding model is chosen", () => {
    /** @scenario A provider's onboarding default embedding model is a callable id */
    it("names it under the provider id", () => {
      expect(buildProviderOnboardingDefaultPlan("voyage").EMBEDDINGS).toBe("voyage/voyage-4");
    });
  });

  describe("when every registry provider is matched against the catalogue's vendor ids", () => {
    /** @scenario Every provider lists the catalogue models filed under a vendor id like its own */
    it.each(Object.keys(modelProviders))("%s lists its vendors' models", (provider) => {
      const filed = Object.values(getAllModels())
        .filter((model) => !model.provider.startsWith("~"))
        .filter((model) => companyOf(model.provider) === companyOf(provider))
        .filter((model) => model.mode === "chat" || model.mode === "embedding");
      const listed = new Set([
        ...valuesOf(getProviderModelOptions(provider, "chat")),
        ...valuesOf(getProviderModelOptions(provider, "embedding")),
      ]);

      const unlisted = filed
        .map((model) => model.id.slice(model.id.indexOf("/") + 1))
        .filter((bare) => !listed.has(bare));
      expect(unlisted).toEqual([]);
    });
  });
});
