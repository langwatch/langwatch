import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import type { EvaluatorApi } from "@langwatch/evaluator-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { Trace } from "@langwatch/trace-contract";
import { describe, expect, it, type Mock, vi } from "vitest";

import { notKeptMonitorJudgments } from "../../../../__tests__/support/instant-eval-monitor.fixtures.ts";
import { judgeFiles } from "../../../../__tests__/support/judge-files.fixtures.ts";
import type { EvaluatorModelEnvService } from "../../../evaluators/services/evaluator-model-env.service.ts";
import type { LangevalsEvaluatorService } from "../../../evaluators/services/langevals-evaluator.service.ts";
import {
  EvaluationExecutionService,
  type EvaluationExecutionDeps,
} from "../evaluation-execution.service.ts";

// An LLM judge has no required fields, so the fixed trace's input and output are enough.
const BUILTIN_EVALUATOR = "langevals/llm_boolean";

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

function buildService(
  overrides: {
    resolveForEvaluator?: Mock<EvaluatorModelEnvService["resolveForEvaluator"]>;
    evaluate?: Mock<LangevalsEvaluatorService["evaluate"]>;
  } = {},
) {
  const resolveForEvaluator =
    overrides.resolveForEvaluator ??
    vi
      .fn<EvaluatorModelEnvService["resolveForEvaluator"]>()
      .mockResolvedValue({ env: {}, headers: {} });
  const evaluate =
    overrides.evaluate ??
    vi
      .fn<LangevalsEvaluatorService["evaluate"]>()
      .mockResolvedValue({ status: "processed", score: 0.95, passed: true });

  const traces = {
    readTracesWithSpans: vi.fn().mockResolvedValue([buildTrace()]),
    readThreadsTraces: vi.fn().mockResolvedValue([]),
  };
  const spanDigest = {
    format: vi.fn().mockResolvedValue(""),
    formatThread: vi.fn().mockResolvedValue(""),
  };
  const modelEnvResolver = { resolveForEvaluator };
  const langevalsClient = { evaluate };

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
    modelEnvResolver,
    langevalsClient,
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
      isLangWatchJudgeOn: async () => false,
    },
    monitorJudgments: notKeptMonitorJudgments(),
    projects: createApiFixture<ProjectApi>({ findOrganizationId: async () => "organization-1" }),
    comparisons: createApiFixture(),
    privacy: createApiFixture<DataPrivacyApi>(),
    media: judgeFiles(),
  };

  return { service: EvaluationExecutionService.create(deps), resolveForEvaluator, evaluate };
}

const defaultParams = {
  projectId: "proj-1",
  traceId: "trace-1",
  evaluatorType: BUILTIN_EVALUATOR,
  settings: null as Record<string, unknown> | null,
  mappings: null,
};

describe("EvaluationExecutionService settings reach the judge", () => {
  describe("given settings recovered from a top-level config", () => {
    /** @scenario Model environment is resolved from the recovered settings */
    it("resolves the model environment from the settings that carry the prompt", async () => {
      const { service, resolveForEvaluator } = buildService();

      await service.executeForTrace({
        ...defaultParams,
        settings: {
          prompt: "Score this answer for factual accuracy.",
          model: "openai/gpt-5-mini",
        },
      });

      expect(resolveForEvaluator).toHaveBeenCalledWith(
        expect.objectContaining({
          settings: expect.objectContaining({ model: "openai/gpt-5-mini" }),
        }),
      );
    });
  });

  describe("given a correctly configured evaluator", () => {
    const USER_SETTINGS = {
      prompt: "Score this answer for factual accuracy.",
      model: "openai/gpt-5-mini",
    } as const;

    /** @scenario A correctly configured evaluator's settings reach the judge unchanged */
    it("forwards the user's settings to the judge unchanged", async () => {
      const { service, evaluate } = buildService();

      await service.executeForTrace({ ...defaultParams, settings: { ...USER_SETTINGS } });

      const payload = evaluate.mock.calls[0]?.[0] as { settings?: Record<string, unknown> };

      // Guard first: an empty capture would make the equality below vacuous.
      expect(Object.keys(payload?.settings ?? {})).not.toHaveLength(0);
      expect(payload?.settings).toEqual(USER_SETTINGS);
    });

    it("reaches the judge at all with this fixture type", async () => {
      const { service, evaluate } = buildService();

      await service.executeForTrace({ ...defaultParams, settings: { ...USER_SETTINGS } });

      expect(evaluate).toHaveBeenCalledTimes(1);
    });
  });
});
