/**
 * The pure parts of a judge call: usage, price and the media check (ADR-236).
 * @vitest-environment node
 * @see modules/model-provider/specs/model-provider-judge-structured.feature
 */
import { getStaticModelCostRates } from "@langwatch/model-provider-contract";
import { describe, expect, it } from "vitest";

import { judgeCostOf, judgeUsageOf, unreadableMediaKindsOf } from "../judge-structured.rules.ts";
import { hourCacheWritesOf } from "../vercel-provider-usage.rules.ts";

const NO_USAGE = {
  inputTokens: 0,
  cacheReadInputTokens: 0,
  cacheWriteInputTokens: 0,
  outputTokens: 0,
  reasoningTokens: 0,
};

const imageMessage = {
  role: "user" as const,
  content: [{ type: "image" as const, data: "aW1hZ2U=", mediaType: "image/png" }],
};

describe("judgeCostOf", () => {
  it("has no price when the provider reported no usage, even for a priced model", () => {
    expect(
      judgeCostOf({
        model: "openai/gpt-6-luna",
        usage: NO_USAGE,
        projectRates: [],
        catalogueRates: getStaticModelCostRates(),
      }),
    ).toEqual({ priced: false, reason: "no_usage" });
  });

  it("prices a model only the project's rule names", () => {
    expect(
      judgeCostOf({
        model: "acme/in-house-judge",
        usage: { ...NO_USAGE, inputTokens: 100, outputTokens: 10 },
        projectRates: [
          {
            model: "acme/in-house-judge",
            regex: "^acme\\/in-house-judge$",
            inputCostPerToken: 0.001,
            outputCostPerToken: 0.002,
          },
        ],
        catalogueRates: getStaticModelCostRates(),
      }),
    ).toEqual({ priced: true, usd: expect.closeTo(0.12, 10) });
  });

  describe("when the project's rule would price the call below zero (10986)", () => {
    const usage = { ...NO_USAGE, inputTokens: 200_000, outputTokens: 2_000 };
    const negativeRule = {
      model: "openai/gpt-6-luna",
      regex: "^openai\\/gpt-6-luna$",
      inputCostPerToken: -0.000003,
      outputCostPerToken: 0.00001,
    };

    /** @scenario A project cost rule that would price a call below zero leaves it at the list price */
    it("prices the call at the list price instead", () => {
      const listed = judgeCostOf({
        model: "openai/gpt-6-luna",
        usage,
        projectRates: [],
        catalogueRates: getStaticModelCostRates(),
      });

      const cost = judgeCostOf({
        model: "openai/gpt-6-luna",
        usage,
        projectRates: [negativeRule],
        catalogueRates: getStaticModelCostRates(),
      });

      expect(listed).toEqual({ priced: true, usd: expect.any(Number) });
      expect(cost).toEqual(listed);
    });
  });
});

describe("judgeUsageOf", () => {
  it("keeps the total as input when the provider's cache split does not add up", () => {
    expect(
      judgeUsageOf({
        inputTokens: 100,
        inputTokenDetails: { noCacheTokens: undefined, cacheReadTokens: 150, cacheWriteTokens: 0 },
        outputTokens: 5,
        outputTokenDetails: { textTokens: 5, reasoningTokens: undefined },
        totalTokens: 105,
      }),
    ).toEqual({ ...NO_USAGE, inputTokens: 100, outputTokens: 5 });
  });
});

describe("unreadableMediaKindsOf", () => {
  it("leaves a model the catalogue does not list to the provider", () => {
    expect(
      unreadableMediaKindsOf({ model: "acme/in-house-judge", messages: [imageMessage] }),
    ).toEqual([]);
  });

  it("names audio for an image-only model", () => {
    expect(
      unreadableMediaKindsOf({
        model: "openai/gpt-6-luna",
        messages: [
          imageMessage,
          {
            role: "user",
            content: [{ type: "audio", data: "YXVkaW8=", mediaType: "audio/wav" }],
          },
        ],
      }),
    ).toEqual(["audio"]);
  });
});

describe("hourCacheWritesOf", () => {
  /** @scenario "Cache writes are priced at the lifetime the provider reported" */
  it("reads the provider's hour-long writes, and none without a breakdown", () => {
    const fiveMinutes = { ephemeral_5m_input_tokens: 1_000, ephemeral_1h_input_tokens: 0 };
    const hour = { ephemeral_5m_input_tokens: 200, ephemeral_1h_input_tokens: 800 };

    expect(hourCacheWritesOf({ cache_creation: fiveMinutes })).toBe(0);
    expect(hourCacheWritesOf({ cache_creation: hour })).toBe(800);
    expect(hourCacheWritesOf({ input_tokens: 10 })).toBe(0);
  });
});
