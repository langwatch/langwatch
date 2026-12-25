import { describe, expect, it } from "vitest";

import { findModelById, servedModelIdOf } from "../catalog/model-catalog.ts";
import { getStaticModelCostRates, deriveCacheWrite1hRate } from "../catalog/static-model-costs.ts";
import {
  computeCost as estimateCostUnderOneRate,
  customRateAttributesOf,
  estimateModelCost,
  findMatchingModelCost,
  findMatchingOwnCostRule,
  isModelCostUnpriced,
  normalizeBedrockModelId,
  normalizeModelName,
} from "../model-cost.ts";
import type { ModelCostRate } from "../model-provider.ts";

/**
 * The catalogue's own rates, under the name this suite has always used.
 */
const getStaticModelCosts = getStaticModelCostRates;

/** The fallback cascade, under the name this suite has always used. */
const matchModelCostWithFallbacks = (model: string, costs: readonly ModelCostRate[]) =>
  findMatchingModelCost(model, costs)[0];

/** A model's catalogue pricing, read rather than pinned: the weekly sync may change it. */
const pricingOf = (id: string) => findModelById(id)[0]!.pricing;

/**
 * Prices one invocation, defaulting every quantity the caller did not name.
 */
const estimateCost = (input: {
  llmModelCost: ModelCostRate;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheCreationTokens?: number;
  cacheCreation1hTokens?: number;
  inputAudioTokens?: number;
  outputAudioTokens?: number;
  inputCharacters?: number;
  audioSeconds?: number;
}): number | undefined =>
  estimateCostUnderOneRate({
    rate: input.llmModelCost,
    inputTokens: input.inputTokens ?? 0,
    outputTokens: input.outputTokens ?? 0,
    cacheReadTokens: input.cacheReadTokens ?? 0,
    cacheCreationTokens: input.cacheCreationTokens ?? 0,
    cacheCreation1hTokens: input.cacheCreation1hTokens ?? 0,
    inputAudioTokens: input.inputAudioTokens ?? 0,
    outputAudioTokens: input.outputAudioTokens ?? 0,
    ...(input.inputCharacters === undefined ? {} : { inputCharacters: input.inputCharacters }),
    ...(input.audioSeconds === undefined ? {} : { audioSeconds: input.audioSeconds }),
  });

const fakeModelCosts: ModelCostRate[] = [
  {
    model: "openai/gpt-4o",
    regex: "^(openai\\/)?gpt-4o$",
    inputCostPerToken: 0.0000025,
    outputCostPerToken: 0.00001,
  },
  {
    model: "anthropic/claude-opus-4.5",
    regex: "^(anthropic\\/)?claude-opus-4[.-]5$",
    inputCostPerToken: 0.000005,
    outputCostPerToken: 0.000025,
  },
  {
    model: "deepseek/deepseek-v3.2",
    regex: "^(deepseek\\/)?deepseek-v3[.-]2$",
    inputCostPerToken: 0.00000025,
    outputCostPerToken: 0.00000038,
  },
  {
    model: "minimax/minimax-m2.1",
    regex: "^(minimax\\/)?minimax-m2[.-]1$",
    inputCostPerToken: 0.000001,
    outputCostPerToken: 0.000001,
  },
];

