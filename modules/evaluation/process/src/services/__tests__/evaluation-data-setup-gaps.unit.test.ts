/**
 * @vitest-environment node
 * A field the check gives no verdict without skips a trace that lacks it, any other field may be
 * empty, and a required one nothing maps is a setup error.
 * @see modules/evaluation/specs/evaluator-error-taxonomy.feature
 */
import { AVAILABLE_EVALUATORS, findEvaluatorDefinitions } from "@langwatch/evaluator-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { Trace } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import type { EvaluationExecutionDeps } from "../../features/execution/services/evaluation-execution.service.ts";
import { EvaluationDataService } from "../evaluation-data.service.ts";

const TRACE: Trace = {
  trace_id: "trace-1",
  project_id: "project-1",
  metadata: {},
  timestamps: { started_at: 1_000, inserted_at: 1_000, updated_at: 1_000 },
  input: { value: "Where is my refund?" },
  output: { value: "It is on its way." },
  spans: [],
};

function dataFor(input: {
  evaluatorType: string;
  mapping: Record<string, unknown>;
  trace?: Trace;
}) {
  return EvaluationDataService.create(
    createApiFixture<EvaluationExecutionDeps>({}),
  ).buildDataForEvaluation({
    evaluatorType: input.evaluatorType,
    trace: input.trace ?? TRACE,
    mappings: { mapping: input.mapping, expansions: [] } as never,
    isThreadLevel: false,
    projectId: "project-1",
    renderBudgetTokens: 8_000,
  });
}

/** What the evaluator reads, or the field the trace is skipped for. */
function outcomeOf(built: ReturnType<typeof dataFor>) {
  return built.then(
    ({ data }) => ({ read: data }),
    ({ meta }: { meta: { field: string; onTrace: boolean } }) => ({
      skippedFor: meta.field,
      onTrace: meta.onTrace,
    }),
  );
}

const ALL_MAPPED = {
  input: { source: "input" },
  output: { source: "output" },
  contexts: { source: "contexts" },
};

describe("given an online evaluation that maps an input, an output and contexts", () => {
  /** @scenario "A trace without a field its check cannot judge without is skipped, not failed" */
  it("skips a trace with no contexts for a summary score", async () => {
    await expect(
      dataFor({ evaluatorType: "ragas/summarization_score", mapping: ALL_MAPPED }),
    ).rejects.toMatchObject({
      code: "evaluator_missing_field",
      message: "This trace has no contexts, so the evaluator skipped it",
      meta: { field: "contexts", onTrace: true },
    });
  });

  /** @scenario "A trace without a field its check cannot judge without is skipped, not failed" */
  it.each([
    [
      "is judged without its input and contexts",
      "It is on its way.",
      { read: { input: "", output: "It is on its way.", contexts: "[]" } },
    ],
    ["is skipped without its output as well", "", { skippedFor: "output", onTrace: true }],
  ])("%s, by Ragas Faithfulness", async (_what, output, expected) => {
    const built = dataFor({
      evaluatorType: "ragas/faithfulness",
      mapping: ALL_MAPPED,
      trace: { ...TRACE, input: { value: "" }, output: { value: output } },
    });

    expect(await outcomeOf(built)).toEqual(expected);
  });

  /** @scenario "A trace without an optional field is still evaluated" */
  it.each([
    ["langevals/llm_boolean", "no contexts", {}],
    ["langevals/llm_boolean", "an empty input", { input: { value: "" } }],
    ["langevals/llm_boolean", "an empty output", { output: { value: "" } }],
    ["langevals/llm_boolean", "nothing", { input: { value: "" }, output: { value: "" } }],
    ["langevals/llm_score", "no contexts", {}],
    ["langevals/llm_category", "no contexts", {}],
    ["langevals/competitor_blocklist", "an empty output", { output: { value: "" } }],
  ])("hands %s a trace with %s", async (evaluatorType, _lacks, overrides) => {
    const trace = { ...TRACE, ...overrides };
    const { data } = await dataFor({ evaluatorType, mapping: ALL_MAPPED, trace });

    expect(data).toMatchObject({ input: trace.input?.value, output: trace.output?.value });
  });
});

/** Every built-in check with a required field, and those a trace is skipped without. */
const REQUIRED: [type: string, required: string[], needed: string[]][] = [
  ["azure/jailbreak", ["input"], ["input"]],
  ["azure/prompt_injection", ["input"], ["input"]],
  ["langevals/exact_match", ["output", "expected_output"], []],
  ["langevals/llm_answer_match", ["output", "expected_output"], []],
  ["langevals/off_topic", ["input"], ["input"]],
  ["langevals/query_resolution", ["conversation"], ["conversation"]],
  ["langevals/sentiment", ["input"], ["input"]],
  ["lingua/language_detection", ["output"], ["output"]],
  ["ragas/bleu_score", ["output", "expected_output"], ["expected_output"]],
  ["ragas/context_f1", ["contexts", "expected_contexts"], []],
  ["ragas/context_precision", ["contexts", "expected_contexts"], []],
  ["ragas/context_recall", ["contexts", "expected_contexts"], []],
  ["ragas/factual_correctness", ["output", "expected_output"], []],
  ["ragas/faithfulness", ["output", "contexts"], ["output"]],
  ["ragas/response_context_precision", ["input", "contexts"], []],
  [
    "ragas/response_context_recall",
    ["input", "output", "contexts", "expected_output"],
    ["expected_output"],
  ],
  ["ragas/response_relevancy", ["input", "output"], ["input", "output"]],
  ["ragas/rouge_score", ["output", "expected_output"], ["expected_output"]],
  ["ragas/rubrics_based_scoring", ["input", "output"], []],
  [
    "ragas/sql_query_equivalence",
    ["output", "expected_output", "expected_contexts"],
    ["expected_contexts"],
  ],
  ["ragas/summarization_score", ["output", "contexts"], ["contexts"]],
];

