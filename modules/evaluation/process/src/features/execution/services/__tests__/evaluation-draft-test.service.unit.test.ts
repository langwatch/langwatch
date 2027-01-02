/**
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-test-it.feature
 * @see modules/evaluation/specs/online-evaluation-deterministic.feature
 * @see modules/evaluation/specs/evaluator-test-on-rows.feature
 */
import {
  LangWatchQLRateLimitedError,
  QueryTimeoutError,
  type AnalyticsApi,
  type LangWatchQLPassInput,
  type LangWatchQLTextHydrationInput,
} from "@langwatch/analytics-contract";
import {
  type EvaluationCostRecord,
  onlineEvaluationTestInputSchema,
  onlineEvaluationTestPreviewInputSchema,
  OnlineEvaluationTestUnavailableError,
  type OnlineEvaluationTestInput,
  type OnlineEvaluationTestPreviewInput,
  type OnlineEvaluationTestWindow,
} from "@langwatch/evaluation-contract";
import { judgeExamplesOf, type SingleEvaluationResult } from "@langwatch/evaluator-contract";
import type { OnlineEvaluationBudgetCheck } from "@langwatch/gateway-contract";
import { ModelNotConfiguredError } from "@langwatch/model-provider-contract";
import {
  MonitorQueryInvalidError,
  type MonitorApi,
  type MonitorMatchPlan,
  type MonitorQueryDescription,
} from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import type { TraceApi } from "@langwatch/trace-contract";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import {
  exampleOf,
  TAUGHT_EVALUATOR_ID,
  taughtJudge,
} from "../../../../__tests__/support/evaluation-draft-examples.fixtures.ts";
import { MemoryEvaluationTopicsChannel } from "../../../../channels/memory/memory.evaluation-topics.channel.ts";
import { MemoryProviderSpendChannel } from "../../../../channels/memory/memory.provider-spend.channel.ts";
import { DRAFT_TEST_WINDOW_MS } from "../../../../rules/evaluation-draft-test.rules.ts";
import type { JudgeTraceMedia } from "../../../../rules/evaluation-judge-media-scan.rules.ts";
import { EvaluationDraftPreconditionService } from "../evaluation-draft-precondition.service.ts";
import { EvaluationDraftTestService } from "../evaluation-draft-test.service.ts";
import type { EvaluationExecutionService } from "../evaluation-execution.service.ts";
import type { EvaluationVerdictRunService } from "../evaluation-verdict-run.service.ts";

const PROJECT_ID = "proj-1";
const USER = { id: "user-1" };
const NOW = Date.UTC(2026, 11, 13, 12, 0, 0);
const QUERY =
  "SELECT TraceId, ComputedInput AS input, ComputedOutput AS output FROM traces " +
  "WHERE Attributes['metadata.channel'] = 'web'";

const PLAN: MonitorMatchPlan = {
  version: 2,
  mode: "streaming",
  conditions: [],
  end: null,
  reads: ["trace"],
  dependsOn: [],
  variables: [
    { name: "input", appFunction: null, text: "ComputedInput", source: "trace_input" },
    { name: "output", appFunction: null, text: "ComputedOutput", source: "trace_output" },
  ],
};

const SELECTIONS = [
  { text: "TraceId", alias: null, appFunction: null },
  { text: "ComputedInput", alias: "input", appFunction: null },
  { text: "ComputedOutput", alias: "output", appFunction: null },
];

type DraftRun = Parameters<EvaluationVerdictRunService["runDraft"]>[0];

function inputOf(overrides: Partial<OnlineEvaluationTestInput["draft"]> = {}, limit = 5) {
  return onlineEvaluationTestInputSchema.parse({
    projectId: PROJECT_ID,
    limit,
    draft: {
      level: "trace",
      query: QUERY,
      evaluatorType: "langevals/llm_boolean",
      settings: { prompt: "Is the answer polite?" },
      engine: { kind: "llm_judge", resultType: "pass_fail" },
      ...overrides,
    },
  });
}

describe("given a stored judge that scores a question from 0 to 100", () => {
  /** @scenario "A stored question scored 0 to 100 keeps running, and only a save refuses it" */
  it("takes it for a test as it is stored", () => {
    const range = { min: 0, max: 100 };
    const engine = {
      kind: "decision" as const,
      resultType: "pass_fail" as const,
      questions: [{ id: "effort", kind: "score" as const, instructions: "How much?", range }],
    };

    expect(inputOf({ engine }).draft.engine).toEqual(engine);
  });
});

describe("given a draft of a saved judge that holds corrected examples", () => {
  const evaluatorId = TAUGHT_EVALUATOR_ID;
  const taughtIdsOf = async (draft: Partial<OnlineEvaluationTestInput["draft"]>) => {
    const { service, runs } = harness();
    await service.test({ input: inputOf(draft), by: USER });
    const [engine] = runs.map((run) => run.engine);
    return judgeExamplesOf(engine).map(({ annotationId }) => annotationId);
  };

  /** @scenario "A test reads the corrected examples the online runs read" */
  it("judges with those of the label it runs on, or of the latest version", async () => {
    expect(await taughtIdsOf({ examplesOf: { evaluatorId, label: "production" } })).toEqual([
      "first",
    ]);
    expect(await taughtIdsOf({ examplesOf: { evaluatorId } })).toEqual(["first", "second"]);
  });

  /** @scenario "A test reads the examples changed in the editor and not saved yet" */
  it("judges with the draft's own when it names no saved evaluator", async () => {
    const examples = [exampleOf("unsaved")];
    const engine = { kind: "llm_judge" as const, resultType: "pass_fail" as const, examples };
    expect(await taughtIdsOf({ engine })).toEqual(["unsaved"]);
  });
});

describe("given a project whose budget is spent", () => {
  const stopped = (resumesAt: number | null) => async (): Promise<OnlineEvaluationBudgetCheck> => ({
    decision: "stop",
    stop: {
      budget: { kind: "budget", id: "budget_1", name: "Company AI", scope: "ORGANIZATION" },
      limitUsd: 5,
      spentUsd: 5.2,
      resumesAt,
    },
  });

  /** @scenario "A test says which spent budget skips the online runs" */
  it.each([
    [Date.UTC(2027, 0, 1), "2027-01-01T00:00:00Z"],
    [null, null],
  ])("judges the traces and names the budget resetting at %s", async (resumesAt, answered) => {
    const { service, budgets } = harness({ budgetCheck: stopped(resumesAt) });
    const settings = { model: "openai/gpt-5-mini" };
    const result = await service.test({ input: inputOf({ settings }), by: USER });
    expect(result.traces.map((trace) => trace.status)).toEqual(["processed"]);
    expect(result.budgetStop).toEqual({ name: "Company AI", resumesAt: answered });
    expect(budgets.checked).toMatchObject([
      { projectId: PROJECT_ID, dailyCapUsd: null, model: "openai/gpt-5-mini" },
    ]);
  });

  /** @scenario "A test says which spent budget skips the online runs" */
  it("asks for both models of a grouping, and names the budget only one of them spends", async () => {
    const isNaming = ({ model }: { model?: string }) => model === "openai/naming";
    const { service, budgets } = harness({
      budgetCheck: async (asked) =>
        isNaming(asked) ? stopped(null)() : { decision: "allow" as const },
      topicModels: {
        "analytics.topic_clustering_embeddings": "openai/embeddings",
        "analytics.topic_clustering_llm": "openai/naming",
      },
    });
    const grouping = "langwatch/topic_clustering";
    const input = inputOf({
      level: "batch",
      evaluatorType: grouping,
      settings: {},
      engine: { kind: "specialised", evaluatorType: grouping },
    });
    const result = await service.test({ input, by: USER });
    expect(result.budgetStop).toEqual({ name: "Company AI", resumesAt: null });
    expect(budgets.checked.map(({ model }) => model)).toEqual([
      "openai/embeddings",
      "openai/naming",
    ]);
  });

  /** @scenario "A test says which spent budget skips the online runs" */
  it.each([
    [Date.UTC(2026, 11, 14), Date.UTC(2027, 0, 1), "2027-01-01T00:00:00Z"],
    [Date.UTC(2027, 0, 1), Date.UTC(2026, 11, 14), "2027-01-01T00:00:00Z"],
    [Date.UTC(2027, 0, 1), null, null],
    [null, Date.UTC(2027, 0, 1), null],
  ])(
    "given a grouping's budgets that reset at %s and %s, names %s",
    async (embeddings, naming, answered) => {
      const { service } = harness({
        budgetCheck: ({ model }) => stopped(model === "openai/naming" ? naming : embeddings)(),
        topicModels: {
          "analytics.topic_clustering_embeddings": "openai/embeddings",
          "analytics.topic_clustering_llm": "openai/naming",
        },
      });
      const evaluatorType = "langwatch/topic_clustering";
      const engine = { kind: "specialised" as const, evaluatorType };
      const input = inputOf({ level: "batch", evaluatorType, settings: {}, engine });
      const result = await service.test({ input, by: USER });
      expect(result.budgetStop).toEqual({ name: "Company AI", resumesAt: answered });
    },
  );

  /** @scenario "A test answers without the budgets when they cannot be read or do not matter" */
  it.each([
    ["cannot be read", () => Promise.reject(new Error("the ledger is down"))],
    ["do not answer", () => new Promise<never>(() => undefined)],
  ])("judges without them when the budgets %s", async (_words, budgetCheck) => {
    const { service } = harness({ budgetCheck, budgetsTimeoutMs: 20 });
    const result = await service.test({ input: inputOf(), by: USER });
    expect(result.traces.map((trace) => trace.status)).toEqual(["processed"]);
    expect(result).not.toHaveProperty("budgetStop");
  });

  /** @scenario "A test answers without the budgets when they cannot be read or do not matter" */
  it("asks no budget for a check that calls no model", async () => {
    const { service, budgets } = harness({ budgetCheck: stopped(null) });
    const input = inputOf({ evaluatorType: "langevals/exact_match" });
    const result = await service.test({ input, by: USER });
    expect(budgets.checked).toEqual([]);
    expect(result).not.toHaveProperty("budgetStop");
  });
});

