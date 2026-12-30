import { llmModels } from "@langwatch/model-provider-contract";
import { describe, expect, it } from "vitest";

import { computeSpanCost } from "../../features/span/rules/trace-span-cost-matching.rules.ts";

/** A model's catalog pricing, read rather than pinned: the weekly sync may change it. */
const pricingOf = (id: string) => llmModels.models[id]!.pricing;

const GPT_5_MINI = pricingOf("openai/gpt-5-mini");
/** 1000 prompt and 500 completion tokens on gpt-5-mini. */
const GPT_5_MINI_COST = 1000 * GPT_5_MINI.inputCostPerToken + 500 * GPT_5_MINI.outputCostPerToken;

describe("computeSpanCost", () => {
  describe("when span has custom cost rates", () => {
    it("computes cost from custom rates", () => {
      const result = computeSpanCost({
        attrs: {
          "langwatch.model.inputCostPerToken": 0.000005,
          "langwatch.model.outputCostPerToken": 0.000015,
        },
        promptTokens: 100,
        completionTokens: 50,
      });
      // 100 * 0.000005 + 50 * 0.000015 = 0.00125
      expect(result).toBeCloseTo(0.00125, 6);
    });

    it("prices cache tokens at the custom override rate when present", () => {
      const result = computeSpanCost({
        attrs: {
          "langwatch.model.inputCostPerToken": 0.000005,
          "langwatch.model.outputCostPerToken": 0.000015,
          "langwatch.model.cacheReadCostPerToken": 0.0000005,
          "langwatch.model.cacheCreationCostPerToken": 0.00000625,
          "gen_ai.usage.cache_read.input_tokens": 1000,
          "gen_ai.usage.cache_creation.input_tokens": 100,
        },
        promptTokens: 100,
        completionTokens: 50,
      });
      // 100*5e-6 + 50*15e-6 + 1000*5e-7 + 100*6.25e-6 = 0.00250
      expect(result).toBeCloseTo(
        100 * 0.000005 + 50 * 0.000015 + 1000 * 0.0000005 + 100 * 0.00000625,
        10,
      );
    });

    it("falls back to the input rate for cache tokens when no cache override is set", () => {
      const result = computeSpanCost({
        attrs: {
          "langwatch.model.inputCostPerToken": 0.000005,
          "langwatch.model.outputCostPerToken": 0.000015,
          "gen_ai.usage.cache_read.input_tokens": 1000,
        },
        promptTokens: 100,
        completionTokens: 0,
      });
      // No cache override: cache reads billed at the input rate.
      expect(result).toBeCloseTo(100 * 0.000005 + 1000 * 0.000005, 10);
    });

    it("returns 0 without falling through when custom rates yield zero cost", () => {
      const result = computeSpanCost({
        attrs: {
          "langwatch.model.inputCostPerToken": 0,
          "langwatch.model.outputCostPerToken": 0,
          "gen_ai.request.model": "gpt-5-mini",
        },
        promptTokens: 1000,
        completionTokens: 500,
      });
      expect(result).toBe(0);
    });
  });

  describe("when span has prompt-cache tokens", () => {
    it("prices cache-read tokens at the discounted cache rate, not the full input price", () => {
      // A mostly-cached follow-up: 510 fresh input + 37127 cache-read + 14
      // cache-write (the depleted-"yo" shape from the bug report).
      const cacheAware = computeSpanCost({
        attrs: {
          "gen_ai.request.model": "claude-opus-4-7",
          "gen_ai.usage.cache_read.input_tokens": 37127,
          "gen_ai.usage.cache_creation.input_tokens": 14,
        },
        promptTokens: 510,
        completionTokens: 12,
      });
      // The bug: the 37k cache-read tokens billed as full input price.
      const asIfFullInput = computeSpanCost({
        attrs: { "gen_ai.request.model": "claude-opus-4-7" },
        promptTokens: 510 + 37127 + 14,
        completionTokens: 12,
      });
      expect(cacheAware).toBeGreaterThan(0);
      expect(cacheAware!).toBeLessThan(asIfFullInput!);
    });

    it("adds cache-read cost on top of the non-cached input (input treated as exclusive)", () => {
      const cost = computeSpanCost({
        attrs: {
          "gen_ai.request.model": "claude-opus-4-7",
          "gen_ai.usage.cache_read.input_tokens": 1000,
        },
        promptTokens: 100,
        completionTokens: 0,
      })!;
      const opus = pricingOf("anthropic/claude-opus-4-7");
      expect(cost).toBeCloseTo(
        100 * opus.inputCostPerToken + 1000 * opus.inputCacheReadPerToken!,
        10,
      );
    });
  });

  describe("when span has model in static registry", () => {
    it("uses static registry pricing", () => {
      const result = computeSpanCost({
        attrs: { "gen_ai.request.model": "gpt-5-mini" },
        promptTokens: 1000,
        completionTokens: 500,
      });
      expect(result).toBeCloseTo(GPT_5_MINI_COST, 10);
    });
  });

  describe("when model has provider subtype and date suffix", () => {
    it("resolves cost via cascading fallback", () => {
      const result = computeSpanCost({
        attrs: {
          "gen_ai.request.model": "openai.responses/gpt-5-mini-2025-08-07",
        },
        promptTokens: 1000,
        completionTokens: 500,
      });
      // Should resolve to gpt-5-mini pricing after stripping
      expect(result).toBeCloseTo(GPT_5_MINI_COST, 10);
    });
  });

  describe("when model is passed as param", () => {
    it("uses the param over attributes", () => {
      const result = computeSpanCost({
        attrs: { "gen_ai.request.model": "totally-unknown-model" },
        model: "gpt-5-mini",
        promptTokens: 1000,
        completionTokens: 500,
      });
      expect(result).toBeCloseTo(GPT_5_MINI_COST, 10);
    });
  });

  describe("when response model and request model both present", () => {
    it("prefers response model over request model", () => {
      const result = computeSpanCost({
        attrs: {
          "gen_ai.response.model": "gpt-5-mini",
          "gen_ai.request.model": "totally-unknown-model",
        },
        promptTokens: 1000,
        completionTokens: 500,
      });
      expect(result).toBeCloseTo(GPT_5_MINI_COST, 10);
    });
  });

  describe("when span has SDK-provided cost", () => {
    it("uses the SDK cost when no model/tokens are present", () => {
      const result = computeSpanCost({
        attrs: { "langwatch.span.cost": 0.005 },
        promptTokens: null,
        completionTokens: null,
      });
      expect(result).toBeCloseTo(0.005, 6);
    });

    /** @scenario Explicit cost wins for a known model with tokens */
    it("prefers the explicit cost over the registry for a known model with tokens", () => {
      // Regression: a known model + tokens used to win via the registry,
      // silently dropping an explicit negotiated/override cost. The explicit
      // figure is authoritative and must win.
      const result = computeSpanCost({
        attrs: {
          "gen_ai.request.model": "gpt-5-mini",
          "langwatch.span.cost": 0.042,
        },
        promptTokens: 1000,
        completionTokens: 500,
      });
      // The registry has a price for this too; the explicit cost wins.
      expect(result).toBeCloseTo(0.042, 6);
    });

    /** @scenario Explicit cost wins for an on-table Anthropic model */
    it("prefers an explicit span cost over the registry for an on-table model", () => {
      // An application that states its own cost through the SDK's metrics.cost
      // must win over our token x registry estimate, even for a model the
      // registry knows how to price.
      const result = computeSpanCost({
        attrs: {
          "gen_ai.response.model": "claude-opus-4-7",
          "langwatch.span.cost": 0.123,
        },
        promptTokens: 2000,
        completionTokens: 800,
      });
      expect(result).toBeCloseTo(0.123, 6);
    });

    /** @scenario A zero explicit cost falls through to the registry */
    it("falls through to the registry when the explicit cost is zero", () => {
      // A zero (or absent) explicit cost must not suppress registry costing.
      const result = computeSpanCost({
        attrs: {
          "gen_ai.request.model": "gpt-5-mini",
          "langwatch.span.cost": 0,
        },
        promptTokens: 1000,
        completionTokens: 500,
      });
      expect(result).toBeCloseTo(GPT_5_MINI_COST, 10);
    });

    /** @scenario Per-token enrichment rates outrank an explicit total cost */
    it("keeps per-token enrichment rates ahead of an explicit total cost", () => {
      // Custom per-token rates are a deliberate pricing policy and stay first.
      const result = computeSpanCost({
        attrs: {
          "gen_ai.request.model": "gpt-5-mini",
          "langwatch.model.inputCostPerToken": 1e-6,
          "langwatch.model.outputCostPerToken": 2e-6,
          "langwatch.span.cost": 0.042,
        },
        promptTokens: 1000,
        completionTokens: 500,
      });
      // 1000 * 1e-6 + 500 * 2e-6 = 0.002 (enrichment), not 0.042 (explicit).
      expect(result).toBeCloseTo(0.002, 6);
    });
  });

  describe("when span is a guardrail with USD cost", () => {
    it("extracts guardrail cost", () => {
      const result = computeSpanCost({
        attrs: {
          "langwatch.span.type": "guardrail",
          "langwatch.output": {
            passed: true,
            cost: { amount: 0.0042, currency: "USD" },
          },
        },
        promptTokens: null,
        completionTokens: null,
      });
      expect(result).toBeCloseTo(0.0042, 6);
    });

    it("ignores non-USD guardrail currency", () => {
      const result = computeSpanCost({
        attrs: {
          "langwatch.span.type": "guardrail",
          "langwatch.output": {
            passed: true,
            cost: { amount: 0.0042, currency: "EUR" },
          },
        },
        promptTokens: null,
        completionTokens: null,
      });
      expect(result).toBe(0);
    });
  });

  describe("when no cost information is available", () => {
    it("returns 0", () => {
      const result = computeSpanCost({
        attrs: {},
        promptTokens: null,
        completionTokens: null,
      });
      expect(result).toBe(0);
    });
  });
});

