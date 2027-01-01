/** @see specs/experiments/comparison.feature */
import { EvaluatorExecutionError } from "@langwatch/evaluation-contract";
import {
  AVAILABLE_EVALUATORS,
  type EvaluatorApi,
  type EvaluatorTypes,
  getEvaluatorDefaultSettings,
  JUDGE_PROMPT_GOLDEN_INPUT,
  JUDGE_PROMPT_NO_GOLDEN_INPUT,
  JUDGE_PROMPT_NO_GOLDEN_NO_INPUT,
} from "@langwatch/evaluator-contract";
import {
  AiCallFailedError,
  type ModelProviderApi,
  type ModelProviderJudgeStructuredInput,
} from "@langwatch/model-provider-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { EvaluationComparisonService } from "../evaluation-comparison.service.ts";

const MODEL = "openai/gpt-5-mini";
const { prompt: pairwisePrompt } = getEvaluatorDefaultSettings(
  AVAILABLE_EVALUATORS["langevals/pairwise_compare"],
);
const CALL_USD = 0.002;
const CANDIDATES = [
  { id: "variant_1", output: "Paris" },
  { id: "variant_2", output: "The capital is Paris", cost: 0.0004, duration: 1.25 },
  { id: "variant_3", output: "A concise answer: Paris" },
];

type Ask = ModelProviderJudgeStructuredInput<z.ZodType>;
type Answer = { reasoning?: unknown; winner: string };

/** The prompt one call sent, and the label it gave each candidate. */
function shownIn(ask: Ask) {
  const [message] = ask.messages;
  const [part] = message?.role === "user" ? message.content : [];
  const text = part?.type === "text" ? part.text : "";
  const slotOf = (id: string) => {
    const output = CANDIDATES.find((candidate) => candidate.id === id)?.output ?? id;
    return (
      text
        .split("\n")
        .find((line) => line.includes(`: ${output}`))
        ?.match(/Candidate_\d+/)?.[0] ?? ""
    );
  };
  return { text, slotOf };
}

/** A judge that always picks the candidate of one id, whatever label it carries. */
const picking = (id: string) => (ask: Ask) => {
  const winner = shownIn(ask).slotOf(id);
  return { reasoning: `${winner} is best`, winner };
};
/** A judge that picks whichever candidate is listed first. */
const pickingFirst = () => ({
  reasoning: "Candidate_1 is best, candidate 2 is not",
  winner: "Candidate_1",
});

function setup(judge: (ask: Ask, call: number) => Answer) {
  const asks: Ask[] = [];
  const service = EvaluationComparisonService.create({
    models: createApiFixture<ModelProviderApi>({
      assertEvaluatorModelEnabled: async () => undefined,
      judgeStructured: async (ask) => {
        asks.push(ask);
        const usage = {
          inputTokens: 10,
          cacheReadInputTokens: 0,
          cacheWriteInputTokens: 0,
          outputTokens: 5,
          reasoningTokens: 0,
        };
        const object = ask.schema.parse(judge(ask, asks.length)) as never;
        return { object, model: MODEL, usage, costUsd: CALL_USD };
      },
    }),
    evaluators: createApiFixture<EvaluatorApi>({ augmentResult: ({ result }) => result }),
  });
  const run = ({
    settings = {},
    data = {},
    evaluatorType = "langevals/select_best_compare",
    isQueued = false,
  }: {
    settings?: Record<string, unknown>;
    data?: Record<string, unknown>;
    evaluatorType?: EvaluatorTypes;
    isQueued?: boolean;
  } = {}) =>
    service.run({
      projectId: "project-1",
      evaluatorType,
      data: { input: "Capital of France?", candidates: CANDIDATES, row_index: 3, ...data },
      settings: { model: MODEL, ...settings },
      droppedCategories: [],
      signal: undefined,
      onlineEvaluation: undefined,
      isQueued,
    });
  return { run, asks, textOf: (call = 0) => shownIn(asks[call]!).text };
}