/** The traces' summaries, as the kept conditions read them. */
function summariesOf({
  traces,
  reads,
}: {
  traces: Record<string, Record<string, unknown>>;
  /** Each trace whose summary was read. */
  reads: string[];
}) {
  return createApiFixture<TraceApi>({
    findSummary: async ({ traceId }) => {
      reads.push(traceId);
      return (
        traceId in traces
          ? {
              attributes: {},
              models: [],
              occurredAt: NOW,
              totalDurationMs: 0,
              containsErrorStatus: false,
              computedInput: traces[traceId]?.input,
              computedOutput: traces[traceId]?.output,
            }
          : null
      ) as never;
    },
  });
}

/** A project whose last 7 days hold these traces, each with its row of variables. */
function harness({
  traces = { "trace-a": { input: "hi", output: "hello" } },
  flag = true,
  description = { valid: true, matchPlan: PLAN } as MonitorQueryDescription,
  selections = SELECTIONS,
  run = async (): Promise<SingleEvaluationResult> => ({
    status: "processed",
    passed: true,
    cost: { amount: 0.002, currency: "USD" },
  }),
  deadlineMs,
  readDelayMs = 0,
  keyRows,
  costWriteMs = 0,
  queriesPerMinute = Number.POSITIVE_INFINITY,
  quotaCheckMs = 0,
  canSeeCosts = true,
  pageRowCap = Number.POSITIVE_INFINITY,
  mapped = {},
  droppedCategories = [],
  keptDays = 0,
  canSeeContent = true,
  files = {},
  budgetCheck = async () => ({ decision: "allow" }),
  budgetsTimeoutMs = 1_000,
  topicModels = {},
}: {
  /** Where the project's budgets stand. */
  budgetCheck?: (asked: { model?: string }) => Promise<OnlineEvaluationBudgetCheck>;
  budgetsTimeoutMs?: number;
  /** The model each topic clustering feature runs on. */
  topicModels?: Record<string, string>;
  /** Whether the member may read the traces' captured input and output. */
  canSeeContent?: boolean;
  /** The files of each trace's input and output, or a store that cannot give a trace. */
  files?: Record<string, JudgeTraceMedia> | "unreadable";
  /** How many days the project keeps traces; 0 keeps them for good. */
  keptDays?: number;
  /** What every trace lost at ingestion. */
  droppedCategories?: string[];
  /** What the draft's own mappings build for each trace; a trace left out gives a skip. */
  mapped?: Record<string, Record<string, unknown>>;
  traces?: Record<string, Record<string, unknown>>;
  flag?: boolean;
  canSeeCosts?: boolean;
  description?: MonitorQueryDescription;
  selections?: typeof SELECTIONS;
  run?: (input: DraftRun) => Promise<SingleEvaluationResult>;
  deadlineMs?: number;
  readDelayMs?: number;
  /** The TraceId of each row the statement returns, in trace order; one per trace by default. */
  keyRows?: string[];
  costWriteMs?: number;
  /** The project's LangWatchQL queries a minute; past it a pass is refused. */
  queriesPerMinute?: number;
  quotaCheckMs?: number;
  /** Rows a hydrated page holds before the bytes ceiling cuts it; a cut page leaves rows out. */
  pageRowCap?: number;
} = {}) {
  const counted: string[] = [];
  const keyPasses: LangWatchQLPassInput[] = [];
  const pages: LangWatchQLTextHydrationInput[] = [];
  const runs: DraftRun[] = [];
  const inputReads: Parameters<EvaluationExecutionService["readInputs"]>[0][] = [];
  const summaryReads: string[] = [];
  const fileReads: Parameters<EvaluationExecutionService["readTraceMedia"]>[0][] = [];
  const analytics = createApiFixture<AnalyticsApi>({
    resolveRunCaller: async () => ({
      project: { id: PROJECT_ID, lwqlKey: "key" },
      protections: {
        canSeeCapturedInput: canSeeContent,
        canSeeCapturedOutput: canSeeContent,
        catalogue: { permissions: [] },
      },
    }),
    describeLangWatchQLStatement: async () => ({
      valid: true,
      view: "traces",
      conditions: [],
      selections,
      parameters: [],
      hasLimit: false,
    }),
    validateLangWatchQL: () => ({ parameters: [], appFunctions: [] }),
    assertLangWatchQLWithinBounds: async ({ projectId }) => {
      await new Promise((resolve) => setTimeout(resolve, quotaCheckMs));
      if (counted.length >= queriesPerMinute) {
        throw new LangWatchQLRateLimitedError({ retryAfterSeconds: 30 });
      }
      counted.push(projectId);
    },
    executeLangWatchQLPass: async (input) => {
      keyPasses.push(input);
      await new Promise((resolve) => setTimeout(resolve, readDelayMs));
      const limit = input.pass.kind === "keys" ? input.pass.limit : 0;
      const after = input.pass.kind === "keys" ? input.pass.after?.traceId : undefined;
      const ids = (keyRows ?? Object.keys(traces))
        .filter((id) => after === undefined || id > after)
        .slice(0, limit);
      return {
        columns: [{ name: "TraceId", type: "String" }],
        rows: ids.map((TraceId) => {
          const conversation = traces[TraceId]?.ConversationId;
          return conversation === undefined
            ? { TraceId }
            : { TraceId, ConversationId: conversation };
        }),
      } as never;
    },
    hydrateLangWatchQLTextPage: async (input) => {
      pages.push(input);
      const isRead = (id: string) => {
        const conversation = traces[id]?.ConversationId;
        const { conversationIds } = input;
        return (
          typeof conversation !== "string" ||
          conversationIds === undefined ||
          conversationIds.includes(conversation)
        );
      };
      const rows = input.traceIds
        .filter((TraceId) => TraceId in traces && isRead(TraceId))
        .map((TraceId) => ({ TraceId, ...traces[TraceId] }));
      return { rows: rows.slice(0, pageRowCap), isComplete: rows.length <= pageRowCap };
    },
  });
  const described: string[] = [];
  const describedSchedules: unknown[] = [];
  const monitors = createApiFixture<MonitorApi>({
    describeQuery: async ({ level, schedule }) => {
      described.push(level);
      describedSchedules.push(schedule);
      return description;
    },
  });
  const costs: EvaluationCostRecord[] = [];
  const topics = MemoryEvaluationTopicsChannel.create();
  const budgets = MemoryProviderSpendChannel.create({ check: budgetCheck });
  const service = EvaluationDraftTestService.create({
    stored: createApiFixture({}, "stored verdicts"),
    examples: taughtJudge().examples,
    flag: { isOn: async () => flag },
    monitors,
    analytics,
    runner: {
      runDraft: (input) => {
        runs.push(input);
        return run(input);
      },
    },
    execution: {
      readInputs: async (input) => {
        inputReads.push(input);
        const data = mapped[input.traceId];
        if (data === undefined) return { kind: "skipped", details: "Nothing to read" };
        const lost = { droppedCategories, systemInstructions: "", traceMedia: {} };
        return { kind: "built", data: { type: "default", data }, ...lost };
      },
      readTraceMedia: async (input) => {
        fileReads.push(input);
        if (files === "unreadable") throw new Error("the trace cannot be read");
        return files[input.traceId] ?? {};
      },
    },
    preconditions: EvaluationDraftPreconditionService.create({
      traces: summariesOf({ traces, reads: summaryReads }),
    }),
    costs: {
      recordEntry: async (entry) => {
        costs.push(entry);
        await new Promise((resolve) => setTimeout(resolve, costWriteMs));
        return { id: entry.id };
      },
    },
    topics,
    budgets,
    budgetsTimeoutMs,
    models: { findModelToCall: async ({ featureKey }) => topicModels[featureKey] ?? null },
    traces: { resolveViewerProtections: async () => ({ canSeeCosts }) as never },
    retention: { getRetentionDays: async () => keptDays },
    now: () => NOW,
    ...(deadlineMs === undefined ? {} : { deadlineMs }),
  });
  return {
    service,
    keyPasses,
    pages,
    runs,
    inputReads,
    fileReads,
    summaryReads,
    costs,
    counted,
    described,
    describedSchedules,
    topics,
    budgets,
  };
}

function previewOf(
  limit = 5,
  at: { level?: string; query?: string; mapped?: OnlineEvaluationTestPreviewInput["mapped"] } = {},
) {
  return onlineEvaluationTestPreviewInputSchema.parse({
    projectId: PROJECT_ID,
    query: at.query ?? QUERY,
    limit,
    ...(at.level === undefined ? {} : { level: at.level }),
    ...(at.mapped === undefined ? {} : { mapped: at.mapped }),
  });
}

async function refusalOf(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => undefined,
    (error: unknown) => error,
  );
}

const CONVERSATION_QUERY =
  "SELECT TraceId, ConversationId, TraceCount AS turns FROM conversations WHERE TraceCount > 1";

