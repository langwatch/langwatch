/**
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-backtest-run.feature
 */
import type { MonitorApi } from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { Protections } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import {
  backtestRowOf,
  storedBacktestOf,
} from "../../../../__tests__/support/evaluation-backtest-run.fixtures.ts";
import {
  MemoryEvaluationBacktestRowRepository,
  MemoryEvaluationBacktestRunRepository,
} from "../../../../repositories/memory/memory.evaluation-backtest-run.repository.ts";
import {
  BACKTEST_STALLED_CODE,
  type EvaluationBacktestRunState,
} from "../../../../rules/evaluation-backtest-run.rules.ts";
import { EvaluationBacktestReadService } from "../evaluation-backtest-read.service.ts";

const PROJECT_ID = "proj-1";
const STARTER = { id: "user-1" };
const COLLEAGUE = { id: "user-2" };
const NOW = Date.UTC(2026, 11, 24, 12);
const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const SAVED_QUERY = "SELECT TraceId, ComputedInput AS input FROM traces";

const storedRun = (state: Partial<EvaluationBacktestRunState>, updatedAt = NOW - MINUTE_MS) =>
  storedBacktestOf({
    state: {
      userId: STARTER.id,
      total: 120,
      judged: 40,
      costUsd: 1.5,
      startedAt: NOW - 5 * MINUTE_MS,
      ...state,
    },
    updatedAt,
  });

/** The draft the evaluation was saved from. */
const SAVED_DRAFT = {
  level: "trace" as "trace" | "batch",
  query: SAVED_QUERY,
  evaluatorType: "langevals/llm_boolean",
  settings: { model: "openai/gpt-5-mini", prompt: "Was a refund given?" },
  engine: { kind: "llm_judge" as const, resultType: "pass_fail" as const, failOn: ["false"] },
};
/** The saved evaluation's evaluator; the store hands its settings back in another key order. */
const SAVED_EVALUATOR = {
  config: {
    evaluatorType: "langevals/llm_boolean",
    settings: { prompt: "Was a refund given?", model: "openai/gpt-5-mini" },
  },
  engine: { resultType: "pass_fail", kind: "llm_judge", failOn: ["false"] },
};

/** A run started before the evaluation was saved, on the draft it was then saved from. */
const unsavedRun = ({
  draft = {},
  ...state
}: Partial<EvaluationBacktestRunState> & { draft?: Partial<typeof SAVED_DRAFT> } = {}) =>
  storedRun({
    monitorId: null,
    definition: {
      draft: { ...SAVED_DRAFT, ...draft },
      source: { kind: "dataset", datasetId: "dataset-1", columns: {}, expectedColumn: null },
    },
    ...state,
  });

function harness({
  protections = allowed,
  startedAt = {},
  removed = [],
  saved,
}: {
  protections?: Partial<Protections>;
  startedAt?: Readonly<Record<string, number>>;
  /** Traces that were archived or erased. */
  removed?: readonly string[];
  /** The saved evaluation the editor has open, when it was saved after the run started. */
  saved?: { createdAt: number; createdById: string | null };
} = {}) {
  const runs = MemoryEvaluationBacktestRunRepository.create();
  const rows = MemoryEvaluationBacktestRowRepository.create({
    isRemoved: (traceId) => removed.includes(traceId),
  });
  const service = EvaluationBacktestReadService.create({
    runs,
    rows,
    commands: { requestStop: async () => {} },
    traces: {
      resolveViewerProtections: async () => protections as Protections,
      findTraceStartTimes: async ({ traceIds }) =>
        traceIds.flatMap((traceId) => {
          const start = startedAt[traceId];
          return start === undefined ? [] : [{ traceId, startedAt: start }];
        }),
    },
    monitors: createApiFixture<MonitorApi>({
      findById: async () =>
        saved === undefined
          ? undefined
          : ({
              level: "trace",
              query: SAVED_QUERY,
              checkType: "langevals/llm_boolean",
              evaluator: SAVED_EVALUATOR,
              ...saved,
              createdAt: new Date(saved.createdAt),
            } as never),
    }),
    now: () => NOW,
  });
  const latest = async ({ monitorId, by }: { monitorId: string | null; by: { id: string } }) =>
    (await service.getRun({ input: { projectId: PROJECT_ID, monitorId }, by })).run;
  const texts = async () =>
    (
      await service.listRows({
        input: { projectId: PROJECT_ID, backtestId: "backtest-1" },
        by: STARTER,
      })
    ).rows;
  return { runs, rows, service, latest, texts };
}
const allowed = { canSeeCosts: true, canSeeCapturedInput: true, canSeeCapturedOutput: true };