describe("estimateCost", () => {
  const opusWithCache: ModelCostRate = {
    model: "anthropic/claude-opus-4-7",
    regex: "^(anthropic\\/)?claude-opus-4[.-]7$",
    inputCostPerToken: 0.00003,
    outputCostPerToken: 0.00015,
    cacheReadCostPerToken: 0.000003,
    cacheCreationCostPerToken: 0.0000375,
  };

  describe("when only input and output tokens are given", () => {
    it("prices input and output at their respective rates", () => {
      expect(
        estimateCost({
          llmModelCost: opusWithCache,
          inputTokens: 1000,
          outputTokens: 100,
        }),
      ).toBeCloseTo(1000 * 0.00003 + 100 * 0.00015, 10);
    });
  });

  describe("when cache read and write tokens are given", () => {
    it("prices each bucket at its own rate, on top of the non-cached input", () => {
      const cost = estimateCost({
        llmModelCost: opusWithCache,
        inputTokens: 510,
        outputTokens: 12,
        cacheReadTokens: 37127,
        cacheCreationTokens: 14,
      });
      expect(cost).toBeCloseTo(
        510 * 0.00003 + 12 * 0.00015 + 37127 * 0.000003 + 14 * 0.0000375,
        10,
      );
    });

    it("costs a mostly-cached follow-up far below pricing the cache reads as full input", () => {
      const cacheAware = estimateCost({
        llmModelCost: opusWithCache,
        inputTokens: 510,
        outputTokens: 12,
        cacheReadTokens: 37127,
        cacheCreationTokens: 14,
      })!;
      const asIfFullInput = estimateCost({
        llmModelCost: opusWithCache,
        inputTokens: 510 + 37127 + 14,
        outputTokens: 12,
      })!;
      expect(cacheAware).toBeLessThan(asIfFullInput);
    });
  });

  describe("when a cache rate is missing", () => {
    it("falls back to the input rate so cached tokens are never free", () => {
      const noCacheRates: ModelCostRate = {
        model: "x/y",
        regex: "^x\\/y$",
        inputCostPerToken: 0.00001,
        outputCostPerToken: 0.00002,
      };
      expect(
        estimateCost({
          llmModelCost: noCacheRates,
          inputTokens: 100,
          cacheReadTokens: 50,
          cacheCreationTokens: 10,
        }),
      ).toBeCloseTo((100 + 50 + 10) * 0.00001, 10);
    });
  });

  describe("when audio tokens are given", () => {
    const realtime: ModelCostRate = {
      model: "openai/gpt-realtime",
      regex: "^(openai\\/)?gpt-realtime",
      inputCostPerToken: 0.000004,
      outputCostPerToken: 0.000016,
      inputAudioCostPerToken: 0.000032,
      outputAudioCostPerToken: 0.000064,
    };

    it("prices input audio at the audio rate, not the text rate", () => {
      expect(
        estimateCost({
          llmModelCost: realtime,
          inputTokens: 200,
          inputAudioTokens: 800,
        }),
      ).toBeCloseTo(200 * 0.000004 + 800 * 0.000032, 10);
    });

    it("prices output audio at its own rate", () => {
      expect(
        estimateCost({
          llmModelCost: realtime,
          outputTokens: 50,
          outputAudioTokens: 250,
        }),
      ).toBeCloseTo(50 * 0.000016 + 250 * 0.000064, 10);
    });

    it("prices a split exactly like the flat total when the model declares no audio rate", () => {
      const noAudioRates: ModelCostRate = {
        model: "x/y",
        regex: "^x\\/y$",
        inputCostPerToken: 0.00001,
        outputCostPerToken: 0.00002,
      };
      const flat = estimateCost({
        llmModelCost: noAudioRates,
        inputTokens: 1000,
        outputTokens: 300,
      });
      const split = estimateCost({
        llmModelCost: noAudioRates,
        inputTokens: 200,
        inputAudioTokens: 800,
        outputTokens: 50,
        outputAudioTokens: 250,
      });
      expect(split).toBe(flat);
    });

    it("counts an audio-only rate as a priced model", () => {
      expect(
        estimateCost({
          llmModelCost: {
            model: "audio/only",
            regex: "^audio\\/only$",
            inputAudioCostPerToken: 0.000032,
          },
          inputAudioTokens: 800,
        }),
      ).toBeCloseTo(800 * 0.000032, 10);
    });
  });

  describe("when characters, seconds and tokens all arrive together", () => {
    const mixed: ModelCostRate = {
      model: "mixed/model",
      regex: "^mixed\\/model$",
      inputCostPerToken: 0.000004,
      outputCostPerToken: 0.000016,
      inputCostPerCharacter: 0.000015,
      inputCostPerSecond: 0.0001,
    };

    /** @scenario "A span with tokens and a duration is charged for its tokens only" */
    it("charges the tokens only, never the characters or seconds on top", () => {
      expect(
        estimateCost({
          llmModelCost: mixed,
          inputTokens: 100,
          outputTokens: 20,
          inputCharacters: 4000,
          audioSeconds: 30,
        }),
      ).toBeCloseTo(100 * 0.000004 + 20 * 0.000016, 10);
    });

    it("charges characters over seconds when the rate has no token rate", () => {
      const noTokens: ModelCostRate = {
        model: "speech/model",
        regex: "^speech\\/model$",
        inputCostPerCharacter: 0.000015,
        inputCostPerSecond: 0.0001,
      };
      expect(
        estimateCost({ llmModelCost: noTokens, inputCharacters: 4000, audioSeconds: 30 }),
      ).toBeCloseTo(4000 * 0.000015, 10);
    });

    it("charges seconds when seconds are the only unit priced", () => {
      const perSecond: ModelCostRate = {
        model: "whisper/model",
        regex: "^whisper\\/model$",
        inputCostPerSecond: 0.0001,
      };
      expect(
        estimateCost({ llmModelCost: perSecond, inputTokens: 100, audioSeconds: 30 }),
      ).toBeCloseTo(30 * 0.0001, 10);
    });
  });

  describe("when the model has no rates at all", () => {
    it("returns undefined", () => {
      expect(
        estimateCost({
          llmModelCost: { model: "z", regex: "^z$" },
          inputTokens: 100,
          cacheReadTokens: 50,
        }),
      ).toBeUndefined();
    });
  });
});

describe("normalizeModelName", () => {
  describe("when given uppercase letters", () => {
    it("converts to lowercase", () => {
      expect(normalizeModelName("GPT-4O")).toBe("gpt-4o");
    });

    it("converts mixed-case vendor prefix to lowercase", () => {
      expect(normalizeModelName("OpenAI/GPT-4O")).toBe("openai/gpt-4o");
    });
  });

  describe("when given vendor aliases", () => {
    it("normalizes deepseek-ai/ to deepseek/", () => {
      expect(normalizeModelName("deepseek-ai/deepseek-v3.2")).toBe("deepseek/deepseek-v3.2");
    });

    it("normalizes minimaxai/ to minimax/", () => {
      expect(normalizeModelName("minimaxai/minimax-m2.1")).toBe("minimax/minimax-m2.1");
    });

    it("normalizes zai-org/ to z-ai/", () => {
      expect(normalizeModelName("zai-org/glm-4.7")).toBe("z-ai/glm-4.7");
    });

    it("normalizes zhipu-ai/ to z-ai/", () => {
      expect(normalizeModelName("zhipu-ai/glm-4.7")).toBe("z-ai/glm-4.7");
    });
  });

  describe("when given quantization suffixes", () => {
    it("strips -fp8 suffix", () => {
      expect(normalizeModelName("gpt-4o-fp8")).toBe("gpt-4o");
    });

    it("strips -gptq suffix", () => {
      expect(normalizeModelName("gpt-4o-gptq")).toBe("gpt-4o");
    });

    it("strips -awq suffix", () => {
      expect(normalizeModelName("gpt-4o-awq")).toBe("gpt-4o");
    });

    it("strips -gguf suffix", () => {
      expect(normalizeModelName("gpt-4o-gguf")).toBe("gpt-4o");
    });

    it("strips -int4 suffix", () => {
      expect(normalizeModelName("gpt-4o-int4")).toBe("gpt-4o");
    });

    it("strips -int8 suffix", () => {
      expect(normalizeModelName("gpt-4o-int8")).toBe("gpt-4o");
    });

    /** @scenario A self-hosted NVFP4 build of GLM-5.3 is priced as GLM-5.3 */
    it("strips -nvfp4 suffix", () => {
      expect(normalizeModelName("Inferact/GLM-5.3-NVFP4")).toBe("inferact/glm-5.3");
    });
  });

  describe("when given a normal model name", () => {
    it("returns it lowercase without changes", () => {
      expect(normalizeModelName("openai/gpt-4o")).toBe("openai/gpt-4o");
    });
  });
});