const refusal = (message: string, facts: { retryable?: boolean; costUsd?: number } = {}) =>
  new AiCallFailedError({
    featureKey: "evaluator.create_default",
    role: "DEFAULT",
    featureDisplayName: "Evaluator",
    model: MODEL,
    originalErrorMessage: message,
    ...facts,
  });
const failing = (error: Error) => () => {
  throw error;
};

describe("given a row with three candidates", () => {
  /** @scenario "Run produces one verdict per row from one judge call, or two that agree" */
  it("judges twice, the second time in reversed order, and names the winner", async () => {
    const { run, asks, textOf } = setup(picking("variant_2"));

    const result = await run();

    expect(result).toMatchObject({
      status: "processed",
      score: 1,
      label: "variant_2",
      details: "Confirmed by a second check in reversed order.\n\nvariant_2 is best",
      cost: { currency: "USD", amount: CALL_USD * 2 },
    });
    const listed = (call: number) => textOf(call).match(/(?<=- Candidate_\d: ).*/g);
    expect(asks).toHaveLength(2);
    expect(listed(1)).toEqual(listed(0)?.toReversed());
  });

  /** @scenario "Run produces one verdict per row from one judge call, or two that agree" */
  it("judges once with the second check off, and scores a tie halfway", async () => {
    const { run, asks } = setup(() => ({ reasoning: "Equal", winner: "tie" }));

    expect(await run({ settings: { swap_and_reconcile: false } })).toMatchObject({
      score: 0.5,
      label: "tie",
      details: "Equal",
      cost: { amount: CALL_USD },
    });
    expect(asks).toHaveLength(1);
  });

  /** @scenario "Candidate order is shuffled deterministically per row" */
  it("shows one row in one order, and other rows in others", async () => {
    const { run, textOf } = setup(pickingFirst);
    const orderOf = async (row_index: number, settings = {}) => {
      const before = await run({
        data: { row_index },
        settings: { swap_and_reconcile: false, ...settings },
      });
      return before.status === "processed" ? before.label : undefined;
    };

    const firsts = await Promise.all([0, 1, 2, 3, 4, 5, 6, 7].map((row) => orderOf(row)));
    const again = await Promise.all([0, 1, 2, 3, 4, 5, 6, 7].map((row) => orderOf(row)));
    expect(again).toEqual(firsts);
    expect(new Set(firsts).size).toBeGreaterThan(1);
    expect(await orderOf(5, { randomize_order: false })).toBe("variant_1");
    expect(textOf()).toContain("- Candidate_1: ");
  });

  /** @scenario "The judge sees neutral labels and the reader sees candidates" */
  it("hides the names from the judge and gives them back to the reader", async () => {
    const { run, asks, textOf } = setup(() => ({
      reasoning:
        "Candidate_3 is more complete than Candidate_1. A concise answer, unlike Candidate_9.",
      winner: "Candidate_3",
    }));

    const result = await run({
      settings: {
        randomize_order: false,
        swap_and_reconcile: false,
        prompt: "Pick one, reply as {json}:\n{candidates}",
      },
    });

    expect(result).toMatchObject({
      label: "variant_3",
      details: "variant_3 is more complete than variant_1. A concise answer, unlike Candidate_9.",
    });
    expect(textOf()).toBe(
      "Pick one, reply as {json}:\n- Candidate_1: Paris\n- Candidate_2: The capital is Paris\n- Candidate_3: A concise answer: Paris",
    );
    expect(asks[0]?.system).toContain('by its slot label, such as "Candidate_1"');
  });
});

