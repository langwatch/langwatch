/**
 * @vitest-environment node
 * What Test it hands the judge of an evaluation without query variables, against what an online
 * run hands it: the real execution and monitor modules, over one trace of a conversation.
 * @see modules/evaluation/specs/online-evaluation-test-it.feature
 * @see modules/monitor/specs/online-evaluation-editor-moved.feature
 */
import type { AnalyticsApi } from "@langwatch/analytics-contract";
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import { mappingStateSchema } from "@langwatch/dataset-contract";
import { onlineEvaluationTestInputSchema } from "@langwatch/evaluation-contract";
import type { EvaluatorApi } from "@langwatch/evaluator-contract";
import { evaluatorOverMemory } from "@langwatch/evaluator-process/testing";
import {
  classifyMonitorMove,
  deriveMonitorMatchPlan,
  MONITOR_MOVED_CONVERSATION_QUERY,
  monitorApiUpdateInputSchema,
  type MonitorApi,
  type MonitorWithEvaluator,
} from "@langwatch/monitor-contract";
import { monitorsOverMemory } from "@langwatch/monitor-process/testing";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { Trace } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { taughtJudge } from "../../../../__tests__/support/evaluation-draft-examples.fixtures.ts";
import { buildMonitor } from "../../../../__tests__/support/evaluation-execution.fixtures.ts";
import { notKeptMonitorJudgments } from "../../../../__tests__/support/instant-eval-monitor.fixtures.ts";
import { judgeFiles } from "../../../../__tests__/support/judge-files.fixtures.ts";
import { MemoryEvaluationTopicsChannel } from "../../../../channels/memory/memory.evaluation-topics.channel.ts";
import { EvaluationDraftTestService } from "../evaluation-draft-test.service.ts";
import { EvaluationExecutionService } from "../evaluation-execution.service.ts";
import type { EvaluationLlmJudgeService } from "../evaluation-llm-judge.service.ts";
import { EvaluationVerdictRunService } from "../evaluation-verdict-run.service.ts";

const PROJECT_ID = "project-1";
const TRACE_ID = "trace-1";
const KEPT = [{ field: "metadata.labels", rule: "contains", value: "vip" }];

const trace: Trace = {
  trace_id: TRACE_ID,
  project_id: PROJECT_ID,
  input: { value: "How much is the stay?" },
  output: { value: "The total is 1,200." },
  metadata: { thread_id: "thread-1" },
  timestamps: { started_at: 1, inserted_at: 1, updated_at: 1 },
  spans: [],
};

const passed = async () => ({ status: "processed" as const, score: 1, passed: true });

