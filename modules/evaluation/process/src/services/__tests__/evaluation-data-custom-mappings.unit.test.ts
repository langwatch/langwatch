/**
 * @vitest-environment node
 * What a workflow or code evaluator reads when its online evaluation maps nothing.
 * @see modules/monitor/specs/monitor-custom-evaluator-inputs.feature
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

function dataFor(input: {
  evaluatorType: string;
  mappings: { mapping: Record<string, unknown>; expansions: string[] } | null;
  upstream?: Record<string, unknown>;
}) {
  return EvaluationDataService.create(
    createApiFixture<EvaluationExecutionDeps>({ installEnvironment: {} }),
  ).buildDataForEvaluation({
    evaluatorType: input.evaluatorType,
    trace: TRACE,
    mappings: input.mappings as never,
    upstream: input.upstream,
    isThreadLevel: false,
    projectId: "project-1",
    renderBudgetTokens: 8_000,
  });
}

describe("given a workflow evaluator whose online evaluation stored an empty mapping", () => {
  describe("when a trace is evaluated", () => {
    /** @scenario A workflow evaluator with an empty mapping fails visibly instead of scoring zero */
    it("refuses with the unmapped-inputs error instead of running on empty values", async () => {
      await expect(
        dataFor({ evaluatorType: "custom/wf-1", mappings: { mapping: {}, expansions: [] } }),
      ).rejects.toMatchObject({
        code: "evaluator_config_error",
        meta: { reason: "inputs_unmapped" },
      });
    });

    /** @scenario A workflow evaluator with an empty mapping fails visibly instead of scoring zero */
    it("refuses a code evaluator the same way", async () => {
      await expect(
        dataFor({ evaluatorType: "code/ev-1", mappings: { mapping: {}, expansions: [] } }),
      ).rejects.toMatchObject({
        code: "evaluator_config_error",
        meta: { reason: "inputs_unmapped" },
      });
    });
  });
});

describe("given a workflow evaluator whose inputs are mapped", () => {
  describe("when a trace is evaluated", () => {
    /** @scenario A workflow evaluator with an empty mapping fails visibly instead of scoring zero */
    it("hands the workflow each mapped input under its own name", async () => {
      const data = await dataFor({
        evaluatorType: "custom/wf-1",
        mappings: {
          mapping: {
            user_question: { source: "input" },
            agent_answer: { source: "output" },
          },
          expansions: [],
        },
      });

      expect(data).toMatchObject({
        type: "custom",
        data: { user_question: "Where is my refund?", agent_answer: "It is on its way." },
      });
    });
  });
});
