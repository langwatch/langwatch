import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import {
  API_KEYS_AND_SECRETS_DETECTION,
  EXACT_CHECK_ENGINE_UNAVAILABLE,
  type EvaluatorApi,
  type EvaluatorResultAugmentationInput,
  type NativeEvaluatorExecutionInput,
  type SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, type Mock, vi } from "vitest";

import { notKeptMonitorJudgments } from "../../../../__tests__/support/instant-eval-monitor.fixtures.ts";
import { judgeFiles } from "../../../../__tests__/support/judge-files.fixtures.ts";
import type { LangevalsEvaluatorService } from "../../../evaluators/services/langevals-evaluator.service.ts";
import {
  EvaluationExecutionService,
  type EvaluationExecutionDeps,
} from "../evaluation-execution.service.ts";

/**
 * Only executeNative and augmentResult are exercised by this dispatch path;
 * every other capability throws so an unexpected call fails loudly.
 */
function createFakeEvaluatorApi() {
  const executeNative = vi.fn(
    async (_input: NativeEvaluatorExecutionInput): Promise<SingleEvaluationResult> => ({
      status: "processed",
      passed: false,
      score: 1,
      details: "Detected 1 secret: provider_api_key (1)",
    }),
  );

  const augmentResult = vi.fn(
    (input: EvaluatorResultAugmentationInput): SingleEvaluationResult => input.result,
  );

  return { api: createApiFixture<EvaluatorApi>({ executeNative, augmentResult }), executeNative };
}

function unused(member: string) {
  return (): never => {
    throw new Error(`${member} is not reached by the guardrail dispatch`);
  };
}

function buildService(
  langevalsEvaluate: Mock<LangevalsEvaluatorService["evaluate"]>,
  resolveForEvaluator: EvaluationExecutionDeps["modelEnvResolver"]["resolveForEvaluator"] = unused(
    "modelEnvResolver.resolveForEvaluator",
  ),
) {
  const { api: evaluators, executeNative } = createFakeEvaluatorApi();
  const deps: EvaluationExecutionDeps = {
    isSaas: true,
    runs: { findTraceEvaluations: async () => [] },
    authz: {
      authorizeInternal: async () => {
        throw new Error("these cases read no earlier evaluations");
      },
    },
    traces: {
      readTracesWithSpans: unused("traces.readTracesWithSpans"),
      readThreadsTraces: unused("traces.readThreadsTraces"),
    },
    spanDigest: {
      format: unused("spanDigest.format"),
      formatThread: unused("spanDigest.formatThread"),
    },
    modelEnvResolver: { resolveForEvaluator },
    langevalsClient: { evaluate: langevalsEvaluate },
    evaluators,
    workflowExecutor: { run: unused("workflowExecutor.run") },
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

  return { service: EvaluationExecutionService.create(deps), executeNative };
}

describe("EvaluationExecutionService guardrail dispatch", () => {
  describe("given a guardrail call to a native evaluator with a leaked key", () => {
    /** @scenario The secrets evaluator runs in-process as a guardrail */
    it("responds with a failed evaluation without calling the analysis service", async () => {
      const langevalsEvaluate = vi.fn<LangevalsEvaluatorService["evaluate"]>();
      const { service, executeNative } = buildService(langevalsEvaluate);

      const result = await service.executeForData({
        projectId: "test-project-id",
        evaluatorType: API_KEYS_AND_SECRETS_DETECTION,
        data: {
          type: "default",
          data: { input: "here is my key sk-proj-aB3dEf_gHi-jKlMnOpQrStUvWx0123456789xY" },
        },
      });

      expect(result.status).toBe("processed");
      if (result.status !== "processed") throw new Error("unreachable");
      expect(result.passed).toBe(false);
      expect(executeNative).toHaveBeenCalledWith(
        expect.objectContaining({ evaluatorType: API_KEYS_AND_SECRETS_DETECTION }),
      );
      expect(langevalsEvaluate).not.toHaveBeenCalled();
    });
  });

  describe("given a guardrail call to an exact check", () => {
    const EXACT_MATCH = {
      projectId: "test-project-id",
      evaluatorType: "langevals/exact_match",
      data: { type: "default" as const, data: { output: "Paris", expected_output: "paris" } },
    };

    /** @scenario "A streamed chunk is judged in our process, or stays on langevals" */
    it("asks langevals for a streamed chunk that needs the sandbox", async () => {
      const answer = { status: "processed" as const, passed: true, score: 1 };
      const langevalsEvaluate = vi
        .fn<LangevalsEvaluatorService["evaluate"]>()
        .mockResolvedValue(answer);
      const { service, executeNative } = buildService(langevalsEvaluate, async () => ({
        env: {},
        headers: {},
      }));
      executeNative.mockResolvedValue({
        status: "error",
        error_type: EXACT_CHECK_ENGINE_UNAVAILABLE,
        details: "no_time_for_the_sandbox",
        traceback: [],
      });

      const result = await service.executeForData({
        ...EXACT_MATCH,
        guardrailDirection: "stream_chunk",
      });

      expect(result).toEqual(answer);
      expect(langevalsEvaluate).toHaveBeenCalledOnce();
      expect(executeNative).toHaveBeenCalledWith(
        expect.objectContaining({ exactCheck: expect.objectContaining({ isDirectOnly: true }) }),
      );
    });

    /** @scenario "A guardrail runs on the code engine within its own time" */
    it.each([
      { isGuardrail: true },
      { guardrailDirection: "request" as const },
      { guardrailDirection: "response" as const },
    ])("asks the code engine and never langevals for %j", async (guardrail) => {
      const langevalsEvaluate = vi.fn<LangevalsEvaluatorService["evaluate"]>();
      const { service, executeNative } = buildService(langevalsEvaluate);

      await service.executeForData({ ...EXACT_MATCH, ...guardrail });

      expect(executeNative).toHaveBeenCalledWith(
        expect.objectContaining({ exactCheck: expect.objectContaining({ timeoutMs: 10_000 }) }),
      );
      expect(langevalsEvaluate).not.toHaveBeenCalled();
    });
  });

  describe("given a call to an exact check that is not a guardrail", () => {
    /** @scenario "An exact check runs on the code engine under its stored type" */
    it("asks the code engine and never the analysis service", async () => {
      const langevalsEvaluate = vi.fn<LangevalsEvaluatorService["evaluate"]>();
      const { service, executeNative } = buildService(langevalsEvaluate);

      await service.executeForData({
        projectId: "test-project-id",
        evaluatorType: "langevals/exact_match",
        data: { type: "default", data: { output: "Paris", expected_output: "paris" } },
      });

      expect(executeNative).toHaveBeenCalledWith(
        expect.objectContaining({
          evaluatorType: "langevals/exact_match",
          exactCheck: expect.objectContaining({ projectId: "test-project-id" }),
        }),
      );
      expect(langevalsEvaluate).not.toHaveBeenCalled();
    });

    /** @scenario "A queued online evaluation says that nobody waits for it" */
    it.each([
      [true, true],
      [undefined, undefined],
    ])("starts a check queued %s as background: %s", async (queued, isBackground) => {
      const { service, executeNative } = buildService(
        vi.fn<LangevalsEvaluatorService["evaluate"]>(),
      );

      await service.executeForData({
        projectId: "test-project-id",
        evaluatorType: "langevals/exact_match",
        data: { type: "default", data: { output: "Paris", expected_output: "paris" } },
        monitor: { id: "monitor-1", isGuardrail: false, isThreadLevel: false, queued },
      });

      expect(executeNative.mock.calls[0]?.[0].exactCheck?.isBackground).toBe(isBackground);
    });
  });
});