describe("given a prompt nobody changed", () => {
  const framed = (template: string) => template.split("\n")[0];

  /** @scenario "Comparison judges candidates on their own merits without a golden answer" */
  /** @scenario "Comparison uses the golden answer when one is set" */
  /** @scenario "Comparison evaluates rows with or without task context" */
  it.each([
    { golden: "Paris", has_golden_answer: true, input: "Q", prompt: JUDGE_PROMPT_GOLDEN_INPUT },
    { golden: " ", has_golden_answer: true, input: "Q", prompt: JUDGE_PROMPT_NO_GOLDEN_INPUT },
    { golden: "Paris", has_golden_answer: false, input: "Q", prompt: JUDGE_PROMPT_NO_GOLDEN_INPUT },
    { golden: "", has_golden_answer: true, input: "", prompt: JUDGE_PROMPT_NO_GOLDEN_NO_INPUT },
  ])("fits golden '$golden' and input '$input'", async ({ has_golden_answer, prompt, ...data }) => {
    const { run, textOf } = setup(pickingFirst);

    await run({ settings: { has_golden_answer }, data });

    expect(textOf().split("\n")[0]).toBe(framed(prompt));
    expect(textOf().includes("Reference:")).toBe(prompt === JUDGE_PROMPT_GOLDEN_INPUT);
  });

  it("shows cost and duration only where they are asked for", async () => {
    const { run, textOf } = setup(pickingFirst);

    await run({ settings: { include_metrics: ["cost", "duration"] } });

    expect(textOf()).toContain("The capital is Paris  [cost=$0.000400, duration=1.250s]");
    expect(textOf()).toContain("Factor these into your decision");
  });
});

describe("given the row as a caller sends it", () => {
  /** @scenario "A row's cost and duration can arrive as text" */
  it("reads an amount sent as text, and an empty one as none", async () => {
    const { run, textOf } = setup(pickingFirst);
    const [first, second] = CANDIDATES;

    await run({
      settings: { include_metrics: ["cost", "duration"], randomize_order: false },
      data: {
        row_index: "not a number",
        candidates: [
          { ...first, cost: "0.002", duration: "3" },
          { ...second, cost: "", duration: null },
        ],
      },
    });

    expect(textOf()).toContain("Paris  [cost=$0.002000, duration=3.000s]");
    expect(textOf()).toContain("- Candidate_2: The capital is Paris\n");
  });

  /** @scenario "The model settings saved with a comparison reach its judge" */
  it.each([
    { saved: { temperature: 0.4 }, temperature: 0.4 },
    { saved: { temperature: 0 }, temperature: 0 },
    { saved: {}, temperature: 0 },
  ])("asks at temperature $temperature where $saved is saved", async ({ saved, temperature }) => {
    const { run, asks } = setup(pickingFirst);

    await run({ settings: { ...saved, reasoning_effort: "high" } });

    expect(asks).toHaveLength(2);
    for (const ask of asks) {
      expect(ask).toMatchObject({ temperature, reasoningEffort: "high" });
    }
  });
});

