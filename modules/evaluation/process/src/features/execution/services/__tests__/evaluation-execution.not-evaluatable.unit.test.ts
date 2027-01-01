/**
 * @vitest-environment node
 * @see modules/evaluation/specs/evaluation-result-columns.feature
 */
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import type { EvaluatorApi } from "@langwatch/evaluator-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { Trace } from "@langwatch/trace-contract";
import { describe, expect, it, vi } from "vitest";

import { ownProof } from "../../../../__tests__/support/authorization-proofs.fixture.ts";
import { notKeptMonitorJudgments } from "../../../../__tests__/support/instant-eval-monitor.fixtures.ts";
import { judgeFiles } from "../../../../__tests__/support/judge-files.fixtures.ts";
import { EvaluationExecutionService } from "../evaluation-execution.service.ts";

function buildService({ evaluatorAnswer }: { evaluatorAnswer: "processed" | "skipped" }) {
  const trace: Trace = {
    trace_id: "trace-1",
    project_id: "proj-1",
    metadata: {},
    input: { value: "hi" },
    output: { value: "hello" },
    timestamps: { started_at: 1, inserted_at: 1, updated_at: 1 },
    spans: [],
  };
  const evaluate = vi.fn(async () =>
    evaluatorAnswer === "skipped"
      ? { status: "skipped" as const, details: "Nothing to judge" }
      : { status: "processed" as const, passed: true },
  );
  const service = EvaluationExecutionService.create({
    comparisons: createApiFixture(),
    isSaas: true,
    media: judgeFiles(),
    traces: { readTracesWithSpans: async () => [trace], readThreadsTraces: async () => [] },
    runs: { findTraceEvaluations: async () => [] },
    authz: { authorizeInternal: async ({ projectId }) => ownProof({ projectId }) },
    spanDigest: { format: async () => "", formatThread: async () => "" },
    modelEnvResolver: { resolveForEvaluator: async () => ({ env: {}, headers: {} }) },
    langevalsClient: { evaluate },
    evaluators: createApiFixture<EvaluatorApi>({ augmentResult: ({ result }) => result }),
    workflowExecutor: {
      run: () => {
        throw new Error("no workflow here");
      },
    },
    judges: {
      judge: () => {
        throw new Error("no judge here");
      },
      routedSearchCall: async () => ({ outcome: "unrouted" }),
    },
    projectModels: { findModelToCall: async () => null },
    decisionModels: {
      resolveDecisionModel: async () => ({ kind: "langwatch" }),
      listDecisionModelsForProject: async () => [],
    },
    judgeRouting: {
      isRouted: async () => false,
      isInstantRouted: async () => false,
      isHostedOff: async () => false,
      isLangWatchJudgeOn: async () => false,
    },
    monitorJudgments: notKeptMonitorJudgments(),
    projects: createApiFixture<ProjectApi>({ findOrganizationId: async () => "organization-1" }),
    privacy: createApiFixture<DataPrivacyApi>(),
  });
  return { service, evaluate };
}

describe("a skip from the trace versus a skip from the evaluator", () => {
  describe("given a thread-based monitor and a trace with no thread_id", () => {
    /** @scenario A trace the pipeline cannot evaluate records no run */
    it("marks the skip as not evaluatable without calling the evaluator", async () => {
      const { service, evaluate } = buildService({ evaluatorAnswer: "processed" });

      const result = await service.executeForTrace({
        projectId: "proj-1",
        traceId: "trace-1",
        evaluatorType: "langevals/llm_boolean",
        settings: { model: "openai/gpt-5-mini" },
        mappings: {
          mapping: { input: { source: "input" }, output: { source: "output" } },
          expansions: [],
        },
        level: "thread",
      });

      expect(result).toMatchObject({ status: "skipped", notEvaluatable: true });
      expect(evaluate).not.toHaveBeenCalled();
    });
  });

  describe("given an evaluator that answers skipped", () => {
    /** @scenario An evaluator that answers skipped records a skipped run with its result columns */
    it("returns the evaluator's skip unmarked", async () => {
      const { service, evaluate } = buildService({ evaluatorAnswer: "skipped" });

      const result = await service.executeForTrace({
        projectId: "proj-1",
        traceId: "trace-1",
        evaluatorType: "langevals/llm_boolean",
        settings: { model: "openai/gpt-5-mini" },
        mappings: {
          mapping: { input: { source: "input" }, output: { source: "output" } },
          expansions: [],
        },
        level: "trace",
      });

      expect(evaluate).toHaveBeenCalledTimes(1);
      expect(result).toMatchObject({ status: "skipped", details: "Nothing to judge" });
      expect(result).not.toHaveProperty("notEvaluatable");
    });
  });
});
