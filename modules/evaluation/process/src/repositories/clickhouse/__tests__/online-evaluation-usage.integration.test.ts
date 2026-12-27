/**
 * @vitest-environment node
 * @see modules/ops/specs/usage-report-online-evaluations.feature
 * The usage report's count of online runs over the migrated ClickHouse schema.
 */
import type { ClickHouseClient } from "@clickhouse/client";
import { ClickHouseQueryClient, type QueryDriver, TenantGuard } from "@langwatch/clickhouse-client";
import { generate } from "@langwatch/ksuid";
import type { MonitorWithEvaluator } from "@langwatch/monitor-contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  deleteSeededTenantRows,
  startMigratedClickHouse,
} from "../../../__tests__/support/monitor-performance.fixtures.ts";
import { OnlineEvaluationUsageService } from "../../../features/monitors/services/online-evaluation-usage.service.ts";
import { ClickHouseEvaluationSession } from "../clickhouse.evaluation-session.store.ts";
import { ClickHouseMonitorPerformanceRepository } from "../monitor-performance.repository.ts";

const clickHouseUrl =
  process.env.LANGWATCH_TEST_CLICKHOUSE_URL ??
  process.env.TEST_CLICKHOUSE_URL ??
  process.env.CI_CLICKHOUSE_URL;

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const now = Date.now();
const since = now - 7 * DAY_MS;
const projectId = `test-usage-${generate("test").toString()}`;
const otherProjectId = `test-usage-other-${generate("test").toString()}`;
const deletedProjectId = `test-usage-deleted-${generate("test").toString()}`;
const lateOriginProjectId = `test-usage-late-${generate("test").toString()}`;
const monitorId = `${projectId}-monitor`;

/** Projects whose one online evaluation was deleted after its runs. */
const withoutEvaluations = new Set([deletedProjectId, lateOriginProjectId]);

let clickHouse: ClickHouseClient;
let service: OnlineEvaluationUsageService;

/** The table as an install mid-upgrade holds it, for ClickHouse itself to refuse the late names. */
const withoutLateColumns = (sql: string) =>
  sql.replace(
    "FROM evaluation_runs",
    "FROM (SELECT * EXCEPT (Engine, Origin) FROM evaluation_runs)",
  );

function routedQueryClient(
  client: ClickHouseClient,
  sqlOf: (sql: string) => string = (sql) => sql,
): ClickHouseQueryClient {
  const driver: QueryDriver = {
    async execute(request) {
      const result = await client.query({
        query: sqlOf(request.sql),
        format: "JSONEachRow",
        ...(request.params === undefined ? {} : { query_params: request.params }),
        ...(request.settings === undefined ? {} : { clickhouse_settings: request.settings }),
      });
      return { rows: await result.json() };
    },
    async insert() {
      throw new Error("this suite seeds through the raw client");
    },
    async command() {
      throw new Error("this suite seeds through the raw client");
    },
  };
  return new ClickHouseQueryClient({ tenantGuard: new TenantGuard(), driver });
}

type SeededRun = {
  status: string;
  tenantId?: string;
  evaluatorId?: string;
  evaluationId?: string;
  origin?: string | null;
  engine?: string | null;
  isGuardrail?: number;
  scheduledAt?: number;
  updatedAt?: number;
};

const runRow = ({ scheduledAt = now - DAY_MS, ...run }: SeededRun) => ({
  ProjectionId: `projection-${generate("test").toString()}`,
  TenantId: run.tenantId ?? projectId,
  EvaluationId: run.evaluationId ?? `eval-${generate("test").toString()}`,
  Version: "1",
  EvaluatorId: run.evaluatorId ?? monitorId,
  EvaluatorType: "langevals/llm_boolean",
  EvaluatorName: "Secret evaluator name",
  TraceId: `trace-${generate("test").toString()}`,
  IsGuardrail: run.isGuardrail ?? 0,
  Status: run.status,
  Score: null,
  Passed: null,
  Label: null,
  Error: run.status === "error" ? "the customer said their card is 4111" : null,
  Origin: run.origin ?? null,
  Engine: run.engine ?? null,
  ScheduledAt: new Date(scheduledAt),
  UpdatedAt: new Date(run.updatedAt ?? scheduledAt),
  LastProcessedEventId: `event-${generate("test").toString()}`,
});

