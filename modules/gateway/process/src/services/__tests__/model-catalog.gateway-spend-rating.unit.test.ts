import {
  NO_RATE_RULE_CODE,
  type SpendUsage,
  UNPRICED_QUANTITIES_CODE,
} from "@langwatch/gateway-contract";
import type * as ModelProviderContract from "@langwatch/model-provider-contract";
import { llmModels } from "@langwatch/model-provider-contract";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ModelCatalogGatewaySpendRatingService } from "../../features/spend/services/model-catalog-gateway-spend-rating.service.ts";
import { EMPTY_SPEND_USAGE } from "../../rules/gateway-spend-projection.rules.ts";

const spendRating = ModelCatalogGatewaySpendRatingService.create();
// The rating service is the only place that can see a request burn something
// and be charged nothing, and its one way of saying so is this logger.
const warned = vi.fn();
vi.mock("@langwatch/observability", () => ({
  createLogger: () => ({
    info: vi.fn(),
    error: vi.fn(),
    warn: (...args: unknown[]) => warned(...args),
    debug: vi.fn(),
  }),
}));

/**
 * Rating for non-token-class quantities. Regression: a character-priced
 * call rated at zero because the wire dropped its characters, so $0.18 of
 * speech synthesis moved a budget $0.0002 in production (#6934).
 */

const usage = (overrides: Partial<SpendUsage>): SpendUsage => ({
  ...EMPTY_SPEND_USAGE,
  ...overrides,
});

/** A model's catalog pricing, read rather than pinned: the weekly sync may change it. */
const pricingOf = (id: string) => llmModels.models[id]!.pricing;

