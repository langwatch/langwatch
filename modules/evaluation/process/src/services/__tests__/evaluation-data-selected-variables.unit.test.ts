/**
 * @vitest-environment node
 * What an evaluator reads from the variables an online evaluation's statement selected. ADR-246.
 * @see modules/evaluation/specs/online-evaluation-microbatch.feature
 * @see modules/evaluation/specs/online-evaluation-dependent.feature
 */
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { Trace } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import type { EvaluationExecutionDeps } from "../../features/execution/services/evaluation-execution.service.ts";
import { draftDataOfVariables } from "../../rules/evaluation-dispatch.rules.ts";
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
  variables?: Record<string, unknown>;
  upstream?: Record<string, unknown>;
}) {
  return EvaluationDataService.create(
    createApiFixture<EvaluationExecutionDeps>({ editorFlag: { isOn: async () => true } }),
  ).buildDataForEvaluation({
    evaluatorType: input.evaluatorType,
    trace: TRACE,
    mappings: null,
    variables: input.variables,
    upstream: input.upstream,
    isThreadLevel: false,
    projectId: "project-1",
    renderBudgetTokens: 8_000,
  });
}

describe("given a matched run carrying the statement's variables", () => {
  describe("when a selected text variable is an empty string", () => {
    /** @scenario "A matched run skips the in-memory match and reads the carried variables" */
    it("keeps the empty string, so the evaluator compares against it", async () => {
      const data = await dataFor({
        evaluatorType: "langevals/exact_match",
        variables: { output: "answer", expected_output: "" },
      });

      expect(data).toMatchObject({
        type: "default",
        data: { output: "answer", expected_output: "" },
      });
    });
  });

  describe("when a selected text variable is the word null", () => {
    /** @scenario "The word null in a trace is judged in a test as in the live run" */
    it("hands a judge the same data in the live run and in a draft's", async () => {
      const evaluatorType = "langevals/llm_boolean";
      const variables = { output: "null" };

      const live = await dataFor({ evaluatorType, variables });

      expect(live).toMatchObject({ data: { output: "null" }, isNullText: true });
      expect(live).toMatchObject(draftDataOfVariables({ evaluatorType, variables }));
    });
  });

  describe("when the evaluator is a custom one", () => {
    /** @scenario "A matched run skips the in-memory match and reads the carried variables" */
    it("passes the variables through as selected", async () => {
      const data = await dataFor({
        evaluatorType: "custom/judge",
        variables: { question: "", answer: "no" },
      });

      expect(data).toEqual({ type: "custom", data: { question: "", answer: "no" } });
    });
  });

  describe("when a dependent query selected nothing and the mappings build the data", () => {
    /** @scenario "A dependent query that selects no variables still hands the judge the upstream result" */
    it("adds the upstream result beside the mapped trace fields", async () => {
      const data = await dataFor({
        evaluatorType: "custom/judge",
        upstream: { upstream_result: "unresolved", upstream_details: "" },
      });

      expect(data).toMatchObject({
        type: "custom",
        data: { upstream_result: "unresolved", upstream_details: "" },
      });
    });
  });
});
