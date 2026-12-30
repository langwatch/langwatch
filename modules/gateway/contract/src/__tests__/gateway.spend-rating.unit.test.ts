import type * as ModelProviderContract from "@langwatch/model-provider-contract";
import { isVariablePriceRouter, llmModels } from "@langwatch/model-provider-contract";
import { describe, expect, it, vi } from "vitest";

import { spendUsageSchema, type SpendUsage } from "../features/spend/gateway-spend.schemas.ts";
import {
  currentRegistryRateVersion,
  findSpendRatingFaults,
  NO_RATE_RULE_CODE,
  rateSpendNanoUsd,
  UNPRICED_QUANTITIES_CODE,
  UNPRICED_RATE_VERSION_PREFIX,
} from "../features/spend/gateway.spend-rating.ts";

const usage = (quantities: Partial<SpendUsage>): SpendUsage => spendUsageSchema.parse(quantities);

/** A model's catalog pricing, read rather than pinned: the weekly sync may change it. */
const pricingOf = (id: string) => llmModels.models[id]!.pricing;

/** A model priced at zero on purpose. Made up, so the weekly sync can never give it a price. */
const FREE_MODEL = vi.hoisted(() => "test-vendor/free-model");

vi.mock("@langwatch/model-provider-contract", async (importOriginal) => {
  const contract = await importOriginal<typeof ModelProviderContract>();
  const freeRate: ModelProviderContract.ModelCostRate = {
    model: FREE_MODEL,
    regex: `^${FREE_MODEL}$`,
    inputCostPerToken: 0,
    outputCostPerToken: 0,
  };
  const rates = [...contract.getStaticModelCostRates(), freeRate];
  return { ...contract, getStaticModelCostRates: () => rates };
});

describe("rateSpendNanoUsd", () => {
  describe("given a character-priced speech call", () => {
    it("rates 4000 characters of openai/tts-1 at its per-character rate", () => {
      const { costNanoUsd } = rateSpendNanoUsd({
        model: "openai/tts-1",
        usage: usage({ input_chars: 4000 }),
      });
      expect(costNanoUsd).toBeGreaterThan(0);
      expect(costNanoUsd).toBe(
        Math.round(4000 * pricingOf("openai/tts-1").inputCostPerCharacter! * 1e9),
      );
    });
  });

  describe("given a second-priced conversation", () => {
    it("rates elevenlabs/convai at $0.08 for a minute", () => {
      const { costNanoUsd } = rateSpendNanoUsd({
        model: "convai",
        usage: usage({ audio_ms: 60_000 }),
      });
      expect(costNanoUsd).toBe(80_000_000);
    });
  });

  describe("given a rate version the caller carried", () => {
    it("stamps the carried version rather than the registry's", () => {
      const { rateVersion } = rateSpendNanoUsd({
        model: "openai/tts-1",
        usage: usage({ input_chars: 1 }),
        rateVersion: "pinned@2026-01-01",
      });
      expect(rateVersion).toBe("pinned@2026-01-01");
    });
  });

  describe("given no rate version", () => {
    it("stamps the registry's version", () => {
      const { rateVersion } = rateSpendNanoUsd({
        model: "openai/tts-1",
        usage: usage({ input_chars: 1 }),
      });
      expect(rateVersion).toMatch(/^registry@/);
    });
  });
});

describe("findSpendRatingFaults", () => {
  describe("given a matched rule that prices none of the reported quantities", () => {
    it("names the unpriced fault and the quantities carried", () => {
      expect(
        findSpendRatingFaults({
          model: "openai/tts-1",
          usage: usage({ input_tokens: 65, output_tokens: 22 }),
        }),
      ).toEqual([
        { code: UNPRICED_QUANTITIES_CODE, measured: { input_tokens: 65, output_tokens: 22 } },
      ]);
    });
  });

  describe("given a model the catalog does not carry", () => {
    it("names the missing rule even when nothing was measured", () => {
      const faults = findSpendRatingFaults({
        model: "nonexistent-vendor/nonexistent-model-xyz",
        usage: usage({}),
      });
      expect(faults.map((fault) => fault.code)).toEqual([NO_RATE_RULE_CODE]);
    });
  });

  describe("given a model the catalog prices at zero on purpose", () => {
    it("finds no fault", () => {
      expect(
        findSpendRatingFaults({
          model: FREE_MODEL,
          usage: usage({ input_tokens: 1200, output_tokens: 300 }),
        }),
      ).toEqual([]);
    });
  });

  describe("given a request that carried only an image count", () => {
    it("finds no fault", () => {
      expect(
        findSpendRatingFaults({ model: "openai/gpt-image-2", usage: usage({ image_count: 1 }) }),
      ).toEqual([]);
    });
  });
});