describe("normalizeBedrockModelId", () => {
  describe("when given a regional Bedrock model id", () => {
    it("strips the region and converts vendor-dot to vendor-slash", () => {
      expect(normalizeBedrockModelId("eu.anthropic.claude-sonnet-4-6")).toBe(
        "anthropic/claude-sonnet-4-6",
      );
    });
  });

  describe("when given a versioned Bedrock model id", () => {
    it("strips the revision marker and version suffix", () => {
      expect(normalizeBedrockModelId("us.anthropic.claude-haiku-4-5-20251001-v1:0")).toBe(
        "anthropic/claude-haiku-4-5-20251001",
      );
    });
  });

  describe("when given a litellm-style bedrock/ prefixed id (@regression)", () => {
    it("strips the bedrock/ envelope along with the region", () => {
      expect(normalizeBedrockModelId("bedrock/eu.anthropic.claude-sonnet-4-6")).toBe(
        "anthropic/claude-sonnet-4-6",
      );
    });

    it("strips the bedrock/ envelope on versioned ids", () => {
      expect(normalizeBedrockModelId("bedrock/us.anthropic.claude-haiku-4-5-20251001-v1:0")).toBe(
        "anthropic/claude-haiku-4-5-20251001",
      );
    });

    it("strips the bedrock/ envelope when no region prefix is present", () => {
      expect(normalizeBedrockModelId("bedrock/anthropic.claude-sonnet-4-6")).toBe(
        "anthropic/claude-sonnet-4-6",
      );
    });
  });

  describe("when given a non-Bedrock model id", () => {
    it("leaves a vendor-slash model untouched", () => {
      expect(normalizeBedrockModelId("openai/gpt-4o")).toBe("openai/gpt-4o");
    });

    it("leaves a bare model name untouched", () => {
      expect(normalizeBedrockModelId("gpt-4o")).toBe("gpt-4o");
    });
  });
});

