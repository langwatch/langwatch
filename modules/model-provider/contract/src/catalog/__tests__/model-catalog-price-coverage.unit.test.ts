/**
 * Price coverage guard. A model the gateway can route must not be able to produce a confident
 * zero-dollar bill. Three separate faults do that, and all three look identical from the
 * product: the request is metered, the spend row settles, and the amount is zero. 1. Missing.
 */
import { describe, expect, it } from "vitest";

import { computeCost, findMatchingModelCost } from "../../model-cost.ts";
import type { ModelCostRate } from "../../model-provider.ts";
import {
  baseModelCatalog,
  llmModels,
  overlayModelCatalog,
  overlayOverriddenModelIds,
} from "../model-catalog.ts";
import type { LLMModelEntry } from "../model-catalog.types.ts";
import {
  catalogCostRatesOf,
  getStaticModelCostRates,
  isVariablePriceRouter,
} from "../static-model-costs.ts";

const getStaticModelCosts = getStaticModelCostRates;

/** The fallback cascade, under the name this guard has always used. */
const matchModelCostWithFallbacks = (model: string, costs: readonly ModelCostRate[]) =>
  findMatchingModelCost(model, costs)[0];

const baseModels = baseModelCatalog.models;
const overlayModels = overlayModelCatalog.models;

/**
 * Models the catalog prices at zero on purpose. Codex bills the user's ChatGPT plan. Every
 * `openrouter/` id is a router rather than a model: the price comes from whichever model it
 * picks.
 */
