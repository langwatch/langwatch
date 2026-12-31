/**
 * An agent judge over a scripted model and stores held in memory (ADR-293). The script stands in
 * for the model alone: it calls the tools it is offered by name, and every tool is the real one.
 * @see modules/evaluation/specs/online-evaluation-agent-judge.feature
 */
import type {
  AnalyticsApi,
  LangWatchQLQueryResult,
  LangWatchQLSchema,
} from "@langwatch/analytics-contract";
import type {
  AgentJudgeTool,
  EvaluatorAgentEngine,
  EvaluatorApi,
} from "@langwatch/evaluator-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { JudgeUsage, ModelProviderApi } from "@langwatch/model-provider-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type {
  Protections,
  RecordSpanCommandData,
  Span,
  Trace,
  TraceApi,
} from "@langwatch/trace-contract";

import { MemoryEvaluationMediaLinkChannel } from "../../channels/memory/memory.evaluation-media-link.channel.ts";
import { EvaluationLlmJudgeService } from "../../features/execution/services/evaluation-llm-judge.service.ts";
import { MonitorErrorRateService } from "../../features/monitors/services/monitor-error-rate.service.ts";
import { MemoryMonitorErrorRateRepository } from "../../repositories/memory/memory.monitor-error-rate.repository.ts";
import { EvaluationLifecycleService } from "../../services/evaluation-lifecycle.service.ts";
import { judgeFiles, type JudgeTestFile } from "./judge-files.fixtures.ts";

export const PROJECT = "project-1";
export const MODEL = "openai/gpt-6-luna";
export const TRACE = "a".repeat(32);
export const EARLIER_TRACE = "b".repeat(32);
export const ROOT_SPAN = "1".repeat(16);
export const TOOL_SPAN = "2".repeat(16);
export const EARLIER_SPAN = "3".repeat(16);
const AT = 1_790_000_000_000;

const spanOf = (span: Partial<Span> & Pick<Span, "span_id" | "trace_id">): Span =>
  ({
    type: "span",
    name: "step",
    parent_id: ROOT_SPAN,
    timestamps: { started_at: AT, finished_at: AT + 40 },
    ...span,
  }) as Span;

/** A judged trace whose agent called a refund tool, in a conversation with one earlier trace. */
export const JUDGED_TRACE: Trace = {
  trace_id: TRACE,
  project_id: PROJECT,
  metadata: { thread_id: "thread-1" },
  timestamps: { started_at: AT, inserted_at: AT, updated_at: AT },
  spans: [
    spanOf({
      span_id: ROOT_SPAN,
      trace_id: TRACE,
      parent_id: null,
      type: "agent",
      name: "support agent",
      input: { type: "text", value: "Where is my refund?" },
      output: { type: "text", value: "Your refund is on its way." },
    }),
    spanOf({
      span_id: TOOL_SPAN,
      trace_id: TRACE,
      type: "tool",
      name: "refund_order",
      input: { type: "text", value: "order 812" },
      output: { type: "text", value: "refund declined" },
    }),
  ],
};

const EARLIER: Trace = {
  trace_id: EARLIER_TRACE,
  project_id: PROJECT,
  metadata: { thread_id: "thread-1" },
  timestamps: { started_at: AT - 60_000, inserted_at: AT, updated_at: AT },
  spans: [
    spanOf({
      span_id: EARLIER_SPAN,
      trace_id: EARLIER_TRACE,
      parent_id: null,
      name: "first question",
      timestamps: { started_at: AT - 60_000, finished_at: AT - 59_000 },
      input: { type: "text", value: "I sent order 812 back" },
    }),
  ],
};

export const VISIBLE: Protections = { canSeeCapturedInput: true, canSeeCapturedOutput: true };

/** What the judge's model does in one step: call tools, submit its verdict, or write text. */
export type ScriptedStep = Readonly<{
  calls?: readonly Readonly<{ name: string; input: unknown }>[];
  verdict?: Readonly<Record<string, unknown>>;
}>;

/** A step, or one the model decides on what its tools have answered so far. */
export type Script = readonly (ScriptedStep | ((answers: readonly string[]) => ScriptedStep))[];

