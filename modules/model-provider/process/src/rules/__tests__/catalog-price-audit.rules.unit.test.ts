import type { LLMModelEntry, LLMModelPricing } from "@langwatch/model-provider-contract";
import { describe, expect, it } from "vitest";

import {
  auditCatalog,
  blockingFindings,
  findMultiUnitModels,
  findUnpricedModels,
  isPricedElsewhere,
  pricedUnits,
  renderAuditMarkdown,
  withoutAcceptedFindings,
  type AuditBaseline,
} from "../catalog-price-audit.rules.ts";

function model(id: string, pricing: Partial<LLMModelPricing>): LLMModelEntry {
  return {
    id,
    name: id,
    provider: id.split("/")[0]!,
    pricing: { inputCostPerToken: 0, outputCostPerToken: 0, ...pricing },
    contextLength: 0,
    maxCompletionTokens: null,
    supportedParameters: [],
    defaultParameters: null,
    modality: "text->text",
    mode: "chat",
    supportsImageInput: false,
    supportsAudioInput: false,
    supportsImageOutput: false,
    supportsAudioOutput: false,
  };
}

const price = (p: Partial<LLMModelPricing>): LLMModelPricing => ({
  inputCostPerToken: 0,
  outputCostPerToken: 0,
  ...p,
});

describe("pricedUnits", () => {
  it("groups rate fields by the unit they bill in", () => {
    expect(pricedUnits(price({ inputCostPerToken: 1e-6 }))).toEqual(["token"]);
    expect(pricedUnits(price({ audioCostPerToken: 1e-5 }))).toEqual(["token"]);
    expect(pricedUnits(price({ inputCostPerCharacter: 1e-5 }))).toEqual(["character"]);
    expect(pricedUnits(price({ inputCostPerSecond: 1e-4 }))).toEqual(["second"]);
    expect(pricedUnits(price({}))).toEqual([]);
  });
});

describe("findUnpricedModels", () => {
  it("finds models that would bill every request at zero", () => {
    const models = {
      "openai/gpt-5": model("openai/gpt-5", { inputCostPerToken: 1e-6 }),
      "openai/tts-1": model("openai/tts-1", { inputCostPerCharacter: 1.5e-5 }),
      "openai/gpt-4o-transcribe": model("openai/gpt-4o-transcribe", {}),
    };
    expect(findUnpricedModels(models)).toEqual(["openai/gpt-4o-transcribe"]);
  });

  it("allows the models priced somewhere other than the catalog", () => {
    const models = {
      "openai_codex/gpt-5.6-sol": model("openai_codex/gpt-5.6-sol", {}),
      "openrouter/auto": model("openrouter/auto", {}),
      "openrouter/free": model("openrouter/free", {}),
    };
    expect(findUnpricedModels(models)).toEqual([]);
    expect(isPricedElsewhere("openrouter/auto")).toBe(true);
    expect(isPricedElsewhere("openai/gpt-4o-transcribe")).toBe(false);
  });

  it("allows a router under a vendor prefix, which OpenRouter prices at -1", () => {
    const models = {
      "nvidia/switchyard": model("nvidia/switchyard", {
        inputCostPerToken: -1,
        outputCostPerToken: -1,
      }),
      "typesafe/jev-router": model("typesafe/jev-router", {
        inputCostPerToken: -1,
        outputCostPerToken: -1,
      }),
    };
    expect(findUnpricedModels(models)).toEqual([]);
  });

  it("counts a cache-only rate as priced", () => {
    const models = {
      "anthropic/cached": model("anthropic/cached", { inputCacheReadPerToken: 5e-8 }),
    };
    expect(findUnpricedModels(models)).toEqual([]);
  });
});

