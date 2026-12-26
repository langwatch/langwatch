/**
 * @vitest-environment node
 * A background backtest's run and rows on a migrated ClickHouse.
 * @see modules/evaluation/specs/online-evaluation-backtest-run.feature
 */
import type { ClickHouseClient } from "@clickhouse/client";
import type { ClickHouseQueryClient } from "@langwatch/clickhouse-client";
import { vendorQueryClient } from "@langwatch/clickhouse-client/testing";
import { generate } from "@langwatch/ksuid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { backtestRowOf } from "../../../__tests__/support/evaluation-backtest-run.fixtures.ts";
import { startMigratedClickHouse } from "../../../__tests__/support/monitor-performance.fixtures.ts";
import {
  emptyBacktestRun,
  type EvaluationBacktestRunState,
} from "../../../rules/evaluation-backtest-run.rules.ts";
import type { StoredBacktestRun } from "../../evaluation-backtest-run.repository.ts";
import { ClickHouseEvaluationBacktestRowRepository } from "../clickhouse.evaluation-backtest-row.repository.ts";
import { ClickHouseEvaluationBacktestRunRepository } from "../clickhouse.evaluation-backtest-run.repository.ts";
import { ClickHouseEvaluationSession } from "../clickhouse.evaluation-session.store.ts";

const clickHouseUrl =
  process.env.LANGWATCH_TEST_CLICKHOUSE_URL ??
  process.env.TEST_CLICKHOUSE_URL ??
  process.env.CI_CLICKHOUSE_URL;

const projectId = `test-backtest-${generate("test").toString()}`;
/** In the future, so no retention TTL drops the rows. */
const NOW_MS = Date.parse("2027-03-10T12:00:00.000Z");
const RETENTION_DAYS = 30;

function runOf(state: Partial<EvaluationBacktestRunState>, updatedAt: number): StoredBacktestRun {
  return {
    state: {
      ...emptyBacktestRun(),
      backtestId: "backtest-1",
      monitorId: "monitor-1",
      userId: "user-1",
      total: 20,
      startedAt: NOW_MS,
      definition: {
        draft: {
          level: "trace",
          query: "SELECT TraceId FROM traces",
          evaluatorType: "langevals/llm_boolean",
          settings: { prompt: "Was a refund given?" },
          engine: { kind: "llm_judge", resultType: "pass_fail" },
        },
        source: {
          kind: "dataset",
          datasetId: "dataset-1",
          columns: { input: "question" },
          expectedColumn: "label",
        },
      },
      ...state,
    },
    cursor: { acceptedAt: updatedAt, eventId: `event-${updatedAt}` },
    occurredAt: updatedAt,
    createdAt: NOW_MS,
    updatedAt,
    version: "2026-12-24",
  };
}

