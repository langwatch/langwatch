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
