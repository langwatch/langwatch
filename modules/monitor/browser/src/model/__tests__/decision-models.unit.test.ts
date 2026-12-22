/** @see specs/model-providers/instant-evals-decision-model.feature */
import { LANGWATCH_WRITTEN_MODEL_ID } from "@langwatch/model-provider-contract";
import { describe, expect, it } from "vitest";

import { unofferedDecisionModelLabelOf } from "../decision-models.ts";

describe("unofferedDecisionModelLabelOf", () => {
  /** @scenario "The judge editor never shows a saved model it does not offer by its raw id" */
  it("names a saved LangWatch model by its product name", () => {
    expect(unofferedDecisionModelLabelOf(LANGWATCH_WRITTEN_MODEL_ID)).toBe(
      "LangWatch Instant (preview)",
    );
  });

  /** @scenario "The judge editor never shows a saved model it does not offer by its raw id" */
  it("names any other saved model as no longer offered, never by its raw id", () => {
    expect(unofferedDecisionModelLabelOf("typesafe/decisions:jev-1.14.0")).toBe(
      "Model no longer offered",
    );
  });

  /** @scenario "The judge editor never shows a saved model it does not offer by its raw id" */
  it("names an offered model whose key is missing by its catalog name and what it needs", () => {
    expect(unofferedDecisionModelLabelOf("openai/decisions:gpt-6-luna")).toBe(
      "OpenAI Decisions (needs a key)",
    );
  });

  it("names an id the catalog does not know as no longer offered", () => {
    expect(unofferedDecisionModelLabelOf("someone/decisions:unknown")).toBe(
      "Model no longer offered",
    );
  });
});