/** Cache write TTL pricing: hour-long TTL reproduces real agent cost exactly,
 * short-lived pricing underestimates by ~1/3. */
describe("cache write TTL pricing through computeSpanCost", () => {
  const CLAUDE_CALL = {
    "gen_ai.request.model": "claude-opus-5",
    "gen_ai.usage.input_tokens": 2,
    "gen_ai.usage.output_tokens": 210,
    "gen_ai.usage.cache_read.input_tokens": 18443,
    "gen_ai.usage.cache_creation.input_tokens": 17854,
  };
  const OPUS_5 = pricingOf("anthropic/claude-opus-5");
  const WITHOUT_WRITES =
    2 * OPUS_5.inputCostPerToken +
    210 * OPUS_5.outputCostPerToken +
    18443 * OPUS_5.inputCacheReadPerToken!;
  /** Anthropic reported $0.1930215 for this call when Opus 5 cost $5 in and $25 out. */
  const HOUR_LONG_COST = WITHOUT_WRITES + 17854 * OPUS_5.inputCacheWrite1hPerToken!;

  describe("given a span saying its cache entry lives an hour", () => {
    /** @scenario "Each cache write bucket is priced at its own rate" */
    it("prices the writes at the hour-long rate, as the provider does", () => {
      const cost = computeSpanCost({
        attrs: {
          ...CLAUDE_CALL,
          "gen_ai.usage.cache_creation_1h.input_tokens": 17854,
        },
        promptTokens: 2,
        completionTokens: 210,
      });

      expect(cost).toBeCloseTo(HOUR_LONG_COST, 10);
    });
  });

  describe("given the same span without the cache lifetime", () => {
    /** @scenario "A call that does not say how long its cache lives is priced as before" */
    it("prices the writes short-lived, below what the provider charged", () => {
      const cost = computeSpanCost({
        attrs: CLAUDE_CALL,
        promptTokens: 2,
        completionTokens: 210,
      });

      expect(cost).toBeLessThan(HOUR_LONG_COST);
      expect(cost).toBeCloseTo(WITHOUT_WRITES + 17854 * OPUS_5.inputCacheWritePerToken!, 10);
    });
  });

  describe("given a project overriding the rates itself", () => {
    /** @scenario "A model with no hour-long rate prices every write the same" */
    it("prices hour-long writes at the override's own cache write rate", () => {
      const cost = computeSpanCost({
        attrs: {
          ...CLAUDE_CALL,
          "gen_ai.usage.cache_creation_1h.input_tokens": 17854,
          "langwatch.model.inputCostPerToken": 0.000001,
          "langwatch.model.outputCostPerToken": 0.000002,
          "langwatch.model.cacheCreationCostPerToken": 0.000003,
        },
        promptTokens: 2,
        completionTokens: 210,
      });

      expect(cost).toBeCloseTo(
        2 * 0.000001 + 210 * 0.000002 + 18443 * 0.000001 + 17854 * 0.000003,
        10,
      );
    });

    /**
     * A rule that prices only cached tokens leaves input and output at zero,
     * which the enrichment still stamps on the span. Reading those two as
     * "this model is unpriced" would drop the cache cost it does state.
     *
     * @scenario "Each cache write bucket is priced at its own rate"
     */
    it("still prices the cache when the override zeroes input and output", () => {
      const cost = computeSpanCost({
        attrs: {
          ...CLAUDE_CALL,
          "gen_ai.usage.cache_creation_1h.input_tokens": 17854,
          "langwatch.model.inputCostPerToken": 0,
          "langwatch.model.outputCostPerToken": 0,
          "langwatch.model.cacheReadCostPerToken": 0.0000005,
          "langwatch.model.cacheCreation1hCostPerToken": 0.00001,
        },
        promptTokens: 2,
        completionTokens: 210,
      });

      expect(cost).toBeCloseTo(18443 * 0.0000005 + 17854 * 0.00001, 10);
    });

    /** @scenario "Each cache write bucket is priced at its own rate" */
    it("uses the override's hour-long rate when it sets one", () => {
      const cost = computeSpanCost({
        attrs: {
          ...CLAUDE_CALL,
          "gen_ai.usage.cache_creation_1h.input_tokens": 17854,
          "langwatch.model.inputCostPerToken": 0.000001,
          "langwatch.model.outputCostPerToken": 0.000002,
          "langwatch.model.cacheCreationCostPerToken": 0.000003,
          "langwatch.model.cacheCreation1hCostPerToken": 0.000004,
        },
        promptTokens: 2,
        completionTokens: 210,
      });

      expect(cost).toBeCloseTo(
        2 * 0.000001 + 210 * 0.000002 + 18443 * 0.000001 + 17854 * 0.000004,
        10,
      );
    });
  });
});

describe("computeSpanCost for a variable-price router", () => {
  describe("given a span naming a router and its token usage", () => {
    /** @scenario A router span on a trace is never costed below zero */
    it.each(["nvidia/switchyard", "typesafe/jev-router", "openrouter/auto"])(
      "never costs %s below zero",
      (model) => {
        const result = computeSpanCost({
          attrs: {},
          model,
          promptTokens: 1000,
          completionTokens: 500,
        });
        expect(result).toBeGreaterThanOrEqual(0);
      },
    );
  });
});
