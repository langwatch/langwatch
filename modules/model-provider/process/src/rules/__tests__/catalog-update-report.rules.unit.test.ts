import { describe, expect, it } from "vitest";

import type { CatalogUpdate } from "../catalog-safe-update.rules.ts";
import { renderCatalogUpdateMarkdown } from "../catalog-update-report.rules.ts";

describe("renderCatalogUpdateMarkdown", () => {
  const empty: CatalogUpdate = {
    added: [],
    removed: [],
    leftOut: [],
    nowPriced: [],
    newRates: [],
    unitChanges: [],
    droppedTierRates: [],
    kept: [],
    held: [],
    moved: [],
    outdatedPins: [],
  };

  /** @scenario "The report lists each kind of change once" */
  it("counts everything and gives each kind one section", () => {
    const markdown = renderCatalogUpdateMarkdown({
      added: ["qwen/qwen4", "qwen/qwen5"],
      removed: [
        { modelId: "mistralai/devstral-2512", isInOverlay: true },
        { modelId: "doubleword/old", isInOverlay: false },
      ],
      leftOut: [
        { modelId: "gemini/lyria-4", pricedAs: undefined },
        { modelId: "gemini/gemini-4-song", pricedAs: "gemini/gemini-4" },
      ],
      nowPriced: ["gemini/lyria-3-pro-preview"],
      newRates: [
        { modelId: "openai/gpt-5", field: "audioCostPerToken", rate: 3.2e-5 },
        {
          modelId: "openai/gpt-5",
          field: "outputCostPerToken",
          promptTokensAbove: 200_000,
          rate: 1.5e-5,
        },
      ],
      unitChanges: [
        {
          modelId: "openai/whisper-1",
          previous: { inputCostPerToken: 0, outputCostPerToken: 0, inputCostPerSecond: 1e-4 },
          upstream: {
            inputCostPerToken: 2.5e-6,
            outputCostPerToken: 1e-5,
            tiers: [{ promptTokensAbove: 200_000, inputCostPerToken: 5e-6 }],
          },
        },
      ],
      droppedTierRates: [
        {
          modelId: "xai/grok-4.7",
          field: "inputCostPerToken",
          promptTokensAbove: 200_000,
          rate: 4e-6,
        },
      ],
      kept: [
        {
          modelId: "openai/gpt-5",
          field: "webSearchCostPerQuery",
          previous: 0.01,
          upstream: undefined,
        },
        {
          modelId: "openai/gpt-5",
          field: "inputCacheWrite1hPerToken",
          promptTokensAbove: 200_000,
          previous: 1.2e-5,
          upstream: undefined,
        },
        {
          modelId: "z-ai/glm-5",
          field: "inputCacheReadPerToken",
          previous: 5e-7,
          upstream: undefined,
          aboveInputPrice: 3e-7,
        },
      ],
      held: [
        { modelId: "openai/gpt-7", field: "inputCostPerToken", previous: 1e-6, upstream: 3e-6 },
      ],
      moved: [
        { modelId: "z-ai/glm-5", field: "outputCostPerToken", previous: 5e-7, upstream: 1.84e-7 },
      ],
      outdatedPins: [],
    });

    expect(markdown).toBe(`## Catalog update

Added 2, removed 2, left out 2. Models with a price kept: 2, held: 1, moved a lot: 1. Token prices are per million tokens.

### Billing unit changed: the old price stays until a person acts (1)

This turns auto-merge off. If the vendor's price page confirms the new unit, replace the old price with the new one in \`model-catalog.json\`.

- \`openai/whisper-1\`: old price input $0.0001 per second; new price input $2.5 per million tokens, output $10 per million tokens, input above 200000 tokens $5 per million tokens

### Left out: new, but no usable price (2)

- \`gemini/lyria-4\`: until it has a price, its calls have no cost
- \`gemini/gemini-4-song\`: until it has a price, its calls are priced as \`gemini/gemini-4\`

### Now has a price (1)

If one of these is on a list of known unpriced models, its line there can go.

- \`gemini/lyria-3-pro-preview\`

### New rates on models that already had a price (1)

- \`openai/gpt-5\`: audio $32, output above 200000 tokens $15

### Kept: the source stopped sending this price (2)

- \`openai/gpt-5\`: web search $0.01 per query, input cache write 1h above 200000 tokens $12
- \`z-ai/glm-5\`: input cache read $0.5

### Long prompt prices taken away: litellm decides them and no longer has them (1)

- \`xai/grok-4.7\`: input above 200000 tokens $4

### Odd: a kept cache read price above the input price (1)

The old price stays. Check the vendor's price page and correct it in \`model-catalog.json\`.

- \`z-ai/glm-5\`: input cache read $0.5 is above input $0.3

### Held at the old price: more than doubled or halved (1)

If the vendor's price page confirms a move, set the new price in \`model-catalog.json\`.

- \`openai/gpt-7\`: input $1 → $3

### Big moves that went through (1)

- \`z-ai/glm-5\`: output $0.5 → $0.184

### Removed (2)

- \`mistralai/devstral-2512\`: the overlay still prices it
- \`doubleword/old\``);
  });

  it("leaves out the sections with nothing in them", () => {
    expect(renderCatalogUpdateMarkdown(empty)).not.toContain("###");
  });

  /** @scenario "The report names a pinned model that is missing or behind a newer one" */
  it("lists each outdated pin and says a person must move it", () => {
    const markdown = renderCatalogUpdateMarkdown({
      ...empty,
      outdatedPins: [
        {
          provider: "anthropic",
          variant: "main",
          pinned: "anthropic/claude-opus-5-5",
          status: "behind",
          newest: "anthropic/claude-opus-5-6",
        },
        {
          provider: "gemini",
          variant: "fast",
          pinned: "gemini/gemini-3.5-flash-lite",
          status: "missing",
        },
      ],
    });

    expect(markdown).toContain(`### Outdated pins: a person must move these (2)

The sync never moves a pin. Some wait on purpose: read the comment on \`MODEL_PINS\` in \`model-tiers.ts\` before you change one there.

- \`anthropic/claude-opus-5-5\` (anthropic main): \`anthropic/claude-opus-5-6\` is newer
- \`gemini/gemini-3.5-flash-lite\` (gemini fast): missing from the catalog`);
  });

  /** @scenario "A very long list in the report is cut" */
  it("cuts a long section and says how many more there are", () => {
    const kept = Array.from({ length: 45 }, (_, index) => ({
      modelId: `openai/model-${index}`,
      field: "webSearchCostPerQuery",
      previous: 0.01,
      upstream: undefined,
    }));
    const markdown = renderCatalogUpdateMarkdown({ ...empty, kept });

    expect(markdown).toContain("(45)");
    expect(markdown).toContain("openai/model-39`");
    expect(markdown).not.toContain("openai/model-40`");
    expect(markdown).toContain("- and 5 more, listed in the job log");
  });
});
