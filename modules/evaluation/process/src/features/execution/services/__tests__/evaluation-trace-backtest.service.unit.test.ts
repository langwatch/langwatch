/**
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-backtest.feature
 */
import type {
  AnalyticsApi,
  LangWatchQLPassInput,
  LangWatchQLTextHydrationInput,
} from "@langwatch/analytics-contract";
import { type Authorization, sealAuthorization } from "@langwatch/authorization";
import type { AuthzApi } from "@langwatch/authz-contract";
import {
  type EvaluationCostRecord,
  onlineEvaluationTestInputSchema,
  type OnlineEvaluationTraceBacktestInput,
  type TraceEvaluationData,
  onlineEvaluationTestPreviewInputSchema,
} from "@langwatch/evaluation-contract";
import type { SingleEvaluationResult } from "@langwatch/evaluator-contract";
import type { OnlineEvaluationBudgetCheck } from "@langwatch/gateway-contract";
import type {
  MonitorApi,
  MonitorMatchPlan,
  MonitorQueryDescription,
} from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import { storedBacktestOf } from "../../../../__tests__/support/evaluation-backtest-run.fixtures.ts";
import { budgetSpent } from "../../../../__tests__/support/online-evaluation-budget.fixtures.ts";
import { MemoryEvaluationTopicsChannel } from "../../../../channels/memory/memory.evaluation-topics.channel.ts";
import { MemoryProviderSpendChannel } from "../../../../channels/memory/memory.provider-spend.channel.ts";
import {
  MemoryEvaluationBacktestRowRepository,
  MemoryEvaluationBacktestRunRepository,
} from "../../../../repositories/memory/memory.evaluation-backtest-run.repository.ts";
import {
  storedAgreementOf,
  storedVerdictsOf,
} from "../../../../rules/evaluation-backtest.rules.ts";
import { DRAFT_TEST_WINDOW_MS } from "../../../../rules/evaluation-draft-test.rules.ts";
import { EvaluationErasedTraceService } from "../../../../services/evaluation-erased-trace.service.ts";
import { EvaluationBacktestPageService } from "../../../backtest/services/evaluation-backtest-page.service.ts";
import { EvaluationDraftBudgetService } from "../evaluation-draft-budget.service.ts";
import { EvaluationDraftTestService } from "../evaluation-draft-test.service.ts";
import { EvaluationTraceBacktestService } from "../evaluation-trace-backtest.service.ts";
import type { EvaluationVerdictRunService } from "../evaluation-verdict-run.service.ts";

const PROJECT_ID = "proj-1";
const USER = { id: "user-1" };
const MONITOR_ID = "monitor-1";
const NOW = Date.UTC(2026, 11, 22, 12, 0, 0);
const DAY_MS = 24 * 60 * 60 * 1000;
const READER = { type: "user", id: "user-1" } as const;
/** The project's traces:view proof the service reads the stored verdicts with. */
const PROOF = sealAuthorization({
  actor: READER,
  principal: READER,
  scope: { organizationId: "organization-1" },
  grants: [{ projectId: PROJECT_ID, permissions: ["traces:view"], via: [], kind: "own" }],
  expiresAt: NOW + 5 * 60 * 1000,
  purpose: { kind: "operator", entry: "EvaluationTraceBacktestService.backtest" },
});
const QUERY = "SELECT TraceId, ComputedInput AS input FROM traces";

const PLAN: MonitorMatchPlan = {
  version: 2,
  mode: "streaming",
  conditions: [],
  end: null,
  reads: ["trace"],
  dependsOn: [],
  variables: [{ name: "input", appFunction: null, text: "ComputedInput", source: "trace_input" }],
};

type DraftRun = Parameters<EvaluationVerdictRunService["runDraft"]>[0];
type Draft = OnlineEvaluationTraceBacktestInput["draft"];

