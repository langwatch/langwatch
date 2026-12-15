/**
 * The pure parts of a judge call: usage, price and the media check (ADR-236).
 * @vitest-environment node
 * @see modules/model-provider/specs/model-provider-judge-structured.feature
 */
import { getStaticModelCostRates } from "@langwatch/model-provider-contract";
import { describe, expect, it } from "vitest";

import {
  judgeCostOf,
  judgeHourCacheWritesOf,
  judgeUsageOf,
  unreadableMediaKindsOf,
} from "../judge-structured.rules.ts";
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

describe("judgeHourCacheWritesOf", () => {
  const asked = { requestedHour: true, cacheWriteTokens: 1_000 };

  /** @scenario "Cache writes are priced at the lifetime the provider granted, not the one asked" */
  it("reads the provider's breakdown over the lifetime asked", () => {
    const reported = hourCacheWritesOf({
      cache_creation: { ephemeral_5m_input_tokens: 1_000, ephemeral_1h_input_tokens: 0 },
    });

    expect(
      judgeHourCacheWritesOf({ ...asked, reported, model: "anthropic/claude-sonnet-4-5" }),
    ).toBe(0);
  });

  /** @scenario "Cache writes are priced at the lifetime the provider granted, not the one asked" */
  it("without a breakdown, grants an hour only to the Bedrock models that take one", () => {
    const reported = hourCacheWritesOf({ input_tokens: 10 });
    const sonnet4 = "bedrock/eu.anthropic.claude-sonnet-4-20250514-v1:0";
    const sonnet45 = "bedrock/eu.anthropic.claude-sonnet-4-5-20250929-v1:0";

    expect(judgeHourCacheWritesOf({ ...asked, reported, model: sonnet4 })).toBe(0);
    expect(judgeHourCacheWritesOf({ ...asked, reported, model: sonnet45 })).toBe(1_000);
    expect(judgeHourCacheWritesOf({ ...asked, reported, model: "anthropic/claude-sonnet-4" })).toBe(
      1_000,
    );
    expect(
      judgeHourCacheWritesOf({ ...asked, requestedHour: false, reported, model: sonnet45 }),
    ).toBe(0);
  });
});
