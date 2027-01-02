/**
 * @vitest-environment node
 *
 * A run whose checks need no span: the command and the execution service together, so the trace
 * the judge gets is the one the execution loads.
 */
import type { EvaluatorApi } from "@langwatch/evaluator-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { Trace, TraceApi } from "@langwatch/trace-contract";
import { describe, expect, it, vi } from "vitest";

import { EvaluationExecutionIntentService } from "../features/execution/services/evaluation-execution-intent.service.ts";
import {
  EvaluationExecutionService,
  type EvaluationExecutionDeps,
} from "../features/execution/services/evaluation-execution.service.ts";
import {
  buildExecuteCommand,
  buildExecutionDeps,
  buildMonitor,
} from "./support/evaluation-execution.fixtures.ts";
import { notKeptMonitorJudgments } from "./support/instant-eval-monitor.fixtures.ts";
import { judgeFiles } from "./support/judge-files.fixtures.ts";

const PROJECT_ID = "project-1";
const TRACE_ID = "trace-1";
const EVALUATOR = "ragas/response_relevancy";

function setup() {
  const readTracesWithSpans = vi.fn<TraceApi["readTracesWithSpans"]>(async ({ traceIds }) => [
    {
      trace_id: traceIds[0]!,
      project_id: PROJECT_ID,
      metadata: {},
      input: { value: "where is my order?" },
      output: { value: "it arrives on Monday" },
      timestamps: { started_at: 1, inserted_at: 1, updated_at: 1 },
      spans: [],
    } satisfies Trace,
  ]);
  const judge = vi
    .fn<NonNullable<EvaluationExecutionDeps["llmJudge"]>["judge"]>()
    .mockResolvedValue({ status: "processed", score: 0.9, passed: true });
  const execution = EvaluationExecutionService.create({
    comparisons: createApiFixture(),
    isSaas: true,
    traces: { readTracesWithSpans, readThreadsTraces: async () => [] },
    runs: createApiFixture<EvaluationExecutionDeps["runs"]>({}, "runs"),
    authz: createApiFixture<EvaluationExecutionDeps["authz"]>({}, "authz"),
    spanDigest: createApiFixture<EvaluationExecutionDeps["spanDigest"]>({}, "spanDigest"),
    modelEnvResolver: { resolveForEvaluator: async () => ({ env: {}, headers: {} }) },
    langevalsClient: createApiFixture<EvaluationExecutionDeps["langevalsClient"]>({}, "langevals"),
    llmJudge: createApiFixture<NonNullable<EvaluationExecutionDeps["llmJudge"]>>(
      {
        assertModelEnabled: async () => undefined,
        isLangevalsAzure: async () => false,
        chatModelsOf: () => ({ canCall: async () => true, findOwn: async () => [] }),
        judge,
      },
      "llmJudge",
    ),
    evaluators: createApiFixture<EvaluatorApi>({ augmentResult: ({ result }) => result }),
    workflowExecutor: createApiFixture<EvaluationExecutionDeps["workflowExecutor"]>({}, "workflow"),
    judges: createApiFixture<EvaluationExecutionDeps["judges"]>(
      { routedSearchCall: async () => ({ outcome: "unrouted" }) },
      "judges",
    ),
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
    projects: createApiFixture<EvaluationExecutionDeps["projects"]>(
      { findOrganizationId: async () => "organization-1" },
      "projects",
    ),
    privacy: createApiFixture<EvaluationExecutionDeps["privacy"]>({}, "privacy"),
    media: judgeFiles(),
  });
  const deps = buildExecutionDeps({
    monitor: buildMonitor({
      projectId: PROJECT_ID,
      checkType: EVALUATOR,
      preconditions: [{ field: "input", rule: "not_contains", value: "never said" }],
    }),
  });
  deps.evaluations.executeForTrace.mockImplementation((input) =>
    execution.executeForTrace({ ...input, mappings: null }),
  );
  return { deps, judge, readTracesWithSpans };
}

describe("given a monitor whose only check reads the trace's input", () => {
  describe("when a trace is evaluated", () => {
    /** @scenario "A run reads the trace's spans for its checks only when a check needs them" */
    it("judges the trace the evaluator loads, and its checks read no spans", async () => {
      const { deps, judge, readTracesWithSpans } = setup();

      const events = await EvaluationExecutionIntentService.create(deps).handle(
        buildExecuteCommand({
          tenantId: PROJECT_ID,
          traceId: TRACE_ID,
          evaluatorType: EVALUATOR,
        }),
      );

      expect(readTracesWithSpans).toHaveBeenCalledTimes(1);
      expect(readTracesWithSpans).toHaveBeenCalledWith(
        expect.objectContaining({ projectId: PROJECT_ID, traceIds: [TRACE_ID] }),
      );
      expect(judge).toHaveBeenCalledTimes(1);
      expect(judge.mock.calls[0]![0]).toMatchObject({
        data: { input: "where is my order?", output: "it arrives on Monday" },
      });
      expect(events[0]?.data).toMatchObject({ status: "processed", passed: true, score: 0.9 });
      expect(deps.traces.getEvaluationSpans).not.toHaveBeenCalled();
    });
  });
});