/** `lost` is what the trace dropped at ingestion, which the evaluator module fails a check on. */
function executionOver(lost: string[] = []): EvaluationExecutionService {
  const read = { ...trace, privacy: { droppedCategories: lost } };
  return EvaluationExecutionService.create({
    comparisons: createApiFixture(),
    isSaas: true,
    media: judgeFiles(),
    runs: { findTraceEvaluations: async () => [] },
    authz: {
      authorizeInternal: async () => {
        throw new Error("these cases read no earlier evaluations");
      },
    },
    traces: {
      readTracesWithSpans: async () => [read],
      readThreadsTraces: async () => [read],
    },
    spanDigest: {
      format: async () => "the whole trace, rendered",
      formatThread: async () => "the whole conversation, rendered",
    },
    azureSafety: { resolveForTenant: async () => ({ kind: "unconfigured" }) },
    environment: { read: () => ({}) },
    llmJudge: createApiFixture<EvaluationLlmJudgeService>(
      {
        judgeHere: async ({ evaluatorType }) =>
          evaluatorType.startsWith("langevals/llm_")
            ? { kind: "judged", result: await passed() }
            : { kind: "elsewhere" },
      },
      "llmJudge",
    ),
    evaluators: createApiFixture<EvaluatorApi>({
      augmentResult: ({ result, droppedCategories }) =>
        droppedCategories.length === 0
          ? result
          : { status: "processed", passed: false, details: `Lost ${droppedCategories.join(", ")}` },
      executeCode: passed,
      resolveWorkflowVersion: async () => ({ kind: "published" }),
    }),
    workflowExecutor: {
      run: async () => ({ status: "success", result: { passed: true } }) as never,
    },
    judges: {
      judge: async () => {
        throw new Error("these cases call no LangWatch model");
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
    privacy: createApiFixture<DataPrivacyApi>({
      evaluatePiiOnModel: async () => ({
        kind: "answered",
        findings: [],
        anonymized: undefined,
        priceUsd: 0,
      }),
    }),
  });
}

/** The analytics module's reading of either query of the move: no condition, no named variable. */
function describedAs(sql: string) {
  const isConversation = sql === MONITOR_MOVED_CONVERSATION_QUERY;
  const names = isConversation ? ["TraceId", "ConversationId"] : ["TraceId"];
  return {
    valid: true as const,
    view: isConversation ? ("conversations" as const) : ("traces" as const),
    conditions: [],
    selections: names.map((text) => ({ text, alias: null, appFunction: null })),
    parameters: [],
    hasLimit: false,
  };
}

/** The data an online run of the stored evaluation hands its evaluator. */
async function runtimeInputOf(monitor: MonitorWithEvaluator): Promise<unknown> {
  const result = await executionOver().executeForTrace({
    projectId: PROJECT_ID,
    traceId: TRACE_ID,
    evaluatorType: monitor.checkType,
    settings: {},
    mappings: monitor.mappings === null ? null : mappingStateSchema.parse(monitor.mappings),
    level: monitor.level === "thread" ? "thread" : "trace",
    workflowId: monitor.checkType.startsWith("custom/") ? "workflow-1" : null,
  });
  expect(result.status).toBe("processed");
  return result.inputs;
}

/** The data Test it hands its evaluator, sent as the editor sends the stored evaluation. */
async function testedInputOf(monitor: MonitorWithEvaluator): Promise<unknown> {
  const judged: unknown[] = [];
  const execution = executionOver();
  const runner = EvaluationVerdictRunService.create({ execution });
  const service = EvaluationDraftTestService.create({
    examples: taughtJudge().examples,
    monitors: createApiFixture<MonitorApi>({
      describeQuery: async () => ({ valid: true, matchPlan: monitor.matchPlan! }),
    }),
    analytics: createApiFixture<AnalyticsApi>({
      resolveRunCaller: async () => ({
        project: { id: PROJECT_ID, lwqlKey: "key" },
        protections: { catalogue: { permissions: [] } },
      }),
      describeLangWatchQLStatement: async ({ sql }) => describedAs(sql),
      validateLangWatchQL: () => ({ parameters: [], appFunctions: [] }),
      assertLangWatchQLWithinBounds: async () => undefined,
      executeLangWatchQLPass: async () => ({ columns: [], rows: [{ TraceId: TRACE_ID }] }) as never,
      hydrateLangWatchQLTextPage: async () => ({
        rows: [{ TraceId: TRACE_ID }],
        isComplete: true,
      }),
    }),
    runner: {
      runDraft: (input) => {
        judged.push(input.data.data);
        return runner.runDraft(input);
      },
    },
    execution,
    preconditions: { pick: async () => ({ ids: [], checked: 0 }) },
    costs: { recordEntry: async ({ id }) => ({ id }) },
    topics: MemoryEvaluationTopicsChannel.create(),
    traces: { resolveViewerProtections: async () => ({ canSeeCosts: true }) as never },
    retention: { getRetentionDays: async () => 0 },
  });
  const result = await service.test({
    input: onlineEvaluationTestInputSchema.parse({
      projectId: PROJECT_ID,
      limit: 1,
      draft: {
        level: monitor.level === "thread" ? "conversation" : "trace",
        query: monitor.query,
        evaluatorType: monitor.checkType,
        settings: {},
        engine: null,
        mappings: monitor.mappings,
        ...(monitor.checkType.startsWith("custom/") ? { workflowId: "workflow-1" } : {}),
      },
    }),
    by: { id: "user-1" },
  });
  expect(result.traces.map((row) => [row.status, row.variables])).toEqual([
    ["processed", judged[0]],
  ]);
  return judged[0];
}

const KINDS = [
  { kind: "a yes/no judge", checkType: "langevals/llm_boolean" },
  { kind: "a score judge", checkType: "langevals/llm_score" },
  { kind: "a category judge", checkType: "langevals/llm_category" },
  { kind: "PII detection", checkType: "presidio/pii_detection" },
  { kind: "a code evaluator", checkType: "code/evaluator-1" },
  { kind: "a workflow evaluator", checkType: "custom/evaluator-1" },
];
const LEVELS = [
  {
    level: "trace",
    mapping: { input: { source: "input" }, output: { source: "output" } },
  },
  {
    level: "thread",
    mapping: { input: { type: "thread", source: "formatted_traces" } },
  },
];
const CASES = KINDS.flatMap((kind) =>
  LEVELS.flatMap(({ level, mapping }) => [
    { ...kind, level, stored: "stored", mappings: { mapping, expansions: [] } },
    { ...kind, level, stored: "null", mappings: null },
  ]),
);

/** The evaluation as the move leaves it. */
function movedMonitor({ checkType, level, mappings }: (typeof CASES)[number]) {
  const threadIdleTimeout = level === "thread" ? 1800 : null;
  const row = {
    level,
    executionMode: "ON_MESSAGE",
    preconditions: KEPT,
    checkType,
    sample: 1,
    threadIdleTimeout,
  };
  const move = classifyMonitorMove(row);
  if (move.outcome !== "mapped") throw new Error(`expected a move, got ${move.reason}`);
  const { endRule } = move;
  return buildMonitor({
    id: "monitor-1",
    projectId: PROJECT_ID,
    executionMode: "ON_MESSAGE",
    checkType,
    level,
    query: move.statement,
    endRule,
    mappings,
    preconditions: KEPT,
    preconditionsAfterQuery: true,
    threadIdleTimeout,
    matchPlan: deriveMonitorMatchPlan({
      level: level === "thread" ? "conversation" : "trace",
      conditions: [],
      selections: [],
      endRule,
      endConditions: [],
    }),
  });
}

describe("given PII detection on a trace that lost its input at ingestion", () => {
  /** @scenario "A draft on a trace that lost content at ingestion is judged with what it lost" */
  it("gives Test it the verdict of an online run", async () => {
    const run = {
      projectId: PROJECT_ID,
      traceId: TRACE_ID,
      evaluatorType: "presidio/pii_detection",
      settings: {},
      mappings: null,
      level: "trace" as const,
    };
    const verdictOf = async (lost: string[]) => {
      const execution = executionOver(lost);
      const online = await execution.executeForTrace(run);
      const inputs = await execution.readInputs(run);
      if (inputs.kind !== "built") throw new Error(inputs.details);
      const { kind: _kind, ...read } = inputs;
      const tested = await EvaluationVerdictRunService.create({ execution }).runDraft({
        projectId: PROJECT_ID,
        evaluatorType: run.evaluatorType,
        settings: {},
        engine: null,
        ...read,
      });
      return [online, tested].map((result) => ("passed" in result ? result.passed : undefined));
    };

    expect(await verdictOf(["input"])).toEqual([false, false]);
    expect(await verdictOf([])).toEqual([true, true]);
  });
});

describe.each(CASES)("given $kind at $level level with $stored mappings", (moved) => {
  /** @scenario "A draft without variables is judged on the evaluation's own mappings" */
  it("hands the judge of Test it what an online run hands it", async () => {
    const monitor = movedMonitor(moved);
    const runtime = await runtimeInputOf(monitor);

    expect(runtime).toMatchObject({ input: expect.anything() });
    expect(await testedInputOf(monitor)).toEqual(runtime);
  });

  /** @scenario "An unchanged save leaves the judge's input as it was" */
  it("hands the judge the same data after the editor's unchanged save", async () => {
    const monitor = movedMonitor(moved);
    const monitors = monitorsOverMemory({
      evaluators: evaluatorOverMemory(),
      seed: [monitor],
      analytics: createApiFixture<AnalyticsApi>({
        describeLangWatchQLStatement: async ({ sql }) => describedAs(sql),
      }),
    });
    const before = await runtimeInputOf(monitor);
    // What the editor sends: the level by its new name, everything else as stored.
    const { settings: parameters, ...sent } = monitorApiUpdateInputSchema.parse({
      id: monitor.id,
      projectId: PROJECT_ID,
      name: monitor.name,
      checkType: monitor.checkType,
      settings: monitor.parameters,
      executionMode: "ON_MESSAGE",
      preconditions: monitor.preconditions,
      mappings: monitor.mappings,
      sample: monitor.sample,
      level: monitor.level === "thread" ? "conversation" : "trace",
      query: monitor.query,
      endRule: monitor.endRule,
      schedule: null,
      dailyCapUsd: null,
      evaluatorLabel: null,
    });
    await monitors.update({ ...sent, parameters } as Parameters<MonitorApi["update"]>[0]);
    const after = await monitors.getById({ id: monitor.id, projectId: PROJECT_ID });

    expect(after).toMatchObject({
      query: monitor.query,
      mappings: monitor.mappings,
      preconditions: monitor.preconditions,
      level: monitor.level,
      matchPlan: monitor.matchPlan,
    });
    expect(await runtimeInputOf(after)).toEqual(before);
  });
});
