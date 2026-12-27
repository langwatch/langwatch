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
const monitorId = `${projectId}-monitor`;

let clickHouse: ClickHouseClient;
let service: OnlineEvaluationUsageService;

function routedQueryClient(client: ClickHouseClient): ClickHouseQueryClient {
  const driver: QueryDriver = {
    async execute(request) {
      const result = await client.query({
        query: request.sql,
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

describe.skipIf(!clickHouseUrl)("given a week of runs of one online evaluation", () => {
  beforeAll(async () => {
    clickHouse = await startMigratedClickHouse();
    const retried = `retried-${generate("test").toString()}`;
    const runs: SeededRun[] = [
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
    ];
    await clickHouse.insert({
      table: "evaluation_runs",
      values: runs.map(runRow),
      format: "JSONEachRow",
      clickhouse_settings: { async_insert: 0, wait_for_async_insert: 0 },
    });
    const routed = routedQueryClient(clickHouse);
    service = OnlineEvaluationUsageService.create({
      monitors: { list: async () => [{ id: monitorId }] as MonitorWithEvaluator[] },
      repository: ClickHouseMonitorPerformanceRepository.create({
        resolveClient: (tenant) => Promise.resolve(new ClickHouseEvaluationSession(routed, tenant)),
      }),
    });
  }, 180_000);

  afterAll(async () => {
    await deleteSeededTenantRows({ client: clickHouse, tenantId: projectId });
    await deleteSeededTenantRows({ client: clickHouse, tenantId: otherProjectId });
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