describe.skipIf(!clickHouseUrl)("background backtest repositories (real ClickHouse)", () => {
  let vendor: ClickHouseClient;
  let clickhouse: ClickHouseQueryClient;

  beforeAll(async () => {
    vendor = await startMigratedClickHouse();
    clickhouse = vendorQueryClient({ vendor, indexes: [] });
  }, 600_000);

  afterAll(async () => {
    for (const table of ["evaluation_backtests", "evaluation_backtest_rows", "trace_removals"]) {
      await vendor.command({
        query: `ALTER TABLE ${table} DELETE WHERE TenantId = {projectId:String}`,
        query_params: { projectId },
      });
    }
    await vendor.close();
  });

  const resolveClient = async (tenantId: string) =>
    new ClickHouseEvaluationSession(clickhouse, tenantId);
  const rowsOver = () =>
    ClickHouseEvaluationBacktestRowRepository.create({
      resolveClient,
      resolveQueryClient: async () => clickhouse,
    });

  /** @scenario "A run and its rows are read back at their latest version" */
  it("answers the run's latest counters, and finds it as its evaluation's latest", async () => {
    const runs = ClickHouseEvaluationBacktestRunRepository.create({ resolveClient });
    await runs.upsert({ projectId, run: runOf({}, NOW_MS), retentionDays: RETENTION_DAYS });
    const latest = runOf(
      {
        lastPage: 1,
        judged: 10,
        matched: 6,
        compared: 8,
        costUsd: 2.5,
        status: "stopped",
        spentBudget: { name: "Company AI", resumesAt: "2027-04-01T00:00:00Z" },
        finishedAt: NOW_MS + 5000,
      },
      NOW_MS + 5000,
    );
    await runs.upsert({ projectId, run: latest, retentionDays: RETENTION_DAYS });

    expect(await runs.findById({ projectId, backtestId: "backtest-1" })).toEqual([latest]);
    const found = await runs.findLatest({
      projectId,
      monitorId: "monitor-1",
      userId: "user-2",
      sinceMs: NOW_MS - 1000,
      untilMs: NOW_MS + 1000,
    });
    expect(found).toEqual([latest]);
    const before = await runs.findLatest({
      projectId,
      monitorId: "monitor-1",
      userId: "user-2",
      sinceMs: NOW_MS - 1000,
      untilMs: NOW_MS - 1,
    });
    expect(before).toEqual([]);
    expect(await runs.findById({ projectId, backtestId: "unknown" })).toEqual([]);
  });

  /** @scenario "A run and its rows are read back at their latest version" */
  it("answers each claimed row with its verdict, and only what disagrees when asked", async () => {
    const rows = rowsOver();
    const run = { projectId, backtestId: "backtest-1" };
    const judged = [
      backtestRowOf({ position: 0 }),
      backtestRowOf({ position: 1, agrees: false, passed: false, expected: "yes" }),
      backtestRowOf({
        position: 2,
        traceId: "trace-1",
        conversationId: "conversation-1",
        previous: { status: "processed", passed: true, score: null, label: null },
      }),
    ];
    await rows.upsertRows({
      ...run,
      rows: judged.map((row) => ({ ...row, status: "claimed" })),
      retentionDaysOf: () => RETENTION_DAYS,
    });
    await rows.upsertRows({ ...run, rows: judged, retentionDaysOf: () => RETENTION_DAYS });

    expect(await rows.findBetween({ ...run, start: 0, end: 10 })).toEqual(judged);
    expect(await rows.findJudged({ ...run, onlyDisagreeing: true, offset: 0, limit: 10 })).toEqual([
      judged[1],
    ]);

    await rows.eraseTraces({ tenantId: projectId, traceIds: ["trace-1"] });
    expect(await rows.findBetween({ ...run, start: 0, end: 10 })).toEqual(judged.slice(0, 2));
  });

  /** @scenario "Archived traces are left out of a run's stored rows" */
  it("counts and lists the rows of every trace but an archived one", async () => {
    const rows = rowsOver();
    const run = { projectId, backtestId: "backtest-2" };
    const judged = [
      backtestRowOf({ position: 0 }),
      backtestRowOf({ position: 1, traceId: "trace-kept", score: 0.4 }),
      backtestRowOf({ position: 2, traceId: "trace-archived" }),
      backtestRowOf({ position: 3, traceId: "trace-failed", passed: false, score: null }),
    ];
    await rows.upsertRows({ ...run, rows: judged, retentionDaysOf: () => RETENTION_DAYS });
    await vendor.insert({
      table: "trace_removals",
      values: [
        {
          TenantId: projectId,
          TraceId: "trace-archived",
          State: "archived",
          UpdatedAt: new Date(NOW_MS),
        },
      ],
      format: "JSONEachRow",
      clickhouse_settings: { async_insert: 0 },
    });

    const listed = await rows.findJudged({ ...run, onlyDisagreeing: false, offset: 0, limit: 10 });
    expect(listed.map((row) => row.position)).toEqual([0, 1, 3]);
    const alike = { status: "processed", label: null };
    expect(await rows.countAnswers(run)).toEqual([
      { ...alike, passed: true, count: 2, lowestScore: 0.4, highestScore: 1 },
      { ...alike, passed: false, count: 1, lowestScore: null, highestScore: null },
    ]);
  });
});