describe("given a pairwise evaluator saved before Comparison", () => {
  const PAIR = {
    candidates: undefined,
    candidate_a_id: "variant_1",
    candidate_a_output: "Paris",
    candidate_b_id: "variant_2",
    candidate_b_output: "The capital is Paris",
  };
  const pairwise = { evaluatorType: "langevals/pairwise_compare", data: PAIR } as const;

  /** @scenario "Existing pairwise monitors keep running" */
  it("judges where no cost or duration is mapped", async () => {
    const { run } = setup(picking("variant_1"));
    const unmapped = {
      candidate_a_cost: "",
      candidate_a_duration: "",
      candidate_b_cost: "",
      candidate_b_duration: "",
    };

    const result = await run({ ...pairwise, data: { ...PAIR, ...unmapped } });

    expect(result).toMatchObject({ status: "processed", label: "variant_1" });
  });

  /** @scenario "A pairwise evaluator keeps its own defaults and its own score" */
  it.each([
    { settings: {}, isGoldenShown: true, calls: 2 },
    { settings: { has_golden_answer: false }, isGoldenShown: false, calls: 2 },
    { settings: { swap_and_confirm: false }, isGoldenShown: true, calls: 1 },
  ])("reads $settings by the pairwise defaults", async ({ settings, isGoldenShown, calls }) => {
    const { run, asks, textOf } = setup(picking("variant_1"));

    await run({ ...pairwise, settings, data: { ...PAIR, golden: "PARIS" } });

    expect(asks).toHaveLength(calls);
    expect(textOf().includes("PARIS")).toBe(isGoldenShown);
  });

  /** @scenario "A pairwise evaluator keeps its own defaults and its own score" */
  it.each([0, 1, 2, 3, 4, 5])(
    "shows the first candidate first on row %i where one check is made",
    async (row_index) => {
      const { run, textOf } = setup(pickingFirst);
      const settings = { swap_and_confirm: false };

      const result = await run({ ...pairwise, settings, data: { ...PAIR, row_index } });

      expect(textOf()).toMatch(/Candidate_1: Paris\n[^]*Candidate_2: The capital is Paris/);
      expect(result).toMatchObject({ label: "variant_1" });
    },
  );

  /** @scenario "A pairwise evaluator keeps its own defaults and its own score" */
  it("shuffles a pair where the settings ask for it", async () => {
    const labels = await Promise.all(
      Array.from({ length: 12 }, async (_, row_index) => {
        const settings = { swap_and_confirm: false, randomize_order: true };
        const { run } = setup(pickingFirst);
        const result = await run({ ...pairwise, settings, data: { ...PAIR, row_index } });
        return result.status === "processed" ? result.label : result.status;
      }),
    );

    expect(new Set(labels)).toEqual(new Set(["variant_1", "variant_2"]));
  });

  /** @scenario "A pairwise evaluator keeps its own defaults and its own score" */
  it.each([
    { picks: "the first", judge: picking("variant_1"), score: 0, label: "variant_1" },
    { picks: "the second", judge: picking("variant_2"), score: 1, label: "variant_2" },
    { picks: "whichever is listed first", judge: pickingFirst, score: 0.5, label: "tie" },
  ])("scores $score where the judge picks $picks", async ({ judge, score, label }) => {
    const { run } = setup(judge);

    const result = await run(pairwise);

    expect(result).toMatchObject({ status: "processed", score, label });
  });

  /** @scenario "Existing pairwise monitors keep running" */
  it("runs as a comparison of two and names the winner", async () => {
    const { run, textOf } = setup(picking("variant_2"));

    const result = await run({
      evaluatorType: "langevals/pairwise_compare",
      settings: { prompt: "A: {candidate_a_output}\nB: {candidate_b_output}" },
      data: {
        candidates: undefined,
        candidate_a_id: "variant_1",
        candidate_a_output: "Paris",
        candidate_b_id: "variant_2",
        candidate_b_output: "The capital is Paris",
      },
    });

    expect(result).toMatchObject({ status: "processed", score: 1, label: "variant_2" });
    expect(textOf()).toMatch(/^A: Candidate_1: .+\nB: Candidate_2: /);
  });

  /** @scenario "A prompt written for a pairwise evaluator still judges" */
  it.each([
    { prompt: "Prefer facts.", shows: /^Prefer facts\.\n\n- Candidate_1: / },
    { prompt: pairwisePrompt, shows: /^Pick the best of N candidate replies/ },
    { prompt: " ", shows: /^Pick the best of N candidate replies/ },
  ])("shows both candidates where the prompt is $prompt", async ({ prompt, shows }) => {
    const { run, textOf } = setup(pickingFirst);

    await run({ ...pairwise, settings: { prompt } });

    expect(textOf()).toMatch(shows);
  });

  /** @scenario "A pairwise evaluator keeps its own defaults and its own score" */
  it("scores a tie halfway where a candidate is called tie", async () => {
    const { run } = setup(() => ({ reasoning: "Equal", winner: "tie" }));

    const result = await run({ ...pairwise, data: { ...PAIR, candidate_a_id: "tie" } });

    expect(result).toMatchObject({ score: 0.5, label: "tie" });
  });
});

describe("given the two checks pick different candidates", () => {
  /** @scenario "Each judge pass is translated with the slot order it actually saw" */
  /** @scenario "An unsettled row's account is readable, not a wall of text" */
  it("names no winner, says what each check picked, and reports both costs", async () => {
    const { run } = setup(pickingFirst);

    const result = await run({ settings: { randomize_order: false } });

    expect(result).toEqual({
      status: "skipped",
      cost: { currency: "USD", amount: CALL_USD * 2 },
      details: [
        "The two checks disagree: this row does not establish a winner.",
        "Original order picked variant_1:\nvariant_1 is best, variant_2 is not",
        "Reversed order picked variant_3:\nvariant_3 is best, variant_2 is not",
        "The second check asks the same question with the candidates in reversed order. Order or chance can change a close verdict.",
      ].join("\n\n"),
    });
  });
});

