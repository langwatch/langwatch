/**
 * @vitest-environment node
 * @see modules/monitor/specs/online-evaluation-templates.feature
 */
import { AVAILABLE_EVALUATORS } from "@langwatch/evaluator-contract";
import { describe, expect, it } from "vitest";

import { DEFAULT_LLM_JUDGE_MODEL } from "../monitor-template.service.ts";

/** Models their provider no longer serves: a call answers 404, so no default may name one. */
const RETIRED_MODEL_IDS = ["openai/gpt-5-mini", "openai/gpt-5-nano"];

function isRetiredModel(model: string): boolean {
  return RETIRED_MODEL_IDS.some((id) => id === model || id.split("/")[1] === model);
}

/** Every `default` a built-in evaluator's settings declare for its `model`. */
function evaluatorModelDefaults(): string[] {
  return Object.values(AVAILABLE_EVALUATORS).flatMap((evaluator) => {
    const settings = evaluator.settings as Record<string, { default?: unknown }> | undefined;
    const model = settings?.model?.default;
    return typeof model === "string" ? [model] : [];
  });
}

describe("given the provider retired gpt-5-mini and gpt-5-nano", () => {
  /** @scenario "No default judge model is one its provider retired" */
  it("names a current model as the template and built-in evaluator default", () => {
    const defaults = [DEFAULT_LLM_JUDGE_MODEL, ...evaluatorModelDefaults()];

    expect(defaults.length).toBeGreaterThan(10);
    expect(defaults.filter(isRetiredModel)).toEqual([]);
    expect(DEFAULT_LLM_JUDGE_MODEL).toBe("openai/gpt-6-luna");
  });
});
