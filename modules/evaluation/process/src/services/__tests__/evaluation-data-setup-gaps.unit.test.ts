/**
 * @vitest-environment node
 * A field the evaluator reads that is empty on the trace skips it, and a required field nothing
 * maps is a setup error: neither reaches the evaluator to come back as a failed verdict.
 * @see modules/evaluation/specs/evaluator-error-taxonomy.feature
 */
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

function dataFor(input: { evaluatorType: string; mapping: Record<string, unknown> }) {
  return EvaluationDataService.create(
    createApiFixture<EvaluationExecutionDeps>({ installEnvironment: {} }),
  ).buildDataForEvaluation({
    evaluatorType: input.evaluatorType,
    trace: TRACE,
    mappings: { mapping: input.mapping, expansions: [] } as never,
    isThreadLevel: false,
    projectId: "project-1",
    renderBudgetTokens: 8_000,
  });
}

describe("given an LLM judge online evaluation that maps contexts", () => {
  describe("when a trace with no contexts is evaluated", () => {
    /** @scenario "A trace without a field the evaluator reads is skipped, not failed" */
    it("refuses with the per-trace missing field, which the outcome records as a skip", async () => {
      await expect(
        dataFor({
          evaluatorType: "langevals/llm_boolean",
          mapping: {
            input: { source: "input" },
            output: { source: "output" },
            contexts: { source: "contexts" },
          },
        }),
      ).rejects.toMatchObject({
        code: "evaluator_missing_field",
        message: "This trace has no contexts, so the evaluator skipped it",
        meta: { field: "contexts" },
      });
    });

    it("judges a trace whose mapped fields all have values", async () => {
      const data = await dataFor({
        evaluatorType: "langevals/llm_boolean",
        mapping: { input: { source: "input" }, output: { source: "output" } },
      });

      expect(data).toMatchObject({
        type: "default",
        data: { input: "Where is my refund?", output: "It is on its way." },
      });
    });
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
      createApiFixture<EvaluationExecutionDeps>({ installEnvironment: {} }),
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

  /** @scenario "A trace without a field the evaluator reads is skipped, not failed" */
  it("skips a trace whose mapped value is the text a null source is mapped to", async () => {
    await expect(
      EvaluationDataService.create(
        createApiFixture<EvaluationExecutionDeps>({ installEnvironment: {} }),
      ).buildDataForEvaluation({
        evaluatorType: "langevals/llm_boolean",
        trace: { ...TRACE, output: { value: "null" } },
        mappings: {
          mapping: { input: { source: "input" }, output: { source: "output" } },
          expansions: [],
        } as never,
        isThreadLevel: false,
        projectId: "project-1",
        renderBudgetTokens: 8_000,
      }),
    ).rejects.toMatchObject({ code: "evaluator_missing_field", meta: { field: "output" } });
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