describe("matchModelCostWithFallbacks", () => {
  describe("when model name matches exactly", () => {
    it("finds cost for model name without vendor prefix", () => {
      expect(matchModelCostWithFallbacks("gpt-4o", fakeModelCosts)?.model).toBe("openai/gpt-4o");
    });

    it("finds cost for model name with vendor prefix", () => {
      expect(matchModelCostWithFallbacks("openai/gpt-4o", fakeModelCosts)?.model).toBe(
        "openai/gpt-4o",
      );
    });
  });

  describe("when the provider carries a subtype", () => {
    const prefixOnlyCosts: ModelCostRate[] = [
      {
        model: "custom/foo-model",
        regex: "^custom\\/foo-model$",
        inputCostPerToken: 0.000001,
        outputCostPerToken: 0.000002,
      },
    ];

    it("matches the rate stated for the provider without its subtype", () => {
      expect(matchModelCostWithFallbacks("custom.eu/foo-model", prefixOnlyCosts)?.model).toBe(
        "custom/foo-model",
      );
    });

    it("finds nothing when the stripped name matches no rate either", () => {
      expect(matchModelCostWithFallbacks("other.eu/foo-model", prefixOnlyCosts)).toBeUndefined();
    });
  });

  describe("when model name uses uppercase letters", () => {
    it("normalizes to lowercase before matching", () => {
      expect(matchModelCostWithFallbacks("GPT-4O", fakeModelCosts)?.model).toBe("openai/gpt-4o");
    });

    it("normalizes mixed-case vendor prefix to lowercase", () => {
      expect(matchModelCostWithFallbacks("OpenAI/GPT-4O", fakeModelCosts)?.model).toBe(
        "openai/gpt-4o",
      );
    });
  });

  describe("when model name uses dot or hyphen in version numbers", () => {
    it("matches claude-opus-4.5 with a dot", () => {
      expect(matchModelCostWithFallbacks("claude-opus-4.5", fakeModelCosts)?.model).toBe(
        "anthropic/claude-opus-4.5",
      );
    });

    it("matches claude-opus-4-5 with a hyphen (interchangeable with dot)", () => {
      expect(matchModelCostWithFallbacks("claude-opus-4-5", fakeModelCosts)?.model).toBe(
        "anthropic/claude-opus-4.5",
      );
    });

    it("matches minimax-m2.1 with a dot", () => {
      expect(matchModelCostWithFallbacks("minimax-m2.1", fakeModelCosts)?.model).toBe(
        "minimax/minimax-m2.1",
      );
    });

    it("matches minimax-m2-1 with a hyphen", () => {
      expect(matchModelCostWithFallbacks("minimax-m2-1", fakeModelCosts)?.model).toBe(
        "minimax/minimax-m2.1",
      );
    });
  });

  describe("when model name has an extra vendor prefix from a proxy", () => {
    it("strips one prefix level and retries", () => {
      expect(matchModelCostWithFallbacks("together_ai/gpt-4o", fakeModelCosts)?.model).toBe(
        "openai/gpt-4o",
      );
    });

    it("strips multiple prefix levels for multi-segment names", () => {
      expect(matchModelCostWithFallbacks("together_ai/openai/gpt-4o", fakeModelCosts)?.model).toBe(
        "openai/gpt-4o",
      );
    });
  });

  describe("when model name uses a known vendor alias", () => {
    it("normalizes deepseek-ai/ to deepseek/ before matching", () => {
      expect(matchModelCostWithFallbacks("deepseek-ai/deepseek-v3.2", fakeModelCosts)?.model).toBe(
        "deepseek/deepseek-v3.2",
      );
    });

    it("normalizes minimaxai/ to minimax/ before matching", () => {
      expect(matchModelCostWithFallbacks("minimaxai/minimax-m2.1", fakeModelCosts)?.model).toBe(
        "minimax/minimax-m2.1",
      );
    });
  });

  describe("when model name has a quantization suffix", () => {
    it("strips -fp8 suffix before matching", () => {
      expect(matchModelCostWithFallbacks("gpt-4o-fp8", fakeModelCosts)?.model).toBe(
        "openai/gpt-4o",
      );
    });

    it("strips -gptq suffix before matching", () => {
      expect(matchModelCostWithFallbacks("gpt-4o-gptq", fakeModelCosts)?.model).toBe(
        "openai/gpt-4o",
      );
    });

    it("strips -awq suffix before matching", () => {
      expect(matchModelCostWithFallbacks("gpt-4o-awq", fakeModelCosts)?.model).toBe(
        "openai/gpt-4o",
      );
    });
  });

  describe("when model name has a -turbo suffix", () => {
    it("does NOT strip -turbo (turbo is a distinct SKU with its own pricing)", () => {
      expect(matchModelCostWithFallbacks("gpt-4o-turbo", fakeModelCosts)).toBeUndefined();
    });
  });

  describe("when model name has no match", () => {
    it("returns undefined for an unknown model", () => {
      expect(matchModelCostWithFallbacks("made-up-model-xyz", fakeModelCosts)).toBeUndefined();
    });

    it("returns undefined for an empty string", () => {
      expect(matchModelCostWithFallbacks("", fakeModelCosts)).toBeUndefined();
    });
  });

  describe("when model costs list is empty", () => {
    it("returns undefined", () => {
      expect(matchModelCostWithFallbacks("gpt-4o", [])).toBeUndefined();
    });
  });

  describe("given real model costs from the registry", () => {
    const realCosts = getStaticModelCosts();

    it("matches real openai/gpt-4o entry by bare model name", () => {
      expect(matchModelCostWithFallbacks("gpt-4o", realCosts)?.model).toBe("openai/gpt-4o");
    });

    it("matches real anthropic/claude-opus-4-5 entry by dotted version", () => {
      expect(matchModelCostWithFallbacks("claude-opus-4.5", realCosts)?.model).toBe(
        "anthropic/claude-opus-4-5",
      );
    });

    it("matches real anthropic/claude-opus-4-6 entry by dotted version", () => {
      expect(matchModelCostWithFallbacks("claude-opus-4.6", realCosts)?.model).toBe(
        "anthropic/claude-opus-4-6",
      );
    });

    it("matches real deepseek/deepseek-v3.2 via deepseek-ai/ alias", () => {
      expect(matchModelCostWithFallbacks("deepseek-ai/deepseek-v3.2", realCosts)?.model).toBe(
        "deepseek/deepseek-v3.2",
      );
    });

    it("matches real minimax/minimax-m2.1 via minimaxai/ alias", () => {
      expect(matchModelCostWithFallbacks("minimaxai/minimax-m2.1", realCosts)?.model).toBe(
        "minimax/minimax-m2.1",
      );
    });

    /** @scenario A self-hosted NVFP4 build of GLM-5.3 is priced as GLM-5.3 */
    it("matches a self-hosted NVFP4 build of GLM-5.3 to z-ai/glm-5.3", () => {
      expect(matchModelCostWithFallbacks("Inferact/GLM-5.3-NVFP4", realCosts)?.model).toBe(
        "z-ai/glm-5.3",
      );
    });

    it("matches the bare claude-mythos-5-2 id Claude Code reports to its own entry", () => {
      expect(matchModelCostWithFallbacks("claude-mythos-5-2", realCosts)?.model).toBe(
        "anthropic/claude-mythos-5-2",
      );
    });

    /** @scenario A bare Claude Mythos id from a coding agent trace is priced */
    it("prices claude-mythos-5-2 input, output and both cache directions", () => {
      const rate = matchModelCostWithFallbacks("claude-mythos-5-2", realCosts);
      expect(rate).toBeDefined();
      const cost = estimateCost({
        llmModelCost: rate!,
        inputTokens: 1_000_000,
        outputTokens: 1_000_000,
        cacheReadTokens: 1_000_000,
        cacheCreationTokens: 2_000_000,
        cacheCreation1hTokens: 1_000_000,
      });
      // The 1h writes are part of the cache-creation total: 1M at 5 minutes, 1M at 1 hour.
      expect(cost).toBeCloseTo(8 + 40 + 0.2 + 10 + 16, 6);
    });

    it.each([
      ["claude-mythos-5-1", "anthropic/claude-mythos-5-1"],
      ["claude-mythos-5", "anthropic/claude-mythos-5"],
      ["claude-fable-5-2", "anthropic/claude-fable-5-2"],
      ["claude-opus-5-5", "anthropic/claude-opus-5-5"],
      ["claude-sonnet-5-5", "anthropic/claude-sonnet-5-5"],
      ["claude-haiku-5-5", "anthropic/claude-haiku-5-5"],
    ])("matches the bare %s id to %s", (bare, expected) => {
      expect(matchModelCostWithFallbacks(bare, realCosts)?.model).toBe(expected);
    });

    describe.each(["claude-opus-5-6", "claude-sonnet-5-6"])("when %s is called", (id) => {
      /** @scenario Every way a Claude 5.6 id is written gets the 5.6 price */
      it.each([
        ["bare", id],
        ["provider-prefixed", `anthropic/${id}`],
        ["dotted", id.replace("5-6", "5.6")],
        ["dotted and provider-prefixed", `anthropic/${id.replace("5-6", "5.6")}`],
        ["dated", `${id}-20261221`],
        ["1M context", `${id}[1m]`],
        ["Vertex", `vertex_ai/${id}`],
        ["Bedrock", `global.anthropic.${id}`],
        ["Bedrock, provider-prefixed", `bedrock/us.anthropic.${id}`],
        ["batch", `${id}:batch`],
        ["batch, provider-prefixed", `anthropic/${id}:batch`],
      ])("matches the %s id to its own entry", (_form, called) => {
        expect(matchModelCostWithFallbacks(called, realCosts)?.model).toBe(`anthropic/${id}`);
      });
    });

    /** @scenario A Claude 5.6 call with cached tokens is priced at its own catalogue rates */
    it.each(["claude-opus-5-6", "claude-sonnet-5-6"])(
      "prices a %s call with cached tokens",
      (id) => {
        const cost = estimateCost({
          llmModelCost: matchModelCostWithFallbacks(id, realCosts)!,
          inputTokens: 10_000,
          outputTokens: 2_000,
          cacheReadTokens: 200_000,
          cacheCreationTokens: 12_000,
          cacheCreation1hTokens: 4_000,
        });
        const rates = pricingOf(`anthropic/${id}`);
        const expected =
          10_000 * rates.inputCostPerToken +
          2_000 * rates.outputCostPerToken +
          200_000 * rates.inputCacheReadPerToken! +
          8_000 * rates.inputCacheWritePerToken! +
          4_000 * rates.inputCacheWrite1hPerToken!;
        expect(cost).toBeGreaterThan(0);
        expect(cost).toBeCloseTo(expected, 9);
      },
    );

    /** @scenario The Claude 5.6 batch entries cost less than the standard ones */
    it.each(["anthropic/claude-opus-5-6", "anthropic/claude-sonnet-5-6"])(
      "lists every token rate of the batch entry of %s below the standard one",
      (id) => {
        const standard = pricingOf(id);
        const batch = pricingOf(`${id}:batch`);
        for (const field of [
          "inputCostPerToken",
          "outputCostPerToken",
          "inputCacheReadPerToken",
          "inputCacheWritePerToken",
          "inputCacheWrite1hPerToken",
        ] as const) {
          expect(batch[field], field).toBeGreaterThan(0);
          expect(batch[field], field).toBeLessThan(standard[field]!);
        }
      },
    );
  });

  describe("when model id comes from Bedrock (@regression)", () => {
    const realCosts = getStaticModelCosts();

    /** @scenario A bare regional Bedrock model id keeps resolving registry pricing */
    it("matches eu.anthropic.claude-sonnet-4-6 to anthropic/claude-sonnet-4-6", () => {
      expect(matchModelCostWithFallbacks("eu.anthropic.claude-sonnet-4-6", realCosts)?.model).toBe(
        "anthropic/claude-sonnet-4-6",
      );
    });

    /** @scenario A bedrock/-prefixed regional model id resolves registry pricing */
    it("matches bedrock/eu.anthropic.claude-sonnet-4-6 to anthropic/claude-sonnet-4-6", () => {
      expect(
        matchModelCostWithFallbacks("bedrock/eu.anthropic.claude-sonnet-4-6", realCosts)?.model,
      ).toBe("anthropic/claude-sonnet-4-6");
    });

    /** @scenario A bedrock/-prefixed versioned model id resolves registry pricing */
    it("matches bedrock/us.anthropic.claude-haiku-4-5-20251001-v1:0 to anthropic/claude-haiku-4-5", () => {
      expect(
        matchModelCostWithFallbacks(
          "bedrock/us.anthropic.claude-haiku-4-5-20251001-v1:0",
          realCosts,
        )?.model,
      ).toBe("anthropic/claude-haiku-4-5");
    });

    /** @scenario A custom cost regex written against the bedrock/-prefixed spelling still wins */
    it("prefers a custom cost regex anchored on the bedrock/ spelling over the registry", () => {
      const customCost: ModelCostRate = {
        model: "bedrock/eu.anthropic.claude-sonnet-4-6",
        regex: "^bedrock\\/eu\\.anthropic\\.claude-sonnet-4-6$",
        inputCostPerToken: 0.000003,
        outputCostPerToken: 0.000015,
      };
      expect(
        matchModelCostWithFallbacks("bedrock/eu.anthropic.claude-sonnet-4-6", [
          customCost,
          ...realCosts,
        ])?.model,
      ).toBe("bedrock/eu.anthropic.claude-sonnet-4-6");
    });
  });

  describe("when the model is a Bedrock ARN (@regression)", () => {
    const realCosts = getStaticModelCosts();
    const profileArn =
      "arn:aws:bedrock:us-east-1:123456789012:inference-profile/us.anthropic.claude-opus-5-6-v1:0";

    /** @scenario A Bedrock ARN that names a model costs the same as its plain id */
    it.each([
      [profileArn, "us.anthropic.claude-opus-5-6-v1:0"],
      [`bedrock/${profileArn}`, "us.anthropic.claude-opus-5-6-v1:0"],
      [
        "arn:aws:bedrock:us-east-1::foundation-model/anthropic.claude-sonnet-4-5-20250929-v1:0",
        "anthropic.claude-sonnet-4-5-20250929-v1:0",
      ],
      [
        "arn:aws-us-gov:bedrock:us-gov-west-1::foundation-model/anthropic.claude-sonnet-4-5-20250929-v1:0",
        "anthropic.claude-sonnet-4-5-20250929-v1:0",
      ],
      [
        "arn:aws-cn:bedrock:cn-north-1:123456789012:inference-profile/apac.anthropic.claude-sonnet-4-5-20250929-v1:0",
        "apac.anthropic.claude-sonnet-4-5-20250929-v1:0",
      ],
    ])("prices %s as %s", (arn, plain) => {
      const priceOf = (model: string) =>
        estimateModelCost(
          { attrs: {}, model, promptTokens: 10_000, completionTokens: 2_000 },
          realCosts,
        );
      expect(matchModelCostWithFallbacks(plain, realCosts)).toBeDefined();
      expect(matchModelCostWithFallbacks(arn, realCosts)?.model).toBe(
        matchModelCostWithFallbacks(plain, realCosts)?.model,
      );
      expect(priceOf(arn)).toBeGreaterThan(0);
      expect(priceOf(arn)).toBe(priceOf(plain));
    });

    /** @scenario A Bedrock ARN that names no model has no price */
    it.each([
      "arn:aws:bedrock:us-east-1:123456789012:application-inference-profile/a1b2c3d4e5f6",
      "bedrock/arn:aws:bedrock:us-east-1:123456789012:application-inference-profile/claude-opus-5-6",
      "arn:aws:bedrock:us-east-1:123456789012:provisioned-model/claude-sonnet-4-5",
      "arn:aws:bedrock:us-east-1:123456789012:custom-model/anthropic.claude-sonnet-4-5-20250929-v1:0/abc",
      "arn:aws:bedrock:us-east-1:123456789012:imported-model/claude-sonnet-4-5",
    ])("finds no price for %s and counts its usage as unpriced", (arn) => {
      expect(findMatchingModelCost(arn, realCosts)).toEqual([]);
      expect(
        isModelCostUnpriced({
          input: { attrs: {}, model: arn, promptTokens: 10_000, completionTokens: 2_000 },
          staticCosts: realCosts,
        }),
      ).toBe(true);
    });

    /** @scenario A custom cost rule written on the full ARN still wins */
    it("prefers a custom cost regex anchored on the full ARN over the registry", () => {
      const customCost: ModelCostRate = {
        model: profileArn,
        regex: `^${profileArn.replace(/[.:/]/g, "\\$&")}$`,
        inputCostPerToken: 0.000001,
        outputCostPerToken: 0.000002,
      };
      expect(matchModelCostWithFallbacks(profileArn, [...realCosts, customCost])?.model).toBe(
        profileArn,
      );
      const opaque = "arn:aws:bedrock:us-east-1:123456789012:application-inference-profile/a1b2";
      const opaqueCost: ModelCostRate = {
        ...customCost,
        model: opaque,
        regex: "application-inference-profile/a1b2$",
      };
      expect(matchModelCostWithFallbacks(opaque, [...realCosts, opaqueCost])?.model).toBe(opaque);
    });

    /** @scenario A custom cost rule written on the full ARN still wins */
    it.each([
      profileArn,
      "arn:aws:bedrock:us-east-1:123456789012:application-inference-profile/a1b2",
    ])("lets a rule anchored on %s win when the span adds the bedrock/ prefix", (arn) => {
      const rule: ModelCostRate = {
        model: arn,
        regex: `^${arn.replace(/[.:/]/g, "\\$&")}$`,
        inputCostPerToken: 0.000001,
        outputCostPerToken: 0.000002,
      };
      expect(matchModelCostWithFallbacks(`bedrock/${arn}`, [...realCosts, rule])?.model).toBe(arn);
    });

    /** @scenario A project's own cost rule on the last part of an ARN still matches */
    it("lets a project's own rule on the profile id price an application profile ARN", () => {
      const arn =
        "arn:aws:bedrock:us-east-1:123456789012:application-inference-profile/a1b2c3d4e5f6";
      const rule: ModelCostRate = {
        model: "ACME profile",
        regex: "^a1b2c3d4e5f6$",
        inputCostPerToken: 0.000001,
        outputCostPerToken: 0.000002,
      };
      for (const model of [arn, `bedrock/${arn}`]) {
        expect(customRateAttributesOf({ model, rates: [rule] })).toEqual({
          "langwatch.model.inputCostPerToken": 0.000001,
          "langwatch.model.outputCostPerToken": 0.000002,
        });
      }
      const provisioned =
        "arn:aws:bedrock:us-east-1:123456789012:provisioned-model/claude-sonnet-4-5";
      expect(findMatchingModelCost(provisioned, realCosts)).toEqual([]);
    });

    /** @scenario A project's own cost rule on the last part of an ARN still matches */
    it("walks at most eight parts of a span's model name, however many slashes it holds", () => {
      const rule: ModelCostRate = { model: "ACME", regex: "^target$", inputCostPerToken: 0.000001 };
      const arn = "arn:aws:bedrock:us-east-1:123456789012:application-inference-profile";
      expect(findMatchingOwnCostRule(`${arn}/${"x/".repeat(6)}target`, [rule])[0]?.model).toBe(
        "ACME",
      );
      expect(findMatchingOwnCostRule(`${arn}/${"x/".repeat(7)}target`, [rule])).toEqual([]);
      expect(findMatchingModelCost(`${"x/".repeat(8)}target`, [rule])).toEqual([]);
      const huge = `${arn}/${"x/".repeat(100_000)}target`;
      expect(findMatchingOwnCostRule(huge, [...realCosts, rule])).toEqual([]);
    });

    /** @scenario A Bedrock ARN that names a model reads that model's catalogue entry */
    it("reads the catalogue entry of the model an inference profile ARN names", () => {
      expect(servedModelIdOf(`bedrock/${profileArn}`)).toBe(
        servedModelIdOf("bedrock/us.anthropic.claude-opus-5-6-v1:0"),
      );
      expect(servedModelIdOf(`bedrock/${profileArn}`)).not.toBe(`bedrock/${profileArn}`);
    });
  });

  describe("when the model belongs to the codex account provider (@regression)", () => {
    const realCosts = getStaticModelCosts();

    /** @scenario A codex-prefixed model id prices from the underlying OpenAI entry */
    it("matches openai_codex/gpt-5.6-terra to openai/gpt-5.6-terra", () => {
      expect(matchModelCostWithFallbacks("openai_codex/gpt-5.6-terra", realCosts)?.model).toBe(
        "openai/gpt-5.6-terra",
      );
    });

    /** @scenario The bare model id behind the codex provider prices from the OpenAI entry */
    it("matches the bare gpt-5.6-terra the gateway reports to openai/gpt-5.6-terra", () => {
      const matched = matchModelCostWithFallbacks("gpt-5.6-terra", realCosts);
      expect(matched?.model).toBe("openai/gpt-5.6-terra");
      expect(matched?.inputCostPerToken ?? 0).toBeGreaterThan(0);
      expect(matched?.outputCostPerToken ?? 0).toBeGreaterThan(0);
    });

    it("keeps every codex catalog entry out of the cost registry", () => {
      expect(realCosts.filter((entry) => entry.model.startsWith("openai_codex/"))).toEqual([]);
    });
  });

  describe("when a custom regex expects original casing", () => {
    const caseSensitiveCosts: ModelCostRate[] = [
      {
        model: "custom/MyModel-V2",
        regex: "^MyModel-V2$",
        inputCostPerToken: 0.001,
        outputCostPerToken: 0.002,
      },
      ...fakeModelCosts,
    ];

    it("matches raw model string before normalizing", () => {
      expect(matchModelCostWithFallbacks("MyModel-V2", caseSensitiveCosts)?.model).toBe(
        "custom/MyModel-V2",
      );
    });

    it("still falls back to normalized matching for lowercase input", () => {
      expect(matchModelCostWithFallbacks("gpt-4o", caseSensitiveCosts)?.model).toBe(
        "openai/gpt-4o",
      );
    });

    it("falls back to normalized matching when raw does not match", () => {
      expect(matchModelCostWithFallbacks("GPT-4O", caseSensitiveCosts)?.model).toBe(
        "openai/gpt-4o",
      );
    });
  });
});