describe("given a built-in check that requires fields", () => {
  const mappingOf = (fields: string[]) =>
    Object.fromEntries(fields.map((key) => [key, { source: "metadata", key }]));
  const cases = REQUIRED.flatMap(([evaluatorType, required, needed]) =>
    required.map((field) => ({
      evaluatorType,
      required,
      field,
      isSkipped: needed.includes(field),
    })),
  );

  /** @scenario "An empty required field is judged where the check has a verdict for it" */
  it.each(cases)(
    "$evaluatorType reads a missing, null or empty $field alike, skipped: $isSkipped",
    async ({ evaluatorType, required, field, isSkipped }) => {
      const texts = Object.fromEntries(required.map((name) => [name, "some text"]));
      const expected = isSkipped
        ? { skippedFor: field, onTrace: true }
        : { read: { ...texts, [field]: "" } };
      for (const value of [undefined, null, ""]) {
        const built = dataFor({
          evaluatorType,
          mapping: mappingOf(required),
          trace: { ...TRACE, metadata: { ...texts, [field]: value } },
        });

        expect(await outcomeOf(built)).toMatchObject(expected);
      }
    },
  );

  /** @scenario "An optional field nothing maps is no error" */
  it.each(
    Object.keys(AVAILABLE_EVALUATORS)
      .filter((type) => type !== "langevals/pairwise_compare")
      .map((type) => [type, findEvaluatorDefinitions(type)[0]?.requiredFields ?? []] as const),
  )("runs %s with only its required fields mapped", async (evaluatorType, required) => {
    const fields = required.length > 0 ? [...required] : ["output"];
    const texts = Object.fromEntries(fields.map((name) => [name, "some text"]));
    const trace = { ...TRACE, metadata: texts };
    const built = dataFor({ evaluatorType, mapping: mappingOf(fields), trace });

    expect(await outcomeOf(built)).toMatchObject({ read: expect.any(Object) });
  });

  it("covers every built-in check whose required fields a trace can hold", () => {
    const covered = [...REQUIRED.map(([type]) => type), "langevals/pairwise_compare"];
    const types = Object.keys(AVAILABLE_EVALUATORS).filter(
      (type) => findEvaluatorDefinitions(type)[0]?.requiredFields.length,
    );

    expect(types.filter((type) => !covered.includes(type))).toEqual([]);
  });
});

describe("given an online SQL Query Equivalence evaluation that maps expected contexts", () => {
  /** @scenario "A trace with no table schemas is skipped by SQL Query Equivalence" */
  it("skips a trace that has none", async () => {
    await expect(
      dataFor({
        evaluatorType: "ragas/sql_query_equivalence",
        mapping: {
          output: { source: "output" },
          expected_output: { source: "input" },
          expected_contexts: { source: "metadata", key: "schemas" },
        },
      }),
    ).rejects.toMatchObject({
      code: "evaluator_missing_field",
      message: "This trace has no expected contexts, so the evaluator skipped it",
      meta: { field: "expected_contexts", onTrace: true },
    });
  });
});

describe("given a trace whose output is the JSON text of an empty list", () => {
  it("sends the text to the evaluator, since a format check reads it as a value", async () => {
    const data = await EvaluationDataService.create(
      createApiFixture<EvaluationExecutionDeps>({}),
    ).buildDataForEvaluation({
      evaluatorType: "langevals/llm_boolean",
      trace: { ...TRACE, output: { value: "[]" } },
      mappings: {
        mapping: { input: { source: "input" }, output: { source: "output" } },
        expansions: [],
      } as never,
      isThreadLevel: false,
      projectId: "project-1",
      renderBudgetTokens: 8_000,
    });

    expect(data).toMatchObject({ type: "default", data: { output: "[]" } });
  });

  /** @scenario "An empty required field is judged where the check has a verdict for it" */
  it("sends an output that is the word null as it was said", async () => {
    const { data } = await dataFor({
      evaluatorType: "langevals/valid_format",
      mapping: { output: { source: "output" } },
      trace: { ...TRACE, output: { value: "null" } },
    });

    expect(data).toEqual({ output: "null" });
  });
});

describe("given an evaluator whose required field nothing maps", () => {
  /** @scenario "A project setup problem is an error, not a skip" */
  it("refuses with a setup error naming the field", async () => {
    await expect(
      dataFor({ evaluatorType: "ragas/faithfulness", mapping: { output: { source: "output" } } }),
    ).rejects.toMatchObject({
      code: "evaluator_config_error",
      meta: { field: "contexts" },
    });
  });
});
