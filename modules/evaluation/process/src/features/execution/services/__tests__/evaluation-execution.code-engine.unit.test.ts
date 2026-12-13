/**
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-code-engine.feature
 */
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import type {
  CodeEvaluatorExecutionInput,
  EvaluatorApi,
  EvaluatorEngine,
} from "@langwatch/evaluator-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { Trace } from "@langwatch/trace-contract";
import { describe, expect, it, vi } from "vitest";

import { MemoryEvaluationInstantEvalResultsChannel } from "../../../../channels/memory/memory.evaluation-instant-eval-results.channel.ts";
import { CODE_ENGINE_TIMEOUT_MS } from "../evaluation-custom-evaluation.service.ts";
import { EvaluationExecutionService } from "../evaluation-execution.service.ts";
import { EvaluationLlmJudgeService } from "../evaluation-llm-judge.service.ts";
import { EvaluationMonitorJudgmentsService } from "../evaluation-monitor-judgments.service.ts";

const PROJECT_ID = "proj-1";
const INLINE: EvaluatorEngine = { kind: "code", source: "inline" };
const WORKFLOW: EvaluatorEngine = { kind: "code", source: "workflow" };

function buildTrace(): Trace {
  return {
    trace_id: "trace-1",
    project_id: PROJECT_ID,
    metadata: {},
    input: { value: "What is the capital of France?" },
    output: { value: "Paris" },
    timestamps: { started_at: Date.now(), inserted_at: Date.now(), updated_at: Date.now() },
    spans: [],
  };
}

function buildService({ flag = async () => true }: { flag?: () => Promise<boolean> } = {}) {
  const asked: CodeEvaluatorExecutionInput[] = [];
  const flags = createApiFixture<FeatureFlagApi>({
    isEnabled: async (key: string) =>
      key === "release_online_evaluations_editor" ? flag() : false,
  });
  const projects = createApiFixture<ProjectApi>({ findOrganizationId: async () => "org-1" });
  const evaluators = createApiFixture<EvaluatorApi>({
    executeCode: async (input) => {
      asked.push(input);
      return { status: "processed", passed: true };
    },
  });
  const service = EvaluationExecutionService.create({
    traces: {
      readTracesWithSpans: vi.fn().mockResolvedValue([buildTrace()]),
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
    langevalsClient: {
      evaluate: () => {
        throw new Error("a code evaluator never reaches langevals");
      },
    },
    evaluators,
    workflowExecutor: {
      run: () => {
        throw new Error("an inline code evaluator runs no saved workflow");
      },
    },
    judges: {
      judge: () => {
        throw new Error("a code evaluator asks no judge");
      },
    },
    decisionModels: { resolveDecisionModel: async () => ({ kind: "langwatch" }) },
    judgeRouting: { isRouted: async () => false, isHostedOff: async () => false },
    monitorJudgments: EvaluationMonitorJudgmentsService.create({
      results: MemoryEvaluationInstantEvalResultsChannel.create(),
      flags,
    }),
    projects,
    installEnvironment: {},
    privacy: createApiFixture<DataPrivacyApi>(),
    llmJudge: EvaluationLlmJudgeService.create({
      models: createApiFixture<ModelProviderApi>(),
      flags,
      projects,
      evaluators,
    }),
  });
  return { service, asked };
}

const run = ({
  engine = INLINE,
  isGuardrail = false,
  withMonitor = true,
}: { engine?: EvaluatorEngine; isGuardrail?: boolean; withMonitor?: boolean } = {}) => ({
  projectId: PROJECT_ID,
  traceId: "trace-1",
  evaluatorType: "code/evaluator-1",
  evaluatorVersion: 4,
  settings: null,
  mappings: {
    mapping: { question: { source: "input" as const }, answer: { source: "output" as const } },
    expansions: [],
  },
  ...(withMonitor ? { monitor: { id: "monitor-1", isGuardrail, engine } } : {}),
});

describe("Feature: An online evaluation runs inline code as its code engine", () => {
  describe("given a project with release_online_evaluations_editor on", () => {
    describe("when a monitor on inline code reading question and answer evaluates a trace", () => {
      /** @scenario An online evaluation on inline code runs it with the code engine's checks */
      it("runs that version with the engine's checks and the 30 second limit", async () => {
        const { service, asked } = buildService();

        const result = await service.executeForTrace(run());

        expect(result.status).toBe("processed");
        expect(asked).toHaveLength(1);
        expect(asked[0]).toMatchObject({
          evaluatorId: "evaluator-1",
          version: 4,
          engineRun: { timeoutMs: 30_000 },
        });
        expect(CODE_ENGINE_TIMEOUT_MS).toBe(30_000);
      });

      it("hands the code each variable under its own name, mapped from the trace", async () => {
        const { service, asked } = buildService();

        await service.executeForTrace(run());

        expect(asked[0]?.data).toEqual({
          question: "What is the capital of France?",
          answer: "Paris",
        });
      });
    });

    describe("when a guardrail, a run with no monitor or workflow code runs a code evaluator", () => {
      /** @scenario Only a monitor's inline code runs with the code engine's checks */
      it.each([
        ["a guardrail", run({ isGuardrail: true })],
        ["a run with no monitor", run({ withMonitor: false })],
        ["a monitor on workflow code", run({ engine: WORKFLOW })],
      ])("runs %s without the engine's checks", async (_name, input) => {
        const { service, asked } = buildService();

        await service.executeForTrace(input);

        expect(asked[0]).not.toHaveProperty("engineRun");
      });
    });
  });

  describe("given a project with release_online_evaluations_editor off", () => {
    /** @scenario The flag off runs inline code as before */
    it("runs the code evaluator without the engine's checks", async () => {
      const { service, asked } = buildService({ flag: async () => false });

      await service.executeForTrace(run());

      expect(asked).toHaveLength(1);
      expect(asked[0]).not.toHaveProperty("engineRun");
    });
  });

  describe("given a project whose flag read fails", () => {
    /** @scenario A flag that cannot be read runs inline code as before */
    it("runs the code evaluator without the engine's checks and does not fail the run", async () => {
      const { service, asked } = buildService({
        flag: async () => {
          throw new Error("flag store down");
        },
      });

      const result = await service.executeForTrace(run());

      expect(result.status).toBe("processed");
      expect(asked[0]).not.toHaveProperty("engineRun");
    });
  });
});
