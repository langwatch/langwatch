/**
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-llm-judge.feature
 */
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import type { EvaluatorApi, EvaluatorEngine } from "@langwatch/evaluator-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import {
  AiCallFailedError,
  ModelNotConfiguredError,
  type ModelProviderApi,
} from "@langwatch/model-provider-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { Trace } from "@langwatch/trace-contract";
import { describe, expect, it, vi } from "vitest";

import { notKeptMonitorJudgments } from "../../../../__tests__/support/instant-eval-monitor.fixtures.ts";
import type { LangevalsEvaluatorService } from "../../../evaluators/services/langevals-evaluator.service.ts";
import { EvaluationExecutionService } from "../evaluation-execution.service.ts";
import { EvaluationLlmJudgeService } from "../evaluation-llm-judge.service.ts";

const MODEL = "openai/gpt-6-luna";
const PASS_FAIL: EvaluatorEngine = { kind: "llm_judge", resultType: "pass_fail" };

function buildTrace(overrides: Partial<Trace> = {}): Trace {
  return {
    trace_id: "trace-1",
    project_id: "proj-1",
    input: { value: "Where is my order?" },
    output: { value: "It ships tomorrow." },
    timestamps: { started_at: Date.now(), inserted_at: Date.now() },
    spans: [],
    ...overrides,
  } as Trace;
}

type JudgeStructured = ModelProviderApi["judgeStructured"];

function buildService({
  flag = async () => true,
  judgeStructured = vi.fn<JudgeStructured>().mockResolvedValue({
    object: { reasoning: "The output answers the question.", result: true },
    model: MODEL,
    usage: {
      inputTokens: 120,
      cacheReadInputTokens: 0,
      cacheWriteInputTokens: 0,
      outputTokens: 20,
      reasoningTokens: 0,
    },
    costUsd: 0.0004,
  }),
  trace = buildTrace(),
  augmentResult = ({ result }: { result: unknown }) => result,
}: {
  flag?: () => Promise<boolean>;
  judgeStructured?: ReturnType<typeof vi.fn<JudgeStructured>>;
  trace?: Trace;
  augmentResult?: (input: { result: unknown }) => unknown;
} = {}) {
  const evaluate = vi
    .fn<LangevalsEvaluatorService["evaluate"]>()
    .mockResolvedValue({ status: "processed", score: 1, passed: true, details: "langevals" });
  const isEnabled = vi.fn(flag);
  const augment = vi.fn(augmentResult);
  const evaluators = createApiFixture<EvaluatorApi>({
    augmentResult: (input) => augment(input) as ReturnType<EvaluatorApi["augmentResult"]>,
  });
  const projects = createApiFixture<ProjectApi>({ findOrganizationId: async () => "org-1" });
  const service = EvaluationExecutionService.create({
    traces: {
      readTracesWithSpans: vi.fn().mockResolvedValue([trace]),
      readThreadsTraces: vi.fn().mockResolvedValue([]),
    },
    runs: { findTraceEvaluations: async () => [] },
    authz: {
      authorizeInternal: async () => {
        throw new Error("these cases read no earlier evaluations");
      },
    },
    spanDigest: { format: vi.fn().mockResolvedValue(""), formatThread: vi.fn() },
    modelEnvResolver: { resolveForEvaluator: vi.fn().mockResolvedValue({ env: {}, headers: {} }) },
    langevalsClient: { evaluate },
    evaluators,
    workflowExecutor: {
      run: () => {
        throw new Error("no workflow runs here");
      },
    },
    judges: {
      judge: () => {
        throw new Error("no judge here is on Instant Evals");
      },
    },
    decisionModels: { resolveDecisionModel: async () => ({ kind: "langwatch" }) },
    judgeRouting: { isRouted: async () => false, isHostedOff: async () => false },
    monitorJudgments: notKeptMonitorJudgments(),
    projects,
    installEnvironment: {},
    privacy: createApiFixture<DataPrivacyApi>(),
    llmJudge: EvaluationLlmJudgeService.create({
      // A vi.fn mock loses the generic signature, so it is handed over as the generic it stubs.
      models: createApiFixture<ModelProviderApi>({
        judgeStructured: judgeStructured as unknown as JudgeStructured,
      }),
      flags: createApiFixture<FeatureFlagApi>({ isEnabled }),
      projects,
      evaluators,
    }),
  });
  return { service, evaluate, judgeStructured, isEnabled, augment };
}

const judgeRun = {
  projectId: "proj-1",
  traceId: "trace-1",
  evaluatorType: "langevals/llm_boolean",
  settings: { model: MODEL, prompt: "Return false when the output is rude" },
  mappings: null,
  engine: PASS_FAIL,
};