describe("Feature: Reading a background backtest", () => {
  /** @scenario "The editor finds the latest run again" */
  it("finds a saved evaluation's latest run of the last day for any member", async () => {
    const { runs, latest } = harness();
    const older = { monitorId: "monitor-1", startedAt: NOW - 60 * MINUTE_MS };
    await runs.upsert({ projectId: PROJECT_ID, run: storedRun({ ...older, backtestId: "older" }) });
    await runs.upsert({ projectId: PROJECT_ID, run: storedRun({ monitorId: "monitor-1" }) });

    expect(await latest({ monitorId: "monitor-1", by: COLLEAGUE })).toMatchObject({
      backtestId: "backtest-1",
      judged: 40,
      total: 120,
    });

    const old = { monitorId: "monitor-2", startedAt: NOW - DAY_MS - 1, backtestId: "old" };
    await runs.upsert({ projectId: PROJECT_ID, run: storedRun(old) });
    expect(await latest({ monitorId: "monitor-2", by: STARTER })).toBeNull();
  });

  /** @scenario "The editor finds the latest run again" */
  it("finds a new evaluation's run only for the member who started it", async () => {
    const { runs, latest } = harness();
    await runs.upsert({ projectId: PROJECT_ID, run: storedRun({ monitorId: null }) });

    expect(await latest({ monitorId: null, by: STARTER })).toMatchObject({
      backtestId: "backtest-1",
    });
    expect(await latest({ monitorId: null, by: COLLEAGUE })).toBeNull();
  });

  describe("given an evaluation saved after its backtest started", () => {
    const saved = { createdAt: NOW - 2 * MINUTE_MS, createdById: STARTER.id };

    /** @scenario "A run started before its evaluation was saved is found after the save" */
    it("finds the author's run on the query the evaluation was saved with", async () => {
      const { runs, latest } = harness({ saved });
      await runs.upsert({
        projectId: PROJECT_ID,
        run: unsavedRun({ draft: { query: `${SAVED_QUERY}\n` } }),
      });

      expect(await latest({ monitorId: "monitor-1", by: STARTER })).toMatchObject({
        backtestId: "backtest-1",
      });
      expect(await latest({ monitorId: "monitor-1", by: COLLEAGUE })).toBeNull();
    });

    /** @scenario "A run started before its evaluation was saved is found after the save" */
    it("prefers a run of the saved evaluation itself", async () => {
      const { runs, latest } = harness({ saved });
      await runs.upsert({ projectId: PROJECT_ID, run: unsavedRun() });
      const own = { monitorId: "monitor-1", backtestId: "own", startedAt: NOW - MINUTE_MS };
      await runs.upsert({ projectId: PROJECT_ID, run: storedRun(own) });

      expect(await latest({ monitorId: "monitor-1", by: STARTER })).toMatchObject({
        backtestId: "own",
      });
    });

    /** @scenario "A run started before its evaluation was saved is found after the save" */
    it("leaves out a run on another query, and one started after the save", async () => {
      const others = [
        { draft: { query: "SELECT TraceId FROM traces" } },
        { startedAt: NOW - MINUTE_MS },
      ];
      for (const other of others) {
        const { runs, latest } = harness({ saved });
        await runs.upsert({ projectId: PROJECT_ID, run: unsavedRun(other) });

        expect(await latest({ monitorId: "monitor-1", by: STARTER })).toBeNull();
      }
    });

    /** @scenario "A saved evaluation does not show the run of another draft on the same query" */
    it("leaves out a run on the same query with another judge or level", async () => {
      const { settings, engine } = SAVED_DRAFT;
      const others: Partial<typeof SAVED_DRAFT>[] = [
        { settings: { ...settings, prompt: "Was the answer polite?" } },
        { evaluatorType: "langevals/llm_score" },
        { engine: { ...engine, failOn: ["true"] } },
        { level: "batch" },
      ];
      for (const draft of others) {
        const { runs, latest } = harness({ saved });
        await runs.upsert({ projectId: PROJECT_ID, run: unsavedRun({ draft }) });

        expect(await latest({ monitorId: "monitor-1", by: STARTER })).toBeNull();
      }
    });
  });

  /** @scenario "A run says which draft it judged with" */
  it("answers the draft's query and judge with a new evaluation's run", async () => {
    const { runs, latest } = harness();
    await runs.upsert({ projectId: PROJECT_ID, run: unsavedRun() });

    expect((await latest({ monitorId: null, by: STARTER }))?.draft).toEqual(SAVED_DRAFT);
  });

  /** @scenario "A run answers how its rows were judged" */
  it("counts the answers most frequent first, and gives the scores' spread", async () => {
    const { runs, rows, latest } = harness();
    await runs.upsert({ projectId: PROJECT_ID, run: storedRun({}) });
    const failed = { passed: false, score: null };
    const scored = { passed: null, label: null };
    await rows.upsertRows({
      projectId: PROJECT_ID,
      backtestId: "backtest-1",
      rows: [
        backtestRowOf({ position: 0, ...failed }),
        backtestRowOf({ position: 1 }),
        backtestRowOf({ position: 2 }),
        backtestRowOf({ position: 3, ...scored, score: 0.2 }),
        backtestRowOf({ position: 4, ...scored, score: 0.9 }),
        backtestRowOf({ position: 5, status: "claimed" }),
      ],
    });

    expect((await latest({ monitorId: null, by: STARTER }))?.tally).toEqual({
      answers: [
        { status: "processed", passed: true, label: null, count: 2 },
        { status: "processed", passed: false, label: null, count: 1 },
      ],
      scores: { min: 0.2, max: 0.9 },
    });
  });

  /** @scenario "A run the worker never got back to does not read as running" */
  it("reads a run silent for 30 minutes as failed", async () => {
    const { runs, latest } = harness();
    const silentSince = NOW - 30 * MINUTE_MS;
    await runs.upsert({ projectId: PROJECT_ID, run: storedRun({}, silentSince) });

    expect(await latest({ monitorId: null, by: STARTER })).toMatchObject({
      status: "failed",
      errorCode: BACKTEST_STALLED_CODE,
      finishedAt: "2026-12-24T11:30:00Z",
    });
  });

  /** @scenario "The run's rows are read a page at a time, all or the ones that disagree" */
  it("lists the rows 50 at a time, and only the disagreeing ones when asked", async () => {
    const { rows, service } = harness();
    await rows.upsertRows({
      projectId: PROJECT_ID,
      backtestId: "backtest-1",
      rows: Array.from({ length: 120 }, (_, position) =>
        backtestRowOf({ position, agrees: position % 4 !== 0 }),
      ),
    });
    const list = (input: { only?: "disagrees"; page?: number }) =>
      service.listRows({
        input: { projectId: PROJECT_ID, backtestId: "backtest-1", ...input },
        by: STARTER,
      });

    const disagreeing = await list({ only: "disagrees" });
    expect(disagreeing.rows.map((row) => row.rowId)).toEqual(
      Array.from({ length: 30 }, (_, at) => `row-${at * 4}`),
    );
    expect(disagreeing.hasMore).toBe(false);
    expect(await list({ page: 1 })).toMatchObject({ hasMore: true });
    const last = await list({ page: 3 });
    expect(last.rows).toHaveLength(20);
    expect(last.hasMore).toBe(false);
  });

  /** @scenario "Costs and texts are hidden from a member who may not see them" */
  it("hides the costs and the texts from a member who may see neither", async () => {
    const { runs, rows, service, latest } = harness({ protections: { canSeeCosts: false } });
    await runs.upsert({ projectId: PROJECT_ID, run: storedRun({}) });
    await rows.upsertRows({
      projectId: PROJECT_ID,
      backtestId: "backtest-1",
      rows: [backtestRowOf({ position: 0 })],
    });

    expect(await latest({ monitorId: null, by: STARTER })).toMatchObject({ costUsd: null });
    const listed = await service.listRows({
      input: { projectId: PROJECT_ID, backtestId: "backtest-1" },
      by: STARTER,
    });
    expect(listed.rows).toMatchObject([
      { passed: true, costUsd: null, details: null, excerpt: null, expected: null },
    ]);
  });

  /** @scenario "Costs and texts are hidden from a member who may not see them" */
  it("hides the texts from a member who may not see tool calls", async () => {
    const contentCategories = { tools: { canSee: false } } as never;
    const { rows, texts } = harness({ protections: { ...allowed, contentCategories } });
    await rows.upsertRows({
      projectId: PROJECT_ID,
      backtestId: "backtest-1",
      rows: [backtestRowOf({ position: 0, traceId: "trace-1" })],
    });

    expect(await texts()).toMatchObject([
      { passed: true, costUsd: 0.01, details: null, excerpt: null, expected: null },
    ]);
  });

  /** @scenario "The rows of an archived trace are hidden" */
  it("leaves a removed trace out of the rows and of the tally", async () => {
    const { runs, rows, latest, texts } = harness({ removed: ["trace-archived"] });
    await runs.upsert({ projectId: PROJECT_ID, run: storedRun({}) });
    await rows.upsertRows({
      projectId: PROJECT_ID,
      backtestId: "backtest-1",
      rows: ["trace-archived", "trace-kept"].map((traceId, position) =>
        backtestRowOf({ position, traceId }),
      ),
    });

    expect((await texts()).map((row) => row.rowId)).toEqual(["trace-kept"]);
    expect((await latest({ monitorId: null, by: STARTER }))?.tally.answers).toMatchObject([
      { count: 1 },
    ]);
  });

  /** @scenario "The text of a trace older than the plan shows is hidden" */
  it("hides the texts of traces that started before the plan's cutoff or are gone", async () => {
    const { rows, texts } = harness({
      protections: { ...allowed, visibilityCutoffMs: NOW - DAY_MS },
      startedAt: { "trace-old": NOW - DAY_MS - 1, "trace-new": NOW - MINUTE_MS },
    });
    await rows.upsertRows({
      projectId: PROJECT_ID,
      backtestId: "backtest-1",
      rows: ["trace-old", "trace-new", "trace-gone"].map((traceId, position) =>
        backtestRowOf({ position, traceId }),
      ),
    });

    expect(await texts()).toMatchObject([
      { rowId: "trace-old", passed: true, details: null, excerpt: null, expected: null },
      { rowId: "trace-new", excerpt: "Can I get a refund?" },
      { rowId: "trace-gone", details: null, excerpt: null, expected: null },
    ]);
  });
});