describe("auditCatalog", () => {
  it("reports an entry priced in a unit the vendor does not bill", () => {
    const overlay = {
      "openai/gpt-4o-transcribe": model("openai/gpt-4o-transcribe", { inputCostPerSecond: 1e-4 }),
    };
    const upstream = {
      litellm: {
        "openai/gpt-4o-transcribe": price({ inputCostPerToken: 2.5e-6, outputCostPerToken: 1e-5 }),
      },
    };
    const report = auditCatalog({ overlay, generated: {}, upstream });
    expect(report.unitMismatch).toEqual([
      {
        modelId: "openai/gpt-4o-transcribe",
        origin: "overlay",
        catalogUnits: ["second"],
        upstreamUnits: ["token"],
        source: "litellm",
      },
    ]);
  });

  it("stays quiet when the units overlap", () => {
    const overlay = {
      "openai/whisper-1": model("openai/whisper-1", { inputCostPerSecond: 1e-4 }),
    };
    const upstream = { litellm: { "openai/whisper-1": price({ inputCostPerSecond: 1e-4 }) } };
    const report = auditCatalog({ overlay, generated: {}, upstream });
    expect(report.unitMismatch).toEqual([]);
    expect(report.drift).toEqual([]);
  });

  it("reports a hand-written rate that disagrees with upstream", () => {
    const overlay = {
      "elevenlabs/eleven_multilingual_v2": model("elevenlabs/eleven_multilingual_v2", {
        inputCostPerCharacter: 0.0001,
      }),
    };
    const upstream = {
      litellm: { "elevenlabs/eleven_multilingual_v2": price({ inputCostPerCharacter: 0.00018 }) },
    };
    const { drift } = auditCatalog({ overlay, generated: {}, upstream });
    expect(drift).toHaveLength(1);
    expect(drift[0]).toMatchObject({
      modelId: "elevenlabs/eleven_multilingual_v2",
      origin: "overlay",
      field: "inputCostPerCharacter",
      catalog: 0.0001,
      upstream: 0.00018,
      source: "litellm",
    });
    expect(drift[0]!.gap).toBeCloseTo(0.444, 3);
  });

  it("reports a generated rate the two sources disagree on", () => {
    const generated = {
      "openai/gpt-audio-mini": model("openai/gpt-audio-mini", {
        inputCostPerToken: 6e-7,
        audioCostPerToken: 6e-7,
      }),
    };
    const upstream = {
      litellm: {
        "openai/gpt-audio-mini": price({ inputCostPerToken: 6e-7, audioCostPerToken: 1e-5 }),
      },
    };
    const { crossSource } = auditCatalog({ overlay: {}, generated, upstream });
    expect(crossSource).toHaveLength(1);
    expect(crossSource[0]).toMatchObject({
      modelId: "openai/gpt-audio-mini",
      origin: "generated",
      field: "audioCostPerToken",
    });
    expect(crossSource[0]!.gap).toBeCloseTo(0.94, 2);
  });

  it("ignores a gap small enough to be rounding", () => {
    const generated = { "openai/gpt-5": model("openai/gpt-5", { inputCostPerToken: 1.0e-6 }) };
    const upstream = { litellm: { "openai/gpt-5": price({ inputCostPerToken: 1.02e-6 }) } };
    expect(auditCatalog({ overlay: {}, generated, upstream }).crossSource).toEqual([]);
  });

  it("lists overlay entries that override the generated catalog", () => {
    const overlay = {
      "openai/gpt-audio-mini": model("openai/gpt-audio-mini", { audioCostPerToken: 1e-5 }),
    };
    const generated = {
      "openai/gpt-audio-mini": model("openai/gpt-audio-mini", { audioCostPerToken: 6e-7 }),
    };
    const report = auditCatalog({ overlay, generated, upstream: {} });
    expect(report.overriding).toEqual(["openai/gpt-audio-mini"]);
  });
});

