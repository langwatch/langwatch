import { onlineEvaluationEstimateEngineSchema } from "@langwatch/evaluation-contract";
import { AVAILABLE_EVALUATORS } from "@langwatch/evaluator-contract";
import { missingMonitorVariablesOf } from "@langwatch/monitor-contract";
import { describe, expect, it } from "vitest";

import { monitorEvaluatorReadsOf } from "../monitor-evaluator-reads.rules.ts";

type EvaluatorVersion = Parameters<typeof monitorEvaluatorReadsOf>[0];

const evaluatorOf = (version: Partial<EvaluatorVersion>): EvaluatorVersion => ({
  id: "evaluator_1",
  type: "evaluator",
  config: {},
  workflowId: null,
  fields: [],
  ...version,
});

const FIELDS = [
  { identifier: "answer", type: "str" },
  { identifier: "tone", type: "str", optional: true },
];

describe("monitorEvaluatorReadsOf()", () => {
  /** @scenario "Each kind of evaluator says which names it reads from the query" */
  it.each([
    [
      "an LLM judge",
      evaluatorOf({
        config: {
          evaluatorType: "langevals/llm_category",
          settings: {
            model: "openai/gpt-5-mini",
            prompt: "{{system_instructions}} {{input}} {{ output }} {{input}}",
          },
        },
      }),
      {
        checkType: "langevals/llm_category",
        variables: ["input", "output"],
        needsAll: true,
        engine: {
          kind: "llm_judge",
          model: "openai/gpt-5-mini",
          prompt: "{{system_instructions}} {{input}} {{ output }} {{input}}",
        },
      },
    ],
    [
      "an agent judge",
      evaluatorOf({
        config: {
          evaluatorType: "langwatch/agent_judge",
          settings: { model: "openai/gpt-6-luna", prompt: "Is {{output}} true?" },
        },
      }),
      {
        checkType: "langwatch/agent_judge",
        variables: ["output"],
        needsAll: true,
        engine: { kind: "agent", model: "openai/gpt-6-luna", prompt: "Is {{output}} true?" },
      },
    ],
    [
      "PII detection",
      evaluatorOf({ config: { evaluatorType: "presidio/pii_detection" }, fields: FIELDS }),
      {
        checkType: "presidio/pii_detection",
        variables: ["input", "output"],
        needsAll: false,
        engine: { kind: "pii" },
      },
    ],
    [
      "a deterministic evaluator",
      evaluatorOf({
        config: { evaluatorType: "langwatch/query", settings: { column: "is_long" } },
      }),
      {
        checkType: "langwatch/query",
        variables: ["is_long"],
        needsAll: true,
        engine: { kind: "query" },
      },
    ],
    [
      "a code evaluator",
      evaluatorOf({ type: "code", fields: FIELDS }),
      {
        checkType: "code/evaluator_1",
        variables: ["answer"],
        needsAll: true,
        engine: { kind: "code" },
      },
    ],
    [
      "a workflow evaluator",
      evaluatorOf({ type: "workflow", workflowId: "workflow_1", fields: FIELDS }),
      {
        checkType: "custom/workflow_1",
        variables: ["answer"],
        needsAll: true,
        engine: { kind: "code" },
      },
    ],
  ])("answers the names %s reads and its checkType", (_kind, evaluator, reads) => {
    expect(monitorEvaluatorReadsOf(evaluator)).toEqual(reads);
  });
});

/** The evaluators of the catalogue that require no input and take optional ones. */
const OPTIONAL_ONLY = Object.entries(AVAILABLE_EVALUATORS).filter(
  ([, { requiredFields, optionalFields }]) =>
    requiredFields.length === 0 && optionalFields.length > 0,
);

describe("monitorEvaluatorReadsOf() on an evaluator that requires no input", () => {
  /** @scenario "A built-in evaluator with only optional inputs reads any one of them" */
  it("reads any one of its optional inputs", () => {
    const reads = OPTIONAL_ONLY.map(([evaluatorType, { optionalFields }]) => {
      const fields = optionalFields.map((identifier) => ({
        identifier,
        type: "str",
        optional: true,
      }));
      return monitorEvaluatorReadsOf(evaluatorOf({ config: { evaluatorType }, fields }));
    });
    const personalData = reads.find(({ checkType }) => checkType === "presidio/pii_detection");

    expect(personalData).toEqual({
      checkType: "presidio/pii_detection",
      variables: ["input", "output"],
      needsAll: false,
      engine: { kind: "pii" },
    });
    expect(missingMonitorVariablesOf({ reads: personalData!, selected: ["conversation"] })).toEqual(
      ["input", "output"],
    );
    expect(reads.map(({ checkType }) => checkType)).toEqual(
      expect.arrayContaining(["langevals/basic", "langevals/valid_format"]),
    );
    for (const { checkType, variables } of reads) expect(variables, checkType).not.toEqual([]);
  });

  it("reads no name when the evaluator declares none", () => {
    expect(monitorEvaluatorReadsOf(evaluatorOf({ type: "code" }))).toMatchObject({
      variables: [],
      needsAll: true,
    });
  });
});