const DRAFT: Draft = {
  level: "trace",
  query: QUERY,
  evaluatorType: "langevals/llm_boolean",
  settings: { prompt: "Was the answer polite?" },
  engine: { kind: "llm_judge", resultType: "pass_fail" },
};

function inputOf(overrides: Partial<OnlineEvaluationTraceBacktestInput> = {}) {
  return {
    projectId: PROJECT_ID,
    draft: DRAFT,
    window: { days: 30 },
    monitorId: MONITOR_ID,
    ...overrides,
  } satisfies OnlineEvaluationTraceBacktestInput;
}

function storedRun({
  traceId,
  passed = null,
  status = "processed",
  evaluatorId = MONITOR_ID,
  completedAt = NOW - DAY_MS,
  evaluatorVersion = 1,
}: {
  traceId: string;
  passed?: boolean | null;
  status?: TraceEvaluationData["status"];
  evaluatorId?: string;
  completedAt?: number;
  evaluatorVersion?: number | null;
}): TraceEvaluationData {
  return {
    evaluationId: `${evaluatorId}-${traceId}-${completedAt}`,
    evaluatorId,
    evaluatorType: "langevals/llm_boolean",
    evaluatorName: null,
    traceId,
    isGuardrail: false,
    status,
    score: null,
    passed,
    label: null,
    details: null,
    error: null,
    evaluatorVersion,
    timestamps: { scheduledAt: completedAt, startedAt: completedAt, completedAt },
  };
}