describe("blockingFindings", () => {
  const report = {
    unpriced: ["gemini/lyria-3-pro-preview", "openai/brand-new"],
    unitMismatch: [
      {
        modelId: "openai/gpt-4o-transcribe",
        origin: "overlay" as const,
        catalogUnits: ["second"],
        upstreamUnits: ["token"],
        source: "litellm",
      },
    ],
    unitChanges: [],
    multiUnit: [],
    drift: [
      {
        modelId: "elevenlabs/eleven_multilingual_v2",
        origin: "overlay" as const,
        field: "inputCostPerCharacter",
        catalog: 0.0001,
        upstream: 0.00018,
        gap: 0.44,
        source: "litellm",
      },
    ],
    crossSource: [
      {
        modelId: "openai/gpt-audio-mini",
        origin: "generated" as const,
        field: "audioCostPerToken",
        catalog: 6e-7,
        upstream: 1e-5,
        gap: 0.94,
        source: "litellm",
      },
    ],
    overriding: [],
    unrepresentable: [],
  };

  const baseline: AuditBaseline = {
    unpriced: { "gemini/lyria-3-pro-preview": "priced per song, no per-clip unit" },
    unitMismatch: { "openai/gpt-4o-transcribe": "corrected on another pull request" },
    disagreements: {
      "elevenlabs/eleven_multilingual_v2::inputCostPerCharacter": "upstream may be the stale side",
    },
  };

  it("blocks on nothing the baseline already carries", () => {
    expect(blockingFindings(report, baseline)).toEqual([]);
  });

  /** @scenario "A price in the wrong unit still blocks" */
  it("blocks on a wrong unit the baseline does not carry, and on nothing else", () => {
    expect(blockingFindings(report, {})).toEqual([
      "wrong unit: openai/gpt-4o-transcribe prices second, litellm bills token",
    ]);
  });

  /** @scenario "A changed billing unit always stops the weekly update" */
  it("blocks on a unit change without a second source, also when the baseline lists the model", () => {
    const id = "elevenlabs/scribe_v2";
    const previous = { inputCostPerToken: 0, outputCostPerToken: 0, inputCostPerSecond: 1e-4 };
    const audit = auditCatalog({
      overlay: {},
      generated: { [id]: model(id, previous) },
      upstream: {},
      unitChanges: [
        { modelId: id, previous, upstream: { inputCostPerToken: 1e-6, outputCostPerToken: 0 } },
      ],
    });
    const blocking = blockingFindings(audit, { unitMismatch: { [id]: "accepted" } });

    expect(blocking).toEqual([
      "unit change: elevenlabs/scribe_v2 keeps its price per second, the source now bills per token",
    ]);
    // The scheduled job reads these words as "a person is needed".
    expect(renderAuditMarkdown(audit, blocking)).toContain(
      "**1 new finding(s) need a decision before this merges.**",
    );
  });

  /** @scenario "A missing price and overlay drift are reported without blocking" */
  it("reports a missing price and overlay drift without blocking on them", () => {
    const reportOnly = { ...report, unitMismatch: [] };
    const blocking = blockingFindings(reportOnly, {});
    expect(blocking).toEqual([]);

    const markdown = renderAuditMarkdown(reportOnly, blocking);
    expect(markdown).toContain("`openai/brand-new`");
    expect(markdown).toContain("`elevenlabs/eleven_multilingual_v2` | inputCostPerCharacter");
    // The scheduled job reads these words as "a person is needed".
    expect(markdown).not.toContain("need a decision before this merges");
  });

  it("never blocks on a disagreement between the two sources", () => {
    const onlyCrossSource = { ...report, unitMismatch: [] };
    expect(blockingFindings(onlyCrossSource, {})).toEqual([]);
  });
});

describe("renderAuditMarkdown", () => {
  const empty = {
    unpriced: [],
    unitMismatch: [],
    unitChanges: [],
    multiUnit: [],
    drift: [],
    crossSource: [],
    overriding: [],
    unrepresentable: [],
  };

  it("says so plainly when there is nothing to report", () => {
    expect(renderAuditMarkdown(empty, [])).toContain("No new findings");
  });

  it("leads with the findings that need a decision", () => {
    const markdown = renderAuditMarkdown(
      {
        ...empty,
        unpriced: ["openai/brand-new"],
        multiUnit: [{ modelId: "openai/two-units", units: ["second", "token"] }],
        crossSource: [
          {
            modelId: "openai/gpt-audio-mini",
            origin: "generated",
            field: "audioCostPerToken",
            catalog: 6e-7,
            upstream: 1e-5,
            gap: 0.94,
            source: "litellm",
          },
        ],
      },
      ["two units: openai/two-units"],
    );
    expect(markdown).toContain("1 new finding(s) need a decision before this merges");
    expect(markdown).toContain("### No price (1)");
    expect(markdown).toContain("### The two price sources disagree (1)");
    expect(markdown).toContain("94%");
  });

  it("reports a held-back model without calling it a new finding", () => {
    const markdown = renderAuditMarkdown(
      {
        ...empty,
        unrepresentable: [{ id: "openai/gpt-realtime", fields: ["output_cost_per_audio_token"] }],
      },
      [],
    );
    expect(markdown).toContain("not expressible in the catalog (1)");
    expect(markdown).not.toContain("need a decision");
  });
});