describe("estimateCost", () => {
  const fullPricing: ModelCostRate = {
    model: "openai/gpt-4o",
    regex: "^(openai\\/)?gpt-4o$",
    inputCostPerToken: 0.0000025,
    outputCostPerToken: 0.00001,
  };

  const noPricing: ModelCostRate = {
    model: "unknown/model",
    regex: "^unknown$",
  };

  describe("when model has full pricing", () => {
    it("calculates cost from both input and output tokens", () => {
      expect(
        estimateCost({
          llmModelCost: fullPricing,
          inputTokens: 1000,
          outputTokens: 500,
        }),
      ).toBeCloseTo(0.0075, 6);
    });

    it("returns 0 when both token counts are 0", () => {
      expect(
        estimateCost({
          llmModelCost: fullPricing,
          inputTokens: 0,
          outputTokens: 0,
        }),
      ).toBe(0);
    });

    it("treats undefined token counts as 0", () => {
      expect(estimateCost({ llmModelCost: fullPricing })).toBe(0);
    });
  });

  describe("when model has no pricing", () => {
    it("returns undefined", () => {
      expect(
        estimateCost({
          llmModelCost: noPricing,
          inputTokens: 1000,
          outputTokens: 500,
        }),
      ).toBeUndefined();
    });
  });
});