/** A project whose window holds these traces, in trace order, and these stored runs. */
function harness({
  traces = { "trace-a": { input: "hi" } },
  stored = [],
  description = { valid: true, matchPlan: PLAN } as MonitorQueryDescription,
  run = async (): Promise<SingleEvaluationResult> => ({
    status: "processed",
    passed: true,
    cost: { amount: 0.002, currency: "USD" },
  }),
  canSeeCosts = true,
  deadlineMs,
  currentVersion = 1,
  evaluatorCreatedAt = new Date(0),
  evaluatorSince = null,
  lastDay = Number.POSITIVE_INFINITY,
  neverAnswers,
  budget = async () => ({ decision: "allow" }),
  storedReadFails = false,
}: {
  /** Whether the read of the stored verdicts fails. */
  storedReadFails?: boolean;
  /** What the gateway answers for the project's budgets. */
  budget?: () => Promise<OnlineEvaluationBudgetCheck>;
  traces?: Record<string, Record<string, unknown>>;
  stored?: TraceEvaluationData[];
  description?: MonitorQueryDescription;
  run?: (input: DraftRun) => Promise<SingleEvaluationResult>;
  canSeeCosts?: boolean;
  deadlineMs?: number;
  /** The evaluator version the saved evaluation runs now. */
  currentVersion?: number | null;
  /** When the evaluator the saved evaluation runs now was created. */
  evaluatorCreatedAt?: Date;
  /** When the saved evaluation moved to it; null when it never moved. */
  evaluatorSince?: Date | null;
  /** How many of the traces a read of the last day alone finds. */
  lastDay?: number;
  /** A read before the judging that never comes back. */
  neverAnswers?: "protections" | "monitor";
} = {}) {
  const pending = () => new Promise<never>(() => undefined);
  const keyPasses: LangWatchQLPassInput[] = [];
  const pages: LangWatchQLTextHydrationInput[] = [];
  const runs: DraftRun[] = [];
  const costs: EvaluationCostRecord[] = [];
  const mappedReads: { traceId: string; mappings: unknown }[] = [];
  const storedReads: {
    traceIds: readonly string[];
    withoutInputs?: boolean;
    authorization: Authorization;
  }[] = [];
  const analytics = createApiFixture<AnalyticsApi>({
    resolveRunCaller: async () => ({
      project: { id: PROJECT_ID, lwqlKey: "key" },
      protections: { catalogue: { permissions: [] } },
    }),
    describeLangWatchQLStatement: async () => ({
      valid: true,
      view: "traces",
      conditions: [],
      selections: [
        { text: "TraceId", alias: null, appFunction: null },
        { text: "ComputedInput", alias: "input", appFunction: null },
      ],
      parameters: [],
      hasLimit: false,
    }),
    validateLangWatchQL: () => ({ parameters: [], appFunctions: [] }),
    assertLangWatchQLWithinBounds: async () => undefined,
    executeLangWatchQLPass: async (input) => {
      keyPasses.push(input);
      const { limit, newestSinceMs = 0 } = input.pass.kind === "keys" ? input.pass : { limit: 0 };
      const found = newestSinceMs === NOW - DAY_MS ? Math.min(limit, lastDay) : limit;
      return {
        columns: [{ name: "TraceId", type: "String" }],
        rows: Object.keys(traces)
          .slice(0, found)
          .map((TraceId) => ({ TraceId })),
      } as never;
    },
    hydrateLangWatchQLTextPage: async (input) => {
      pages.push(input);
      const rows = input.traceIds
        .filter((TraceId) => TraceId in traces)
        .map((TraceId) => ({ TraceId, ...traces[TraceId] }));
      return { rows, isComplete: true };
    },
  });
  const monitors = createApiFixture<MonitorApi>({ describeQuery: async () => description });
  const protections = {
    resolveViewerProtections: () =>
      neverAnswers === "protections" ? pending() : Promise.resolve({ canSeeCosts } as never),
  };
  const tests = EvaluationDraftTestService.create({
    budgets: EvaluationDraftBudgetService.create({
      budgets: MemoryProviderSpendChannel.create({ check: budget }),
    }),
    flag: { isOn: async () => true },
    monitors,
    analytics,
    runner: {
      runDraft: (input) => {
        runs.push(input);
        return run(input);
      },
    },
    execution: {
      readInputs: async ({ traceId, mappings }) => {
        mappedReads.push({ traceId, mappings });
        const data = { type: "default" as const, data: { input: `mapped ${traceId}` } };
        const lost = { droppedCategories: [], systemInstructions: "", traceMedia: {} };
        return { kind: "built", data, ...lost };
      },
      readTraceMedia: async () => ({}),
    },
    preconditions: { pick: async () => ({ ids: [], checked: 0 }) },
    costs: {
      recordEntry: async (entry) => {
        costs.push(entry);
        return { id: entry.id };
      },
    },
    topics: MemoryEvaluationTopicsChannel.create(),
    traces: protections,
    retention: { getRetentionDays: async () => 0 },
    now: () => NOW,
    ...(deadlineMs === undefined ? {} : { deadlineMs }),
  });
  const service = EvaluationTraceBacktestService.create({
    tests,
    runs: {
      findTraceEvaluations: async ({ traceIds, withoutInputs, authorization }) => {
        if (storedReadFails) throw new Error("the store is down");
        storedReads.push({
          traceIds,
          authorization,
          ...(withoutInputs === undefined ? {} : { withoutInputs }),
        });
        return stored.filter((one) => one.traceId !== null && traceIds.includes(one.traceId));
      },
    },
    monitors: createApiFixture<MonitorApi>({
      findById: () =>
        neverAnswers === "monitor"
          ? pending()
          : Promise.resolve({
              evaluator: { version: currentVersion, createdAt: evaluatorCreatedAt },
              evaluatorSince,
            } as never),
    }),
    authz: createApiFixture<AuthzApi>({ authorizeInternal: async () => PROOF }),
    traces: protections,
  });
  const backtest = (input: OnlineEvaluationTraceBacktestInput) =>
    service.backtest({ input, by: USER });
  return { service, tests, backtest, keyPasses, pages, runs, costs, mappedReads, storedReads };
}

async function refusalOf(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => undefined,
    (error: unknown) => error,
  );
}

const tracesOf = (count: number) =>
  Object.fromEntries(
    Array.from({ length: count }, (_, index) => [
      `trace-${String(index).padStart(3, "0")}`,
      { input: `question ${index}` },
    ]),
  );