describe("findUnpricedModels, image rates", () => {
  it("counts an image-token-only rate as priced", () => {
    // An image model can carry no text rates at all: it reads a prompt of
    // image tokens and answers with image tokens.
    const models = {
      "openai/gpt-image-1": {
        ...model("openai/gpt-image-1", { imageCostPerToken: 1e-5, imageOutputCostPerToken: 4e-5 }),
        mode: "image" as const,
      },
    };
    expect(findUnpricedModels(models)).toEqual([]);
  });
});

describe("auditCatalog, cache writes and overridden ids", () => {
  it("reports a cache-write rate the two sources disagree on", () => {
    const generated = {
      "openai/gpt-5.6-sol": model("openai/gpt-5.6-sol", {
        inputCostPerToken: 4e-6,
        inputCacheWritePerToken: 2.5e-6,
      }),
    };
    const upstream = {
      litellm: {
        "openai/gpt-5.6-sol": price({ inputCostPerToken: 4e-6, inputCacheWritePerToken: 5e-6 }),
      },
    };
    const { crossSource } = auditCatalog({ overlay: {}, generated, upstream });
    expect(crossSource).toHaveLength(1);
    expect(crossSource[0]).toMatchObject({
      modelId: "openai/gpt-5.6-sol",
      field: "inputCacheWritePerToken",
      catalog: 2.5e-6,
      upstream: 5e-6,
    });
  });

  it("does not report the generated rate of an id the overlay overrides", () => {
    // The overlay wins at load time, so the generated rate never bills. The
    // overlay's own rate is still checked, as drift.
    const overlay = {
      "openai/gpt-audio-mini": model("openai/gpt-audio-mini", { audioCostPerToken: 1e-5 }),
    };
    const generated = {
      "openai/gpt-audio-mini": model("openai/gpt-audio-mini", { audioCostPerToken: 6e-7 }),
    };
    const upstream = { litellm: { "openai/gpt-audio-mini": price({ audioCostPerToken: 1e-5 }) } };
    const report = auditCatalog({ overlay, generated, upstream });
    expect(report.crossSource).toEqual([]);
    expect(report.drift).toEqual([]);
    expect(report.overriding).toEqual(["openai/gpt-audio-mini"]);
  });
});

describe("withoutAcceptedFindings", () => {
  it("drops only the cross-source rows the baseline accepts", () => {
    const row = (modelId: string, field: string) => ({
      modelId,
      origin: "generated" as const,
      field,
      catalog: 4e-8,
      upstream: 2e-7,
      gap: 0.8,
      source: "litellm",
    });
    const report = {
      unpriced: [],
      unitMismatch: [],
      unitChanges: [],
      multiUnit: [],
      drift: [],
      crossSource: [
        row("inception/mercury-2.5", "inputCostPerToken"),
        row("inception/mercury-2.5", "outputCostPerToken"),
      ],
      overriding: [],
      unrepresentable: [],
    };
    const baseline: AuditBaseline = {
      disagreements: { "inception/mercury-2.5::inputCostPerToken": "vendor page confirms" },
    };
    expect(withoutAcceptedFindings(report, baseline).crossSource.map((d) => d.field)).toEqual([
      "outputCostPerToken",
    ]);
    expect(withoutAcceptedFindings(report, {}).crossSource).toHaveLength(2);
  });

  it("drops the missing prices and overlay drift the baseline accepts", () => {
    const report = {
      unpriced: ["gemini/lyria-3-pro-preview", "openai/brand-new"],
      unitMismatch: [],
      unitChanges: [],
      multiUnit: [],
      drift: ["inputCostPerToken", "outputCostPerToken"].map((field) => ({
        modelId: "openai/gpt-realtime-2",
        origin: "overlay" as const,
        field,
        catalog: 2.4e-5,
        upstream: 1.6e-5,
        gap: 0.33,
        source: "litellm",
      })),
      crossSource: [],
      overriding: [],
      unrepresentable: [],
    };
    const remaining = withoutAcceptedFindings(report, {
      unpriced: { "gemini/lyria-3-pro-preview": "priced per song" },
      disagreements: { "openai/gpt-realtime-2::outputCostPerToken": "vendor page confirms" },
    });
    expect(remaining.unpriced).toEqual(["openai/brand-new"]);
    expect(remaining.drift.map((d) => d.field)).toEqual(["inputCostPerToken"]);
  });
});