const PRICED_ELSEWHERE = [/^openai_codex\//, /^openrouter\//];

/**
 * Models known to have no usable rate, each with the reason. This is debt, not permission.
 * Removing a line is the goal; adding one needs the reason written down.
 */
const KNOWN_UNPRICED: Record<string, string> = {
  "gemini/lyria-3-clip-preview":
    "Music generation billed per 30-second clip at $0.04. Both upstream sources report zero per token and the catalog has no per-clip unit.",
  "gemini/lyria-3-pro-preview":
    "Music generation billed per song at $0.08, same missing per-clip unit.",
  "stealth/space-bunny-alpha":
    "Anonymous preview model offered free of charge upstream, so zero per token is its real rate.",
};

const isPricedElsewhere = (modelId: string) =>
  PRICED_ELSEWHERE.some((pattern) => pattern.test(modelId)) ||
  isVariablePriceRouter(llmModels.models[modelId]?.pricing);

/** One unit of every quantity the cost path can price. */
const ONE_OF_EVERYTHING = {
  inputTokens: 1,
  outputTokens: 1,
  cacheReadTokens: 1,
  cacheCreationTokens: 1,
  cacheCreation1hTokens: 1,
  inputAudioTokens: 1,
  outputAudioTokens: 1,
  inputCharacters: 1,
  audioSeconds: 1,
  inputImageTokens: 1,
  outputImageTokens: 1,
  webSearchRequests: 1,
};

/** The unit an entry's rates bill in, from the rate fields it carries. */
const TOKEN_RATE_FIELDS: readonly Exclude<keyof NonNullable<LLMModelEntry["pricing"]>, "tiers">[] =
  [
    "inputCostPerToken",
    "outputCostPerToken",
    "audioCostPerToken",
    "audioOutputCostPerToken",
    "imageCostPerToken",
    "imageOutputCostPerToken",
    "inputCacheReadPerToken",
    "inputCacheWritePerToken",
    "inputCacheWrite1hPerToken",
  ];

function pricedUnits(entry: LLMModelEntry): Set<string> {
  const p: Partial<NonNullable<LLMModelEntry["pricing"]>> = entry.pricing ?? {};
  const units = new Set<string>();
  const pricesTokens = TOKEN_RATE_FIELDS.some((field) => (p[field] ?? 0) > 0);
  if (pricesTokens) {
    units.add("token");
  }
  if ((p.inputCostPerCharacter ?? 0) > 0) units.add("character");
  if ((p.inputCostPerSecond ?? 0) > 0) units.add("second");
  return units;
}

/**
 * The unit each audio model reports usage in, from the vendor's own price
 * page. Transcription reports either a duration or tokens, never both, and
 * which one is a property of the model, not of the endpoint.
 */
const BILLING_UNITS: Record<string, "token" | "character" | "second"> = {
  "openai/whisper-1": "second",
  "openai/gpt-transcribe": "second",
  "openai/gpt-4o-transcribe": "token",
  "openai/gpt-4o-mini-transcribe": "token",
  "openai/tts-1": "character",
  "openai/tts-1-hd": "character",
};

/**
 * Unit mismatches with a fix already in flight, each with where it is fixed. A line here is a
 * promise to remove it. The honesty test below fails once the entry is corrected, so the
 * baseline cannot outlive the defect.
 */
const KNOWN_UNIT_MISMATCH: Record<string, string> = {};

/**
 * Whether some call to the model costs something: also one with a web search or a long prompt,
 * so a new model that has only such a rate does not stop the weekly price update.
 */
function hasUsableRate(entry: LLMModelEntry): boolean {
  const { tiers = [], webSearchCostPerQuery = 0 } = entry.pricing;
  const hasTierRate = tiers.some(({ promptTokensAbove: _above, ...rates }) =>
    Object.values(rates).some((rate) => (rate ?? 0) > 0),
  );
  return pricedUnits(entry).size > 0 || webSearchCostPerQuery > 0 || hasTierRate;
}

const catalogEntries = Object.entries(llmModels.models);

/**
 * Models that bill nothing and are not on the known-unpriced list. A listed model that gained a
 * price is good news and never counts: the weekly sync names it in its report.
 */
function findUnexpectedUnpriced(models: Record<string, LLMModelEntry>): string[] {
  return Object.entries(models)
    .filter(([id]) => !isPricedElsewhere(id) && !(id in KNOWN_UNPRICED))
    .filter(([, entry]) => !hasUsableRate(entry))
    .map(([id]) => id)
    .toSorted();
}

const withPricing = (id: string, pricing: LLMModelEntry["pricing"]): LLMModelEntry => ({
  ...llmModels.models["openai/gpt-5"]!,
  id,
  pricing,
});

function findZeroRatedModels(models: Record<string, LLMModelEntry>): string[] {
  const costs = catalogCostRatesOf(models);
  const zeroRated: string[] = [];
  for (const id of Object.keys(models)) {
    if (isPricedElsewhere(id) || id in KNOWN_UNPRICED) continue;

    const matched = matchModelCostWithFallbacks(id, costs);
    if (!matched) {
      zeroRated.push(`${id} (no cost rule matched)`);
      continue;
    }
    const cost = computeCost({ rate: matched, ...ONE_OF_EVERYTHING }) ?? 0;
    const longPromptCost =
      computeCost({
        rate: matched,
        ...ONE_OF_EVERYTHING,
        promptTokensForTier: Number.MAX_SAFE_INTEGER,
      }) ?? 0;
    if (cost <= 0 && longPromptCost <= 0) {
      zeroRated.push(`${id} (matched ${matched.model}, rated ${cost})`);
    }
  }
  return zeroRated;
}

function findMisroutedAudioModels(costs: readonly ModelCostRate[]): string[] {
  const misrouted: string[] = [];
  for (const [id, entry] of catalogEntries) {
    if (entry.mode !== "audio") continue;
    const matched = matchModelCostWithFallbacks(id, costs);
    if (matched?.model !== id) {
      misrouted.push(`${id} -> ${matched?.model ?? "no match"}`);
    }
  }
  return misrouted;
}

function findUnitMismatches(): string[] {
  const wrong: string[] = [];
  for (const [id, unit] of Object.entries(BILLING_UNITS)) {
    if (id in KNOWN_UNIT_MISMATCH) continue;
    const entry = llmModels.models[id];
    if (!entry) continue; // covered by the coverage tests above
    const units = pricedUnits(entry);
    if (!units.has(unit)) {
      wrong.push(`${id} prices ${[...units].join("+") || "nothing"}, bills ${unit}`);
    }
  }
  return wrong;
}

/** Rates that price some calls to a model, but not its ordinary tokens. */
const PARTIAL_RATES: [kind: string, rate: Partial<LLMModelEntry["pricing"]>][] = [
  ["web search", { webSearchCostPerQuery: 0.01 }],
  ["long prompt", { tiers: [{ promptTokensAbove: 200_000, inputCostPerToken: 2e-6 }] }],
];

describe("catalog price coverage", () => {
  describe("given the merged model catalog", () => {
    it("loads a catalog worth checking", () => {
      expect(catalogEntries.length).toBeGreaterThan(100);
    });

    describe("when a model carries no rate at all", () => {
      it("finds none outside the known-unpriced list", () => {
        expect(
          findUnexpectedUnpriced(llmModels.models),
          "A model with no rate bills every request at zero dollars and the spend row still settles. " +
            "Add the rate, or add the id to KNOWN_UNPRICED with the reason.",
        ).toEqual([]);
      });

      /** @scenario "A known unpriced model that gains a price does not fail the price check" */
      it("accepts a model on the known-unpriced list that gained a price", () => {
        const priced = { inputCostPerToken: 1e-6, outputCostPerToken: 2e-6 };
        const gained = Object.keys(KNOWN_UNPRICED).map((id) => [id, withPricing(id, priced)]);

        expect(
          findUnexpectedUnpriced({ ...llmModels.models, ...Object.fromEntries(gained) }),
        ).toEqual([]);
      });

      /** @scenario "A model without a price that nobody listed still fails the price check" */
      it.each([
        ["a committed model that lost its price", "openai/gpt-5"],
        ["a new model without one", "acme/new-model"],
      ])("still finds %s", (_kind, id) => {
        const unpriced = withPricing(id, { inputCostPerToken: 0, outputCostPerToken: 0 });

        expect(findUnexpectedUnpriced({ ...llmModels.models, [id]: unpriced })).toEqual([id]);
      });

      /** @scenario "A new model with only a web search or long prompt rate is added" */
      it.each(PARTIAL_RATES)("accepts a model with only a %s rate", (_kind, rate) => {
        const id = "acme/new-model";
        const models = {
          [id]: withPricing(id, { inputCostPerToken: 0, outputCostPerToken: 0, ...rate }),
        };

        expect(findUnexpectedUnpriced(models)).toEqual([]);
        expect(findZeroRatedModels(models)).toEqual([]);
      });
    });

    describe("when every billable quantity is one", () => {
      it("rates a cost above zero for every priced model", () => {
        const zeroRated = findZeroRatedModels(llmModels.models);

        expect(
          zeroRated,
          "These models rate zero even when every billable quantity is one, so a real request bills nothing.",
        ).toEqual([]);
      });
    });
  });

  describe("given every entry in the merged catalog", () => {
    describe("when its priced units are counted", () => {
      /** @scenario "The committed catalogue prices every model in one unit" */
      it("finds no entry priced in more than one unit", () => {
        const multiUnit = catalogEntries
          .filter(([, entry]) => pricedUnits(entry).size > 1)
          .map(([id, entry]) => `${id} prices ${[...pricedUnits(entry)].join("+")}`);
        expect(
          multiUnit,
          "A span reporting tokens and a duration would be charged twice. Keep the token rates.",
        ).toEqual([]);
      });
    });
  });

  describe("given an audio model, which bills in more than one unit", () => {
    describe("when the cost matcher picks its rule", () => {
      it("picks that model's own rule, not a shorter prefix", () => {
        // `openai/gpt-4o-transcribe` prefix-matches `openai/gpt-4o` unless it
        // has its own entry, which is how a transcription request came to be
        // priced with chat token rates.
        const misrouted = findMisroutedAudioModels(getStaticModelCosts());

        expect(
          misrouted,
          "An audio model matched to another model's rule is billed in that model's units.",
        ).toEqual([]);
      });
    });

    describe("when its rate is compared with the unit the vendor bills", () => {
      it("prices a unit the model can actually report", () => {
        // Transcription that bills per second needs a duration; transcription
        // that bills per token needs tokens. An entry carrying only the unit
        // the API does not return rates every request at zero, and still
        // looks like a complete entry.
        const wrong = findUnitMismatches();
        expect(
          wrong,
          "A rate in the wrong unit rates every request at zero. Fix the rate, or add the id to KNOWN_UNIT_MISMATCH with where the fix lands.",
        ).toEqual([]);
      });

      it("still finds every id the known-mismatch list claims", () => {
        // Once an entry is corrected its line must go, or the baseline becomes
        // a place where the next mismatch hides.
        const stillWrong = Object.keys(KNOWN_UNIT_MISMATCH).filter((id) => {
          const entry = llmModels.models[id];
          const unit = BILLING_UNITS[id];
          if (!entry || !unit) return true;
          return !pricedUnits(entry).has(unit);
        });
        expect(
          stillWrong.toSorted(),
          "An entry in KNOWN_UNIT_MISMATCH now prices the right unit. Delete its line.",
        ).toEqual(Object.keys(KNOWN_UNIT_MISMATCH).toSorted());
      });
    });
  });
});

describe("overlay precedence", () => {
  describe("given an overlay entry whose id the base catalog also carries", () => {
    describe("when the catalog is merged", () => {
      it("puts the hand-written entry in force", () => {
        // The overlay is the correction lane. When it loses to the base file
        // it cannot correct a wrong generated rate, which is the whole reason
        // it exists.
        for (const id of overlayOverriddenModelIds) {
          expect(
            llmModels.models[id]?.pricing,
            `overlay entry ${id} is not the one in force`,
          ).toEqual(overlayModels[id]?.pricing);
        }
      });
    });
  });

  describe("given gpt-audio-mini, whose generated audio rate is its text rate", () => {
    describe("when the catalog is merged", () => {
      it("prices audio input at the published rate, not the text rate", () => {
        // One upstream source reports this model's audio input rate as its text rate, sixteen
        // times under the published price. The overlay corrects it, which only works while the
        // overlay wins the merge. The cost layer does not price audio tokens yet;
        // langwatch#7021 adds that, and derives the output rate from the input rate asserted
        // here.
        const entry = llmModels.models["openai/gpt-audio-mini"];
        expect(entry).toBeDefined();
        expect(entry!.pricing.audioCostPerToken).toBe(1e-5);
        expect(entry!.pricing.inputCostPerToken).toBe(6e-7);
      });
    });
  });

  // Everything above reads the merged catalog object. That is not the thing
  // that bills. `getStaticModelCosts` builds the cost registry, and if it
  // were ever pointed at the generated file instead of the merged catalog,
  // every assertion above would still pass while billing quietly stopped
  // honouring the overlay. These two pin the wiring itself.
  describe("given the cost registry the runtime bills from", () => {
    describe("when a model exists only in the overlay", () => {
      it("still reaches the registry, at the overlay's rates", () => {
        // Such a model was delisted from the generated catalog while still
        // reachable through the gateway. Without the overlay its id would
        // prefix-match a shorter one and bill at that model's rates.
        const overlayOnly = Object.keys(overlayModels).filter((id) => !(id in baseModels));
        expect(
          overlayOnly,
          "expected at least one overlay-only model to test the wiring with",
        ).not.toEqual([]);

        const costs = getStaticModelCosts();
        for (const id of overlayOnly) {
          if (isPricedElsewhere(id)) continue;
          const matched = matchModelCostWithFallbacks(id, costs);
          expect(
            matched?.model,
            `${id} exists only in the overlay and the cost registry resolved it to ${matched?.model ?? "nothing"}, so the overlay is not reaching billing`,
          ).toBe(id);
          // Resolving to the right id is not the same as carrying the right
          // rates: a rule can take the overlay's name and stale numbers.
          expect(
            matched?.inputCostPerToken,
            `${id} resolved to its own rule but not at the overlay's input rate`,
          ).toBe(overlayModels[id]?.pricing.inputCostPerToken ?? 0);
          expect(
            matched?.outputCostPerToken,
            `${id} resolved to its own rule but not at the overlay's output rate`,
          ).toBe(overlayModels[id]?.pricing.outputCostPerToken ?? 0);
        }
      });
    });

    describe("when the overlay overrides a generated entry", () => {
      it("bills the overlay's rate, not the generated one", () => {
        // Note on reach: today's only override, gpt-audio-mini, corrects `audioCostPerToken`,
        // and the cost registry does not carry that field, so the token-rate assertions below
        // cannot tell the two sources apart for it. Precedence itself is caught by the
        // catalog-level test above. These bite the moment an override corrects a token rate,
        // which is the common case.
        const costs = getStaticModelCosts();
        for (const id of overlayOverriddenModelIds) {
          if (isPricedElsewhere(id)) continue;
          const matched = matchModelCostWithFallbacks(id, costs);
          expect(matched?.model, `${id} did not resolve to its own rule`).toBe(id);
          expect(
            matched?.inputCostPerToken,
            `${id} bills the generated input rate rather than the overlay's`,
          ).toBe(overlayModels[id]?.pricing.inputCostPerToken ?? 0);
          expect(
            matched?.outputCostPerToken,
            `${id} bills the generated output rate rather than the overlay's`,
          ).toBe(overlayModels[id]?.pricing.outputCostPerToken ?? 0);
        }
      });
    });
  });
});