describe("Feature: Backtest an unsaved online evaluation on past traces", () => {
  describe("given traces the draft's query matched over the last 30 days", () => {
    /** @scenario "A backtest on past traces reads the query's matches over the picked window" */
    it("reads both passes from 30 days ago and runs the draft on each match", async () => {
      const traces = { "trace-a": { input: "refund?" }, "trace-b": { input: "order?" } };
      const { backtest, keyPasses, pages, runs } = harness({ traces });

      const result = await backtest(inputOf());

      const window = { fromMs: NOW - 30 * DAY_MS };
      expect(keyPasses[0]?.window).toEqual(window);
      expect(pages[0]?.window).toEqual(window);
      expect(runs.map((run) => run.data.data)).toEqual([
        expect.objectContaining({ input: "refund?" }),
        expect.objectContaining({ input: "order?" }),
      ]);
      expect(result.rows.map((row) => [row.traceId, row.variables])).toEqual([
        ["trace-a", { input: "refund?" }],
        ["trace-b", { input: "order?" }],
      ]);
      expect(result.window.from).toBe("2026-11-22T12:00:00Z");
    });

    /** @scenario "A moved evaluation is backtested on past traces with its own mappings" */
    it("judges what the mappings read when the query selects no variable", async () => {
      const description = { valid: true as const, matchPlan: { ...PLAN, variables: [] } };
      const { backtest, runs, mappedReads } = harness({ description });
      const mappings = { mapping: { input: { source: "input" } }, expansions: [] };
      const query = "SELECT TraceId FROM traces";

      await backtest(inputOf({ draft: { ...DRAFT, query, mappings } }));

      expect(mappedReads).toEqual([{ traceId: "trace-a", mappings }]);
      expect(runs.map((run) => run.data.data)).toEqual([{ input: "mapped trace-a" }]);
    });

    /** @scenario "A backtest on past traces picks the newest matches, trying the last day first" */
    it("asks for the newest of the last day, then of the whole window", async () => {
      const { backtest, keyPasses, runs } = harness({ traces: tracesOf(10), lastDay: 4 });

      await backtest(inputOf({ limit: 5 }));

      expect(keyPasses.map(({ pass }) => pass)).toEqual([
        { kind: "keys", keyColumns: [], limit: 6, newestSinceMs: NOW - DAY_MS },
        { kind: "keys", keyColumns: [], limit: 6, newestSinceMs: NOW - 30 * DAY_MS },
      ]);
      expect(runs).toHaveLength(5);
    });

    /** @scenario "A backtest on past traces picks the newest matches, trying the last day first" */
    it("reads once when the last day holds enough", async () => {
      const { backtest, keyPasses } = harness({ traces: tracesOf(10) });

      await backtest(inputOf({ limit: 5 }));

      expect(keyPasses).toHaveLength(1);
    });

    /** @scenario "A batch draft's backtest reads the picked window as one period" */
    it("reads a batch draft over the 30 days up to now, not its latest closed period", async () => {
      const { backtest, keyPasses, pages } = harness();

      await backtest(inputOf({ draft: { ...DRAFT, level: "batch" } }));

      const period = { start: "2026-11-22T12:00:00.000Z", end: "2026-12-22T12:00:00.000Z" };
      expect(keyPasses[0]?.timeWindow).toEqual(period);
      expect(pages[0]?.timeWindow).toEqual(period);
    });

    /** @scenario "A backtest on past traces may judge only the listed traces it names" */
    it("judges the named traces alone, each beside its stored verdict", async () => {
      const { backtest, keyPasses, runs } = harness({
        traces: tracesOf(5),
        stored: [storedRun({ traceId: "trace-002", passed: false })],
      });

      const result = await backtest(inputOf({ traceIds: ["trace-002", "trace-003"] }));

      expect(keyPasses).toEqual([]);
      expect(runs).toHaveLength(2);
      expect(result.rows.map((row) => [row.traceId, row.agrees])).toEqual([
        ["trace-002", false],
        ["trace-003", null],
      ]);
    });

    /** @scenario "A Test it run keeps its own 7 day window" */
    it("leaves a Test it run on its 7 day window", async () => {
      const { tests, keyPasses } = harness();

      await tests.test({
        input: onlineEvaluationTestInputSchema.parse({ projectId: PROJECT_ID, draft: DRAFT }),
        by: USER,
      });

      expect(keyPasses[0]?.window).toEqual({ fromMs: NOW - DRAFT_TEST_WINDOW_MS });
    });
  });

  describe("given the query matched 60 traces in the window", () => {
    /** @scenario "A backtest on past traces runs on at most the number of traces it asks for, up to 50" */
    it("runs on the latest 50 and says more matched", async () => {
      const { backtest, runs, keyPasses } = harness({ traces: tracesOf(60) });

      const result = await backtest(inputOf({ limit: 50 }));

      expect(runs).toHaveLength(50);
      expect(result.rows).toHaveLength(50);
      expect(result.hasMore).toBe(true);
      expect(keyPasses[0]?.pass).toMatchObject({ kind: "keys", limit: 51 });
    });

    /** @scenario "A backtest on past traces runs on at most the number of traces it asks for, up to 50" */
    it("refuses more than 50 before any read", async () => {
      const { backtest, keyPasses } = harness({ traces: tracesOf(60) });

      const error = await refusalOf(backtest(inputOf({ limit: 51 })));

      expect(error).toBeDefined();
      expect(keyPasses).toEqual([]);
    });

    /** @scenario "A backtest on past traces runs on at most the number of traces it asks for, up to 50" */
    it("lets a preview list up to 100", () => {
      const preview = (limit: number) =>
        onlineEvaluationTestPreviewInputSchema.validate({
          projectId: "p",
          query: "SELECT 1",
          limit,
        });
      expect([preview(100), preview(101)]).toEqual([true, false]);
    });
  });

  describe("given a blocking budget over the project is spent", () => {
    /** @scenario "A backtest is refused before any call once a budget of the project is spent" */
    it("refuses with the budget's name and judges no trace", async () => {
      const { backtest, runs } = harness({ budget: async () => budgetSpent() });

      const error = await refusalOf(backtest(inputOf()));

      expect(error).toMatchObject({
        code: "online_evaluation_test_budget_spent",
        meta: { budget: "Company AI" },
      });
      expect(runs).toEqual([]);
    });
  });

  describe("given the saved evaluation stored pass on one trace and fail on another", () => {
    const traces = { "trace-a": { input: "a" }, "trace-b": { input: "b" } };
    const stored = [
      storedRun({ traceId: "trace-a", passed: true }),
      storedRun({ traceId: "trace-b", passed: false }),
    ];

    /** @scenario "Each verdict is set beside the saved evaluation's stored verdict on the same trace" */
    it("agrees where the verdict held and carries the stored verdict where it changed", async () => {
      const { backtest, storedReads } = harness({ traces, stored });

      const result = await backtest(inputOf());

      expect(result.rows.map((row) => [row.traceId, row.agrees])).toEqual([
        ["trace-a", true],
        ["trace-b", false],
      ]);
      expect(result.rows[1]?.previous).toEqual({
        status: "processed",
        passed: false,
        score: null,
        label: null,
      });
      expect(result.agreement).toEqual({ matched: 1, compared: 2 });
      expect(storedReads).toEqual([
        { traceIds: ["trace-a", "trace-b"], withoutInputs: true, authorization: PROOF },
      ]);
    });
  });

  describe("given the stored verdicts cannot be read once the draft has judged", () => {
    /** @scenario "Verdicts already paid for are kept when the stored ones cannot be read" */
    it("answers every verdict without comparing", async () => {
      const { backtest, runs } = harness({
        traces: { "trace-a": { input: "a" }, "trace-b": { input: "b" } },
        storedReadFails: true,
      });

      const result = await backtest(inputOf());

      expect(runs).toHaveLength(2);
      expect(result.rows).toMatchObject([
        { traceId: "trace-a", passed: true, previous: null, agrees: null },
        { traceId: "trace-b", passed: true, previous: null, agrees: null },
      ]);
      expect(result.agreement).toEqual({ matched: 0, compared: 0 });
    });
  });

  describe("given version 2 judged one trace and version 3 the other", () => {
    const traces = { "trace-a": { input: "a" }, "trace-b": { input: "b" } };
    const stored = [
      storedRun({ traceId: "trace-a", passed: false, evaluatorVersion: 2 }),
      storedRun({ traceId: "trace-b", passed: true, evaluatorVersion: 3 }),
    ];

    /** @scenario "A verdict an older version stored is not compared" */
    it("compares only the trace the version running now judged", async () => {
      const { backtest } = harness({ traces, stored, currentVersion: 3 });

      const result = await backtest(inputOf());

      expect(result.rows.map((row) => [row.traceId, row.previous?.passed, row.agrees])).toEqual([
        ["trace-a", undefined, null],
        ["trace-b", true, true],
      ]);
      expect(result.agreement).toEqual({ matched: 1, compared: 1 });
    });

    /** @scenario "A verdict an older version stored is not compared" */
    it("compares every stored verdict when the evaluator keeps no versions", async () => {
      const { backtest } = harness({ traces, stored, currentVersion: null });

      const result = await backtest(inputOf());

      expect(result.agreement).toEqual({ matched: 1, compared: 2 });
    });
  });

  describe("given an evaluation moved to another evaluator with the same version number", () => {
    /** @scenario "A verdict of an evaluator the evaluation no longer uses is not compared" */
    it.each([
      { since: "that evaluator exists", moved: { evaluatorCreatedAt: new Date(NOW - DAY_MS) } },
      { since: "it moved to one made before", moved: { evaluatorSince: new Date(NOW - DAY_MS) } },
    ])("compares only the trace judged since $since", async ({ moved }) => {
      const { backtest } = harness({
        traces: { "trace-a": { input: "a" }, "trace-b": { input: "b" } },
        stored: [
          storedRun({ traceId: "trace-a", passed: true, completedAt: NOW - 2 * DAY_MS }),
          storedRun({ traceId: "trace-b", passed: true, completedAt: NOW }),
        ],
        ...moved,
      });

      const result = await backtest(inputOf());

      expect(result.rows.map((row) => [row.traceId, row.agrees])).toEqual([
        ["trace-a", null],
        ["trace-b", true],
      ]);
    });
  });

  describe("given stored runs of several evaluations and several runs on one trace", () => {
    /** @scenario "Only the saved evaluation's latest finished verdict on a trace is compared" */
    it("keeps the saved evaluation's latest finished run on each trace", () => {
      const verdicts = storedVerdictsOf({
        monitorId: MONITOR_ID,
        version: 1,
        since: 0,
        runs: [
          storedRun({ traceId: "t1", passed: false, completedAt: NOW - 2 * DAY_MS }),
          storedRun({ traceId: "t1", passed: true, completedAt: NOW - DAY_MS }),
          storedRun({ traceId: "t1", status: "in_progress", completedAt: NOW }),
          storedRun({ traceId: "t1", passed: false, evaluatorId: "other", completedAt: NOW }),
        ],
      });

      expect(verdicts.get("t1")).toMatchObject({ status: "processed", passed: true });
    });

    /** @scenario "Only the saved evaluation's latest finished verdict on a trace is compared" */
    it("compares nothing when either side has no processed verdict", () => {
      const processed = { status: "processed" as const, passed: true, score: null, label: null };
      const skipped = { ...processed, status: "skipped" as const, passed: null };

      expect(storedAgreementOf({ trace: processed, previous: skipped, isCategory: false })).toBe(
        "not_compared",
      );
      expect(
        storedAgreementOf({
          trace: { ...processed, status: "error" },
          previous: processed,
          isCategory: false,
        }),
      ).toBe("not_compared");
      expect(storedAgreementOf({ trace: processed, previous: processed, isCategory: false })).toBe(
        "agrees",
      );
      expect(
        storedAgreementOf({
          trace: { ...processed, passed: null, label: "Refund" },
          previous: { ...processed, passed: null, label: "refund" },
          isCategory: true,
        }),
      ).toBe("agrees");
      expect(
        storedAgreementOf({
          trace: { ...processed, passed: null, label: "true" },
          previous: { ...processed, passed: null, label: "false" },
          isCategory: true,
        }),
      ).toBe("differs");
    });
  });

  describe("given a new evaluation", () => {
    /** @scenario "A new evaluation, or a trace never judged, shows the verdicts without comparing" */
    it("answers the verdicts with no stored verdict, reading none", async () => {
      const { backtest, storedReads } = harness({
        stored: [storedRun({ traceId: "trace-a", passed: true })],
      });

      const result = await backtest(inputOf({ monitorId: null }));

      expect(result.rows.map((row) => [row.passed, row.previous, row.agrees])).toEqual([
        [true, null, null],
      ]);
      expect(result.agreement).toEqual({ matched: 0, compared: 0 });
      expect(storedReads).toEqual([]);
    });
  });

  describe("given the query matched no trace in the window", () => {
    /** @scenario "No trace matched in the window answers an empty backtest" */
    it("answers no rows and runs no evaluator", async () => {
      const { backtest, runs } = harness({ traces: {} });

      const result = await backtest(inputOf());

      expect(result.rows).toEqual([]);
      expect(result.hasMore).toBe(false);
      expect(runs).toEqual([]);
    });
  });

  describe("given a query that cannot be tested", () => {
    /** @scenario "A query that cannot be tested refuses the backtest on past traces" */
    it("refuses with the query's issues before any read", async () => {
      const issue = { field: "query" as const, code: "SYNTAX_ERROR", message: "Unexpected FROM" };
      const { backtest, keyPasses, runs } = harness({
        description: { valid: false, issues: [issue] },
      });

      const error = await refusalOf(backtest(inputOf()));

      expect(error).toMatchObject({ code: "validation_error", issues: [issue] });
      expect(keyPasses).toEqual([]);
      expect(runs).toEqual([]);
    });
  });

  describe("given evaluator calls slower than the deadline", () => {
    /** @scenario "Traces not started before the deadline answer as out of time" */
    it("answers running calls as out of time and skips the traces not started", async () => {
      const { backtest } = harness({
        traces: tracesOf(11),
        deadlineMs: 20,
        run: () => new Promise(() => undefined),
      });

      const result = await backtest(inputOf());

      expect(result.rows.slice(0, 10).map((row) => row.status)).toEqual(Array(10).fill("error"));
      expect(result.rows[10]).toMatchObject({ status: "skipped", agrees: null });
      expect(result.hasLateCosts).toBe(true);
    });
  });

  describe("given a read before the judging that is slower than the deadline", () => {
    /** @scenario "A backtest whose saved evaluation cannot be read in time is refused before any call" */
    it.each(["protections", "monitor"] as const)("refuses a slow %s read unpaid", async (read) => {
      const { backtest, keyPasses, runs } = harness({ deadlineMs: 20, neverAnswers: read });

      expect(await refusalOf(backtest(inputOf()))).toMatchObject({
        code: "query_timeout",
      });
      expect(keyPasses).toEqual([]);
      expect(runs).toEqual([]);
    });
  });

  describe("given a topic clustering draft", () => {
    /** @scenario "A topic clustering draft cannot be backtested on past traces" */
    it("refuses before any trace is read", async () => {
      const { backtest, keyPasses } = harness();

      const error = await refusalOf(
        backtest(
          inputOf({
            draft: {
              ...DRAFT,
              level: "batch",
              evaluatorType: "langwatch/topic_clustering",
              engine: { kind: "specialised", evaluatorType: "langwatch/topic_clustering" },
            },
          }),
        ),
      );

      expect(error).toMatchObject({ code: "online_evaluation_backtest_topics_unsupported" });
      expect(keyPasses).toEqual([]);
    });
  });

  describe("given a page of a background run on past traces", () => {
    /** @scenario "A page on past traces claims its rows before it pays for them" */
    it("claims each row before the first call, and calls nothing when it comes back", async () => {
      const traces = { "trace-a": { input: "refund?" }, "trace-b": { input: "order?" } };
      const range = { projectId: PROJECT_ID, backtestId: "backtest-1", start: 0, end: 2 };
      const runs = MemoryEvaluationBacktestRunRepository.create();
      const rows = MemoryEvaluationBacktestRowRepository.create();
      const seenAtCall: string[][] = [];
      const judging = harness({
        traces,
        run: async () => {
          seenAtCall.push((await rows.findBetween(range)).map((row) => row.status));
          return { status: "processed", passed: true, cost: { amount: 0.002, currency: "USD" } };
        },
      });
      const judged: unknown[] = [];
      const page = EvaluationBacktestPageService.create({
        runs,
        rows,
        datasetBacktests: { backtest: async () => Promise.reject(new Error("no dataset")) },
        traceBacktests: judging.service,
        commands: {
          pageJudged: async (recorded) => {
            judged.push(recorded.rows.map(({ rowId, passed }) => [rowId, passed]));
          },
          finished: async () => {},
        },
        retention: { getRetentionDays: async () => 30 },
        erasedTraces: EvaluationErasedTraceService.create({
          traces: { findErasedTraceIds: async () => [] },
        }),
        traces: { findTraceStartTimes: async () => [] },
      });
      const window = { from: "2026-12-15T12:00:00Z", to: "2026-12-22T12:00:00Z" };
      const picks = Object.keys(traces).map((traceId) => ({ traceId }));
      const { draft } = onlineEvaluationTestInputSchema.parse({
        projectId: PROJECT_ID,
        draft: DRAFT,
      });
      const definition = { draft, source: { kind: "traces" as const, window, picks } };
      await runs.upsert({
        projectId: PROJECT_ID,
        run: storedBacktestOf({ state: { definition, total: 2, startedAt: NOW }, updatedAt: NOW }),
      });
      const delivered = { projectId: PROJECT_ID, backtestId: "backtest-1", page: 1 };

      await page.judgePage(delivered);
      await page.judgePage(delivered);

      expect(seenAtCall).toEqual([
        ["claimed", "claimed"],
        ["claimed", "claimed"],
      ]);
      expect(judging.runs).toHaveLength(2);
      const counted = [
        ["trace-a", true],
        ["trace-b", true],
      ];
      expect(judged).toEqual([counted, counted]);
      expect(await rows.findBetween(range)).toMatchObject([
        { rowId: "trace-a", status: "processed", excerpt: "refund?" },
        { rowId: "trace-b", status: "processed", excerpt: "order?" },
      ]);
      await vi.waitFor(() =>
        expect(judging.costs.map((cost) => cost.id).toSorted()).toEqual([
          "evaluation-backtest:backtest-1:trace-a",
          "evaluation-backtest:backtest-1:trace-b",
        ]),
      );
    });
  });

  describe("given a member without cost view", () => {
    /** @scenario "A member without cost view sees no cost on a backtest on past traces" */
    it("hides every row's cost and the total", async () => {
      const { backtest } = harness({ canSeeCosts: false });

      const result = await backtest(inputOf());

      expect(result.rows.map((row) => row.costUsd)).toEqual([null]);
      expect(result.totalCostUsd).toBeNull();
    });
  });
});
