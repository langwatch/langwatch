/**
 * The config payload of a managed model key: the LangWatch models offered on the gateway, with
 * their listed prices; models-only is a resolve-key claim instead.
 * Specs: specs/ai-gateway/langwatch-models-api-key-door.feature, langwatch-models-catalogue.feature
 */
import type { LangWatchHostedModel } from "@langwatch/model-provider-contract";
import { describe, expect, it } from "vitest";

import { langwatchModelsBundleWire } from "../gateway-config-wire.rules.ts";

const HOSTED: readonly LangWatchHostedModel[] = [
  {
    id: "langwatch/instant-preview",
    label: "Instant",
    description: "Fast verdicts on the classifier",
    aliases: ["langwatch/instant-evals"],
    job: "instant",
    offeredOnGateway: true,
    listedPrice: { unit: "tokens", inputUsdPer1M: 0.0546, outputUsdPer1M: 0, isAverage: false },
  },
  {
    id: "langwatch/evals-preview",
    label: "Evals",
    description: "The judge router",
    aliases: [],
    job: "evals",
    offeredOnGateway: true,
    listedPrice: {
      unit: "tokens",
      inputUsdPer1M: 0.37,
      outputUsdPer1M: 0,
      isAverage: true,
      routePricingVersion: "v1",
    },
  },
  {
    id: "langwatch/judge-preview",
    label: "Judge",
    description: "Not offered on the gateway",
    aliases: [],
    job: "judge",
    offeredOnGateway: false,
    listedPrice: {
      unit: "tokens",
      inputUsdPer1M: 0.24,
      outputUsdPer1M: 0,
      isAverage: true,
      tiers: [{ belowInputTokens: 8000, inputUsdPer1M: 0.24 }, { inputUsdPer1M: 1.57 }],
    },
  },
  {
    id: "langwatch/pii-redaction-1",
    label: "PII Redaction 1",
    description: "Finds and masks personal data",
    aliases: [],
    job: "pii",
    offeredOnGateway: true,
    listedPrice: { unit: "characters", usdPer1M: 0.5 },
  },
];

describe("the bundle of a managed model key", () => {
  describe("when the key resolved from a LangWatch API key", () => {
    /** @scenario "A full-access LangWatch key is accepted for the LangWatch models" */
    it("lists only the LangWatch models offered on the gateway, each with its listed price", () => {
      expect(langwatchModelsBundleWire({ models: HOSTED })).toEqual({
        hosted_models: [
          {
            id: "langwatch/instant-preview",
            aliases: ["langwatch/instant-evals"],
            owned_by: "langwatch",
            pricing: {
              input_per_1m_tokens_usd: 0.0546,
              output_per_1m_tokens_usd: 0,
              is_average: false,
            },
          },
          {
            id: "langwatch/evals-preview",
            aliases: [],
            owned_by: "langwatch",
            pricing: {
              input_per_1m_tokens_usd: 0.37,
              output_per_1m_tokens_usd: 0,
              is_average: true,
              pricing_version: "v1",
            },
          },
          {
            id: "langwatch/pii-redaction-1",
            aliases: [],
            owned_by: "langwatch",
            pricing: { per_1m_characters_usd: 0.5, is_average: false },
          },
        ],
      });
    });
  });

  describe("when a model offered on the gateway is priced in tiers", () => {
    /** @scenario "A tiered listed price is never sent to the gateway" */
    it("refuses the bundle, since the gateway reads one input price", () => {
      const tiered = HOSTED.map((model) =>
        model.id === "langwatch/judge-preview" ? { ...model, offeredOnGateway: true } : model,
      );

      let refusal: unknown;
      try {
        langwatchModelsBundleWire({ models: tiered });
      } catch (error) {
        refusal = error;
      }

      expect(refusal).toMatchObject({
        code: "service_unavailable",
        meta: { modelId: "langwatch/judge-preview" },
      });
    });
  });
});