describe("auditCatalog, image rates", () => {
  it("reports a hand-written image rate that drifted from upstream", () => {
    const overlay = {
      "openai/gpt-image-1": model("openai/gpt-image-1", {
        inputCostPerToken: 5e-6,
        imageCostPerToken: 1e-5,
        imageOutputCostPerToken: 4e-5,
      }),
    };
    const upstream = {
      litellm: {
        "openai/gpt-image-1": price({
          inputCostPerToken: 5e-6,
          imageCostPerToken: 1e-5,
          imageOutputCostPerToken: 8e-5,
        }),
      },
    };

    const report = auditCatalog({ overlay, generated: {}, upstream });
    expect(report.drift).toEqual([
      {
        modelId: "openai/gpt-image-1",
        origin: "overlay",
        field: "imageOutputCostPerToken",
        catalog: 4e-5,
        upstream: 8e-5,
        gap: 0.5,
        source: "litellm",
      },
    ]);
    expect(blockingFindings(report, {})).toEqual([]);
  });

  it("stays quiet when the overlay and upstream agree on the image rates", () => {
    const overlay = {
      "openai/gpt-image-2": model("openai/gpt-image-2", {
        inputCostPerToken: 5e-6,
        imageCostPerToken: 8e-6,
        imageOutputCostPerToken: 3e-5,
      }),
    };
    const upstream = {
      litellm: {
        "openai/gpt-image-2": price({
          inputCostPerToken: 5e-6,
          outputCostPerToken: 1e-5,
          imageCostPerToken: 8e-6,
          imageOutputCostPerToken: 3e-5,
        }),
      },
    };

    const report = auditCatalog({ overlay, generated: {}, upstream });
    expect(report.drift).toEqual([]);
    expect(report.unitMismatch).toEqual([]);
    expect(report.unpriced).toEqual([]);
  });
});

describe("auditCatalog, a model priced in two units", () => {
  const diarize = model("openai/gpt-4o-transcribe-diarize", {
    inputCostPerToken: 2.5e-6,
    outputCostPerToken: 1e-5,
    inputCostPerSecond: 1e-4,
  });

  /** @scenario "The audit blocks on an entry priced in two units" */
  it("blocks on it, whatever the baseline accepts", () => {
    const report = auditCatalog({
      overlay: {},
      generated: { [diarize.id]: diarize },
      upstream: {},
    });
    expect(report.multiUnit).toEqual([
      { modelId: "openai/gpt-4o-transcribe-diarize", units: ["second", "token"] },
    ]);
    const baseline: AuditBaseline = {
      unitMismatch: { "openai/gpt-4o-transcribe-diarize": "accepted" },
      unpriced: { "openai/gpt-4o-transcribe-diarize": "accepted" },
    };
    expect(blockingFindings(report, baseline)).toEqual([
      "two units: openai/gpt-4o-transcribe-diarize prices second+token, a request would be charged twice",
    ]);
    expect(renderAuditMarkdown(report, blockingFindings(report, baseline))).toContain(
      "Priced in more than one unit (1)",
    );
  });

  it("checks the entry in force, so an overlay that fixes the unit clears it", () => {
    const fixed = model(diarize.id, { inputCostPerToken: 2.5e-6, outputCostPerToken: 1e-5 });
    const report = auditCatalog({
      overlay: { [diarize.id]: fixed },
      generated: { [diarize.id]: diarize },
      upstream: {},
    });
    expect(report.multiUnit).toEqual([]);
  });

  it("does not count cache or audio token rates as a second unit", () => {
    const tokensOnly = model("openai/gpt-audio", {
      inputCostPerToken: 2.5e-6,
      audioCostPerToken: 4e-5,
      inputCacheReadPerToken: 1e-6,
    });
    expect(findMultiUnitModels({ [tokensOnly.id]: tokensOnly })).toEqual([]);
  });

  it("counts an audio output token rate against a per-second rate", () => {
    const audioOut = model("openai/speech-out", {
      audioOutputCostPerToken: 1.2e-5,
      inputCostPerSecond: 1e-4,
    });
    expect(findMultiUnitModels({ [audioOut.id]: audioOut })).toEqual([
      { modelId: "openai/speech-out", units: ["second", "token"] },
    ]);
  });
});
