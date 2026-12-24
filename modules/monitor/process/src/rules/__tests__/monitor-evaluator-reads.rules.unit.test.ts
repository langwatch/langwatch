import { onlineEvaluationEstimateEngineSchema } from "@langwatch/evaluation-contract";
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

    expect(engine).toMatchObject({ kind: "decision", questions: 6 });
    expect(onlineEvaluationEstimateEngineSchema.safeParse(engine).success).toBe(true);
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
