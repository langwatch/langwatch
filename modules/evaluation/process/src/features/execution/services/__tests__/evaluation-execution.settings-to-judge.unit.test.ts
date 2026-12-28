import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import type { EvaluatorApi } from "@langwatch/evaluator-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { Trace } from "@langwatch/trace-contract";
import { describe, expect, it, vi } from "vitest";

import { notKeptMonitorJudgments } from "../../../../__tests__/support/instant-eval-monitor.fixtures.ts";
import { judgeFiles } from "../../../../__tests__/support/judge-files.fixtures.ts";
import {
  EvaluationExecutionService,
  type EvaluationExecutionDeps,
} from "../evaluation-execution.service.ts";

function buildTrace(overrides: Partial<Trace> = {}): Trace {
  return {
    trace_id: "trace-1",
    project_id: "proj-1",
    input: { value: "hello" },
    output: { value: "world" },
    timestamps: { started_at: Date.now(), inserted_at: Date.now() },
    spans: [],
    ...overrides,
  } as Trace;
}

function buildService() {
  const judgeHere = vi
    .fn<NonNullable<EvaluationExecutionDeps["llmJudge"]>["judgeHere"]>()
    .mockResolvedValue({
      kind: "judged",
      result: { status: "processed", score: 0.95, passed: true },
    });

  const traces = {
    readTracesWithSpans: vi.fn().mockResolvedValue([buildTrace()]),
    readThreadsTraces: vi.fn().mockResolvedValue([]),
  };
  const spanDigest = {
    format: vi.fn().mockResolvedValue(""),
    formatThread: vi.fn().mockResolvedValue(""),
  };

  const deps: EvaluationExecutionDeps = {
    isSaas: true,
    traces,
    runs: { findTraceEvaluations: async () => [] },
    authz: {
      authorizeInternal: async () => {
        throw new Error("these cases read no earlier evaluations");
      },
    },
    spanDigest,
    azureSafety: { resolveForTenant: async () => ({ kind: "unconfigured" }) },
    environment: { read: () => ({}) },
    llmJudge: createApiFixture<NonNullable<EvaluationExecutionDeps["llmJudge"]>>(
      { judgeHere },
      "llmJudge",
    ),
    evaluators: createApiFixture<EvaluatorApi>({ augmentResult: ({ result }) => result }),
    workflowExecutor: {
      run: () => {
        throw new Error("the judge path never runs an evaluation workflow");
      },
    },
    judges: {
      judge: () => {
        throw new Error("no judge here is on Instant Evals");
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
    },
    monitorJudgments: notKeptMonitorJudgments(),
    projects: createApiFixture<ProjectApi>({ findOrganizationId: async () => "organization-1" }),
    comparisons: createApiFixture(),
    privacy: createApiFixture<DataPrivacyApi>(),
    media: judgeFiles(),
  };

  return { service: EvaluationExecutionService.create(deps), judgeHere };
}

const defaultParams = {
  projectId: "proj-1",
  traceId: "trace-1",
  evaluatorType: "langevals/llm_boolean",
  settings: null as Record<string, unknown> | null,
  mappings: null,
};

describe("EvaluationExecutionService settings reach the judge", () => {
  describe("given a correctly configured evaluator", () => {
    const USER_SETTINGS = {
      prompt: "Score this answer for factual accuracy.",
      model: "openai/gpt-5-mini",
    } as const;

    /**
     * @scenario "A correctly configured evaluator's settings reach the judge unchanged"
     * @scenario "The judge's model is the recovered settings' own"
     */
    it("forwards the user's settings to the judge unchanged", async () => {
      const { service, judgeHere } = buildService();

      await service.executeForTrace({ ...defaultParams, settings: { ...USER_SETTINGS } });

      expect(judgeHere).toHaveBeenCalledTimes(1);
      expect(judgeHere.mock.calls[0]?.[0].settings).toEqual(USER_SETTINGS);
    });
  });
});
