/**
 * @vitest-environment node
 * @see modules/evaluation/specs/evaluator-platform-usage.feature
 * The staff reports collapse a run's revisions without FINAL: each revision is its own part here,
 * written by separate synchronous inserts with merges stopped, so none collapse before the read.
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
const firstProjectId = `test-staff-revisions-${suffix}`;
const secondProjectId = `test-staff-revisions-second-${suffix}`;
/** Types no other suite writes, so the platform-wide answers are read for this suite's rows. */
const evaluatorType = `test/staff-revisions-${suffix}`;
const movedType = `test/staff-revisions-moved-${suffix}`;
const until = Date.now();
const since = until - 24 * HOUR_MS;
const scheduledAt = since + HOUR_MS;

const retried = `eval-retried-${suffix}`;
const moved = `eval-moved-${suffix}`;
const reordered = `eval-reordered-${suffix}`;

let clickHouse: ClickHouseClient;
let service: EvaluatorOutcomeService;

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

type Revision = {
  tenantId: string;
  evaluationId: string;
  type: string;
  status: string;
  updatedAt: number;
  evaluatorVersion?: number;
  error?: string;
};

const revisionRow = (revision: Revision) => ({
  ProjectionId: `projection-${generate("test").toString()}`,
  TenantId: revision.tenantId,
  EvaluationId: revision.evaluationId,
  Version: "1",
  EvaluatorId: `${revision.tenantId}-monitor`,
  EvaluatorType: revision.type,
  EvaluatorName: "Secret evaluator name",
  EvaluatorVersion: revision.evaluatorVersion ?? null,
  TraceId: `trace-${generate("test").toString()}`,
  IsGuardrail: 0,
  Status: revision.status,
  Score: null,
  Passed: null,
  Label: null,
  Error: revision.error ?? null,
  ScheduledAt: new Date(scheduledAt),
  UpdatedAt: new Date(revision.updatedAt),
  CompletedAt: new Date(revision.updatedAt),
  LastProcessedEventId: `event-${generate("test").toString()}`,
});

/** In insert order: the reordered run's newest revision is written first. */
const revisions: Revision[] = [
  {
    tenantId: firstProjectId,
    evaluationId: retried,
    type: evaluatorType,
    status: "error",
    error: "rate limit",
    updatedAt: scheduledAt + HOUR_MS,
  },
  {
    tenantId: firstProjectId,
    evaluationId: retried,
    type: evaluatorType,
    status: "processed",
    evaluatorVersion: 3,
    updatedAt: scheduledAt + 2 * HOUR_MS,
  },
  {
    tenantId: firstProjectId,
    evaluationId: moved,
    type: evaluatorType,
    status: "processed",
    updatedAt: scheduledAt + HOUR_MS,
  },
  {
    tenantId: firstProjectId,
    evaluationId: moved,
    type: movedType,
    status: "processed",
    updatedAt: scheduledAt + 3 * HOUR_MS,
  },
  {
    tenantId: secondProjectId,
    evaluationId: reordered,
    type: evaluatorType,
    status: "skipped",
    updatedAt: scheduledAt + 5 * HOUR_MS,
  },
  {
    tenantId: secondProjectId,
    evaluationId: reordered,
    type: evaluatorType,
    status: "error",
    error: "timed out",
    evaluatorVersion: 1,
    updatedAt: scheduledAt + 4 * HOUR_MS,
  },
];

describe.skipIf(!clickHouseUrl)("the staff evaluator reports over unmerged revisions", () => {
  beforeAll(async () => {
    clickHouse = await startMigratedClickHouse();
    await clickHouse.command({ query: "SYSTEM STOP MERGES evaluation_runs" });
    for (const revision of revisions) {
      await clickHouse.insert({
        table: "evaluation_runs",
        values: [revisionRow(revision)],
        format: "JSONEachRow",
        clickhouse_settings: { async_insert: 0, optimize_on_insert: 0 },
      });
    }
    const routed = routedQueryClient(clickHouse);
    service = EvaluatorOutcomeService.create({
      repository: ClickHouseMonitorPerformanceRepository.create({
        resolveClient: (tenant) => Promise.resolve(new ClickHouseEvaluationSession(routed, tenant)),
      }),
    });
  }, 180_000);

  afterAll(async () => {
    await clickHouse.command({ query: "SYSTEM START MERGES evaluation_runs" });
    await deleteSeededTenantRows({ client: clickHouse, tenantId: firstProjectId });
    await deleteSeededTenantRows({ client: clickHouse, tenantId: secondProjectId });
  });

  /** @scenario "The staff reports read each run at its newest revision while its revisions sit in separate parts" */
  it("counts each run once, as its newest revision says", async () => {
    const stored = await clickHouse.query({
      query: `SELECT EvaluationId, count() AS revisions FROM evaluation_runs
        WHERE TenantId IN ({tenants:Array(String)}) GROUP BY EvaluationId ORDER BY EvaluationId`,
      query_params: { tenants: [firstProjectId, secondProjectId] },
      format: "JSONEachRow",
    });
    expect(await stored.json()).toEqual([
      { EvaluationId: moved, revisions: 2 },
      { EvaluationId: reordered, revisions: 2 },
      { EvaluationId: retried, revisions: 2 },
    ]);

    const [usage, coverage, perProject, movedPerProject] = await Promise.all([
      service.countEvaluatorUsageByType({ since, until }),
      service.countEvaluatorVersionCoverage({ since, until }),
      service.countEvaluatorRunsByProject({ evaluatorType, since, until }),
      service.countEvaluatorRunsByProject({ evaluatorType: movedType, since, until }),
    ]);

    expect(usage.find((row) => row.evaluatorType === evaluatorType)).toEqual({
      evaluatorType,
      projects: 2,
      runs: 2,
      errors: 0,
      skipped: 1,
      errorsByCode: [],
    });
    expect(usage.find((row) => row.evaluatorType === movedType)).toMatchObject({ runs: 1 });
    expect(coverage.types.find((row) => row.evaluatorType === evaluatorType)).toMatchObject({
      runs: 2,
      versionedRuns: 1,
      unversionedRuns: 1,
    });
    expect(
      perProject.projects
        .map(({ projectId, runs, errors }) => ({ projectId, runs, errors }))
        .toSorted((a, b) => (a.projectId < b.projectId ? -1 : 1)),
    ).toEqual([
      { projectId: secondProjectId, runs: 1, errors: 0 },
      { projectId: firstProjectId, runs: 1, errors: 0 },
    ]);
    expect(movedPerProject.projects).toMatchObject([{ projectId: firstProjectId, runs: 1 }]);
  });
});
