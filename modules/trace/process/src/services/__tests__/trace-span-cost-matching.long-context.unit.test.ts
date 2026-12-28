import {
  findMatchingModelCost,
  getStaticModelCostRates,
  llmModels,
} from "@langwatch/model-provider-contract";
import { describe, expect, it } from "vitest";

import { computeSpanCost } from "../../features/span/rules/trace-span-cost-matching.rules.ts";

/** Long-context [1m] suffix is absorbed by prefix-anchored regexes, so base
 * model rates apply (no [1m] premium). Read, not pinned: the weekly sync may change them. */
const OPUS_5 = llmModels.models["anthropic/claude-opus-5"]!.pricing;
const OPUS_5_INPUT = OPUS_5.inputCostPerToken;
const OPUS_5_OUTPUT = OPUS_5.outputCostPerToken;
const OPUS_5_CACHE_WRITE = OPUS_5.inputCacheWritePerToken!;
const OPUS_5_CACHE_READ = OPUS_5.inputCacheReadPerToken!;

describe("long-context [1m] model cost matching", () => {
  /** @scenario "A [1m] long-context model id is priced as its base model" */
  it("matches claude-opus-5[1m] to the anthropic/claude-opus-5 registry entry at standard rates", () => {
    const match = findMatchingModelCost("claude-opus-5[1m]", getStaticModelCostRates())[0];

    expect(match?.model).toBe("anthropic/claude-opus-5");
    expect(match?.inputCostPerToken).toBe(OPUS_5_INPUT);
    expect(match?.outputCostPerToken).toBe(OPUS_5_OUTPUT);
    expect(match?.cacheCreationCostPerToken).toBe(OPUS_5_CACHE_WRITE);
    expect(match?.cacheReadCostPerToken).toBe(OPUS_5_CACHE_READ);
  });

  /** @scenario "A Claude Code span on claude-opus-5[1m] with cache traffic gets a nonzero cost" */
  it("computes a nonzero cost for the literal claude-opus-5[1m] with cache tokens", () => {
    const result = computeSpanCost({
      attrs: {
        "gen_ai.request.model": "claude-opus-5[1m]",
        "gen_ai.usage.cache_read.input_tokens": 20540,
        "gen_ai.usage.cache_creation.input_tokens": 22994,
      },
      promptTokens: 0,
      completionTokens: 0,
    });

    expect(result).toBeGreaterThan(0);
    expect(result).toBeCloseTo(20540 * OPUS_5_CACHE_READ + 22994 * OPUS_5_CACHE_WRITE, 10);
  });

  /** @scenario "A Claude Code span on claude-opus-5[1m] with cache traffic gets a nonzero cost" */
  it("adds fresh input and output tokens at the standard Opus 5 rates", () => {
    const result = computeSpanCost({
      attrs: {
        "gen_ai.request.model": "claude-opus-5[1m]",
        "gen_ai.usage.cache_read.input_tokens": 20540,
        "gen_ai.usage.cache_creation.input_tokens": 22994,
      },
      promptTokens: 1000,
      completionTokens: 500,
    });

    expect(result).toBeCloseTo(
      1000 * OPUS_5_INPUT +
        500 * OPUS_5_OUTPUT +
        20540 * OPUS_5_CACHE_READ +
        22994 * OPUS_5_CACHE_WRITE,
      10,
    );
  });

  /** @scenario "The [1m] suffix is priced as the base model across the Claude family" */
  it("resolves the [1m] suffix for other Claude spellings too", () => {
    const costs = getStaticModelCostRates();

    expect(findMatchingModelCost("claude-sonnet-4-5[1m]", costs)[0]?.model).toBe(
      "anthropic/claude-sonnet-4-5",
    );
    expect(findMatchingModelCost("anthropic/claude-opus-5[1m]", costs)[0]?.model).toBe(
      "anthropic/claude-opus-5",
    );
  });
});
