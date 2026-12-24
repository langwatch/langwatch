/**
 * @vitest-environment node
 * @see modules/evaluation/specs/evaluator-outcome-counts.feature
 * Staff ops counts of online evaluator runs over the migrated ClickHouse schema.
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
const projectId = `test-outcomes-${generate("test").toString()}`;
const otherProjectId = `test-outcomes-other-${generate("test").toString()}`;
const evaluatorId = `${projectId}-monitor`;
const retriedEvaluatorId = `${projectId}-retried`;
const otherEvaluatorId = `${otherProjectId}-monitor`;
const until = Date.now();
const since = until - 24 * HOUR_MS;
const lastErrorAt = since + 3 * HOUR_MS;

let clickHouse: ClickHouseClient;
let repository: ClickHouseMonitorPerformanceRepository;
let service: EvaluatorOutcomeService;

function routedQueryClient(
  client: ClickHouseClient,
  beforeQuery: (sql: string) => void = () => {},
): ClickHouseQueryClient {
  const driver: QueryDriver = {
    async execute(request) {
      beforeQuery(request.sql);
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
  status: string;
  scheduledAt: number;
  error?: string;
  evaluationId?: string;
  updatedAt?: number;
};

/** An evaluator error quoting customer text, which the counts must never carry. */
const CUSTOMER_ERROR = "Request timed out while judging 'the customer said their card is 4111'";

const runRow = (run: SeededRun) => ({
  ProjectionId: `projection-${generate("test").toString()}`,
  TenantId: run.tenantId,
  EvaluationId: run.evaluationId ?? `eval-${generate("test").toString()}`,
  Version: "1",
  EvaluatorId: run.evaluatorId,
  EvaluatorType: "langevals/llm_boolean",
  EvaluatorName: "Secret evaluator name",
  TraceId: `trace-${generate("test").toString()}`,
  Status: run.status,
  Score: null,
  Passed: null,
  Label: null,
  Error: run.error ?? null,
  ScheduledAt: new Date(run.scheduledAt),
  UpdatedAt: new Date(run.updatedAt ?? run.scheduledAt),
  CompletedAt: new Date(run.updatedAt ?? run.scheduledAt),
  LastProcessedEventId: `event-${generate("test").toString()}`,
});

