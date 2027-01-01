/** @see specs/model-providers/instant-evals-decision-model.feature */
import { LANGWATCH_WRITTEN_MODEL_ID } from "@langwatch/model-provider-contract";
import { describe, expect, it } from "vitest";

import {
  decisionModelRowsOf,
  decisionModelsListedOf,
  HOSTED_DECISION_MODEL,
  judgeModelNameOf,
  modelNameOf,
  shownDecisionModelOf,
  unofferedDecisionModelLabelOf,
} from "../decision-models.ts";

describe("modelNameOf", () => {
  it("names LangWatch Judge (preview) whether or not the router answers", () => {
    const modelId = "langwatch/judge-preview";
    expect(modelNameOf({ modelId, isJudgeRouted: true })).toBe("LangWatch Judge (preview)");
    expect(modelNameOf({ modelId, isJudgeRouted: false })).toBe("LangWatch Judge (preview)");
  });

  /** @scenario "A LangWatch model reads by its product name with the LangWatch logo" */
  it.each([
    ["langwatch/instant-preview", "LangWatch Instant (preview)", "LangWatch Instant (preview)"],
    ["langwatch/instant-evals", "LangWatch Evals (preview)", "LangWatch Instant (preview)"],
    ["langwatch/evals-preview", "LangWatch Evals (preview)", "LangWatch Instant (preview)"],
  ])("names %s %s with the judge router on and %s with it off", (modelId, routed, unrouted) => {
    expect(modelNameOf({ modelId, isJudgeRouted: true })).toBe(routed);
    expect(modelNameOf({ modelId, isJudgeRouted: false })).toBe(unrouted);
    const judge = { engine: "decision", decisionModel: modelId, llmModel: "" } as const;
    expect(judgeModelNameOf({ judge, isJudgeRouted: true })).toBe(routed);
    expect(unofferedDecisionModelLabelOf({ value: modelId, isJudgeRouted: true })).toBe(routed);
  });

  it("names another model without its provider", () => {
    const named = (modelId: string) => modelNameOf({ modelId, isJudgeRouted: true });
    expect(named("openai/gpt-6-luna")).toBe("gpt-6-luna");
    expect(named("openai/decisions:gpt-6-luna")).not.toBe("Model no longer offered");
  });

  it.each([
    "typesafe/decisions:jev-1.14.0",
    "openrouter/decisions:typesafe/jev-1.14",
    "acme/decisions:not-in-the-catalogue",
  ])("names %s as no longer offered", (modelId) => {
    expect(modelNameOf({ modelId, isJudgeRouted: false })).toBe("Model no longer offered");
  });
});

describe("unofferedDecisionModelLabelOf", () => {
  /** @scenario "The judge editor never shows a saved model it does not offer by its raw id" */
  it.each([
    ["langwatch/instant-preview", "LangWatch Instant (preview)"],
    ["typesafe/decisions:jev-1.14.0", "Model no longer offered"],
    ["openai/decisions:gpt-6-luna", "OpenAI Decisions (needs a key)"],
    ["someone/decisions:unknown", "Model no longer offered"],
  ])("names %s as %s", (value, label) => {
    expect(unofferedDecisionModelLabelOf({ value, isJudgeRouted: true })).toBe(label);
  });
});

describe("given a judge saved on LangWatch's earlier id", () => {
  const listed = (isJudgeRouted: boolean) =>
    decisionModelRowsOf(
      decisionModelsListedOf({
        models: [HOSTED_DECISION_MODEL],
        saved: LANGWATCH_WRITTEN_MODEL_ID,
        isJudgeRouted,
      }),
    ).map(({ value, label }) => [value, label]);

  /** @scenario "A judge saved on LangWatch's earlier id is named for what it runs" */
  it("has a row of its own, LangWatch Evals, where the judge router answers", () => {
    expect(listed(true)).toEqual([
      ["langwatch/instant-preview", "LangWatch Instant (preview)"],
      ["langwatch/instant-evals", "LangWatch Evals (preview)"],
    ]);
    const shown = shownDecisionModelOf({ saved: LANGWATCH_WRITTEN_MODEL_ID, isJudgeRouted: true });
    expect(shown).toBe("langwatch/instant-evals");
  });

  /** @scenario "A judge saved on LangWatch's earlier id is named for what it runs" */
  it("is LangWatch Instant's row anywhere else", () => {
    expect(listed(false)).toEqual([["langwatch/instant-preview", "LangWatch Instant (preview)"]]);
    const shown = shownDecisionModelOf({ saved: LANGWATCH_WRITTEN_MODEL_ID, isJudgeRouted: false });
    expect(shown).toBe("langwatch/instant-preview");
  });
});