/**
 * Anthropic bills a prompt-cache write by how long the entry lives: a short-lived one at 1.25x
 * the input rate, an hour-long one at 2x. An emitter that knows the split reports the hour-long
 * portion; the rest, and every emitter that reports no split at all, prices short-lived.
 */
describe("cache write TTL pricing", () => {
  const model = {
    model: "anthropic/claude-opus-5",
    regex: "",
    inputCostPerToken: 0.000005,
    outputCostPerToken: 0.000025,
    cacheReadCostPerToken: 0.0000005,
    cacheCreationCostPerToken: 0.00000625,
    cacheCreation1hCostPerToken: 0.00001,
  };

  describe("given a call reporting how long its cache entry lives", () => {
    describe("when the cost is estimated", () => {
      /** @scenario "Each cache write bucket is priced at its own rate" */
      it("prices the hour-long portion at the hour-long rate", () => {
        expect(
          estimateCost({
            llmModelCost: model,
            cacheCreationTokens: 17854,
            cacheCreation1hTokens: 17854,
          }),
        ).toBeCloseTo(17854 * 0.00001, 10);
      });

      /** @scenario "Each cache write bucket is priced at its own rate" */
      it("prices a mixed write at both rates", () => {
        expect(
          estimateCost({
            llmModelCost: model,
            cacheCreationTokens: 1000,
            cacheCreation1hTokens: 400,
          }),
        ).toBeCloseTo(400 * 0.00001 + 600 * 0.00000625, 10);
      });

      /** @scenario "Each cache write bucket is priced at its own rate" */
      it("prices the hour-long portion when no total came with it", () => {
        expect(estimateCost({ llmModelCost: model, cacheCreation1hTokens: 400 })).toBeCloseTo(
          400 * 0.00001,
          10,
        );
      });

      /** @scenario "Each cache write bucket is priced at its own rate" */
      it("never charges below zero when the parts exceed the whole", () => {
        expect(
          estimateCost({
            llmModelCost: model,
            cacheCreationTokens: 100,
            cacheCreation1hTokens: 400,
          }),
        ).toBeCloseTo(400 * 0.00001, 10);
      });
    });
  });

  describe("given a call that does not report how long its cache entry lives", () => {
    describe("when the cost is estimated", () => {
      /** @scenario "A call that does not say how long its cache lives is priced as before" */
      it("prices every write at the short-lived rate", () => {
        expect(estimateCost({ llmModelCost: model, cacheCreationTokens: 17854 })).toBeCloseTo(
          17854 * 0.00000625,
          10,
        );
      });
    });
  });

  describe("given a model with only one cache write rate", () => {
    describe("when the cost is estimated", () => {
      /** @scenario "A model with no hour-long rate prices every write the same" */
      it("prices an hour-long write at that one rate", () => {
        const { cacheCreation1hCostPerToken: _omitted, ...oneRate } = model;
        expect(
          estimateCost({
            llmModelCost: oneRate,
            cacheCreationTokens: 1000,
            cacheCreation1hTokens: 1000,
          }),
        ).toBeCloseTo(1000 * 0.00000625, 10);
      });

      /** @scenario "A model with no hour-long rate prices every write the same" */
      it("falls back to the input rate when it has no cache write rate at all", () => {
        expect(
          estimateCost({
            llmModelCost: {
              model: "x",
              regex: "",
              inputCostPerToken: 0.000005,
              outputCostPerToken: 0.000025,
            },
            cacheCreation1hTokens: 1000,
          }),
        ).toBeCloseTo(1000 * 0.000005, 10);
      });
    });
  });
});