describe("Feature: Test an unsaved online evaluation on the project's own traces", () => {
  describe("given traces of the last 7 days, two of which the draft's query matches", () => {
    const traces = {
      "trace-a": { input: "where is my order", output: "on its way" },
      "trace-b": { input: "refund please", output: "no" },
    };

    /** @scenario "A draft runs on the traces its query matches, with their variables" */
    it("runs the draft on each matched trace with the variables the page pass loaded", async () => {
      const { service, keyPasses, pages, runs } = harness({ traces });

      const result = await service.test({ input: inputOf(), by: USER });

      expect(keyPasses[0]?.pass).toEqual({ kind: "keys", keyColumns: [], limit: 6 });
      expect(pages[0]?.traceIds).toEqual(["trace-a", "trace-b"]);
      expect(runs.map((run) => run.data)).toEqual([
        {
          type: "default",
          data: expect.objectContaining({ input: "where is my order", output: "on its way" }),
        },
        {
          type: "default",
          data: expect.objectContaining({ input: "refund please", output: "no" }),
        },
      ]);
      expect(result.traces.map((trace) => [trace.traceId, trace.variables])).toEqual([
        ["trace-a", traces["trace-a"]],
        ["trace-b", traces["trace-b"]],
      ]);
      expect(result.hasMore).toBe(false);
    });

    /** @scenario "Each judged trace says how long its judge took" */
    it("answers the milliseconds each judge took", async () => {
      const { service } = harness({
        traces,
        run: async () => {
          await new Promise((resolve) => setTimeout(resolve, 30));
          return { status: "processed", passed: true };
        },
      });

      const result = await service.test({ input: inputOf(), by: USER });

      expect(result.traces).toHaveLength(2);
      for (const trace of result.traces) expect(trace.durationMs).toBeGreaterThanOrEqual(25);
    });

    /** @scenario "Each judged trace says how long its judge took" */
    it("names no time on a check that asks no model", async () => {
      const { service, runs } = harness({ traces });
      const evaluatorType = "langevals/exact_match";
      const draft = { evaluatorType, engine: { kind: "specialised" as const, evaluatorType } };

      const result = await service.test({ input: inputOf(draft), by: USER });

      expect(runs).toHaveLength(2);
      expect(result.traces.map((trace) => trace.durationMs)).toEqual([undefined, undefined]);
    });

    /** @scenario "The keys and page passes read the last 7 days only" */
    it("windows both passes at 7 days ago", async () => {
      const { service, keyPasses, pages } = harness({ traces });

      const result = await service.test({ input: inputOf(), by: USER });

      const window = { fromMs: NOW - DRAFT_TEST_WINDOW_MS };
      expect(keyPasses[0]?.window).toEqual(window);
      expect(pages[0]?.window).toEqual(window);
      expect(result.window).toEqual({
        from: Temporal.Instant.fromEpochMilliseconds(NOW - DRAFT_TEST_WINDOW_MS).toString(),
        to: Temporal.Instant.fromEpochMilliseconds(NOW).toString(),
      });
    });
  });

  describe("given a member who picks the range the test reads", () => {
    const DAY_MS = 24 * 60 * 60 * 1000;
    const over = (window: OnlineEvaluationTestWindow) => ({ ...inputOf(), window });
    const newest = (keyPasses: readonly LangWatchQLPassInput[]) =>
      keyPasses.map(({ pass }) =>
        pass.kind === "keys" ? [pass.newestSinceMs, pass.newestUntilMs] : [],
      );

    /** @scenario "A test reads the range the member picks, newest first" */
    it("reads both passes over the last 30 days, the newest matches first", async () => {
      const { service, keyPasses, pages } = harness();

      const result = await service.test({ input: over({ days: 30 }), by: USER });

      expect(keyPasses[0]?.window).toEqual({ fromMs: NOW - 30 * DAY_MS });
      expect(pages[0]?.window).toEqual({ fromMs: NOW - 30 * DAY_MS });
      expect(newest(keyPasses)).toEqual([
        [NOW - DAY_MS, undefined],
        [NOW - 30 * DAY_MS, undefined],
      ]);
      expect(result.window.to).toBe("2026-12-13T12:00:00Z");
    });

    /** @scenario "A custom range ends where the member ends it" */
    it("takes only the matches before the end of a custom range", async () => {
      const { service, keyPasses } = harness();

      const result = await service.test({
        input: over({ from: "2026-12-01T00:00:00Z", to: "2026-12-05T00:00:00Z" }),
        by: USER,
      });

      const [from, to] = [Date.UTC(2026, 11, 1), Date.UTC(2026, 11, 5)];
      expect(newest(keyPasses)).toEqual([
        [to - DAY_MS, to],
        [from, to],
      ]);
      expect(result.window).toEqual({ from: "2026-12-01T00:00:00Z", to: "2026-12-05T00:00:00Z" });
    });

    /** @scenario "A range never reads past the project's retention" */
    it("starts the range at the oldest day the project keeps and says so", async () => {
      const { service, keyPasses } = harness({ keptDays: 14 });

      const listed = await service.preview({
        input: { ...previewOf(), window: { days: 90 } },
        by: USER,
      });
      const within = await service.preview({
        input: { ...previewOf(), window: { days: 7 } },
        by: USER,
      });

      expect(keyPasses[0]?.window).toEqual({ fromMs: NOW - 14 * DAY_MS });
      expect(listed.cutToDays).toBe(14);
      expect(within.cutToDays).toBeNull();
    });

    /** @scenario "A range never reads past the project's retention" */
    it("reads nothing for a custom range that ended before the oldest kept day", async () => {
      const { service, keyPasses, runs } = harness({ keptDays: 14 });

      const result = await service.test({
        input: over({ from: "2026-10-01T00:00:00Z", to: "2026-10-05T00:00:00Z" }),
        by: USER,
      });

      expect(result.traces).toEqual([]);
      expect(keyPasses).toEqual([]);
      expect(runs).toEqual([]);
    });

    /** @scenario "A range longer than 90 days, or one that ends before it starts, is refused" */
    it("refuses an unbounded, a reversed and an over long range before any read", () => {
      const refused: unknown[] = [
        { days: 91 },
        { days: 0 },
        { from: "2026-12-01T00:00:00Z" },
        { from: "2026-12-05T00:00:00Z", to: "2026-12-01T00:00:00Z" },
        { from: "2026-01-01T00:00:00Z", to: "2026-12-01T00:00:00Z" },
      ];
      for (const window of refused) {
        expect(onlineEvaluationTestInputSchema.validate({ ...inputOf(), window })).toBe(false);
      }
    });

    /** @scenario "A batch draft tested over a picked range reads it as one period" */
    it("binds a batch draft's period to the picked range", async () => {
      const { service, keyPasses } = harness();
      const schedule = { cron: "0 0 * * *", timezone: "UTC" };

      await service.test({
        input: { ...inputOf({ level: "batch", schedule }), window: { days: 7 } },
        by: USER,
      });

      expect(keyPasses[0]?.timeWindow).toEqual({
        start: "2026-12-06T12:00:00.000Z",
        end: "2026-12-13T12:00:00.000Z",
      });
    });
  });

  describe("given a deterministic draft whose query selects matched", () => {
    /** @scenario "Test it reads the result from the page pass without calling an evaluator" */
    it("reads Matched and No match from each row at no cost, with no evaluator call", async () => {
      const { service, runs, costs } = harness({
        traces: { "trace-a": { matched: 1 }, "trace-b": { matched: 0 } },
        description: {
          valid: true,
          matchPlan: {
            ...PLAN,
            mode: "microbatch",
            variables: [
              { name: "matched", appFunction: null, text: "TotalCost > 0.1", source: null },
            ],
          },
        } as MonitorQueryDescription,
      });

      const result = await service.test({
        input: inputOf({
          evaluatorType: "langwatch/query",
          settings: { resultType: "matched", column: "matched", failOnMatch: true },
          engine: { kind: "query", resultType: "matched", column: "matched", failOnMatch: true },
        }),
        by: USER,
      });

      expect(runs).toEqual([]);
      expect(costs).toEqual([]);
      expect(result.traces.map(({ traceId, passed, label }) => [traceId, passed, label])).toEqual([
        ["trace-a", false, "Matched"],
        ["trace-b", true, "No match"],
      ]);
      expect(result.traces.map((trace) => trace.durationMs)).toEqual([undefined, undefined]);
      expect(result.totalCostUsd).toBe(0);
    });
  });

  describe("when the member asks for 3 traces of a project with 5 matches", () => {
    /** @scenario "A test reads at most the number of traces it asks for, up to 50" */
    it("asks the keys pass for 3 ids, one more to learn there are more, and runs 3", async () => {
      const traces = Object.fromEntries(
        ["t1", "t2", "t3", "t4", "t5"].map((id) => [id, { input: id, output: id }]),
      );
      const { service, keyPasses, runs } = harness({ traces });

      const result = await service.test({ input: inputOf({}, 3), by: USER });

      expect(keyPasses[0]?.pass).toEqual({ kind: "keys", keyColumns: [], limit: 4 });
      expect(runs).toHaveLength(3);
      expect(result.hasMore).toBe(true);
    });

    /** @scenario "A test reads at most the number of traces it asks for, up to 50" */
    it("reads on past rows that repeat a trace until it has distinct traces", async () => {
      const traces = Object.fromEntries(
        ["t1", "t2", "t3"].map((id) => [id, { input: id, output: id }]),
      );
      const keyRows = ["t1", "t1", "t1", "t1", "t2", "t2", "t3"];
      const { service, keyPasses, runs } = harness({ traces, keyRows });

      const result = await service.test({ input: inputOf({}, 2), by: USER });

      expect(keyPasses.map((pass) => pass.pass)).toEqual([
        { kind: "keys", keyColumns: [], limit: 3 },
        { kind: "keys", keyColumns: [], limit: 3, after: { traceId: "t1", spanId: null } },
      ]);
      expect(runs.map((run) => run.data.data.input)).toEqual(["t1", "t2"]);
      expect(result.hasMore).toBe(true);
    });

    it("refuses a test asking for more than 50 traces before any read", () => {
      expect(onlineEvaluationTestInputSchema.validate(inputOf({}, 50))).toBe(true);
      expect(onlineEvaluationTestInputSchema.validate({ ...inputOf(), limit: 51 })).toBe(false);
    });
  });

  describe("given a project with a per-minute LangWatchQL limit", () => {
    /** @scenario "The word null in a trace is judged in a test as in the live run" */
    it("reads an output that is the word null as text", async () => {
      const { service, runs } = harness({ traces: { "trace-a": { input: "hi", output: "null" } } });

      await service.test({ input: inputOf(), by: USER });

      expect(runs[0]?.data).toMatchObject({ data: { output: "null" }, isNullText: true });
    });

    /** @scenario "Each trace read counts against the project's LangWatchQL limit" */
    it("counts the keys pass and the page pass for the project", async () => {
      const { service, counted } = harness();

      await service.test({ input: inputOf(), by: USER });

      expect(counted).toEqual([PROJECT_ID, PROJECT_ID]);
    });

    /** @scenario "Each trace read counts against the project's LangWatchQL limit" */
    it("refuses as rate limited before any evaluator call once the limit is reached", async () => {
      const { service, pages, runs } = harness({ queriesPerMinute: 1 });

      const error = await refusalOf(service.test({ input: inputOf(), by: USER }));

      expect(error).toMatchObject({ code: "lwql_rate_limited" });
      expect(pages).toEqual([]);
      expect(runs).toEqual([]);
    });
  });

  describe("given no trace of the last 7 days matches", () => {
    /** @scenario "No matching traces is an empty answer, not an error" */
    it("answers no traces, no cost and runs nothing", async () => {
      const { service, pages, runs } = harness({ traces: {} });

      const result = await service.test({ input: inputOf(), by: USER });

      expect(result.traces).toEqual([]);
      expect(result.totalCostUsd).toBe(0);
      expect(pages).toEqual([]);
      expect(runs).toEqual([]);
    });
  });

  describe("given two matching traces and a provider that fails on the first", () => {
    /** @scenario "A provider error on one trace does not stop the others" */
    it("records the first as an error naming why and still judges the second", async () => {
      const failed = "The judge model call failed (reference evaluation_1).";
      const { service } = harness({
        traces: { "trace-a": { input: "a" }, "trace-b": { input: "b" } },
        run: async (input) =>
          input.data.data.input === "a"
            ? { status: "error", error_type: "JudgeCallFailed", details: failed, traceback: [] }
            : { status: "processed", passed: false },
      });

      const result = await service.test({ input: inputOf(), by: USER });

      expect(result.traces.map((trace) => [trace.status, trace.details, trace.passed])).toEqual([
        ["error", failed, null],
        ["processed", null, false],
      ]);
    });

    /** @scenario "A provider error on one trace does not stop the others" */
    it("answers a handled refusal with its reason and anything else with a reference only", async () => {
      const { service } = harness({
        traces: { "trace-a": { input: "a" }, "trace-b": { input: "b" } },
        run: async (input) => {
          if (input.data.data.input === "a") throw new OnlineEvaluationTestUnavailableError();
          throw new Error("connect ECONNREFUSED 10.0.0.7:5561");
        },
      });

      const result = await service.test({ input: inputOf(), by: USER });

      expect(result.traces[0]?.details).toBe(new OnlineEvaluationTestUnavailableError().message);
      expect(result.traces[1]?.details).toMatch(
        /^The evaluator failed \(reference evaluation_\w+\)\.$/,
      );
    });

    /** @scenario "A provider error on one trace does not stop the others" */
    it("answers a trace whose variables the evaluator cannot read as that trace's error", async () => {
      const conversation = { ...PLAN.variables[0]!, name: "conversation" };
      const { service, runs } = harness({
        traces: { "trace-a": { conversation: 42 }, "trace-b": { input: "b" } },
        description: {
          valid: true,
          matchPlan: { ...PLAN, variables: [...PLAN.variables, conversation] },
        } as MonitorQueryDescription,
      });

      const result = await service.test({ input: inputOf(), by: USER });

      expect(runs).toHaveLength(1);
      expect(result.traces.map((trace) => trace.status)).toEqual(["error", "processed"]);
      expect(result.traces[0]?.details).toMatch(/^The evaluator failed \(/);
    });

    /** @scenario A built-in judge reads the selected conversation transcript as written */
    it("hands a conversation transcript selected as text to the judge unchanged", async () => {
      const conversation = { ...PLAN.variables[0]!, name: "conversation" };
      const transcript = "# Conversation `c1`\n\n- **Turns:** 1\n\n**User:** hi";
      const { service, runs } = harness({
        traces: { "trace-a": { conversation: transcript } },
        description: {
          valid: true,
          matchPlan: { ...PLAN, variables: [...PLAN.variables, conversation] },
        } as MonitorQueryDescription,
      });

      const result = await service.test({ input: inputOf(), by: USER });

      expect(result.traces.map((trace) => trace.status)).toEqual(["processed"]);
      expect(runs).toHaveLength(1);
      expect(runs[0]?.data).toMatchObject({ data: { conversation: transcript } });
    });
  });

  describe("given a test whose time runs out before every trace is judged", () => {
    /** @scenario "A test stops starting calls once its time is up" */
    it("aborts the running calls and skips the traces not started", async () => {
      const traces = Object.fromEntries(
        Array.from({ length: 11 }, (_, i) => [`t${i + 1}`, { input: `t${i + 1}` }]),
      );
      const aborted: string[] = [];
      // The time runs out as the tenth call starts, not on a clock a busy machine can outrun.
      const deadline = new AbortController();
      const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
      onTestFinished(() => timeout.mockRestore());
      const { service, runs } = harness({
        traces,
        deadlineMs: 500,
        run: (input) =>
          new Promise(() => {
            input.signal?.addEventListener("abort", () =>
              aborted.push(String(input.data.data.input)),
            );
            if (runs.length === 10) deadline.abort();
          }),
      });

      const result = await service.test({ input: inputOf({}, 11), by: USER });

      expect(timeout.mock.calls).toContainEqual([500]);
      expect(runs).toHaveLength(10);
      expect(aborted).toEqual(Object.keys(traces).slice(0, 10));
      expect(result.traces.slice(0, 10).map((trace) => trace.details)).toEqual(
        Array(10).fill("The test ran out of time while this was being judged."),
      );
      expect(result.traces[10]).toMatchObject({
        traceId: "t11",
        status: "skipped",
        details: "The test ran out of time before this was judged.",
      });
      expect(result.traces[10]).not.toHaveProperty("durationMs");
      expect(result.hasLateCosts).toBe(true);
    });

    /** @scenario "A test stops starting calls once its time is up" */
    it("starts no keys read once the deadline passed during the quota check", async () => {
      const { service, keyPasses } = harness({ deadlineMs: 20, quotaCheckMs: 60 });

      const error = await refusalOf(service.test({ input: inputOf(), by: USER }));
      await new Promise((resolve) => setTimeout(resolve, 100));

      expect(error).toMatchObject({ code: "query_timeout" });
      expect(keyPasses).toEqual([]);
    });

    /** @scenario "A test stops starting calls once its time is up" */
    it("answers at the deadline as too slow when the trace reads use it all", async () => {
      const { service, runs } = harness({ deadlineMs: 20, readDelayMs: 2_000 });
      const started = Date.now();

      const error = await refusalOf(service.test({ input: inputOf(), by: USER }));

      expect(Date.now() - started).toBeLessThan(1_000);
      expect(error).toBeInstanceOf(QueryTimeoutError);
      expect(error).toMatchObject({ code: "query_timeout" });
      expect(runs).toEqual([]);
    });
  });

  describe("given a call that answers just before the deadline, its cost row still writing", () => {
    /** @scenario "Each call's cost is a Cost row of type EVALUATION_TEST" */
    it("keeps the verdict and its cost in the answer, the row written behind it", async () => {
      const { service, costs } = harness({ deadlineMs: 1_000, costWriteMs: 2_000 });

      const result = await service.test({ input: inputOf(), by: USER });

      expect(result.traces[0]).toMatchObject({ status: "processed", passed: true });
      expect(result.totalCostUsd).toBe(0.002);
      expect(result.hasLateCosts).toBe(false);
      expect(costs).toHaveLength(1);
    });
  });

  describe("when the member tests a draft whose judge prices each call", () => {
    /** @scenario "Each call's cost is a Cost row of type EVALUATION_TEST" */
    it("writes one EVALUATION_TEST row per priced call and sums the test's cost", async () => {
      const { service, costs } = harness({
        traces: { "trace-a": { input: "a" }, "trace-b": { input: "b" } },
      });

      const result = await service.test({ input: inputOf(), by: USER });

      expect(costs).toEqual([
        expect.objectContaining({
          costType: "EVALUATION_TEST",
          costName: "langevals/llm_boolean",
          referenceType: "PROJECT",
          referenceId: PROJECT_ID,
          amount: 0.002,
          currency: "USD",
          extraInfo: { trace_id: "trace-a", user_id: USER.id },
        }),
        expect.objectContaining({ extraInfo: { trace_id: "trace-b", user_id: USER.id } }),
      ]);
      expect(result.totalCostUsd).toBeCloseTo(0.004);
      expect(result.traces.map((trace) => trace.costUsd)).toEqual([0.002, 0.002]);
    });

    /** @scenario "A member without cost:view gets the verdicts with every cost hidden" */
    it("nulls each trace's cost and the total, and still writes the cost rows", async () => {
      const { service, costs } = harness({
        traces: { "trace-a": { input: "a" }, "trace-b": { input: "b" } },
        canSeeCosts: false,
      });

      const result = await service.test({ input: inputOf(), by: USER });

      expect(result.traces.map((trace) => trace.costUsd)).toEqual([null, null]);
      expect(result.traces.map((trace) => trace.passed)).toEqual([true, true]);
      expect(result.totalCostUsd).toBeNull();
      expect(costs).toHaveLength(2);
    });

    /** @scenario "A test reports nothing and never counts toward the daily cap" */
    it("runs each trace as a draft and writes only test cost rows", async () => {
      const { service, costs, runs } = harness();

      await service.test({ input: inputOf(), by: USER });

      expect(runs.map((run) => run.engine)).toEqual([
        { kind: "llm_judge", resultType: "pass_fail" },
      ]);
      expect(costs.map((entry) => entry.costType)).toEqual(["EVALUATION_TEST"]);
    });
  });

  describe("given a query the member previews before any judge runs", () => {
    const traces = {
      "trace-a": { input: "where is my order", output: "on its way" },
      "trace-b": { input: "refund please", output: "no" },
    };

    /** @scenario "A preview lists the matched traces with their variables and judges nothing" */
    it("lists each matched trace with its variables, running no judge and writing no cost", async () => {
      const { service, keyPasses, pages, runs, costs } = harness({ traces });

      const preview = await service.preview({ input: previewOf(), by: USER });

      expect(keyPasses[0]?.pass).toEqual({ kind: "keys", keyColumns: [], limit: 6 });
      expect(pages[0]?.traceIds).toEqual(["trace-a", "trace-b"]);
      expect(preview).toEqual({
        window: {
          from: Temporal.Instant.fromEpochMilliseconds(NOW - DRAFT_TEST_WINDOW_MS).toString(),
          to: Temporal.Instant.fromEpochMilliseconds(NOW).toString(),
        },
        traces: [
          { traceId: "trace-a", variables: traces["trace-a"] },
          { traceId: "trace-b", variables: traces["trace-b"] },
        ],
        hasMore: false,
        cutToDays: null,
      });
      expect(runs).toEqual([]);
      expect(costs).toEqual([]);
    });

    /** @scenario "A preview reads at most the number of traces it asks for" */
    it("lists 3 of 5 matches and says more matched", async () => {
      const many = Object.fromEntries(
        ["t1", "t2", "t3", "t4", "t5"].map((id) => [id, { input: id, output: id }]),
      );
      const { service } = harness({ traces: many });

      const preview = await service.preview({ input: previewOf(3), by: USER });

      expect(preview.traces.map((trace) => trace.traceId)).toEqual(["t1", "t2", "t3"]);
      expect(preview.hasMore).toBe(true);
    });

    /** @scenario "A preview with no matching traces is an empty answer" */
    it("answers no traces and reads no page when nothing matches", async () => {
      const { service, pages } = harness({ traces: {} });

      const preview = await service.preview({ input: previewOf(), by: USER });

      expect(preview.traces).toEqual([]);
      expect(preview.hasMore).toBe(false);
      expect(pages).toEqual([]);
    });

    /** @scenario "A preview of a query that cannot be saved is refused with its issues" */
    it("refuses a query the monitor describe refuses, reading no trace", async () => {
      const issue = { field: "query" as const, code: "SYNTAX_ERROR", message: "Unexpected FROM" };
      const { service, keyPasses } = harness({ description: { valid: false, issues: [issue] } });

      const error = await refusalOf(service.preview({ input: previewOf(), by: USER }));

      expect((error as MonitorQueryInvalidError).issues).toEqual([issue]);
      expect(keyPasses).toEqual([]);
    });

    /** @scenario "The flag off refuses the preview" */
    it("refuses as unavailable and reads nothing when the flag is off", async () => {
      const { service, keyPasses } = harness({ traces, flag: false });

      const error = await refusalOf(service.preview({ input: previewOf(), by: USER }));

      expect(error).toBeInstanceOf(OnlineEvaluationTestUnavailableError);
      expect(keyPasses).toEqual([]);
    });

    it("refuses a preview asking for more than 50 traces before any read", () => {
      expect(onlineEvaluationTestPreviewInputSchema.validate({ ...previewOf(), limit: 51 })).toBe(
        false,
      );
    });
  });

  describe("given a test naming previewed traces", () => {
    const traces = {
      "trace-a": { input: "where is my order", output: "on its way" },
      "trace-b": { input: "refund please", output: "no" },
    };
    const naming = (traceIds: string[]) =>
      onlineEvaluationTestInputSchema.parse({ ...inputOf(), traceIds });

    /** @scenario "A test may judge only the previewed traces it names" */
    it("reads the named trace through the query and judges it alone", async () => {
      const { service, keyPasses, pages, runs } = harness({ traces });

      const result = await service.test({ input: naming(["trace-b"]), by: USER });

      expect(keyPasses).toEqual([]);
      expect(pages[0]?.traceIds).toEqual(["trace-b"]);
      expect(pages[0]?.sql).toBe(QUERY);
      expect(runs).toHaveLength(1);
      expect(result.traces.map((trace) => trace.traceId)).toEqual(["trace-b"]);
      expect(result.hasMore).toBe(false);
    });

    /** @scenario "A named trace the query no longer matches is not judged" */
    it("leaves out a named trace the page pass returns no row for", async () => {
      const { service, runs } = harness({ traces });

      const result = await service.test({ input: naming(["trace-a", "trace-gone"]), by: USER });

      expect(runs).toHaveLength(1);
      expect(result.traces.map((trace) => trace.traceId)).toEqual(["trace-a"]);
    });

    /** @scenario "A named trace a cut page left out is read again and judged with its texts" */
    it("reads the ids a cut page left out again and judges them with their variables", async () => {
      const { service, runs, pages } = harness({ traces, pageRowCap: 1 });

      const result = await service.test({ input: naming(["trace-a", "trace-b"]), by: USER });

      expect(pages.map((page) => page.traceIds)).toEqual([["trace-a", "trace-b"], ["trace-b"]]);
      expect(runs).toHaveLength(2);
      expect(result.traces.map((trace) => trace.traceId)).toEqual(["trace-a", "trace-b"]);
      for (const trace of result.traces) {
        expect(Object.values(trace.variables).some((value) => value !== undefined)).toBe(true);
      }
    });

    /** @scenario "A named trace too large to read alone is answered as too large, not dropped" */
    it("answers a trace whose texts alone pass the ceiling as too large, with no judge call", async () => {
      const { service, runs, pages } = harness({ traces, pageRowCap: 0 });

      const result = await service.test({ input: naming(["trace-a"]), by: USER });

      expect(pages).toHaveLength(1);
      expect(runs).toHaveLength(0);
      expect(result.traces.map((trace) => [trace.traceId, trace.status])).toEqual([
        ["trace-a", "error"],
      ]);
      expect(result.traces[0]?.details).toContain("larger than a test can read");
    });

    it("refuses an empty list or more than 50 named traces", () => {
      const ids = Array.from({ length: 51 }, (_, index) => `t${index}`);
      for (const traceIds of [[], ids]) {
        expect(onlineEvaluationTestInputSchema.validate({ ...inputOf(), traceIds })).toBe(false);
      }
    });
  });

  describe("given a draft that cannot be tested", () => {
    /** @scenario "A draft whose query cannot be saved is refused with its issues" */
    it("refuses a query the monitor describe refuses, reading no trace", async () => {
      const issue = { field: "query" as const, code: "SYNTAX_ERROR", message: "Unexpected FROM" };
      const { service, keyPasses } = harness({
        description: { valid: false, issues: [issue] },
      });

      const error = await refusalOf(service.test({ input: inputOf(), by: USER }));

      expect(error).toBeInstanceOf(MonitorQueryInvalidError);
      expect((error as MonitorQueryInvalidError).issues).toEqual([issue]);
      expect(keyPasses).toEqual([]);
    });

    /** @scenario "A batch-level draft is judged on the latest closed window of its schedule" */
    it("binds a batch draft's period to its schedule's latest closed window", async () => {
      const { service, keyPasses, pages, describedSchedules } = harness();
      const schedule = { cron: "0 0 * * *", timezone: "UTC" };

      const result = await service.test({
        input: inputOf({ level: "batch", schedule }),
        by: USER,
      });

      const day = { start: "2026-12-12T00:00:00.000Z", end: "2026-12-13T00:00:00.000Z" };
      expect(keyPasses[0]?.timeWindow).toEqual(day);
      expect(keyPasses[0]?.window).toBeUndefined();
      expect(pages[0]?.timeWindow).toEqual(day);
      expect(result.window).toEqual({ from: "2026-12-12T00:00:00Z", to: "2026-12-13T00:00:00Z" });
      expect(describedSchedules).toEqual([schedule]);
    });

    /** @scenario "A batch-level draft with no schedule reads the latest closed day" */
    it("binds a batch draft without a schedule to the latest closed UTC day", async () => {
      const { service, keyPasses, describedSchedules } = harness();

      await service.test({ input: inputOf({ level: "batch" }), by: USER });

      expect(describedSchedules).toEqual([{ cron: "0 0 * * *", timezone: "UTC" }]);
      expect(keyPasses[0]?.timeWindow).toEqual({
        start: "2026-12-12T00:00:00.000Z",
        end: "2026-12-13T00:00:00.000Z",
      });
    });

    /** @scenario "A query that does not select TraceId is refused" */
    it("accepts TraceId written with backticks", async () => {
      const quoted = [
        { text: "`TraceId`", alias: null, appFunction: null },
        ...SELECTIONS.slice(1),
      ];
      const { service, runs } = harness({ selections: quoted });

      await service.test({ input: inputOf(), by: USER });

      expect(runs).toHaveLength(1);
    });

    it("asks for TraceId in the selection", async () => {
      const { service, keyPasses } = harness({ selections: SELECTIONS.slice(1) });

      const error = await refusalOf(service.test({ input: inputOf(), by: USER }));

      expect((error as MonitorQueryInvalidError).issues).toEqual([
        expect.objectContaining({ field: "query", code: "trace_id_not_selected" }),
      ]);
      expect(keyPasses).toEqual([]);
    });

    /** @scenario "A query that selects no named variable is refused" */
    it("asks for a named variable when the query selects none", async () => {
      const { service } = harness({
        description: { valid: true, matchPlan: { ...PLAN, variables: [] } },
      });

      const error = await refusalOf(service.test({ input: inputOf(), by: USER }));

      expect((error as MonitorQueryInvalidError).issues).toEqual([
        expect.objectContaining({ code: "no_variables" }),
      ]);
    });
  });

  describe("given a draft of a saved judge", () => {
    /** @scenario "Every run of a saved moved check keeps its required fields" */
    it("names the judge it edits to each run", async () => {
      const { service, runs } = harness();
      await service.test({ input: inputOf({ evaluatorId: "evaluator-1" }), by: USER });

      expect(new Set(runs.map((run) => run.evaluatorId))).toEqual(new Set(["evaluator-1"]));
    });
  });

  describe("given a code evaluator whose code the member changed and did not save", () => {
    /** @scenario "A test reads the edited code on traces too" */
    it("runs the changed code on each trace the query matches", async () => {
      const traces = {
        "trace-a": { input: "hi", output: "hello" },
        "trace-b": { input: "bye", output: "see you" },
      };
      const { service, runs } = harness({ traces });
      const code = {
        code: "class Code: ...",
        inputs: [{ identifier: "input", type: "str" }],
        outputs: [{ identifier: "passed", type: "bool" }],
      };
      const draft = {
        evaluatorType: "code/evaluator-1",
        evaluatorVersion: 3,
        engine: { kind: "code" as const, source: "inline" as const },
        code,
      };
      await service.test({ input: inputOf(draft), by: USER });

      expect(runs.map((run) => run.unsavedCode)).toEqual([code, code]);
    });
  });

  describe("given a trace whose captured input leaves an image out", () => {
    const image = {
      kind: "image",
      source: { type: "stored", projectId: PROJECT_ID, id: "cat" },
    } as const;
    const media = {
      input: { text: "what is it?", files: [image] },
      output: { text: "a cat", files: [] },
    };
    const traces = { "trace-a": { input: "what is it?", output: "a cat" } };

    /** @scenario "A draft that selects its own variables is judged with the trace's files" */
    it("hands the judge the trace's files, read as the member, and keeps the variables", async () => {
      const { service, runs, fileReads } = harness({ traces, files: { "trace-a": media } });

      await service.test({ input: inputOf(), by: USER });

      expect(runs[0]?.traceMedia).toEqual(media);
      expect(runs[0]?.data.data).toMatchObject(traces["trace-a"]);
      expect(fileReads).toEqual([
        { projectId: PROJECT_ID, traceId: "trace-a", protections: { canSeeCosts: true } },
      ]);
    });

    /** @scenario "A draft that selects its own variables is judged with the trace's files" */
    it("answers with an error where the trace cannot be read", async () => {
      const { service, runs } = harness({ traces, files: "unreadable" });

      const result = await service.test({ input: inputOf(), by: USER });

      expect(runs).toEqual([]);
      expect(result.traces[0]).toMatchObject({ status: "error", variables: traces["trace-a"] });
    });

    /** @scenario "A draft that selects its own variables is judged with the trace's files" */
    it.each([
      ["an evaluator that reads no files", inputOf({ evaluatorType: "langevals/exact_match" })],
      ["a conversation", inputOf({ level: "conversation" })],
    ])("reads no trace for %s", async (_name, input) => {
      const { service, fileReads } = harness({ traces, files: { "trace-a": media } });

      await service.test({ input, by: USER });

      expect(fileReads).toEqual([]);
    });

    /** @scenario "A draft that selects its own variables is judged with the trace's files" */
    it("reads no trace for a preview", async () => {
      const { service, fileReads } = harness({ traces, files: { "trace-a": media } });

      await service.preview({ input: previewOf(), by: USER });

      expect(fileReads).toEqual([]);
    });
  });

  describe("given an evaluation whose query selects no variables, sent with its mappings", () => {
    const MAPPINGS = {
      mapping: { input: { source: "input" }, output: { source: "output" } },
      expansions: [],
    };
    const withoutVariables = {
      description: {
        valid: true,
        matchPlan: { ...PLAN, variables: [] },
      } as MonitorQueryDescription,
      traces: { "trace-a": {}, "trace-b": {} },
      mapped: { "trace-a": { input: "hi", output: "hello" } },
    };

    /** @scenario "A draft without variables is judged on the evaluation's own mappings" */
    it.each([
      { level: "trace" as const, readAt: "trace" },
      { level: "conversation" as const, readAt: "thread" },
    ])("judges what the mappings build at $level level", async ({ level, readAt }) => {
      const { service, runs, inputReads } = harness(withoutVariables);

      const result = await service.test({
        input: inputOf({ level, mappings: MAPPINGS }),
        by: USER,
      });

      expect(inputReads).toHaveLength(2);
      expect(inputReads[0]).toMatchObject({
        traceId: "trace-a",
        evaluatorType: "langevals/llm_boolean",
        mappings: MAPPINGS,
        level: readAt,
        protections: { canSeeCosts: true },
      });
      expect(runs.map((run) => run.data)).toEqual([
        { type: "default", data: { input: "hi", output: "hello" } },
      ]);
      expect(result.traces).toEqual([
        expect.objectContaining({
          traceId: "trace-a",
          status: "processed",
          variables: { input: "hi", output: "hello" },
        }),
        expect.objectContaining({
          traceId: "trace-b",
          status: "skipped",
          details: "Nothing to read",
          variables: {},
        }),
      ]);
      expect(result.traces[1]).not.toHaveProperty("durationMs");
    });

    /** @scenario "Test it and a backtest send a moved check what its online run sends" */
    it("names the saved judge to what reads the input, in a test, a backtest and the list", async () => {
      const { service, inputReads } = harness(withoutVariables);
      const draft = { mappings: null, evaluatorId: "evaluator-1", evaluatorVersion: 2 };
      const input = inputOf(draft);
      const window = { from: "2026-12-01T00:00:00Z", to: "2026-12-02T00:00:00Z" };
      const { evaluatorType } = input.draft;
      const mapped = { evaluatorType, mappings: null, evaluatorId: "evaluator-1" };

      await service.test({ input, by: USER });
      await service.judgeWindow({ ...input, window, by: USER, signal: AbortSignal.timeout(5_000) });
      await service.preview({ input: previewOf(5, { mapped }), by: USER });

      expect(inputReads.map(({ evaluatorId }) => evaluatorId)).toEqual(
        Array.from({ length: 6 }, () => "evaluator-1"),
      );
      expect(inputReads[0]).toMatchObject({ evaluatorVersion: 2 });
    });

    /** @scenario "A draft on a trace that lost content at ingestion is judged with what it lost" */
    it("names what the trace lost to the run", async () => {
      const { service, runs } = harness({
        ...withoutVariables,
        droppedCategories: ["input"],
      });

      await service.test({ input: inputOf({ mappings: MAPPINGS }), by: USER });

      expect(runs.map((run) => run.droppedCategories)).toEqual([["input"]]);
    });

    /** @scenario "A preview without variables lists the data the mappings give" */
    it("lists the data and judges nothing", async () => {
      const { service, runs, inputReads } = harness(withoutVariables);

      const preview = await service.preview({
        input: previewOf(5, {
          mapped: {
            evaluatorType: "langevals/llm_boolean",
            mappings: null,
            settings: { max_tokens: 4000 },
          },
        }),
        by: USER,
      });

      expect(inputReads[0]).toMatchObject({ mappings: null, settings: { max_tokens: 4000 } });
      expect(preview.traces).toEqual([
        { traceId: "trace-a", variables: { input: "hi", output: "hello" } },
        { traceId: "trace-b", variables: {} },
      ]);
      expect(runs).toEqual([]);
    });

    /** @scenario "The query's variables win over the mappings sent with them" */
    it("reads no mapping when the query selects variables", async () => {
      const { service, runs, inputReads } = harness({ mapped: withoutVariables.mapped });

      await service.test({ input: inputOf({ mappings: MAPPINGS }), by: USER });

      expect(inputReads).toEqual([]);
      expect(runs[0]?.data.data).toMatchObject({ input: "hi", output: "hello" });
    });

    /** @scenario "A query that selects no named variable is refused" */
    it("still asks a batch for a variable, whose judge reads the query alone", async () => {
      const { service, inputReads } = harness(withoutVariables);

      const error = await refusalOf(
        service.test({
          input: inputOf({
            level: "batch",
            mappings: MAPPINGS,
            schedule: { cron: "0 0 * * *", timezone: "UTC" },
          }),
          by: USER,
        }),
      );

      expect((error as MonitorQueryInvalidError).issues).toEqual([
        expect.objectContaining({ code: "no_variables" }),
      ]);
      expect(inputReads).toEqual([]);
    });
  });

  describe("given a project with release_online_evaluations_editor off", () => {
    /** @scenario "The flag off refuses the test" */
    it("refuses as unavailable and reads nothing", async () => {
      const { service, keyPasses } = harness({ flag: false });

      const error = await refusalOf(service.test({ input: inputOf(), by: USER }));

      expect(error).toBeInstanceOf(OnlineEvaluationTestUnavailableError);
      expect(keyPasses).toEqual([]);
    });
  });

  describe("given conversations of the last 7 days the draft's query over conversations matches", () => {
    const conversations = {
      "trace-latest-a": { ConversationId: "conversation-a", turns: 4 },
      "trace-latest-b": { ConversationId: "conversation-b", turns: 2 },
    };

    /** @scenario "A conversation-level draft is judged on recent conversations its query matches" */
    it("describes the query at conversation level and judges each conversation once", async () => {
      const { service, described, pages, runs } = harness({ traces: conversations });

      const result = await service.test({
        input: inputOf({ level: "conversation", query: CONVERSATION_QUERY }),
        by: USER,
      });

      expect(described).toEqual(["conversation"]);
      expect(pages[0]?.sql).toBe(CONVERSATION_QUERY);
      expect(runs).toHaveLength(2);
      expect(result.traces.map((trace) => [trace.traceId, trace.status])).toEqual([
        ["trace-latest-a", "processed"],
        ["trace-latest-b", "processed"],
      ]);
    });

    /** @scenario "A conversation-level draft is judged on recent conversations its query matches" */
    it("reads up to now, so a conversation still going on is judged", async () => {
      const { service } = harness({ traces: conversations });

      const { window } = await service.test({
        input: inputOf({ level: "conversation", query: CONVERSATION_QUERY }),
        by: USER,
      });

      expect(Date.parse(window.to)).toBe(NOW);
    });

    /** @scenario "A conversation-level draft reads its page by the matched conversations" */
    it("reads the keys with their conversation and pages by those conversations", async () => {
      const { service, keyPasses, pages } = harness({ traces: conversations });

      const result = await service.test({
        input: inputOf({ level: "conversation", query: CONVERSATION_QUERY }),
        by: USER,
      });

      expect(keyPasses[0]?.pass).toMatchObject({ kind: "keys", keyColumns: ["ConversationId"] });
      expect(pages[0]?.conversationIds).toEqual(["conversation-a", "conversation-b"]);
      expect(result.traces.map((trace) => trace.conversationId)).toEqual([
        "conversation-a",
        "conversation-b",
      ]);
    });

    /** @scenario "A conversation-level draft reads its page by the matched conversations" */
    it("pages a selected row by the conversation the preview listed it with", async () => {
      const { service, keyPasses, pages } = harness({ traces: conversations });
      const preview = await service.preview({
        input: previewOf(5, { level: "conversation", query: CONVERSATION_QUERY }),
        by: USER,
      });
      const row = preview.traces.find((trace) => trace.traceId === "trace-latest-b");

      const result = await service.test({
        input: {
          ...inputOf({ level: "conversation", query: CONVERSATION_QUERY }),
          traceIds: ["trace-latest-b"],
          conversationIds: row?.conversationId === undefined ? [] : [row.conversationId],
        },
        by: USER,
      });

      expect(keyPasses).toHaveLength(1);
      expect(pages.at(-1)?.conversationIds).toEqual(["conversation-b"]);
      expect(result.traces.map((trace) => trace.traceId)).toEqual(["trace-latest-b"]);
    });

    /** @scenario "A conversation-level draft reads its page by the matched conversations" */
    it("pages selected trace-level rows by trace id alone", async () => {
      const { service, pages } = harness();

      await service.test({ input: { ...inputOf(), traceIds: ["trace-1"] }, by: USER });

      expect(pages.at(-1)?.conversationIds).toBeUndefined();
    });

    /** @scenario "A conversation-level preview lists the matched conversations" */
    it("lists the conversation by its latest trace and judges nothing", async () => {
      const { service, described, runs } = harness({
        traces: { "trace-latest-a": conversations["trace-latest-a"] },
      });

      const preview = await service.preview({
        input: previewOf(5, { level: "conversation", query: CONVERSATION_QUERY }),
        by: USER,
      });

      expect(described).toEqual(["conversation"]);
      expect(preview.traces).toEqual([
        {
          traceId: "trace-latest-a",
          conversationId: "conversation-a",
          variables: expect.any(Object),
        },
      ]);
      expect(runs).toEqual([]);
    });

    /** @scenario "A preview with no level reads at trace level" */
    it("describes a preview without a level at trace level", async () => {
      const { service, described } = harness();

      await service.preview({ input: previewOf(), by: USER });

      expect(described).toEqual(["trace"]);
    });
  });
  describe("given a batch level topic clustering draft", () => {
    const TOPICS_DRAFT = {
      level: "batch" as const,
      evaluatorType: "langwatch/topic_clustering",
      settings: {},
      engine: { kind: "specialised" as const, evaluatorType: "langwatch/topic_clustering" },
    };
    const windowOf = (count: number) =>
      Object.fromEntries(
        Array.from({ length: count }, (_, index) => [
          `trace-${String(index).padStart(2, "0")}`,
          { input: `question ${index}`, output: "answer" },
        ]),
      );

    /** @scenario "A topic clustering draft groups its window's traces into topics" */
    it("groups the whole window once, from scratch, and answers each trace's topic", async () => {
      const { service, topics, runs, costs, keyPasses } = harness({ traces: windowOf(12) });
      topics.answerWith(async ({ texts }) => ({
        kind: "clustered",
        mode: "first",
        assignments: texts.map((_, index) => (index % 3 === 0 ? null : "Refunds")),
        topics: ["Refunds"],
        costUsd: 0.012,
        embeddingsModel: "memory",
      }));

      const result = await service.test({ input: inputOf(TOPICS_DRAFT, 5), by: USER });

      expect(keyPasses[0]?.pass).toMatchObject({ kind: "keys", limit: 101 });
      expect(topics.calls).toHaveLength(1);
      expect(topics.calls[0]).toMatchObject({ isTest: true, projectId: PROJECT_ID });
      expect(topics.calls[0]?.texts).toHaveLength(12);
      expect(runs).toEqual([]);
      expect(result.traces).toHaveLength(12);
      expect(result.traces[0]).toMatchObject({ status: "processed", label: "Other" });
      expect(result.traces[1]).toMatchObject({ status: "processed", label: "Refunds" });
      expect(result.totalCostUsd).toBeCloseTo(0.012);
      expect(costs).toHaveLength(1);
      expect(costs[0]).toMatchObject({ costType: "EVALUATION_TEST" });
      expect(costs[0]?.amount).toBeCloseTo(0.012);
    });

    /** @scenario "Testing one listed trace of a topic clustering draft groups the whole window" */
    it("groups the window for one listed trace and answers only that trace", async () => {
      const { service, topics } = harness({ traces: windowOf(12) });
      topics.answerWith(async ({ texts }) => ({
        kind: "clustered",
        mode: "first",
        assignments: texts.map(() => "Refunds"),
        topics: ["Refunds"],
        costUsd: 0.01,
        embeddingsModel: "memory",
      }));

      const result = await service.test({
        input: { ...inputOf(TOPICS_DRAFT), traceIds: ["trace-03"] },
        by: USER,
      });

      expect(topics.calls[0]?.texts).toHaveLength(12);
      expect(result.traces.map((trace) => [trace.traceId, trace.label])).toEqual([
        ["trace-03", "Refunds"],
      ]);
    });

    /** @scenario "A listed trace past the sample's cap is still grouped with its window" */
    it("keeps the listed trace in the capped sample and answers its topic", async () => {
      const window = Object.fromEntries(
        Array.from({ length: 101 }, (_, index) => [
          `trace-${String(index).padStart(3, "0")}`,
          { input: `question ${index}`, output: "answer" },
        ]),
      );
      const { service, topics } = harness({ traces: window });
      topics.answerWith(async ({ texts }) => ({
        kind: "clustered",
        mode: "first",
        assignments: texts.map(() => "Refunds"),
        topics: ["Refunds"],
        costUsd: 0.01,
        embeddingsModel: "memory",
      }));

      const result = await service.test({
        input: { ...inputOf(TOPICS_DRAFT), traceIds: ["trace-100"] },
        by: USER,
      });

      expect(topics.calls[0]?.texts).toHaveLength(100);
      expect(result.traces.map((trace) => [trace.traceId, trace.label])).toEqual([
        ["trace-100", "Refunds"],
      ]);
    });

    /** @scenario "A listed conversation past the sample's cap is still grouped with its window" */
    it("reads the listed conversation the keys pass never reached", async () => {
      const window = Object.fromEntries(
        Array.from({ length: 105 }, (_, index) => {
          const id = String(index).padStart(3, "0");
          return [
            `trace-${id}`,
            { input: `question ${index}`, output: "answer", ConversationId: `conversation-${id}` },
          ];
        }),
      );
      const { service, topics, pages } = harness({ traces: window });
      topics.answerWith(async ({ texts }) => ({
        kind: "clustered",
        mode: "first",
        assignments: texts.map(() => "Refunds"),
        topics: ["Refunds"],
        costUsd: 0.01,
        embeddingsModel: "memory",
      }));

      const result = await service.test({
        input: {
          ...inputOf({ ...TOPICS_DRAFT, query: CONVERSATION_QUERY }),
          traceIds: ["trace-104"],
          conversationIds: ["conversation-104"],
        },
        by: USER,
      });

      expect(pages[0]?.conversationIds).toHaveLength(100);
      expect(pages[0]?.conversationIds).toContain("conversation-104");
      expect(topics.calls[0]?.texts).toHaveLength(100);
      expect(result.traces.map((trace) => [trace.traceId, trace.label])).toEqual([
        ["trace-104", "Refunds"],
      ]);
    });

    /** @scenario "A topic clustering draft with too few traces says how many it needs" */
    it("skips each trace with the number needed and the number found", async () => {
      const { service, topics } = harness({ traces: windowOf(4) });
      topics.answerWith(async ({ texts }) => ({
        kind: "too_few_texts",
        count: texts.length,
        minimum: 10,
        costUsd: 0,
      }));

      const result = await service.test({ input: inputOf(TOPICS_DRAFT), by: USER });

      expect(result.traces).toHaveLength(4);
      for (const trace of result.traces) {
        expect(trace).toMatchObject({
          status: "skipped",
          details: "At least 10 traces with text are needed to find topics; this window had 4",
        });
      }
    });

    /** @scenario "A topic clustering draft whose grouping fails says why on each trace" */
    it("answers each trace with the grouping's failure in words", async () => {
      const { service, topics, costs } = harness({ traces: windowOf(12) });
      topics.answerWith(async () => {
        throw new ModelNotConfiguredError({
          featureKey: "topic_clustering.embeddings",
          role: "EMBEDDINGS",
          featureDisplayName: "Topic clustering",
          projectId: PROJECT_ID,
        });
      });

      const result = await service.test({ input: inputOf(TOPICS_DRAFT), by: USER });

      expect(result.traces).toHaveLength(12);
      expect(result.traces[0]).toMatchObject({ status: "error" });
      expect(result.traces[0]?.details).toMatch(/^Topic clustering has no embeddings model/);
      expect(costs).toEqual([]);
    });

    /** @scenario "A grouping that fails after spending still counts its cost" */
    it("counts what a failed grouping spent in the total and in one cost row", async () => {
      const { service, topics, costs } = harness({ traces: windowOf(12) });
      topics.answerWith(async () => ({
        kind: "failed",
        costUsd: 0.004,
        error: new Error("the names could not be written"),
      }));

      const result = await service.test({ input: inputOf(TOPICS_DRAFT), by: USER });

      expect(result.traces.map((trace) => trace.status)).toEqual(Array(12).fill("error"));
      expect(result.totalCostUsd).toBeCloseTo(0.004);
      expect(costs.map((cost) => cost.amount)).toEqual([0.004]);
    });

    /** @scenario "A grouping still running at the deadline answers as out of time" */
    it("answers at the deadline and writes the late spend once", async () => {
      const { service, topics, costs } = harness({ traces: windowOf(12), deadlineMs: 60 });
      let settle: () => void = () => undefined;
      topics.answerWith(
        ({ texts }) =>
          new Promise((resolve) => {
            settle = () =>
              resolve({
                kind: "clustered",
                mode: "first",
                assignments: texts.map(() => "Refunds"),
                topics: ["Refunds"],
                costUsd: 0.01,
                embeddingsModel: "memory",
              });
          }),
      );

      const result = await service.test({ input: inputOf(TOPICS_DRAFT), by: USER });

      expect(result.traces[0]?.details).toBe(
        "The test ran out of time while this was being judged.",
      );
      expect(result.hasLateCosts).toBe(true);
      expect(costs).toEqual([]);
      settle();
      await vi.waitFor(() => expect(costs.map((cost) => cost.amount)).toEqual([0.01]));
    });
  });
});

describe("given a draft that kept conditions from its earlier setup", () => {
  const traces = {
    "trace-a": { input: "where is my order", output: "it left Portugal" },
    "trace-b": { input: "order 12 please", output: "on its way" },
    "trace-c": { input: "good morning", output: "hello" },
  };
  const preconditions: OnlineEvaluationTestInput["draft"]["preconditions"] = [
    { field: "input", rule: "contains", value: "Order" },
    { field: "output", rule: "not_contains", value: "Portugal" },
  ];
  const listedIds = (result: { traces: readonly { traceId: string }[] }) =>
    result.traces.map((trace) => trace.traceId);

  /** @scenario "Test it lists and judges only the traces the kept conditions let through" */
  it("lists and judges only the matches that meet every condition", async () => {
    const { service, runs } = harness({ traces });

    const preview = await service.preview({ input: { ...previewOf(), preconditions }, by: USER });
    const result = await service.test({ input: inputOf({ preconditions }), by: USER });

    expect(listedIds(preview)).toEqual(["trace-b"]);
    expect(preview.hasMore).toBe(false);
    expect(listedIds(result)).toEqual(["trace-b"]);
    expect(runs).toHaveLength(1);
  });

  /** @scenario "Test it lists and judges only the traces the kept conditions let through" */
  it("leaves out a named trace that does not meet them", async () => {
    const { service, runs } = harness({ traces });
    const input = {
      ...inputOf({ preconditions }, 1),
      traceIds: ["trace-a", "trace-c", "trace-b"],
    };

    expect(listedIds(await service.test({ input, by: USER }))).toEqual(["trace-b"]);
    expect(runs).toHaveLength(1);
  });

  /** @scenario "Test it looks past the first matches for traces that meet the conditions" */
  it("reads further matches until enough of them meet the conditions", async () => {
    const many = Object.fromEntries(
      Array.from({ length: 60 }, (_, index) => [
        `trace-${String(index).padStart(3, "0")}`,
        { input: index % 10 === 9 ? "my order" : "hello", output: "" },
      ]),
    );
    const { service } = harness({ traces: many });

    const preview = await service.preview({
      input: { ...previewOf(3), preconditions },
      by: USER,
    });

    expect(listedIds(preview)).toEqual(["trace-009", "trace-019", "trace-029"]);
    expect(preview.hasMore).toBe(true);
  });

  /** @scenario "A preview says how many matches the kept conditions were checked on" */
  it("counts the checked matches only when others went unchecked and too few met", async () => {
    const manyOf = (count: number, isMet: (index: number) => boolean) =>
      Object.fromEntries(
        Array.from({ length: count }, (_, index) => [
          `trace-${String(index).padStart(3, "0")}`,
          { input: isMet(index) ? "my order" : "hello", output: "" },
        ]),
      );
    const previewWith = (rows: ReturnType<typeof manyOf>) =>
      harness({ traces: rows }).service.preview({
        input: { ...previewOf(3), preconditions },
        by: USER,
      });

    const unseen = await previewWith(manyOf(300, (index) => index >= 250));
    expect(unseen).toMatchObject({ traces: [], hasMore: true, checkedMatches: 200 });
    expect(await previewWith(manyOf(60, () => false))).not.toHaveProperty("checkedMatches");
    expect(await previewWith(manyOf(300, () => true))).not.toHaveProperty("checkedMatches");
  });

  /** @scenario "The kept conditions are checked on 200 matches at most" */
  it("checks 200 traces when a statement that repeats its rows gave more", async () => {
    const ids = Array.from(
      { length: 301 },
      (_, index) => `trace-${String(index).padStart(3, "0")}`,
    );
    const rows = Object.fromEntries(ids.map((id) => [id, { input: "hello", output: "" }]));
    const [first = "", ...rest] = ids;
    const keyRows = [...Array.from({ length: 100 }, () => first), ...rest];
    const { service } = harness({ traces: rows, keyRows });

    const preview = await service.preview({ input: { ...previewOf(), preconditions }, by: USER });

    expect(preview).toMatchObject({ traces: [], hasMore: true, checkedMatches: 200 });
  });

  /** @scenario "Conditions no run can read list nothing, and no trace is read for them" */
  it("lists nothing for the condition no trace meets", async () => {
    const { service, runs, summaryReads } = harness({ traces });
    const unmet: typeof preconditions = [
      { field: "traces.error", rule: "is", value: "query_only" },
    ];

    const input = { ...previewOf(), preconditions: unmet };
    expect((await service.preview({ input, by: USER })).traces).toEqual([]);
    const tested = await service.test({ input: inputOf({ preconditions: unmet }), by: USER });
    expect(tested.traces).toEqual([]);
    expect(runs).toEqual([]);
    expect(summaryReads).toEqual([]);

    await service.preview({ input: { ...previewOf(), preconditions }, by: USER });
    expect(summaryReads).toEqual(["trace-a", "trace-b", "trace-c"]);
  });

  /** @scenario "A batch is tested without the kept conditions, as it runs" */
  it("judges every match at batch level", async () => {
    const { service } = harness({ traces });

    const result = await service.test({
      input: inputOf({ level: "batch", preconditions }),
      by: USER,
    });

    expect(listedIds(result)).toEqual(["trace-a", "trace-b", "trace-c"]);
  });

  /** @scenario "A condition on text the member may not read lists nothing it would reveal" */
  it("checks hidden text as absent", async () => {
    const { service } = harness({ traces, canSeeContent: false });

    const preview = await service.preview({ input: { ...previewOf(), preconditions }, by: USER });

    expect(preview.traces).toEqual([]);
  });
});
