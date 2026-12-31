/** @see specs/model-providers/instant-evals-decision-model.feature */
import { LANGWATCH_WRITTEN_MODEL_ID } from "@langwatch/model-provider-contract";
import { describe, expect, it } from "vitest";

import {
  decisionModelRowsOf,
  decisionModelsListedOf,
  HOSTED_DECISION_MODEL,
  shownDecisionModelOf,
  unofferedDecisionModelLabelOf,
} from "../decision-models.ts";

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
