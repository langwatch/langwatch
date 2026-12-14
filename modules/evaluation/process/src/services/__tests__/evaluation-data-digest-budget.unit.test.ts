/**
 * @vitest-environment node
 * The LLM-readable trace an evaluator reads, rendered under the judge's budget or the variable's
 * own literal budget when that is smaller. ADR-239.
 * @see modules/evaluation/specs/online-evaluation-trace-matching.feature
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

function serviceRendering(budgets: number[]) {
  return EvaluationDataService.create(
    createApiFixture<EvaluationExecutionDeps>({
      spanDigest: createApiFixture<EvaluationExecutionDeps["spanDigest"]>({
        format: async ({ maxTokens }) => {
          budgets.push(maxTokens);
          return `digest under ${maxTokens}`;
        },
      }),
    }),
  );
}

function build({ maxTokens, judgeBudget }: { maxTokens?: number; judgeBudget: number }) {
  const budgets: number[] = [];
  const data = serviceRendering(budgets).buildDataForEvaluation({
    evaluatorType: "custom/judge",
    trace: TRACE,
    mappings: {
      mapping: {
        transcript:
          maxTokens === undefined
            ? { source: "formatted_trace" }
            : { source: "formatted_trace", maxTokens },
      },
      expansions: [],
    },
    isThreadLevel: false,
    projectId: "project-1",
    renderBudgetTokens: judgeBudget,
  });
  return { data, budgets };
}

describe("given a trace-level evaluation reading the LLM-readable trace", () => {
  describe("when its variable names a budget smaller than the judge's", () => {
    /** @scenario "A readable trace with a literal token budget renders under that budget" */
    it("renders the digest under the variable's budget", async () => {
      const { data, budgets } = build({ maxTokens: 2_000, judgeBudget: 8_000 });

      expect(await data).toEqual({
        type: "custom",
        data: expect.objectContaining({ transcript: "digest under 2000" }),
      });
      expect(budgets).toEqual([2_000]);
    });
  });

  describe("when its variable names a budget larger than the judge's", () => {
    /** @scenario "A readable trace with a literal token budget renders under that budget" */
    it("keeps the judge's budget, so the judge's window still holds", async () => {
      const { data, budgets } = build({ maxTokens: 50_000, judgeBudget: 8_000 });

      await data;
      expect(budgets).toEqual([8_000]);
    });
  });

  describe("when its variable names no budget", () => {
    it("renders under the judge's budget as before", async () => {
      const { data, budgets } = build({ judgeBudget: 8_000 });

      await data;
      expect(budgets).toEqual([8_000]);
    });
  });
});