describe("monitorEvaluatorReadsOf() on a judge", () => {
  const judge = (config: Record<string, unknown>, engine?: unknown) =>
    monitorEvaluatorReadsOf(
      evaluatorOf({
        config: { evaluatorType: "langevals/llm_boolean", ...config },
        ...(engine ? { engine } : {}),
      }),
    );

  /** @scenario "A judge whose prompt names no variable reads the trace's content" */
  it("reads any of the content where the prompt names nothing", () => {
    const reads = { variables: ["input", "output", "contexts"], needsAll: false };

    expect(judge({ settings: { prompt: "Is it polite?" } })).toMatchObject(reads);
    expect(
      judge(
        { settings: { prompt: "Is it polite?", model: "langwatch/instant-evals" } },
        { kind: "decision", resultType: "pass_fail" },
      ),
    ).toMatchObject(reads);
    expect(judge({ settings: { prompt: "{{system_instructions}}" } })).toMatchObject({
      variables: [],
      needsAll: true,
    });
  });

  /** @scenario "A judge written as messages reads the names its messages hold" */
  it("reads the names in the messages, not only in the system prompt", () => {
    const messages = [
      { role: "system", content: "Compare the answers." },
      { role: "user", content: "{{output}} or {{expected}}?" },
    ];

    expect(judge({ settings: { prompt: "Compare the answers.", messages } })).toMatchObject({
      variables: ["output", "expected"],
      needsAll: true,
    });
  });

  /** @scenario "A variable a condition can do without is not missing" */
  it("does not need the names a condition can do without", () => {
    const optional = "{% if expected %}{{expected}}{% endif %}";

    expect(judge({ settings: { prompt: `{{output}} ${optional}` } })).toMatchObject({
      variables: ["output"],
      needsAll: true,
    });
    expect(judge({ settings: { prompt: optional } })).toMatchObject({
      variables: ["input", "output", "contexts", "expected"],
      needsAll: false,
    });
  });

  /** @scenario "A judge's nested settings replace its older top-level ones" */
  it("reads the nested settings alone, and the top-level ones without any", () => {
    const older = { model: "openai/older", prompt: "{{older}}" };

    expect(judge({ ...older, settings: { prompt: "{{input}}" } })).toMatchObject({
      variables: ["input"],
      engine: { kind: "llm_judge", prompt: "{{input}}" },
    });
    expect(judge({ ...older, settings: { prompt: "{{input}}" } }).engine).not.toHaveProperty(
      "model",
    );
    expect(judge({ ...older, settings: {} })).toMatchObject({ variables: ["older"] });
  });

  /** @scenario "A decision model is priced for every question it asks" */
  it("counts the verdict, the extra questions and the reasons", () => {
    const questions = [1, 2, 3, 4].map((index) => ({
      id: `question_${index}`,
      kind: "boolean",
      instructions: "Did they ask for a refund?",
    }));
    const { engine } = judge(
      { settings: { prompt: "{{input}}", model: "langwatch/instant-evals" } },
      {
        kind: "decision",
        resultType: "pass_fail",
        questions,
        reasons: { options: [{ name: "rude", description: "" }], askWhen: "fail" },
      },
    );

    expect(engine).toMatchObject({
      kind: "decision",
      questions: 6,
      resultType: "pass_fail",
      extraQuestions: questions,
      reasons: [{ name: "rude", description: "" }],
    });
    expect(onlineEvaluationEstimateEngineSchema.validate(engine)).toBe(true);
  });

  /** @scenario "A stored question scored 0 to 100 keeps running, and only a save refuses it" */
  it("answers a stored 0 to 100 question on the ten levels a run asks, which an estimate takes", () => {
    const effort = { id: "effort", kind: "score", instructions: "How much effort?" };
    const { engine } = judge(
      { settings: { prompt: "{{input}}", model: "langwatch/instant-evals" } },
      {
        kind: "decision",
        resultType: "pass_fail",
        questions: [{ ...effort, range: { min: 0, max: 100 } }],
      },
    );

    expect(engine).toMatchObject({ extraQuestions: [{ ...effort, range: { min: 1, max: 10 } }] });
    expect(onlineEvaluationEstimateEngineSchema.validate(engine)).toBe(true);
  });
});

describe("missingMonitorVariablesOf()", () => {
  it("names what is not selected, and nothing when one of an any-of pair is", () => {
    const variables = ["input", "output"];

    expect(
      missingMonitorVariablesOf({ reads: { variables, needsAll: true }, selected: ["input"] }),
    ).toEqual(["output"]);
    expect(
      missingMonitorVariablesOf({ reads: { variables, needsAll: false }, selected: ["input"] }),
    ).toEqual([]);
    expect(
      missingMonitorVariablesOf({ reads: { variables, needsAll: false }, selected: ["text"] }),
    ).toEqual(["input", "output"]);
  });
});