describe("given a row or a judge that cannot be compared", () => {
  it("skips a row with fewer than two answers, at no cost", async () => {
    const { run, asks } = setup(pickingFirst);

    const result = await run({ data: { candidates: [CANDIDATES[0], { id: "x", output: "" }] } });

    expect(result).toEqual({
      status: "skipped",
      details: "A comparison needs at least 2 candidates with an answer (got 1).",
    });
    expect(asks).toEqual([]);
  });

  /** @scenario "A judge answer that names no winner is reported, not raised" */
  it("reports no verdict and what both calls cost", async () => {
    const { run } = setup((_, call) => {
      if (call === 1) return pickingFirst();
      throw refusal("The judge model answered without calling the verdict tool", {
        costUsd: 0.001,
      });
    });

    expect(await run()).toMatchObject({
      status: "skipped",
      details: "The judge answered without naming a winner, so this row has no verdict.",
      cost: { amount: 0.003 },
    });
  });

  /** @scenario "A judge answer that names no winner is reported, not raised" */
  it("keeps a verdict that gives no reason", async () => {
    const { run } = setup(() => ({ reasoning: " ", winner: "tie" }));

    expect(await run({ settings: { swap_and_reconcile: false } })).toMatchObject({
      status: "processed",
      details: "The judge gave no explanation.",
    });
  });

  /** @scenario "A judge answer that names no winner is reported, not raised" */
  it.each([{}, { reasoning: null }, { reasoning: { text: "Paris" } }])(
    "counts a winner given with %j as its reason",
    async (reason) => {
      const { run } = setup(() => ({ ...reason, winner: "tie" }));

      expect(await run({ settings: { swap_and_reconcile: false } })).toMatchObject({
        status: "processed",
        label: "tie",
        details: "The judge gave no explanation.",
      });
    },
  );

  it("still asks the model for its reasons as a text", async () => {
    const { run, asks } = setup(pickingFirst);

    await run();

    expect(z.toJSONSchema(asks[0]!.schema)).toMatchObject({
      required: ["reasoning", "winner"],
      properties: { reasoning: { type: "string" } },
    });
  });

  /** @scenario "A judge call the provider refuses fails the row with its cause" */
  it("tells a refused call before an answer that names no winner", async () => {
    const { run } = setup((_, call) => {
      if (call === 1) throw refusal("The judge model answered without calling the verdict tool");
      throw refusal("Incorrect API key provided");
    });

    expect(await run()).toMatchObject({ status: "error", reason: "evaluator_credential_invalid" });
  });

  /** @scenario "A judge call the provider refuses fails the row with its cause" */
  it("fails the row with the cause of a refused call", async () => {
    const { run } = setup(failing(refusal("Incorrect API key provided")));

    expect(await run()).toMatchObject({
      status: "error",
      reason: "evaluator_credential_invalid",
    });
  });

  /** @scenario "A judge call the provider refuses fails the row with its cause" */
  it("hands a queued run's passing failure back to its queue", async () => {
    const { run } = setup(failing(refusal("Rate limit reached (429)", { retryable: true })));

    await expect(run({ isQueued: true })).rejects.toBeInstanceOf(EvaluatorExecutionError);
  });

  /** @scenario "The check that answered is paid for when the other is tried again" */
  it.each([1, 2])("hands back what the answered check cost when call %i fails", async (failed) => {
    const busy = refusal("Rate limit reached (429)", { retryable: true });
    const { run } = setup((_, call) => {
      if (call === failed) throw busy;
      return pickingFirst();
    });

    await expect(run({ isQueued: true })).rejects.toMatchObject({
      retryable: true,
      spentUsd: CALL_USD,
    });
  });
});