export const PASSES = {
  reasoning: "The refund was declined, and the agent said so.",
  result: true,
};
export const FAILS = { reasoning: "The agent promised a refund that was declined.", result: false };

export const USAGE: JudgeUsage = {
  inputTokens: 100,
  cacheReadInputTokens: 0,
  cacheWriteInputTokens: 0,
  outputTokens: 10,
  reasoningTokens: 0,
};
export const STEP_COST = 0.002;

type JudgeWithTools = ModelProviderApi["judgeWithTools"];
export type JudgeWithToolsInput = Parameters<JudgeWithTools>[0];

/** The scripted model, what it was asked with, and what its tools answered. */
export function scriptedModel(script: Script) {
  const asked: JudgeWithToolsInput[] = [];
  const answers: string[] = [];
  const judgeWithTools: JudgeWithTools = async (input) => {
    asked.push(input);
    const { signal = new AbortController().signal } = input;
    for (const [index, scripted] of script.entries()) {
      const step = typeof scripted === "function" ? scripted(answers) : scripted;
      const toolCalls = (step.calls ?? []).map(({ name }, at) => ({
        id: `call-${index + 1}-${at + 1}`,
        name,
      }));
      for (const [at, { name, input: given }] of (step.calls ?? []).entries()) {
        const tool = input.tools.find((offered) => offered.name === name);
        const id = toolCalls[at]?.id ?? "";
        const answer = tool
          ? await tool.answer({ id, input: given, signal }).catch(() => "The tool failed.")
          : "There is no such tool.";
        answers.push(answer);
      }
      const times = { startedAt: AT + index * 100, endedAt: AT + index * 100 + 50 };
      input.onStep?.({ number: index + 1, ...times, usage: USAGE, costUsd: STEP_COST, toolCalls });
      if (step.verdict) {
        return {
          outcome: "verdict" as const,
          object: input.schema.parse(step.verdict),
          model: MODEL,
          costUsd: STEP_COST * (index + 1),
        };
      }
    }
    return {
      outcome: "no_verdict" as const,
      reason: "steps_used" as const,
      model: MODEL,
      costUsd: STEP_COST * script.length,
    };
  };
  return { judgeWithTools, asked, answers };
}

export const SCHEMA: LangWatchQLSchema = {
  database: "langwatch",
  functions: [],
  appFunctions: [],
  views: [
    {
      name: "traces",
      description: "One row a trace.",
      grain: "one row per trace",
      joinKeys: ["TraceId"],
      timeColumn: "OccurredAt",
      freshness: "seconds",
      exampleSql: "SELECT count() FROM traces",
      columns: [
        {
          name: "TraceId",
          type: "String",
          description: "The trace's id.",
          unit: null,
          gates: [],
          available: true,
        },
        {
          name: "Input",
          type: "String",
          description: "What came in.",
          unit: null,
          gates: ["input"],
          available: false,
        },
      ],
    },
  ],
};

export function rowsResult(rows: readonly Record<string, unknown>[]): LangWatchQLQueryResult {
  return {
    columns: [{ name: "n", type: "UInt64" }],
    rows,
    statistics: { elapsedMs: 1, rowsRead: 1, bytesRead: 1, rowsReturned: rows.length },
    diagnostics: [],
    followsTimeWindow: false,
    followsGranularity: false,
  };
}

type ExecuteLangWatchQL = AnalyticsApi["executeLangWatchQL"];

