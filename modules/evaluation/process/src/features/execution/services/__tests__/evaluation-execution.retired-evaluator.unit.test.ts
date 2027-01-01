import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import type { EvaluatorApi } from "@langwatch/evaluator-contract";
import { HandledError } from "@langwatch/handled-error";
/**
 * A saved evaluation can name an evaluator this install no longer has, and the
 * failure has to name it: a bare throw reaches the customer as a generic
 * "unknown error". @see specs/npx-installer/07-lean-install.feature
 */
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import { notKeptMonitorJudgments } from "../../../../__tests__/support/instant-eval-monitor.fixtures.ts";
import { judgeFiles } from "../../../../__tests__/support/judge-files.fixtures.ts";
import {
  EvaluationExecutionService,
  type EvaluationExecutionDeps,
} from "../evaluation-execution.service.ts";

/** A slug removed from the catalog. */
const RETIRED_EVALUATOR_TYPE = "legacy/ragas_faithfulness";

const langevalsEvaluate = vi.fn(() => {
  throw new Error("the analysis service must never be reached for an unknown evaluator");
});

function unused(member: string) {
  return (): never => {
    throw new Error(`${member} is not reached for an unknown evaluator`);
  };
}

function run() {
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
    modelEnvResolver: { resolveForEvaluator: unused("modelEnvResolver.resolveForEvaluator") },
    langevalsClient: { evaluate: langevalsEvaluate },
    evaluators: createApiFixture<EvaluatorApi>({}),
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
      isLangWatchJudgeOn: async () => false,
    },
    monitorJudgments: notKeptMonitorJudgments(),
    projects: createApiFixture<ProjectApi>({ findOrganizationId: async () => "organization-1" }),
    comparisons: createApiFixture(),
    privacy: createApiFixture<DataPrivacyApi>(),
    media: judgeFiles(),
  };

  return EvaluationExecutionService.create(deps).executeForData({
    projectId: "project-1",
    evaluatorType: RETIRED_EVALUATOR_TYPE,
    data: { type: "default", data: { output: "an answer", contexts: "some context" } },
    settings: {},
  });
}

describe("EvaluationExecutionService", () => {
  describe("given an evaluator type that is not in the catalog", () => {
    describe("when the evaluation runs", () => {
      /** @scenario Running one fails naming the evaluator, not with an unknown error */
      it("names the evaluator that could not be found, as a known failure", async () => {
        const error = await run().catch((thrown: unknown) => thrown);

        // A plain Error would degrade to the generic "unknown" treatment at the
        // boundary, which is the outcome this guard exists to avoid.
        expect(HandledError.isHandled(error)).toBe(true);
        expect(error).toMatchObject({ code: "evaluator_not_found" });
        expect(JSON.stringify((error as HandledError).meta)).toContain(RETIRED_EVALUATOR_TYPE);
        expect(langevalsEvaluate).not.toHaveBeenCalled();
      });
    });
  });
});
