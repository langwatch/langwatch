/**
 * @vitest-environment node
 * @see modules/evaluation/specs/evaluator-platform-usage.feature
 * Staff ops counts of one evaluator type's runs per project, over the migrated schema.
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
const firstProjectId = `test-project-usage-${suffix}`;
const secondProjectId = `test-project-usage-second-${suffix}`;
const otherTypeProjectId = `test-project-usage-other-${suffix}`;
const revisedProjectId = `test-project-usage-revised-${suffix}`;
const seededProjects = [firstProjectId, secondProjectId, otherTypeProjectId, revisedProjectId];
/** Types no other suite writes, so the platform-wide answer is read for this suite's rows. */
const evaluatorType = `test/project-usage-${suffix}`;
const otherType = `test/project-usage-other-${suffix}`;
const until = Date.now();
const since = until - 24 * HOUR_MS;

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

type SeededRun = {
  tenantId: string;
  status: string;
  scheduledAt: number;
  evaluatorId: string;
  type?: string;
  isGuardrail?: boolean;
  error?: string;
  evaluationId?: string;
  updatedAt?: number;
};

const runRow = (run: SeededRun) => ({
  ProjectionId: `projection-${generate("test").toString()}`,
  TenantId: run.tenantId,
  EvaluationId: run.evaluationId ?? `eval-${generate("test").toString()}`,
  Version: "1",
  EvaluatorId: run.evaluatorId,
  EvaluatorType: run.type ?? evaluatorType,
  EvaluatorName: "Secret evaluator name",
  TraceId: `trace-${generate("test").toString()}`,
  IsGuardrail: run.isGuardrail ? 1 : 0,
  Status: run.status,
  Score: null,
  Passed: null,
  Label: null,
  Error: run.error ?? null,
  ScheduledAt: new Date(run.scheduledAt),
  UpdatedAt: new Date(run.updatedAt ?? run.scheduledAt),
  CompletedAt: new Date(run.scheduledAt),
  LastProcessedEventId: `event-${generate("test").toString()}`,
});

async function suiteProjects(type: string) {
  const usage = await service.countEvaluatorRunsByProject({ evaluatorType: type, since, until });
  const seeded = new Set(seededProjects);
  return usage.projects.filter((row) => seeded.has(row.projectId));
}

describe.skipIf(!clickHouseUrl)("one evaluator type's runs per project", () => {
  beforeAll(async () => {
    clickHouse = await startMigratedClickHouse();
    const runs: SeededRun[] = [
      {
        tenantId: firstProjectId,
        evaluatorId: "monitor-a",
        status: "processed",
        scheduledAt: since + HOUR_MS,
      },
      {
        tenantId: firstProjectId,
        evaluatorId: "monitor-a",
        status: "error",
        error: "Request timed out while judging 'card 4111'",
        scheduledAt: since + 2 * HOUR_MS,
      },
      {
        tenantId: firstProjectId,
        evaluatorId: "guardrail-b",
        isGuardrail: true,
        status: "processed",
        scheduledAt: since + 3 * HOUR_MS,
      },
      {
        tenantId: firstProjectId,
        evaluatorId: "monitor-a",
        status: "processed",
        scheduledAt: since - HOUR_MS,
      },
      {
        tenantId: secondProjectId,
        evaluatorId: "monitor-c",
        status: "processed",
        scheduledAt: since + 4 * HOUR_MS,
      },
      {
        tenantId: otherTypeProjectId,
        evaluatorId: "monitor-d",
        type: otherType,
        status: "processed",
        scheduledAt: since + HOUR_MS,
      },
      {
        tenantId: revisedProjectId,
        evaluationId: `eval-revised-${suffix}`,
        evaluatorId: "monitor-e",
        status: "processed",
        scheduledAt: since + HOUR_MS,
      },
      {
        tenantId: revisedProjectId,
        evaluationId: `eval-revised-${suffix}`,
        evaluatorId: "monitor-e",
        type: otherType,
        status: "processed",
        scheduledAt: since + HOUR_MS,
        updatedAt: since + 2 * HOUR_MS,
      },
    ];
    await clickHouse.insert({
      table: "evaluation_runs",
      values: runs.map(runRow),
      format: "JSONEachRow",
      clickhouse_settings: { async_insert: 0, wait_for_async_insert: 0 },
    });
    const routed = routedQueryClient(clickHouse);
    service = EvaluatorOutcomeService.create({
      repository: ClickHouseMonitorPerformanceRepository.create({
        resolveClient: (tenant) => Promise.resolve(new ClickHouseEvaluationSession(routed, tenant)),
      }),
    });
  }, 180_000);

  afterAll(async () => {
    for (const tenantId of seededProjects) {
      await deleteSeededTenantRows({ client: clickHouse, tenantId });
    }
  });

  /** @scenario "One evaluator type is counted per project" */
  it("answers each project's runs, errors, last run and evaluators", async () => {
    const projects = await suiteProjects(evaluatorType);

    expect(projects).toEqual([
      {
        projectId: firstProjectId,
        runs: 3,
        errors: 1,
        lastRunAt: since + 3 * HOUR_MS,
        evaluators: [
          { evaluatorId: "guardrail-b", guardrail: true },
          { evaluatorId: "monitor-a", guardrail: false },
        ],
      },
      {
        projectId: secondProjectId,
        runs: 1,
        errors: 0,
        lastRunAt: since + 4 * HOUR_MS,
        evaluators: [{ evaluatorId: "monitor-c", guardrail: false }],
      },
    ]);
    expect(JSON.stringify(projects)).not.toContain("card 4111");
    expect(JSON.stringify(projects)).not.toContain("Secret evaluator name");
  });

  /** @scenario "Evaluation answers when each project's newest run in a range was scheduled" */
  it("answers each asked project's newest run in the range, and none for one without", async () => {
    const found = await service.findLastEvaluations({
      projectIds: [firstProjectId, secondProjectId, `test-project-usage-none-${suffix}`],
      since,
      until,
    });
    const earlier = await service.findLastEvaluations({
      projectIds: [firstProjectId, secondProjectId],
      since: since - 2 * HOUR_MS,
      until: since,
    });

    expect(found.toSorted((a, b) => a.lastEvaluationAt - b.lastEvaluationAt)).toEqual([
      { projectId: firstProjectId, lastEvaluationAt: since + 3 * HOUR_MS },
      { projectId: secondProjectId, lastEvaluationAt: since + 4 * HOUR_MS },
    ]);
    expect(earlier).toEqual([{ projectId: firstProjectId, lastEvaluationAt: since - HOUR_MS }]);
  });

  /** @scenario "Runs of other evaluator types are not counted per project" */
  it("leaves out a project that ran only another evaluator type", async () => {
    const projects = await suiteProjects(evaluatorType);

    expect(projects.map((row) => row.projectId)).not.toContain(otherTypeProjectId);
  });

  /** @scenario "A run counts per project under the type of its latest revision" */
  it("counts a run whose later revision changed its type under the new type only", async () => {
    const [counted, revisedAway] = await Promise.all([
      suiteProjects(otherType),
      suiteProjects(evaluatorType),
    ]);

    expect(counted.find((row) => row.projectId === revisedProjectId)).toMatchObject({ runs: 1 });
    expect(revisedAway.map((row) => row.projectId)).not.toContain(revisedProjectId);
  });
});