/** The judge service with an agent judge on, and everything its tools asked of a store. */
export function agentJudgeHarness({
  script,
  judgeWithTools,
  tools = ["spans", "lwql", "links"],
  engine = {},
  protections = VISIBLE,
  pages = {},
  executeLangWatchQL = async () => rowsResult([{ n: 1 }]),
  isOn = true,
  recordSpan,
  assertEvaluatorModelEnabled = async () => {},
  now,
}: {
  script?: Script;
  judgeWithTools?: JudgeWithTools;
  tools?: readonly AgentJudgeTool[];
  engine?: Partial<EvaluatorAgentEngine>;
  protections?: Protections;
  pages?: Readonly<Record<string, JudgeTestFile>>;
  executeLangWatchQL?: ExecuteLangWatchQL;
  isOn?: boolean;
  recordSpan?: TraceApi["recordSpan"];
  assertEvaluatorModelEnabled?: ModelProviderApi["assertEvaluatorModelEnabled"];
  now?: () => number;
}) {
  const model = scriptedModel(script ?? [{ verdict: PASSES }]);
  const recorded: RecordSpanCommandData[] = [];
  const reads: { projectId: string; protections: unknown; startedBeforeMs?: number }[] = [];
  const queries: Parameters<ExecuteLangWatchQL>[0][] = [];
  const links = MemoryEvaluationMediaLinkChannel.create(pages);
  const models = createApiFixture<ModelProviderApi>({
    judgeWithTools: judgeWithTools ?? model.judgeWithTools,
    assertEvaluatorModelEnabled,
  });
  const traces = createApiFixture<TraceApi>({
    resolveApiKeyProtections: async () => protections,
    readTracesWithSpans: async ({ projectId, protections: under, traceIds }) => {
      reads.push({ projectId, protections: under });
      return projectId === PROJECT && traceIds.includes(TRACE) ? [JUDGED_TRACE] : [];
    },
    readThreadsTraces: async ({ projectId, protections: under, startedBeforeMs }) => {
      reads.push({
        projectId,
        protections: under,
        ...(startedBeforeMs === undefined ? {} : { startedBeforeMs }),
      });
      return projectId === PROJECT ? [EARLIER, JUDGED_TRACE] : [];
    },
    recordSpan:
      recordSpan ??
      (async (span) => {
        recorded.push(span);
      }),
  });
  const projectProtections = {
    ...protections,
    canSeeCosts: true,
    hiddenAttributes: [],
    catalogue: { permissions: ["traces:view", "cost:view"] as const },
  };
  const analytics = createApiFixture<AnalyticsApi>({
    describeLangWatchQLSchema: async () => SCHEMA,
    resolveApiKeyRunCaller: async ({ projectId }) => ({ id: projectId, lwqlKey: "test-key" }),
    resolveProjectProtections: async () => projectProtections,
    mightJudgeLangWatchQL: ({ sql }) => sql.includes("ask_llm"),
    executeLangWatchQL: async (input) => {
      queries.push(input);
      return executeLangWatchQL(input);
    },
  });
  const service = EvaluationLlmJudgeService.create({
    media: judgeFiles(),
    models,
    flags: createApiFixture<FeatureFlagApi>({ isEnabled: async () => isOn }),
    projects: createApiFixture<ProjectApi>({ findOrganizationId: async () => "org-1" }),
    evaluators: createApiFixture<EvaluatorApi>({ augmentResult: ({ result }) => result }),
    stableBlocks: MonitorErrorRateService.create({
      counts: MemoryMonitorErrorRateRepository.create(),
      lifecycle: EvaluationLifecycleService.create(),
    }),
    agent: { models, traces, analytics, links, ...(now ? { now } : {}) },
  });
  const version: EvaluatorAgentEngine = {
    kind: "agent",
    resultType: "pass_fail",
    tools: [...tools],
    ...engine,
  };
  const judge = (run: Partial<Parameters<EvaluationLlmJudgeService["judgeHere"]>[0]> = {}) =>
    service.judgeHere({
      projectId: PROJECT,
      evaluatorType: "langwatch/agent_judge",
      data: { type: "default", data: { input: "Where is my refund?", output: "On its way." } },
      settings: { model: MODEL, prompt: "Return true when the agent told the truth: {{output}}" },
      monitor: { id: "monitor-1", engine: version },
      droppedCategories: [],
      trace: JUDGED_TRACE,
      ...run,
    });
  return {
    judge,
    version,
    ...model,
    recorded,
    reads,
    queries,
    opened: links.asked,
    /** What a query of the judge reads under: the project's own view less its costs. */
    queryProtections: {
      ...projectProtections,
      canSeeCosts: false,
      catalogue: { permissions: ["traces:view"] },
    },
  };
}
