/**
 * The conditions in a judge's prompt, settled on the values that judge is given.
 * @see modules/evaluation/specs/judge-prompt-conditions.feature
 */
import { AVAILABLE_EVALUATORS, type EvaluatorApi } from "@langwatch/evaluator-contract";
import { INSTANT_EVAL_JUDGE_MODEL_ID } from "@langwatch/instant-eval-judge-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import { project } from "../../../../__tests__/support/judge-media.fixtures.ts";
import type { LangevalsEvaluatorService } from "../../../evaluators/services/langevals-evaluator.service.ts";
import { EvaluationLangevalsRunService } from "../evaluation-langevals-run.service.ts";

const PROMPT = "Judge {{output}}.{% if policy %} Follow {{policy}}.{% endif %}";
const TALK = "Read {% if conversation %}{{conversation}}{% else %}{{output}}{% endif %}.";
const POLICY = { policy: "Refund within 30 days" };
const OUTPUT = { output: "No refund." };
const TURNS = { conversation: '[{"input":"Can I return it?","output":"Yes."}]' };

describe("a condition on a variable no evaluator declares", () => {
  /** @scenario "A condition is settled on every value the judge is given" */
  it("keeps the section for an LLM judge that is sent the variable", async () => {
    const { judge, calls } = project();

    await judge({ data: OUTPUT, placeholders: POLICY, prompt: PROMPT });
    await judge({ data: OUTPUT, prompt: PROMPT });

    const [withPolicy, without] = calls.map((call) => JSON.stringify(call));
    expect(withPolicy).toContain("Refund within 30 days");
    expect(withPolicy).not.toContain("{%");
    expect(without).not.toContain("Follow");
  });

  /** @scenario "A condition is settled on every value the judge is given" */
  it("settles the conditions of the judge's messages too", async () => {
    const { judge, calls } = project();
    const messages = [
      { role: "system", content: "Judge the answer." },
      { role: "user", content: PROMPT },
    ];

    await judge({ data: OUTPUT, placeholders: POLICY, messages });
    await judge({ data: OUTPUT, messages });

    const [withPolicy, without] = calls.map((call) => JSON.stringify(call));
    expect(withPolicy).toContain("Refund within 30 days");
    expect(without).not.toContain("Follow");
    expect(without).not.toContain("{%");
  });

  /** @scenario "A condition is settled on every value the judge is given" */
  it("leaves the section out for a decision model, which is never sent the variable", async () => {
    const { judge, decisions } = project();

    await judge({
      data: OUTPUT,
      placeholders: POLICY,
      prompt: PROMPT,
      model: INSTANT_EVAL_JUDGE_MODEL_ID,
    });

    const asked = JSON.stringify(decisions);
    expect(decisions).toHaveLength(1);
    expect(asked).not.toContain("Follow");
    expect(asked).not.toContain("{%");
  });

  /** @scenario "A condition is settled on every value the judge is given" */
  it("sends langevals the settled prompt", async () => {
    const evaluate = vi
      .fn<LangevalsEvaluatorService["evaluate"]>()
      .mockResolvedValue({ status: "processed", passed: true });
    const service = EvaluationLangevalsRunService.create({
      modelEnvResolver: { resolveForEvaluator: async () => ({ env: {}, headers: {} }) },
      langevalsClient: { evaluate },
      evaluators: createApiFixture<EvaluatorApi>({ augmentResult: ({ result }) => result }),
    });

    await service.run({
      projectId: "project-1",
      evaluatorType: "langevals/llm_boolean",
      evaluator: AVAILABLE_EVALUATORS["langevals/llm_boolean"]!,
      data: OUTPUT,
      settings: { prompt: PROMPT },
      idempotencyKey: undefined,
      signal: undefined,
      droppedCategories: [],
      onlineEvaluation: undefined,
    });

    expect(evaluate).toHaveBeenCalledWith(
      expect.objectContaining({ data: OUTPUT, settings: { prompt: "Judge {{output}}." } }),
    );
  });
});

describe("a condition on the conversation", () => {
  /** @scenario "A conversation without a turn is no value" */
  it.each(["an LLM judge", "a decision model"])(
    "reads it only when it has a turn: %s",
    async (by) => {
      const { judge, calls, decisions } = project();
      const model = by === "a decision model" ? { model: INSTANT_EVAL_JUDGE_MODEL_ID } : {};

      await judge({ data: { ...OUTPUT, conversation: "[]" }, prompt: TALK, ...model });
      await judge({ data: { ...OUTPUT, ...TURNS }, prompt: TALK, ...model });

      const asked = [...calls, ...decisions].map((call) => JSON.stringify(call));
      expect(asked).toHaveLength(2);
      expect(asked[0]).toContain("No refund.");
      expect(asked[1]).toContain("Can I return it?");
      expect(asked[1]).not.toContain("No refund.");
    },
  );
});