/** Every model id the catalog prices as a router: all its stated rates are negative. */
const VARIABLE_PRICE_ROUTERS = Object.entries(llmModels.models)
  .filter(([, entry]) => isVariablePriceRouter(entry.pricing))
  .map(([modelId]) => modelId)
  .toSorted();

describe("rateSpendNanoUsd for a variable-price router", () => {
  describe("given a gateway request routed through a router", () => {
    it("has routers in the catalog to guard against", () => {
      expect(VARIABLE_PRICE_ROUTERS).not.toEqual([]);
    });

    /** @scenario A router call through the gateway never lowers spend */
    it.each(VARIABLE_PRICE_ROUTERS)("never rates %s below zero", (model) => {
      const { costNanoUsd } = rateSpendNanoUsd({
        model,
        usage: usage({ input_tokens: 1000, output_tokens: 500 }),
      });
      expect(costNanoUsd).toBeGreaterThanOrEqual(0);
    });
  });
});

const GPT5MINI = pricingOf("openai/gpt-5-mini");
const GPT5MINI_IN = GPT5MINI.inputCostPerToken;
const GPT5MINI_OUT = GPT5MINI.outputCostPerToken;
const WEB_SEARCH_PER_QUERY = GPT5MINI.webSearchCostPerQuery!;

describe("rateSpendNanoUsd for web search tool calls", () => {
  describe("given a model the catalog prices web search on", () => {
    /** @scenario "a spend record with web searches debits them" */
    it("charges three searches at the per-query rate on top of the tokens", () => {
      const { costNanoUsd } = rateSpendNanoUsd({
        model: "openai/gpt-5-mini",
        usage: usage({ input_tokens: 1000, output_tokens: 200, web_search_requests: 3 }),
      });
      expect(costNanoUsd).toBe(
        Math.round((1000 * GPT5MINI_IN + 200 * GPT5MINI_OUT + 3 * WEB_SEARCH_PER_QUERY) * 1e9),
      );
    });
  });

  describe("given an emitter that sends no web search count", () => {
    /** @scenario "a spend record without a web search count rates as before" */
    it("charges the tokens only", () => {
      const { costNanoUsd } = rateSpendNanoUsd({
        model: "openai/gpt-5-mini",
        usage: usage({ input_tokens: 1000, output_tokens: 200 }),
      });
      expect(costNanoUsd).toBe(Math.round((1000 * GPT5MINI_IN + 200 * GPT5MINI_OUT) * 1e9));
    });
  });
});

describe("rateSpendNanoUsd for a grounded Gemini answer", () => {
  const searchPartNanoUsd = (model: string) =>
    rateSpendNanoUsd({
      model,
      usage: usage({ input_tokens: 30, output_tokens: 12, web_search_requests: 1 }),
    }).costNanoUsd -
    rateSpendNanoUsd({ model, usage: usage({ input_tokens: 30, output_tokens: 12 }) }).costNanoUsd;

  describe.each([
    "gemini/gemini-2.5-pro",
    "gemini/gemini-2.5-pro-preview",
    "gemini/gemini-2.5-flash",
    "gemini/gemini-2.5-flash-lite",
    "gemini/gemini-2.5-flash-image",
    "gemini-2.5-flash",
    "vertex_ai/gemini-2.5-pro",
  ])("given %s, which Google bills per grounded prompt", (model) => {
    /** @scenario "A grounded Gemini 2.5 answer is priced at Google's price per grounded prompt" */
    it("adds 0.035 USD for its search", () => {
      expect(searchPartNanoUsd(model)).toBe(35_000_000);
    });
  });

  describe.each(["gemini/gemini-3.5-flash", "gemini/gemini-3.1-pro-preview"])(
    "given %s, which Google bills per search query",
    (model) => {
      /** @scenario "A grounded Gemini 2.5 answer is priced at Google's price per grounded prompt" */
      it("adds 0.014 USD for its search", () => {
        expect(searchPartNanoUsd(model)).toBe(14_000_000);
      });
    },
  );
});

