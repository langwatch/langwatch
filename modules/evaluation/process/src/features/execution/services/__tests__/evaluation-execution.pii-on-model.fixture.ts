/**
 * The evaluation's PII check over the real data-privacy module, for the suites of this folder.
 */
import { dataPrivacyOverMemory } from "@langwatch/data-privacy-process/testing";
import type {
  EvaluatorApi,
  EvaluatorResultAugmentationInput,
  SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { Trace } from "@langwatch/trace-contract";

import { notKeptMonitorJudgments } from "../../../../__tests__/support/instant-eval-monitor.fixtures.ts";
import { judgeFiles } from "../../../../__tests__/support/judge-files.fixtures.ts";
import type { LangevalsEvaluatorService } from "../../../evaluators/services/langevals-evaluator.service.ts";
import {
  EvaluationExecutionService,
  type EvaluationExecutionDeps,
} from "../evaluation-execution.service.ts";

export const PII = "presidio/pii_detection";
export const PROJECT_ID = "project-1";

const PRESIDIO_RESULT: SingleEvaluationResult = {
  status: "processed",
  score: 1,
  passed: false,
  details: "PII detected: [PHONE_NUMBER] (likelihood: 0.75)",
  raw_response: { results: [], anonymized: "call <PHONE_NUMBER>" },
};

function unused(member: string) {
  return (): never => {
    throw new Error(`${member} is not reached by a PII check`);
  };
}

/** The execution over the real data-privacy module, a fake model and a recording langevals. */
export async function executionOver({
  augment = (input) => input.result,
  detectedPiiBeforePayer = async () => false,
  trace,
  ...organization
}: Parameters<typeof dataPrivacyOverMemory>[0] & {
  augment?: (input: EvaluatorResultAugmentationInput) => SingleEvaluationResult;
  /** Whether a saved evaluator is older than the price; none is unless the case says so. */
  detectedPiiBeforePayer?: EvaluatorApi["detectedPiiBeforePayer"];
  /** The trace a run reads its text from; without one, a run that reads a trace fails. */
  trace?: Trace;
} = {}) {
  const { app: privacy, modelCalls, priced } = await dataPrivacyOverMemory(organization);
  const langevalsCalls: Parameters<LangevalsEvaluatorService["evaluate"]>[0][] = [];
  const augmented: EvaluatorResultAugmentationInput[] = [];
  const deps: EvaluationExecutionDeps = {
    isSaas: true,
    runs: { findTraceEvaluations: async () => [] },
    authz: { authorizeInternal: unused("authz.authorizeInternal") },
    traces: {
      readTracesWithSpans: trace ? async () => [trace] : unused("traces.readTracesWithSpans"),
      readThreadsTraces: unused("traces.readThreadsTraces"),
    },
    spanDigest: { format: unused("spanDigest.format"), formatThread: unused("spanDigest.thread") },
    modelEnvResolver: { resolveForEvaluator: async () => ({ env: {}, headers: {} }) },
    langevalsClient: {
      evaluate: async (input) => {
        langevalsCalls.push(input);
        return PRESIDIO_RESULT;
      },
    },
    evaluators: createApiFixture<EvaluatorApi>({
      augmentResult: (input) => {
        augmented.push(input);
        return augment(input);
      },
      detectedPiiBeforePayer,
    }),
    workflowExecutor: { run: unused("workflowExecutor.run") },
    judges: {
      judge: unused("judges.judge"),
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
    privacy,
    media: judgeFiles(),
  };
  const service = EvaluationExecutionService.create(deps);
  const usage = () => privacy.findPiiRedactionUsage({ since: 0, until: Date.now() + 1 });
  return { service, privacy, modelCalls, priced, langevalsCalls, augmented, usage };
}

/** LangWatch pays for its traces only, and its PII checks need a payer. */
export const UNPAID = { freeListed: true, flags: ["release_pii_checks_need_payer"] };

export const DATA = { input: "call me +31612345678", output: "or mail ana@example.com" };