describe("Feature: An online evaluation's LLM judge runs in TypeScript", () => {
  describe("given a project with release_online_evaluations_editor on", () => {
    describe("when a pass/fail LLM judge evaluation runs for a trace", () => {
      /** @scenario An LLM judge engine runs in TypeScript while the flag is on */
      it("asks judgeStructured with the evaluator's model and never calls langevals", async () => {
        const { service, evaluate, judgeStructured, isEnabled } = buildService();

        const result = await service.execute(judgeRun);

        expect(evaluate).not.toHaveBeenCalled();
        expect(isEnabled).toHaveBeenCalledWith("release_online_evaluations_editor", {
          kind: "project",
          projectId: "proj-1",
          organizationId: "org-1",
        });
        const call = judgeStructured.mock.calls[0]?.[0];
        expect(call).toMatchObject({ projectId: "proj-1", model: MODEL });
        expect(call?.system).toContain("Return false when the output is rude");
        expect(result).toMatchObject({
          status: "processed",
          passed: true,
          score: 1,
          details: "The output answers the question.",
          cost: { amount: 0.0004, currency: "USD" },
        });
      });
    });

    describe("when a decision model judge, a specialised check or a run with no engine runs", () => {
      /** @scenario Only the LLM judge engine moves; a decision model and other engines do not */
      it("runs each on langevals as before", async () => {
        const { service, evaluate, judgeStructured } = buildService();

        await service.execute({
          ...judgeRun,
          engine: { kind: "decision", resultType: "pass_fail" },
        });
        await service.execute({
          ...judgeRun,
          evaluatorType: "openai/moderation",
          engine: { kind: "specialised", evaluatorType: "openai/moderation" },
        });
        await service.execute({ ...judgeRun, engine: null });

        expect(judgeStructured).not.toHaveBeenCalled();
        expect(evaluate).toHaveBeenCalledTimes(3);
      });
    });

    describe("when the trace's ingestion dropped a PII category", () => {
      /** @scenario The verdict goes through the shared result augmenter */
      it("passes the verdict through the shared augmenter with the dropped categories", async () => {
        const { service, augment } = buildService({
          trace: buildTrace({
            privacy: { droppedCategories: ["EMAIL_ADDRESS"] },
          } as Partial<Trace>),
        });

        await service.execute(judgeRun);

        expect(augment).toHaveBeenCalledWith(
          expect.objectContaining({
            evaluatorType: "langevals/llm_boolean",
            droppedCategories: ["EMAIL_ADDRESS"],
            result: expect.objectContaining({ passed: true }),
          }),
        );
      });
    });

    describe("when the trace has nothing to read", () => {
      /** @scenario A judge with nothing to read is skipped without a call */
      it("skips and calls no model", async () => {
        const { service, judgeStructured } = buildService({
          trace: buildTrace({ input: undefined, output: undefined }),
        });

        const result = await service.execute(judgeRun);

        expect(judgeStructured).not.toHaveBeenCalled();
        expect(result).toMatchObject({ status: "skipped", details: "No content to evaluate" });
      });
    });

    describe("when the judge call fails at the provider after its retries", () => {
      /** @scenario A provider failure records an error result, not an unknown failure */
      it("records an error with the provider's message", async () => {
        const judgeStructured = vi.fn<JudgeStructured>().mockRejectedValue(
          new AiCallFailedError({
            featureKey: "evaluator.create_default",
            role: "DEFAULT",
            featureDisplayName: "New evaluator model",
            originalErrorMessage: "429 Too Many Requests",
          }),
        );
        const { service } = buildService({ judgeStructured });

        const result = await service.execute(judgeRun);

        expect(result).toMatchObject({
          status: "error",
          error: "The judge model call failed: 429 Too Many Requests",
        });
      });
    });

    describe("when no provider serves the evaluator's model", () => {
      /** @scenario A refusal the customer can fix is thrown to be reported as a skip */
      it("throws the model provider's refusal", async () => {
        const refusal = new ModelNotConfiguredError({
          featureKey: "evaluator.create_default",
          role: "DEFAULT",
          featureDisplayName: "New evaluator model",
          projectId: "proj-1",
        });
        const judgeStructured = vi.fn<JudgeStructured>().mockRejectedValue(refusal);
        const { service } = buildService({ judgeStructured });

        await expect(service.execute(judgeRun)).rejects.toBe(refusal);
        expect(refusal.fault).toBe("customer");
        expect(refusal.retryable).toBe(false);
      });
    });
  });

  describe("given a project with release_online_evaluations_editor off", () => {
    /** @scenario The flag off keeps the LLM judge on langevals */
    it("answers on langevals and never calls judgeStructured", async () => {
      const { service, evaluate, judgeStructured } = buildService({ flag: async () => false });

      const result = await service.execute(judgeRun);

      expect(judgeStructured).not.toHaveBeenCalled();
      expect(evaluate).toHaveBeenCalledTimes(1);
      expect(result).toMatchObject({ details: "langevals" });
    });
  });

  describe("given a project whose flag read fails", () => {
    /** @scenario A flag that cannot be read keeps the LLM judge on langevals */
    it("answers on langevals and the run is not held up", async () => {
      const { service, evaluate, judgeStructured } = buildService({
        flag: async () => {
          throw new Error("flag store down");
        },
      });

      const result = await service.execute(judgeRun);

      expect(judgeStructured).not.toHaveBeenCalled();
      expect(evaluate).toHaveBeenCalledTimes(1);
      expect(result.status).toBe("processed");
    });
  });
});