const serviceOver = (routed: ClickHouseQueryClient) =>
  OnlineEvaluationUsageService.create({
    monitors: {
      list: async (input) =>
        (withoutEvaluations.has(input.projectId)
          ? []
          : [{ id: monitorId }]) as MonitorWithEvaluator[],
    },
    repository: ClickHouseMonitorPerformanceRepository.create({
      resolveClient: (tenant) => Promise.resolve(new ClickHouseEvaluationSession(routed, tenant)),
    }),
  });

describe.skipIf(!clickHouseUrl)("given a week of runs of one online evaluation", () => {
  beforeAll(async () => {
    clickHouse = await startMigratedClickHouse();
    const retried = `retried-${generate("test").toString()}`;
    const lateOrigin = {
      tenantId: lateOriginProjectId,
      evaluatorId: "deleted",
      evaluationId: `late-origin-${generate("test").toString()}`,
    };
    const runs: SeededRun[] = [
      { ...lateOrigin, status: "in_progress" },
      { ...lateOrigin, status: "error", origin: "online", updatedAt: now - HOUR_MS },
      { status: "error", evaluationId: retried, origin: "online", engine: "decision" },
      {
        status: "processed",
        evaluationId: retried,
        origin: "online",
        engine: "decision",
        updatedAt: now - HOUR_MS,
      },
      { status: "error" },
      { status: "skipped", origin: "online" },
      { status: "in_progress", origin: "online" },
      { status: "error", isGuardrail: 1 },
      { status: "error", origin: "evaluate" },
      { status: "error", origin: "audit" },
      { status: "error", scheduledAt: now - 8 * DAY_MS },
      { status: "error", tenantId: otherProjectId },
      { status: "error", evaluatorId: "reported-by-an-sdk" },
      { status: "error", tenantId: deletedProjectId, evaluatorId: "deleted", origin: "online" },
      { status: "error", tenantId: deletedProjectId, evaluatorId: "deleted" },
    ];
    await clickHouse.insert({
      table: "evaluation_runs",
      values: runs.map(runRow),
      format: "JSONEachRow",
      clickhouse_settings: { async_insert: 0, wait_for_async_insert: 0 },
    });
    service = serviceOver(routedQueryClient(clickHouse));
  }, 180_000);

  afterAll(async () => {
    await deleteSeededTenantRows({ client: clickHouse, tenantId: projectId });
    await deleteSeededTenantRows({ client: clickHouse, tenantId: otherProjectId });
    await deleteSeededTenantRows({ client: clickHouse, tenantId: deletedProjectId });
    await deleteSeededTenantRows({ client: clickHouse, tenantId: lateOriginProjectId });
  });

  describe("when the evaluation of a project's runs was deleted since", () => {
    /** @scenario "Runs of an online evaluation deleted this week are still counted" */
    it("counts the run that recorded an online origin, and not the one that recorded none", async () => {
      const usage = await service.countUsage({ projectIds: [deletedProjectId], since });

      expect(usage).toMatchObject({ runs: 1, errors: 1, skipped: 0 });
    });
  });

  describe("when a deleted evaluation's run recorded its origin only in its last row", () => {
    /** @scenario "A deleted evaluation's run counts once its origin is known" */
    it("counts the run once, at its last result", async () => {
      const usage = await service.countUsage({ projectIds: [lateOriginProjectId], since });

      expect(usage).toMatchObject({ runs: 1, errors: 1, skipped: 0 });
    });
  });

  describe("when the store lacks the late columns and its column list cannot be read", () => {
    /** @scenario "Online runs are counted while the store lacks the columns that name them" */
    it("counts the runs of the evaluations that still exist, by evaluator type", async () => {
      const midUpgrade = serviceOver(routedQueryClient(clickHouse, withoutLateColumns));

      const usage = await midUpgrade.countUsage({
        projectIds: [projectId, deletedProjectId],
        since,
      });

      // Without an origin an evaluate call and an audit cannot be told from an online run.
      expect(usage).toMatchObject({ runs: 4, errors: 3, skipped: 1 });
      expect(Object.keys(usage.byEngine)).toEqual(["llm_judge"]);
    });
  });

  describe("when they are counted for the usage report", () => {
    /** @scenario "Only the last result of an online run is counted" */
    it("counts the online runs answered, failed and skipped, each once at its last result", async () => {
      await expect(service.countUsage({ projectIds: [projectId], since })).resolves.toEqual({
        runs: 2,
        errors: 1,
        skipped: 1,
        byEngine: {
          decision: { runs: 1, errors: 0, skipped: 0 },
          llm_judge: { runs: 1, errors: 1, skipped: 1 },
        },
      });
    });
  });
});
