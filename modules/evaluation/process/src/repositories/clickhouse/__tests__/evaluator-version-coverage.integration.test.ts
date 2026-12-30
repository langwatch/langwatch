/**
 * @vitest-environment node
 * @see modules/staff-access/specs/staff-access-functions-platform.feature
 * Staff ops counts of runs with and without an evaluator version, over the migrated schema.
 */
import type { ClickHouseClient } from "@clickhouse/client";
import { ClickHouseQueryClient, type QueryDriver, TenantGuard } from "@langwatch/clickhouse-client";
import { generate } from "@langwatch/ksuid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  deleteSeededTenantRows,
  startMigratedClickHouse,
} from "../../../__tests__/support/monitor-performance.fixtures.ts";
import { EvaluatorOutcomeService } from "../../../features/monitors/services/evaluator-outcome.service.ts";
import { ClickHouseEvaluationSession } from "../clickhouse.evaluation-session.store.ts";
import { ClickHouseMonitorPerformanceRepository } from "../monitor-performance.repository.ts";

const clickHouseUrl =
  process.env.LANGWATCH_TEST_CLICKHOUSE_URL ??
  process.env.TEST_CLICKHOUSE_URL ??
  process.env.CI_CLICKHOUSE_URL;

const HOUR_MS = 60 * 60 * 1000;
const suffix = generate("test").toString();
const firstProjectId = `test-version-coverage-${suffix}`;
const secondProjectId = `test-version-coverage-second-${suffix}`;
/** A type no other suite writes, so the platform-wide answer is read for this suite's rows. */
const evaluatorType = `test/version-coverage-${suffix}`;
const until = Date.now();
const since = until - 24 * HOUR_MS;

let clickHouse: ClickHouseClient;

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
  tenantId: string;
  evaluatorId: string;
  scheduledAt: number;
  evaluatorVersion: number | null;
  evaluationId?: string;
  updatedAt?: number;
};

const runRow = (run: SeededRun) => ({
  ProjectionId: `projection-${generate("test").toString()}`,
  TenantId: run.tenantId,
  EvaluationId: run.evaluationId ?? `eval-${generate("test").toString()}`,
  Version: "1",
  EvaluatorId: run.evaluatorId,
  EvaluatorType: evaluatorType,
  EvaluatorName: "Secret evaluator name",
  EvaluatorVersion: run.evaluatorVersion,
  TraceId: `trace-${generate("test").toString()}`,
  Status: "processed",
  Score: null,
  Passed: null,
  Label: null,
  Error: null,
  ScheduledAt: new Date(run.scheduledAt),
  UpdatedAt: new Date(run.updatedAt ?? run.scheduledAt),
  CompletedAt: new Date(run.updatedAt ?? run.scheduledAt),
  LastProcessedEventId: `event-${generate("test").toString()}`,
});

function serviceOver({
  resolveClient,
}: {
  resolveClient: ConstructorParameters<typeof ClickHouseEvaluationSession>[0];
}) {
  return EvaluatorOutcomeService.create({
    repository: ClickHouseMonitorPerformanceRepository.create({
      resolveClient: (tenant) =>
        Promise.resolve(new ClickHouseEvaluationSession(resolveClient, tenant)),
    }),
  });
}

describe.skipIf(!clickHouseUrl)("evaluator version coverage across the platform", () => {
  beforeAll(async () => {
    clickHouse = await startMigratedClickHouse();
    const revisedEvaluationId = `revised-${generate("test").toString()}`;
    const runs: SeededRun[] = [
      { tenantId: firstProjectId, evaluatorId: "mixed", scheduledAt: since, evaluatorVersion: 2 },
      {
        tenantId: firstProjectId,
        evaluatorId: "mixed",
        scheduledAt: since + HOUR_MS,
        evaluatorVersion: null,
      },
      {
        tenantId: firstProjectId,
        evaluatorId: "mixed",
        scheduledAt: since - HOUR_MS,
        evaluatorVersion: null,
      },
      {
        tenantId: secondProjectId,
        evaluatorId: "revised",
        evaluationId: revisedEvaluationId,
        scheduledAt: since + HOUR_MS,
        evaluatorVersion: null,
      },
      {
        tenantId: secondProjectId,
        evaluatorId: "revised",
        evaluationId: revisedEvaluationId,
        scheduledAt: since + HOUR_MS,
        updatedAt: since + 2 * HOUR_MS,
        evaluatorVersion: 4,
      },
      {
        tenantId: secondProjectId,
        evaluatorId: "unversioned",
        scheduledAt: since + HOUR_MS,
        evaluatorVersion: null,
      },
    ];
    await clickHouse.insert({
      table: "evaluation_runs",
      values: runs.map(runRow),
      format: "JSONEachRow",
      clickhouse_settings: { async_insert: 0, wait_for_async_insert: 0 },
    });
  }, 180_000);

  afterAll(async () => {
    await deleteSeededTenantRows({ client: clickHouse, tenantId: firstProjectId });
    await deleteSeededTenantRows({ client: clickHouse, tenantId: secondProjectId });
  });

  /** @scenario "evaluators.version_coverage reads each run's latest revision across every project" */
  it("counts each run once by its latest revision and each evaluator by its runs", async () => {
    const service = serviceOver({ resolveClient: routedQueryClient(clickHouse) });

    const coverage = await service.countEvaluatorVersionCoverage({ since, until });

    expect(coverage.unreadServers).toBe(0);
    expect(coverage.types.find((row) => row.evaluatorType === evaluatorType)).toEqual({
      evaluatorType,
      runs: 4,
      versionedRuns: 2,
      unversionedRuns: 2,
      evaluators: 3,
      versionedEvaluators: 2,
      mixedEvaluators: 1,
    });
    expect(JSON.stringify(coverage)).not.toContain("Secret evaluator name");
  });
});
