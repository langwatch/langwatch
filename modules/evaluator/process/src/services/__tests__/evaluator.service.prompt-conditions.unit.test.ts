/**
 * What a save does with a condition a judge's prompt opens and never closes.
 * @see modules/evaluation/specs/judge-prompt-conditions.feature
 */
import { describe, expect, it } from "vitest";

import { evaluatorOverMemory } from "../../__tests__/support/evaluator-over-memory.test-fakes.ts";
import { savedPromptCheckOf } from "../../rules/evaluator-prompt.rules.ts";

const projectId = "project-1";
const caller = { type: "user", id: "user_ada" } as const;
const UNCLOSED = "Grade {{output}}. {% if contexts %}Use {{contexts}}.";
const configOf = (settings: Record<string, unknown>) => ({
  evaluatorType: "langevals/llm_boolean",
  settings,
});
const input = { projectId, id: "judge", slug: "judge", name: "Judge", type: "evaluator", caller };
const refusal = {
  code: "validation_error",
  message: "The prompt opens {% if contexts %} and never closes it. Add {% endif %} where it ends.",
  meta: { fieldErrors: { prompt: [expect.stringContaining("{% endif %}")] } },
};

describe("a judge's prompt that never closes a condition", () => {
  /** @scenario "A condition that is never closed cannot be saved" */
  it.each([
    ["prompt", { prompt: UNCLOSED }],
    ["message", { messages: [{ role: "user", content: UNCLOSED }] }],
  ])("is refused on a new evaluator, in its %s", async (_where, settings) => {
    const evaluators = evaluatorOverMemory();

    await expect(
      evaluators.create({ ...input, config: configOf(settings) } as never),
    ).rejects.toMatchObject(refusal);
    expect(await evaluators.findById({ id: "judge", projectId })).toBeFalsy();
  });

  /** @scenario "A condition that is never closed cannot be saved" */
  it("is refused on a change, which keeps the stored prompt", async () => {
    const evaluators = evaluatorOverMemory();
    const config = configOf({ prompt: "Grade {{output}}." });
    await evaluators.create({ ...input, config } as never);

    await expect(
      evaluators.update({
        id: "judge",
        projectId,
        data: { config: configOf({ prompt: UNCLOSED }) },
        caller,
      }),
    ).rejects.toMatchObject(refusal);
    expect(await evaluators.findById({ id: "judge", projectId })).toMatchObject({ config });
  });

  /** @scenario "A prompt stored before keeps its unclosed condition" */
  it("is kept where the stored evaluator already holds it", () => {
    const settings = { prompt: UNCLOSED, model: "openai/older" };
    const stored = { config: { evaluatorType: "langevals/llm_boolean", settings } };
    const config = configOf({ prompt: UNCLOSED, model: "openai/newer" });

    expect(savedPromptCheckOf({ config, stored })).toEqual({ kind: "closed" });
    expect(savedPromptCheckOf({ config })).toMatchObject({ kind: "unclosed" });
  });

  /** @scenario "A prompt stored before keeps its unclosed condition" */
  it("is kept where the stored evaluator holds it at the top level of its config", () => {
    const stored = { config: { evaluatorType: "langevals/llm_boolean", prompt: UNCLOSED } };
    const config = configOf({ prompt: UNCLOSED, model: "openai/newer" });

    expect(savedPromptCheckOf({ config, stored })).toEqual({ kind: "closed" });
    expect(savedPromptCheckOf({ config: stored.config as never })).toMatchObject({
      kind: "unclosed",
    });
  });

  it("is only looked for in a judge", () => {
    const config = { evaluatorType: "langevals/off_topic", settings: { prompt: UNCLOSED } };
    expect(savedPromptCheckOf({ config })).toEqual({ kind: "closed" });
  });
});