const TTS_4000_CHARS_NANO_USD = Math.round(
  4000 * pricingOf("openai/tts-1").inputCostPerCharacter! * 1e9,
);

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
      const { costNanoUsd } = spendRating.rateSpendNanoUsd({
        model: "openai/tts-1",
        usage: usage({ input_chars: 4000 }),
      });
      expect(costNanoUsd).toBe(TTS_4000_CHARS_NANO_USD);
    });

    it("rates the same for the bare model id the gateway resolves to", () => {
      const { costNanoUsd } = spendRating.rateSpendNanoUsd({
        model: "tts-1",
        usage: usage({ input_chars: 4000 }),
      });
      expect(costNanoUsd).toBe(TTS_4000_CHARS_NANO_USD);
    });
  });

  describe("given a second-priced transcription call", () => {
    it("rates whisper by the audio duration it carried", () => {
      const { costNanoUsd } = spendRating.rateSpendNanoUsd({
        model: "openai/whisper-1",
        usage: usage({ audio_ms: 60_000 }),
      });
      expect(costNanoUsd).toBeGreaterThan(0);
    });

    it("rates elevenlabs/convai at $0.08 for a minute of conversation", () => {
      const { costNanoUsd } = spendRating.rateSpendNanoUsd({
        model: "convai",
        usage: usage({ audio_ms: 60_000 }),
      });
      expect(costNanoUsd).toBe(80_000_000);
    });
  });

  describe("given a Google duplex voice session", () => {
    /** @scenario "The parts of a duplex session have a price" */
    it("rates audio, video and standby by the second and thinking by the token", () => {
      const cost = (model: string, measured: Partial<SpendUsage>) =>
        spendRating.rateSpendNanoUsd({ model, usage: usage(measured) }).costNanoUsd;
      const minute = { audio_ms: 60_000 };

      expect(cost("gemini-live-duplex-1", minute)).toBe(90_000_000);
      expect(cost("gemini/gemini-live-duplex-1", minute)).toBe(90_000_000);
      expect(cost("gemini/gemini-live-duplex-1:video", minute)).toBe(105_000_000);
      expect(cost("gemini/gemini-live-duplex-1:standby", minute)).toBe(20_000_000);
      const thinking = "gemini/gemini-live-duplex-1:thinking";
      expect(cost(thinking, { input_tokens: 1_000_000 })).toBe(1_500_000_000);
      expect(cost(thinking, { output_tokens: 1_000_000 })).toBe(7_500_000_000);
      expect(cost(thinking, { cache_read_input_tokens: 1_000_000 })).toBe(75_000_000);
    });
  });

  describe("given hour-long cache writes", () => {
    it("prices them above the short-lived rate", () => {
      const short = spendRating.rateSpendNanoUsd({
        model: "anthropic/claude-sonnet-4.5",
        usage: usage({ cache_creation_input_tokens: 10_000 }),
      }).costNanoUsd;
      const hourLong = spendRating.rateSpendNanoUsd({
        model: "anthropic/claude-sonnet-4.5",
        usage: usage({
          cache_creation_input_tokens: 10_000,
          cache_creation_1h_tokens: 10_000,
        }),
      }).costNanoUsd;
      expect(hourLong).toBeGreaterThan(short);
    });

    it.each([
      "bedrock/anthropic.claude-sonnet-5-5",
      "bedrock/eu.anthropic.claude-sonnet-5-5",
      "bedrock/global.anthropic.claude-sonnet-5-5",
      "eu.anthropic.claude-sonnet-5-5",
      "anthropic/claude-sonnet-5-5",
    ])("rates writes on %s at the hour-long rate of Sonnet 5.5", (model) => {
      const { costNanoUsd } = spendRating.rateSpendNanoUsd({
        model,
        usage: usage({
          cache_creation_input_tokens: 1_000_000,
          cache_creation_1h_tokens: 1_000_000,
        }),
      });
      const { inputCacheWrite1hPerToken } = pricingOf("anthropic/claude-sonnet-5-5");
      expect(costNanoUsd).toBe(Math.round(1_000_000 * inputCacheWrite1hPerToken! * 1e9));
    });
  });

  describe("given a realtime call with an audio token split", () => {
    it("prices the audio portion at the audio rate", () => {
      const { costNanoUsd } = spendRating.rateSpendNanoUsd({
        model: "openai/gpt-realtime",
        usage: usage({
          input_tokens: 200,
          input_audio_tokens: 800,
          output_tokens: 50,
          output_audio_tokens: 250,
        }),
      });
      // 200 * $4/M + 800 * $32/M + 50 * $16/M + 250 * $64/M = $0.0432.
      // Metered as flat text totals instead, the same turn rates $0.0088,
      // a fifth of what the provider charged.
      expect(costNanoUsd).toBe(43_200_000);
    });

    it("charges the smaller model less for the same conversation", () => {
      const full = spendRating.rateSpendNanoUsd({
        model: "openai/gpt-realtime",
        usage: usage({ input_audio_tokens: 800, output_audio_tokens: 250 }),
      }).costNanoUsd;
      const mini = spendRating.rateSpendNanoUsd({
        model: "openai/gpt-realtime-mini",
        usage: usage({ input_audio_tokens: 800, output_audio_tokens: 250 }),
      }).costNanoUsd;
      expect(mini).toBeLessThan(full);
    });
  });

  describe("given a realtime call that read audio from the cache", () => {
    /** @scenario "Cached audio tokens are billed at the cached audio rate" */
    it("prices cached audio at the cached audio rate, apart from cached text", () => {
      const { costNanoUsd } = spendRating.rateSpendNanoUsd({
        model: "openai/gpt-realtime-mini",
        usage: usage({ cache_read_input_tokens: 1000, cache_read_audio_tokens: 600 }),
      });
      // 400 * $0.06/M + 600 * $0.30/M. At the audio input rate the same audio costs $0.006.
      expect(costNanoUsd).toBe(204_000);
    });
  });

  describe("given a voice call on Azure OpenAI", () => {
    const call = usage({
      input_tokens: 200,
      input_audio_tokens: 800,
      cache_read_input_tokens: 1000,
      cache_read_audio_tokens: 600,
      output_tokens: 50,
      output_audio_tokens: 250,
    });
    const costOf = (model: string, quantities: SpendUsage) =>
      spendRating.rateSpendNanoUsd({ model, usage: quantities }).costNanoUsd;

    /** @scenario "An Azure session is priced at Azure's Data Zone rates" */
    it("takes Azure's price under the azure/ id and OpenAI's without it", () => {
      expect(costOf("azure/gpt-realtime-2.1", call)).toBe(48_400_000);
      expect(costOf("openai/gpt-realtime-2.1", call)).toBe(44_000_000);
      expect(costOf("gpt-realtime-2.1", call)).toBe(44_000_000);
    });

    /** @scenario "An Azure session is priced at Azure's Data Zone rates" */
    it("prices transcription by its own model", () => {
      const heard = usage({ input_audio_tokens: 1000, output_tokens: 100 });
      expect(costOf("azure/gpt-4o-transcribe", heard)).toBe(7_700_000);
      expect(costOf("openai/gpt-4o-transcribe", heard)).toBe(7_000_000);
      expect(costOf("azure/gpt-transcribe", usage({ audio_ms: 60_000 }))).toBe(4_950_000);
      expect(costOf("azure/gpt-live-transcribe", usage({ audio_ms: 60_000 }))).toBe(18_700_000);
      expect(costOf("azure/gpt-4o-mini-transcribe", heard)).toBe(3_850_000);
    });

    /** @scenario "An Azure session is priced at Azure's Data Zone rates" */
    it("keeps each Azure voice model on its own price", () => {
      const spoken = usage({ input_audio_tokens: 1_000_000 });
      expect(costOf("azure/gpt-realtime-2", spoken)).toBe(38_400_000_000);
      expect(costOf("azure/gpt-realtime-2.1", spoken)).toBe(35_200_000_000);
      expect(costOf("azure/gpt-realtime-1.5", spoken)).toBe(35_200_000_000);
      expect(costOf("azure/gpt-realtime", spoken)).toBe(35_200_000_000);
      expect(costOf("azure/gpt-realtime-mini", spoken)).toBe(11_000_000_000);
      const hour = usage({ audio_ms: 3_600_000 });
      expect(costOf("azure/gpt-realtime-translate", hour)).toBe(2_448_000_000);
      expect(costOf("azure/gpt-realtime-whisper", hour)).toBe(1_020_000_000);
    });

    /** @scenario "An Azure Live session is priced at Azure's Data Zone rate" */
    it("prices OpenAI Live by the hour, also by a deployment's name", () => {
      const hour = usage({ audio_ms: 3_600_000 });
      for (const name of ["gpt-live-1", "gpt-live-1.1", "gpt-live-1.2", "gpt-live-1-2-eu"]) {
        expect(costOf(`azure/${name}`, hour), name).toBe(3_600_000_000);
      }
      expect(costOf("openai/gpt-live-1.2", hour)).toBeCloseTo(3_000_000_000, -2);
      expect(costOf("gpt-live-1.2", hour)).toBe(costOf("openai/gpt-live-1.2", hour));
      // A response the session delegates to a text deployment on the same resource.
      const delegated = usage({ input_tokens: 1000, output_tokens: 100 });
      expect(costOf("azure/gpt-5.5", delegated)).toBeGreaterThan(0);
      expect(costOf("azure/gpt-5.5", delegated)).toBe(costOf("openai/gpt-5.5", delegated));
    });

    /** @scenario "An Azure deployment whose name matches no price is marked as unpriced" */
    it("marks a deployment whose name matches no price", () => {
      warned.mockClear();
      const { costNanoUsd, rateVersion } = spendRating.rateSpendNanoUsd({
        model: "azure/voice-prod",
        usage: usage({ audio_ms: 60_000 }),
      });
      expect(costNanoUsd).toBe(0);
      expect(rateVersion).toMatch(/^unpriced:/);
      expect(warned).toHaveBeenCalledWith(
        expect.objectContaining({ code: NO_RATE_RULE_CODE }),
        expect.anything(),
      );
    });
  });

  describe("given an image generation with an image token split", () => {
    describe("when the request is rated", () => {
      it("prices gpt-image-2 by its text prompt and its output image tokens", () => {
        const { costNanoUsd } = spendRating.rateSpendNanoUsd({
          model: "openai/gpt-image-2",
          usage: usage({
            input_tokens: 14,
            output_tokens: 0,
            input_image_tokens: 0,
            output_image_tokens: 196,
            image_count: 1,
          }),
        });
        // 14 * $5/M + 196 * $30/M = $0.00007 + $0.00588 = $0.00595.
        // Metered as flat text totals instead, the same call rates $0.00007,
        // less than two percent of what the provider charged.
        expect(costNanoUsd).toBe(5_950_000);
      });

      it("prices an edit for the image tokens it read as well", () => {
        const { costNanoUsd } = spendRating.rateSpendNanoUsd({
          model: "openai/gpt-image-1",
          usage: usage({
            input_tokens: 20,
            input_image_tokens: 323,
            output_image_tokens: 1600,
            image_count: 1,
          }),
        });
        // 20 * $5/M + 323 * $10/M + 1600 * $40/M = $0.0001 + $0.00323 + $0.064.
        expect(costNanoUsd).toBe(67_330_000);
      });

      it("charges the mini model less for the same image", () => {
        const full = spendRating.rateSpendNanoUsd({
          model: "openai/gpt-image-1",
          usage: usage({ output_image_tokens: 1600 }),
        }).costNanoUsd;
        const mini = spendRating.rateSpendNanoUsd({
          model: "openai/gpt-image-1-mini",
          usage: usage({ output_image_tokens: 1600 }),
        }).costNanoUsd;
        expect(mini).toBeLessThan(full);
      });
    });
  });

  describe("given a model the catalog does not carry", () => {
    /** @scenario A model with no entry at all is reported */
    it("rates zero and leaves the miss visible", () => {
      const { costNanoUsd, rateVersion } = spendRating.rateSpendNanoUsd({
        model: "nonexistent-vendor/nonexistent-model-xyz",
        usage: usage({ input_tokens: 1000 }),
      });
      expect(costNanoUsd).toBe(0);
      expect(rateVersion.length).toBeGreaterThan(0);
    });
  });

  /**
   * A request that burned something and was charged nothing is a catalog
   * fault. The gpt-4o transcribe pair proved it: model matched, entry
   * priced seconds, provider reported tokens, call settled at $0.
   */
  describe("given a model the catalog prices at zero on purpose", () => {
    beforeEach(() => {
      warned.mockClear();
    });

    describe("when rateSpendNanoUsd rates a request that burned tokens", () => {
      /** @scenario A request that measured nothing is not a fault */
      // A catalog entry whose every rate is zero is a free or bundled model,
      // not a gap. Warning on it would report a fault on every request.
      it("stays quiet, because charging nothing is the right answer", () => {
        const { costNanoUsd } = spendRating.rateSpendNanoUsd({
          model: FREE_MODEL,
          usage: usage({ input_tokens: 1200, output_tokens: 300 }),
        });

        expect(costNanoUsd).toBe(0);
        expect(warned).not.toHaveBeenCalled();
      });
    });
  });

  describe("given a request the catalog cannot price", () => {
    beforeEach(() => {
      warned.mockClear();
    });

    /** @scenario A rule that prices none of the reported quantities is reported */
    it("warns when a matched rule prices none of the reported quantities", () => {
      const { costNanoUsd } = spendRating.rateSpendNanoUsd({
        model: "openai/tts-1",
        usage: usage({ input_tokens: 65, output_tokens: 22 }),
      });
      expect(costNanoUsd).toBe(0);
      expect(warned).toHaveBeenCalledTimes(1);
      expect(warned.mock.calls[0]?.[0]).toMatchObject({
        code: UNPRICED_QUANTITIES_CODE,
      });
    });

    /** @scenario A rule that prices none of the reported quantities is reported */
    it("names the quantities the request did carry", () => {
      spendRating.rateSpendNanoUsd({
        model: "openai/tts-1",
        usage: usage({ input_tokens: 65, output_tokens: 22 }),
      });
      expect(warned.mock.calls[0]?.[0]).toMatchObject({
        model: "openai/tts-1",
        measured: { input_tokens: 65, output_tokens: 22 },
      });
    });

    /** @scenario A model with no entry at all is reported */
    it("warns once, not twice, when the model is unknown as well", () => {
      spendRating.rateSpendNanoUsd({
        model: "nonexistent-vendor/nonexistent-model-xyz",
        usage: usage({ input_tokens: 1000 }),
      });
      expect(warned).toHaveBeenCalledTimes(1);
      expect(warned.mock.calls[0]?.[0]).toMatchObject({
        code: NO_RATE_RULE_CODE,
      });
    });

    /** @scenario The image count is display only and never a billable quantity */
    it("stays quiet when the request carried only an image count", () => {
      const { costNanoUsd } = spendRating.rateSpendNanoUsd({
        model: "openai/gpt-image-2",
        usage: usage({ image_count: 1 }),
      });
      expect(costNanoUsd).toBe(0);
      expect(warned).not.toHaveBeenCalled();
    });

    /** @scenario A request that measured nothing is not a fault */
    it("stays quiet when the request measured nothing", () => {
      const { costNanoUsd } = spendRating.rateSpendNanoUsd({
        model: "openai/tts-1",
        usage: usage({}),
      });
      expect(costNanoUsd).toBe(0);
      expect(warned).not.toHaveBeenCalled();
    });

    /** @scenario A request that measured nothing is not a fault */
    it("stays quiet when the rule priced the request", () => {
      const { costNanoUsd } = spendRating.rateSpendNanoUsd({
        model: "openai/tts-1",
        usage: usage({ input_chars: 4000 }),
      });
      expect(costNanoUsd).toBe(TTS_4000_CHARS_NANO_USD);
      expect(warned).not.toHaveBeenCalled();
    });

    /** @scenario A model with no entry at all is reported */
    it("still names an unknown model that measured nothing", () => {
      spendRating.rateSpendNanoUsd({
        model: "nonexistent-vendor/nonexistent-model-xyz",
        usage: usage({}),
      });
      expect(warned).toHaveBeenCalledTimes(1);
    });
  });
});
