/** @see modules/evaluator/specs/evaluator-page.feature */
import { describe, expect, it } from "vitest";

import { cardEngineOf, evaluatorUseCountsOf, judgesWhatOf } from "../evaluator-card-facts.ts";

const builtIn = (evaluatorType: string, settings?: Record<string, unknown>) => ({
  type: "evaluator",
  config: { evaluatorType, ...(settings ? { settings } : {}) },
});

describe("what an evaluator's card says", () => {
  /** @scenario "A card shows its evaluator's engine and what it judges" */
  it.each([
    { engine: "llm_judge", evaluator: builtIn("langevals/llm_boolean") },
    {
      engine: "decision",
      evaluator: {
        ...builtIn("langevals/llm_boolean"),
        engine: { kind: "decision", resultType: "pass_fail" } as const,
      },
    },
    { engine: "code", evaluator: { type: "code", config: null } },
    { engine: "workflow", evaluator: { type: "workflow", config: null } },
    { engine: "pii", evaluator: builtIn("presidio/pii_detection") },
    { engine: "query", evaluator: builtIn("langevals/exact_match") },
    { engine: "query", evaluator: builtIn("langevals/basic") },
    { engine: "specialised", evaluator: builtIn("ragas/faithfulness") },
    { engine: "specialised", evaluator: builtIn("gone/evaluator") },
  ])("draws $engine", ({ engine, evaluator }) => {
    expect(cardEngineOf(evaluator)).toBe(engine);
  });

  /** @scenario "A card shows its evaluator's engine and what it judges" */
  it("says the prompt's first line, else what a ready-made evaluator checks", () => {
    const prompt = "\nIs the reply polite?\nReply: {{output}}";
    expect(judgesWhatOf(builtIn("langevals/llm_boolean", { prompt }))).toBe("Is the reply polite?");
    expect(judgesWhatOf(builtIn("ragas/faithfulness"))).toMatch(/\w/);
    expect(judgesWhatOf({ config: null })).toBeUndefined();
  });

  /** @scenario "A card names what uses its evaluator" */
  it("counts online evaluations and guardrails apart, and leaves other evaluators' out", () => {
    const monitor = (evaluatorId: string | null, executionMode: string) => ({
      evaluatorId,
      executionMode,
    });
    const monitors = [
      monitor("a", "ON_MESSAGE"),
      monitor("a", "ON_MESSAGE"),
      monitor("a", "AS_GUARDRAIL"),
      monitor("b", "ON_MESSAGE"),
      monitor(null, "ON_MESSAGE"),
    ];
    const labelsOf = (evaluatorId: string) =>
      evaluatorUseCountsOf({ monitors, evaluatorId }).map(({ label }) => label);
    expect(labelsOf("a")).toEqual(["2 online evaluations", "Guardrail"]);
    expect(labelsOf("b")).toEqual(["Online evaluation"]);
    expect(labelsOf("c")).toEqual([]);
  });
});