describe("rateSpendNanoUsd marking unpriced spend", () => {
  describe("given a model the catalog does not carry", () => {
    /** @scenario "an unknown model with usage is stamped unpriced" */
    it("rates zero and stamps the registry version under the unpriced mark", () => {
      const rated = rateSpendNanoUsd({
        model: "nonexistent-vendor/nonexistent-model-xyz",
        usage: usage({ input_tokens: 500, output_tokens: 50 }),
      });
      expect(rated.costNanoUsd).toBe(0);
      expect(rated.rateVersion).toBe(
        `${UNPRICED_RATE_VERSION_PREFIX}${currentRegistryRateVersion()}`,
      );
    });
  });

  describe("given a rule that prices none of the reported quantities", () => {
    /** @scenario "a known model whose rule prices none of the quantities is stamped unpriced" */
    it("stamps the row unpriced", () => {
      const { rateVersion } = rateSpendNanoUsd({
        model: "openai/tts-1",
        usage: usage({ input_tokens: 65, output_tokens: 22 }),
      });
      expect(rateVersion.startsWith(UNPRICED_RATE_VERSION_PREFIX)).toBe(true);
    });
  });

  describe("given a carried rate version on an unknown model", () => {
    /** @scenario "a carried rate version keeps its value under the unpriced mark" */
    it("prefixes the carried version", () => {
      const { rateVersion } = rateSpendNanoUsd({
        model: "nonexistent-vendor/nonexistent-model-xyz",
        usage: usage({ input_tokens: 1 }),
        rateVersion: "pinned@2026-01-01",
      });
      expect(rateVersion).toBe(`${UNPRICED_RATE_VERSION_PREFIX}pinned@2026-01-01`);
    });
  });

  describe("given a priced request, a free model and an empty failure", () => {
    /** @scenario "a priced row, a free model and an empty failure are not marked" */
    it.each([
      { model: "openai/gpt-5-mini", quantities: { input_tokens: 10 } },
      { model: FREE_MODEL, quantities: { input_tokens: 1200 } },
      { model: "nonexistent-vendor/nonexistent-model-xyz", quantities: {} },
    ])("leaves $model unmarked", ({ model, quantities }) => {
      const { rateVersion } = rateSpendNanoUsd({ model, usage: usage(quantities) });
      expect(rateVersion.startsWith(UNPRICED_RATE_VERSION_PREFIX)).toBe(false);
    });
  });
});

const HAIKU_INPUT = pricingOf("anthropic/claude-haiku-5-5").inputCostPerToken;

describe("rateSpendNanoUsd for a model with long-context tiers", () => {
  describe("given one request whose prompt passes the threshold", () => {
    /** @scenario "A single gateway request is priced by its own prompt" */
    it("rates 150,000 Claude Haiku 5.5 input tokens at the long-context input rate", () => {
      const { costNanoUsd } = rateSpendNanoUsd({
        model: "claude-haiku-5-5",
        usage: usage({ input_tokens: 150_000 }),
      });
      const [tier] = pricingOf("anthropic/claude-haiku-5-5").tiers!;
      expect(tier!.inputCostPerToken).toBeGreaterThan(HAIKU_INPUT);
      expect(costNanoUsd).toBe(Math.round(150_000 * tier!.inputCostPerToken! * 1e9));
    });
  });

  describe("given a sum of calls that names each call's prompt as 0", () => {
    it("rates 150,000 Claude Haiku 5.5 input tokens at the base input rate", () => {
      const { costNanoUsd } = rateSpendNanoUsd({
        model: "claude-haiku-5-5",
        usage: usage({ input_tokens: 150_000 }),
        promptTokensForTier: 0,
      });
      expect(costNanoUsd).toBe(Math.round(150_000 * HAIKU_INPUT * 1e9));
    });
  });
});
