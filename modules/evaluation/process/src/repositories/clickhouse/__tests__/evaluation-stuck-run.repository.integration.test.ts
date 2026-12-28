/**
 * @vitest-environment node
 * The stuck-run sweep's read runs on a migrated ClickHouse and returns each quiet unfinished run
 * at its latest revision. See modules/evaluation/specs/evaluation-stuck-run-sweep.feature.
 */
import type { ClickHouseClient } from "@clickhouse/client";
import { ClickHouseQueryClient, type QueryDriver, TenantGuard } from "@langwatch/clickhouse-client";
import { generate } from "@langwatch/ksuid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  deleteSeededTenantRows,
  startMigratedClickHouse,
} from "../../../__tests__/support/monitor-performance.fixtures.ts";
import {
  STUCK_RUN_AFTER_MS,
  STUCK_RUN_LOOKBACK_MS,
} from "../../../rules/evaluation-stuck-run.rules.ts";
import { ClickHouseEvaluationSession } from "../clickhouse.evaluation-session.store.ts";
import { ClickHouseEvaluationStuckRunRepository } from "../evaluation-stuck-run.repository.ts";

const clickHouseUrl =
  process.env.LANGWATCH_TEST_CLICKHOUSE_URL ??
  process.env.TEST_CLICKHOUSE_URL ??
  process.env.CI_CLICKHOUSE_URL;

const HOUR_MS = 60 * 60 * 1000;
const suffix = generate("test").toString();
const tenantId = `test-stuck-runs-${suffix}`;
/** In the future, so no retention TTL drops the seeded rows. */
const NOW_MS = Date.parse("2027-03-10T12:00:00.000Z");

type Revision = { status: string; updatedAgoMs: number };

function rowsOf({ evaluationId, revisions }: { evaluationId: string; revisions: Revision[] }) {
  const scheduledAt = new Date(NOW_MS - Math.max(...revisions.map((r) => r.updatedAgoMs)));
  return revisions.map((revision) => ({
    ProjectionId: `projection-${generate("test").toString()}`,
    TenantId: tenantId,
    EvaluationId: evaluationId,
    Version: "1",
    EvaluatorId: `monitor-${suffix}`,
    EvaluatorType: "langevals/test",
    TraceId: `trace-${evaluationId}`,
    Status: revision.status,
    IsGuardrail: 0,
    ScheduledAt: scheduledAt,
    UpdatedAt: new Date(NOW_MS - revision.updatedAgoMs),
    LastProcessedEventId: `event-${generate("test").toString()}`,
  }));
}

const SEEDS = [
  { evaluationId: "quiet", revisions: [{ status: "scheduled", updatedAgoMs: 7 * HOUR_MS }] },
  {
    evaluationId: "quiet-retried",
    revisions: [
      { status: "scheduled", updatedAgoMs: 9 * HOUR_MS },
      { status: "in_progress", updatedAgoMs: 8 * HOUR_MS },
    ],
  },
  { evaluationId: "recent", revisions: [{ status: "in_progress", updatedAgoMs: HOUR_MS }] },
  {
    evaluationId: "finished",
    revisions: [
      { status: "in_progress", updatedAgoMs: 9 * HOUR_MS },
      { status: "processed", updatedAgoMs: 8 * HOUR_MS },
    ],
  },
  {
    evaluationId: "revived",
    revisions: [
      { status: "scheduled", updatedAgoMs: 9 * HOUR_MS },
      { status: "in_progress", updatedAgoMs: 2 * HOUR_MS },
    ],
  },
  { evaluationId: "tie-a", revisions: [{ status: "scheduled", updatedAgoMs: 10 * HOUR_MS }] },
  { evaluationId: "tie-b", revisions: [{ status: "scheduled", updatedAgoMs: 10 * HOUR_MS }] },
  { evaluationId: "ancient", revisions: [{ status: "scheduled", updatedAgoMs: 5 * 24 * HOUR_MS }] },
];

let clickHouse: ClickHouseClient;

function repositoryOver() {
  const driver: QueryDriver = {
    async execute<Row>(request: Parameters<QueryDriver["execute"]>[0]) {
      const result = await clickHouse.query({
        query: request.sql,
        format: "JSONEachRow",
        ...(request.params === undefined ? {} : { query_params: request.params }),
        ...(request.settings === undefined ? {} : { clickhouse_settings: request.settings }),
      });
      return { rows: await result.json<Row>() };
    },
    async insert() {
      throw new Error("the stuck-run read never writes");
    },
    async command() {
      throw new Error("the stuck-run read never runs a command");
    },
  };
  const client = new ClickHouseQueryClient({ tenantGuard: new TenantGuard(), driver });
  return ClickHouseEvaluationStuckRunRepository.create({
    resolveClient: async (tenant) => new ClickHouseEvaluationSession(client, tenant),
  });
}

describe.skipIf(!clickHouseUrl)("unfinished evaluation runs on ClickHouse", () => {
  beforeAll(async () => {
    clickHouse = await startMigratedClickHouse();
    await clickHouse.insert({
      table: "evaluation_runs",
      values: SEEDS.flatMap(rowsOf),
      format: "JSONEachRow",
    });
  }, 180_000);

  afterAll(async () => {
    if (!clickHouse) return;
    await deleteSeededTenantRows({ client: clickHouse, tenantId });
  });

  /** @scenario "The unfinished-run read runs on ClickHouse" */
  it("returns only the quiet unfinished runs, each at its latest status", async () => {
    const { runs } = await repositoryOver().findStuck({
      updatedAfterMs: NOW_MS - STUCK_RUN_LOOKBACK_MS,
      updatedBeforeMs: NOW_MS - STUCK_RUN_AFTER_MS,
      limit: 10_000,
    });

    const ours = runs
      .filter((run) => run.tenantId === tenantId)
      .map(({ evaluationId, status, updatedAtMs }) => ({ evaluationId, status, updatedAtMs }))
      .toSorted((a, b) => a.evaluationId.localeCompare(b.evaluationId));
    expect(ours).toEqual([
      { evaluationId: "quiet", status: "scheduled", updatedAtMs: NOW_MS - 7 * HOUR_MS },
      { evaluationId: "quiet-retried", status: "in_progress", updatedAtMs: NOW_MS - 8 * HOUR_MS },
      { evaluationId: "tie-a", status: "scheduled", updatedAtMs: NOW_MS - 10 * HOUR_MS },
      { evaluationId: "tie-b", status: "scheduled", updatedAtMs: NOW_MS - 10 * HOUR_MS },
    ]);
  });

  /** @scenario "The unfinished-run read runs on ClickHouse" */
  it("reads strictly after a cursor, even within one moment", async () => {
    const { runs } = await repositoryOver().findStuck({
      updatedAfterMs: NOW_MS - STUCK_RUN_LOOKBACK_MS,
      updatedBeforeMs: NOW_MS - STUCK_RUN_AFTER_MS,
      after: { updatedAtMs: NOW_MS - 10 * HOUR_MS, tenantId, evaluationId: "tie-a" },
      limit: 10_000,
    });

    const ours = runs.filter((run) => run.tenantId === tenantId).map((run) => run.evaluationId);
    expect(ours).toEqual(["tie-b", "quiet-retried", "quiet"]);
  });
});
