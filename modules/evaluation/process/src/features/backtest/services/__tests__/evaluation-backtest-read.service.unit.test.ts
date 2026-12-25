/**
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-backtest-run.feature
 */
import type { Protections } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { backtestRowOf } from "../../../../__tests__/support/evaluation-backtest-run.fixtures.ts";
import type { StoredBacktestRun } from "../../../../repositories/evaluation-backtest-run.repository.ts";
import {
  MemoryEvaluationBacktestRowRepository,
  MemoryEvaluationBacktestRunRepository,
} from "../../../../repositories/memory/memory.evaluation-backtest-run.repository.ts";
import {
  BACKTEST_STALLED_CODE,
  emptyBacktestRun,
  type EvaluationBacktestRunState,
} from "../../../../rules/evaluation-backtest-run.rules.ts";
import { EvaluationBacktestReadService } from "../evaluation-backtest-read.service.ts";

const PROJECT_ID = "proj-1";
const STARTER = { id: "user-1" };
const COLLEAGUE = { id: "user-2" };
const NOW = Date.UTC(2026, 11, 24, 12);
const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

function storedRun(
  state: Partial<EvaluationBacktestRunState>,
  updatedAt = NOW - MINUTE_MS,
): StoredBacktestRun {
  return {
    state: {
      ...emptyBacktestRun(),
      backtestId: "backtest-1",
      userId: STARTER.id,
      total: 120,
      judged: 40,
      costUsd: 1.5,
      startedAt: NOW - 5 * MINUTE_MS,
      ...state,
    },
    cursor: { acceptedAt: updatedAt, eventId: "event-1" },
    occurredAt: updatedAt,
    createdAt: NOW - 5 * MINUTE_MS,
    updatedAt,
    version: "2026-12-24",
  };
}

function harness(
  protections: Partial<Protections> = allowed,
  startedAt: Readonly<Record<string, number>> = {},
) {
  const runs = MemoryEvaluationBacktestRunRepository.create();
  const rows = MemoryEvaluationBacktestRowRepository.create();
  const service = EvaluationBacktestReadService.create({
    runs,
    rows,
    commands: { requestStop: async () => {} },
    traces: {
      resolveViewerProtections: async () => protections as Protections,
      findTraceCosts: async ({ traceIds, occurredAt }) =>
        traceIds
          .filter((traceId) => (startedAt[traceId] ?? 0) >= occurredAt.from)
          .map((traceId) => ({ traceId, totalCost: null })),
    },
    now: () => NOW,
  });
  const latest = async ({ monitorId, by }: { monitorId: string | null; by: { id: string } }) =>
    (await service.getRun({ input: { projectId: PROJECT_ID, monitorId }, by })).run;
  return { runs, rows, service, latest };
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
    const { runs, rows, service, latest } = harness({ canSeeCosts: false });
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

  /** @scenario "The text of a trace older than the plan shows is hidden" */
  it("hides the texts of the traces before the plan's cutoff, and keeps the others", async () => {
    const { rows, service } = harness(
      { ...allowed, visibilityCutoffMs: NOW - DAY_MS },
      { "trace-old": NOW - DAY_MS - 1, "trace-new": NOW - MINUTE_MS },
    );
    await rows.upsertRows({
      projectId: PROJECT_ID,
      backtestId: "backtest-1",
      rows: ["trace-old", "trace-new"].map((traceId, position) =>
        backtestRowOf({ position, traceId }),
      ),
    });

    const listed = await service.listRows({
      input: { projectId: PROJECT_ID, backtestId: "backtest-1" },
      by: STARTER,
    });
    expect(listed.rows).toMatchObject([
      { rowId: "trace-old", passed: true, details: null, excerpt: null, expected: null },
      { rowId: "trace-new", excerpt: "Can I get a refund?" },
    ]);
  });
});