describe("deriveCacheWrite1hRate", () => {
  const ANTHROPIC = "anthropic/claude-opus-5";

  describe("given the catalog carries its own hour-long price", () => {
    /** @scenario "A catalog that learns the real rate overrides the derived one" */
    it("uses the catalog price rather than deriving one", () => {
      expect(
        deriveCacheWrite1hRate(ANTHROPIC, {
          inputCostPerToken: 0.000005,
          inputCacheWritePerToken: 0.00000625,
          inputCacheWrite1hPerToken: 0.000009,
        }),
      ).toBe(0.000009);
    });

    /** @scenario "A catalog that learns the real rate overrides the derived one" */
    it("uses it for a provider that would otherwise get nothing", () => {
      expect(
        deriveCacheWrite1hRate("openai/gpt-5", {
          inputCostPerToken: 0.000001,
          inputCacheWritePerToken: 0.00000125,
          inputCacheWrite1hPerToken: 0.000002,
        }),
      ).toBe(0.000002);
    });
  });

  describe("given the catalog carries no hour-long price", () => {
    /** @scenario "An hour-long cache write rate is derived for Anthropic models" */
    it("derives twice the input rate for an Anthropic model", () => {
      expect(
        deriveCacheWrite1hRate(ANTHROPIC, {
          inputCostPerToken: 0.000005,
          inputCacheWritePerToken: 0.00000625,
        }),
      ).toBe(0.00001);
    });

    /** @scenario "An hour-long cache write rate is derived for Anthropic models" */
    it("derives it for a tilde-prefixed Anthropic alias", () => {
      expect(
        deriveCacheWrite1hRate("~anthropic/claude-opus-5-latest", {
          inputCostPerToken: 0.000005,
          inputCacheWritePerToken: 0.00000625,
        }),
      ).toBe(0.00001);
    });

    /** @scenario "An hour-long cache write rate is derived for Anthropic models" */
    it("derives nothing for another provider", () => {
      expect(
        deriveCacheWrite1hRate("openai/gpt-5", {
          inputCostPerToken: 0.000001,
          inputCacheWritePerToken: 0.00000125,
        }),
      ).toBeUndefined();
    });

    /** @scenario "An hour-long cache write rate is derived for Anthropic models" */
    it("derives nothing for a model that is not cache-priced at all", () => {
      expect(deriveCacheWrite1hRate(ANTHROPIC, { inputCostPerToken: 0.000005 })).toBeUndefined();
    });
  });
});

describe("computeCost web search pricing", () => {
  /** @scenario "the cost arithmetic prices each web search call" */
  it("adds each web search call at the per-query rate to the token cost", () => {
    const cost = estimateCostUnderOneRate({
      rate: {
        model: "test/search",
        regex: "^test/search$",
        inputCostPerToken: 1e-6,
        outputCostPerToken: 2e-6,
        webSearchCostPerQuery: 0.01,
      },
      inputTokens: 100,
      outputTokens: 50,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      cacheCreation1hTokens: 0,
      inputAudioTokens: 0,
      outputAudioTokens: 0,
      webSearchRequests: 2,
    });
    expect(cost).toBeCloseTo(100 * 1e-6 + 50 * 2e-6 + 2 * 0.01, 12);
  });
});
