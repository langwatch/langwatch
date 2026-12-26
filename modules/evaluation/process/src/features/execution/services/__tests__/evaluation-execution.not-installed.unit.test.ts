/**
 * An evaluator this install left out fails with how to get it, before langevals answers 404.
 * @see specs/npx-installer/07-lean-install.feature
 */
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import type { EvaluatorApi } from "@langwatch/evaluator-contract";
import { HandledError } from "@langwatch/handled-error";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import { notKeptMonitorJudgments } from "../../../../__tests__/support/instant-eval-monitor.fixtures.ts";
import { judgeFiles } from "../../../../__tests__/support/judge-files.fixtures.ts";
import {
  EvaluationExecutionService,
  type EvaluationExecutionDeps,
} from "../evaluation-execution.service.ts";

const LANGUAGE_DETECTION = "lingua/language_detection";

function unused(member: string) {
  return (): never => {
    throw new Error(`${member} is not reached for an evaluator this install left out`);
  };
}

function run({ installEnvironment }: { installEnvironment: Record<string, string> }) {
  const nlpgoEvaluate = vi.fn(async () => ({
    status: "processed" as const,
    score: 1,
    passed: true,
  }));
  const langevalsEvaluate = vi.fn(async () => ({
    status: "processed" as const,
    score: 1,
    passed: true,
  }));
  const deps: EvaluationExecutionDeps = {
    runs: { findTraceEvaluations: async () => [] },
    authz: { authorizeInternal: unused("authz.authorizeInternal") },
    traces: {
      readTracesWithSpans: unused("traces.readTracesWithSpans"),
      readThreadsTraces: unused("traces.readThreadsTraces"),
    },
    spanDigest: {
      format: unused("spanDigest.format"),
      formatThread: unused("spanDigest.formatThread"),
    },
    modelEnvResolver: { resolveForEvaluator: async () => ({ env: {}, headers: {} }) },
    langevalsClient: { evaluate: langevalsEvaluate },
    ...(installEnvironment.LANGWATCH_NLP_SERVICE
      ? { languageDetectionClient: { evaluate: nlpgoEvaluate } }
      : {}),
    evaluators: createApiFixture<EvaluatorApi>({
      augmentResult: ({ result }) => result,
    }),
    workflowExecutor: { run: unused("workflowExecutor.run") },
    judges: {
      judge: unused("judges.judge"),
      routedSearchCall: async () => ({ outcome: "unrouted" }),
    },
    decisionModels: { resolveDecisionModel: async () => ({ kind: "langwatch" }) },
    judgeRouting: {
      isRouted: async () => false,
      isInstantRouted: async () => false,
      isHostedOff: async () => false,
    },
    monitorJudgments: notKeptMonitorJudgments(),
    projects: createApiFixture<ProjectApi>({ findOrganizationId: async () => "organization-1" }),
    installEnvironment,
    privacy: createApiFixture<DataPrivacyApi>(),
    media: judgeFiles(),
  };

  const result = EvaluationExecutionService.create(deps).executeForData({
    projectId: "project-1",
    evaluatorType: LANGUAGE_DETECTION,
    data: { type: "default", data: { input: "hello", output: "hola" } },
    settings: {},
  });
  return { result, langevalsEvaluate, nlpgoEvaluate };
}

describe("EvaluationExecutionService", () => {
  describe("given an install with language detection turned off", () => {
    describe("when language detection runs", () => {
      /** @scenario "Running language detection where it is not installed fails with the explanation" */
      it("fails as a setup error that says how to turn it on, without calling langevals", async () => {
        const { result, langevalsEvaluate } = run({
          installEnvironment: { LANGWATCH_ENABLE_LINGUA: "false" },
        });

        const error = await result.catch((thrown: unknown) => thrown);

        expect(HandledError.isHandled(error)).toBe(true);
        expect(error).toMatchObject({ code: "evaluator_config_error" });
        expect((error as HandledError).message).toContain("LANGWATCH_ENABLE_LINGUA=true");
        expect(langevalsEvaluate).not.toHaveBeenCalled();
      });
    });
  });

  describe("given an install with an NLP service and the Python package turned off", () => {
    describe("when language detection runs", () => {
      /** @scenario "A default install runs language detection without a download" */
      it("runs in the NLP service, without langevals", async () => {
        const { result, langevalsEvaluate, nlpgoEvaluate } = run({
          installEnvironment: {
            LANGWATCH_ENABLE_LINGUA: "false",
            LANGWATCH_NLP_SERVICE: "http://localhost:5561",
          },
        });

        expect(await result).toMatchObject({ status: "processed", passed: true });
        expect(nlpgoEvaluate).toHaveBeenCalledTimes(1);
        expect(langevalsEvaluate).not.toHaveBeenCalled();
      });
    });
  });

  describe("given an install that has language detection", () => {
    describe("when language detection runs", () => {
      it("reaches langevals", async () => {
        const { result, langevalsEvaluate } = run({ installEnvironment: {} });

        await result;

        expect(langevalsEvaluate).toHaveBeenCalledTimes(1);
      });
    });
  });
});