describe.skipIf(!clickHouseUrl)("evaluator outcome counts", () => {
  beforeAll(async () => {
    clickHouse = await startMigratedClickHouse();
    const retriedEvaluationId = `retried-${generate("test").toString()}`;
    const runs: SeededRun[] = [
      { tenantId: projectId, evaluatorId, status: "processed", scheduledAt: since + HOUR_MS },
      {
        tenantId: projectId,
        evaluatorId,
        status: "error",
        scheduledAt: lastErrorAt,
        error: CUSTOMER_ERROR,
      },
      { tenantId: projectId, evaluatorId, status: "skipped", scheduledAt: since + 4 * HOUR_MS },
      { tenantId: projectId, evaluatorId, status: "error", scheduledAt: since - HOUR_MS },
      {
        tenantId: projectId,
        evaluatorId: retriedEvaluatorId,
        status: "error",
        error: "Service Unavailable (503)",
        evaluationId: retriedEvaluationId,
        scheduledAt: since + 5 * HOUR_MS,
      },
      {
        tenantId: projectId,
        evaluatorId: retriedEvaluatorId,
        status: "processed",
        evaluationId: retriedEvaluationId,
        scheduledAt: since + 5 * HOUR_MS,
        updatedAt: since + 6 * HOUR_MS,
      },
      {
        tenantId: otherProjectId,
        evaluatorId: otherEvaluatorId,
        status: "error",
        error: "rate limit",
        scheduledAt: since + HOUR_MS,
      },
    ];
    await clickHouse.insert({
      table: "evaluation_runs",
      values: runs.map(runRow),
      format: "JSONEachRow",
      clickhouse_settings: { async_insert: 0, wait_for_async_insert: 0 },
    });
    const routed = routedQueryClient(clickHouse);
    repository = ClickHouseMonitorPerformanceRepository.create({
      resolveClient: (tenant) => Promise.resolve(new ClickHouseEvaluationSession(routed, tenant)),
    });
    service = EvaluatorOutcomeService.create({ repository });
  }, 180_000);

  afterAll(async () => {
    await deleteSeededTenantRows({ client: clickHouse, tenantId: projectId });
    await deleteSeededTenantRows({ client: clickHouse, tenantId: otherProjectId });
  });

  /** @scenario "Runs of each evaluator are counted with their errors by code" */
  /** @scenario "Runs outside the range are not counted" */
  it("counts each evaluator's runs, errors by code and last error time", async () => {
    const counts = await service.countEvaluatorOutcomes({ projectIds: [projectId], since, until });

    expect(counts.find((count) => count.evaluatorId === evaluatorId)).toEqual({
      projectId,
      evaluatorId,
      evaluatorType: "langevals/llm_boolean",
      runs: 3,
      errors: 1,
      skipped: 1,
      errorsByCode: [{ code: "evaluator_timeout", count: 1 }],
      lastErrorAt,
    });
    // The seeded ids and timestamp are random and may hold any digits, so mask them first.
    const counted = JSON.stringify(counts)
      .replaceAll(projectId, "<project>")
      .replaceAll(String(lastErrorAt), "<last-error-at>");
    expect(counted).not.toContain("4111");
    expect(counted).not.toContain("the customer said");
    expect(JSON.stringify(counts)).not.toContain("Secret evaluator name");
  });

  /** @scenario "An error stored before its cause was reads as it did" */
  it("counts errors by their text while the Reason column is not there yet", async () => {
    const refused: string[] = [];
    const routed = routedQueryClient(clickHouse, (sql) => {
      if (!sql.includes("Reason")) return;
      refused.push(sql);
      throw new Error("Unknown expression identifier `Reason` in scope SELECT Reason");
    });
    const upgrading = EvaluatorOutcomeService.create({
      repository: ClickHouseMonitorPerformanceRepository.create({
        resolveClient: (tenant) => Promise.resolve(new ClickHouseEvaluationSession(routed, tenant)),
      }),
    });
    const input = { projectIds: [projectId], since, until };

    expect(await upgrading.countEvaluatorOutcomes(input)).toEqual(
      await service.countEvaluatorOutcomes(input),
    );
    expect(refused).toHaveLength(1);
  });

  /** @scenario "Only the latest revision of a run is counted" */
  it("counts a retried run once, by its latest revision", async () => {
    const counts = await service.countEvaluatorOutcomes({ projectIds: [projectId], since, until });

    expect(counts.find((count) => count.evaluatorId === retriedEvaluatorId)).toEqual({
      projectId,
      evaluatorId: retriedEvaluatorId,
      evaluatorType: "langevals/llm_boolean",
      runs: 1,
      errors: 0,
      skipped: 0,
      errorsByCode: [],
      lastErrorAt: null,
    });
  });

  /** @scenario "Another project's runs are never counted" */
  it("reads only the projects it is asked for", async () => {
    const counts = await service.countEvaluatorOutcomes({ projectIds: [projectId], since, until });
    expect(counts.map((count) => count.projectId)).not.toContain(otherProjectId);

    const both = await service.countEvaluatorOutcomes({
      projectIds: [projectId, otherProjectId],
      since,
      until,
    });
    expect(both.find((count) => count.projectId === otherProjectId)).toMatchObject({
      evaluatorId: otherEvaluatorId,
      errorsByCode: [{ code: "evaluator_rate_limited", count: 1 }],
    });
  });

  /** @scenario "Projects read in one set count the same as read one by one" */
  it("counts a set of projects the same as each project alone", async () => {
    const alone = [
      ...(await service.countEvaluatorOutcomes({ projectIds: [otherProjectId], since, until })),
      ...(await service.countEvaluatorOutcomes({ projectIds: [projectId], since, until })),
    ];

    const together = await service.countEvaluatorOutcomes({
      projectIds: [otherProjectId, projectId],
      since,
      until,
    });

    expect(together).toHaveLength(3);
    expect(together).toEqual(alone);
  });

  /** @scenario "Each project in a set keeps its own row cap" */
  it("caps each project's rows on its own in one set read", async () => {
    const rows = await repository.findOutcomeRows({
      tenantIds: [projectId, otherProjectId],
      since,
      until,
      limitPerTenant: 1,
    });

    const firstRowOf = new Map(rows.map((row) => [row.tenantId, row]));
    expect(rows).toHaveLength(2);
    expect(firstRowOf.get(projectId)).toMatchObject({ evaluatorId, errorCode: "", runs: 2 });
    expect(firstRowOf.get(otherProjectId)).toMatchObject({
      evaluatorId: otherEvaluatorId,
      errorCode: "evaluator_rate_limited",
      runs: 1,
    });
  });
});
