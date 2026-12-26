/**
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-backfill.feature
 * Which traces hold a good result, read from the migrated `evaluation_runs` through the routed
 * member and its tenant guard, and by the memory twin.
 */
import type { ClickHouseClient } from "@clickhouse/client";
import { ClickHouseQueryClient, type QueryDriver, TenantGuard } from "@langwatch/clickhouse-client";
import {
  EVALUATION_BUDGET_SKIP_REASON,
  EVALUATION_DAILY_CAP_SKIP_REASON,
} from "@langwatch/evaluation-contract";
import { generate } from "@langwatch/ksuid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  deleteSeededTenantRows,
  startMigratedClickHouse,
} from "../../../__tests__/support/monitor-performance.fixtures.ts";
import { ClickHouseEvaluationSession } from "../clickhouse.evaluation-session.store.ts";
import { ClickHouseOnlineEvaluationResultsRepository } from "../online-evaluation-results.repository.ts";

const clickHouseUrl =
  process.env.LANGWATCH_TEST_CLICKHOUSE_URL ??
  process.env.TEST_CLICKHOUSE_URL ??
  process.env.CI_CLICKHOUSE_URL;

const HOUR_MS = 60 * 60 * 1000;
const suffix = generate("test").toString();
const tenantId = `test-judged-traces-${suffix}`;
const otherTenantId = `test-judged-traces-other-${suffix}`;
const MONITOR = `judged-${suffix}`;
/** In the future, so no retention TTL drops the seeded rows. */
const AT = Date.parse("2027-02-01T12:00:00.000Z");

type Seed = {
  tenant?: string;
  evaluatorId?: string;
  traceId: string;
  status: "processed" | "skipped" | "error";
  version?: number | null;
  reason?: string;
  origin?: string;
  evaluationId?: string;
  afterMs?: number;
};

function row(seed: Seed) {
  return {
    ProjectionId: `projection-${generate("test").toString()}`,
    TenantId: seed.tenant ?? tenantId,
    EvaluationId: seed.evaluationId ?? `eval-${generate("test").toString()}`,
    Version: "1",
    EvaluatorId: seed.evaluatorId ?? MONITOR,
    EvaluatorType: "langevals/test",
    TraceId: seed.traceId,
    Status: seed.status,
    IsGuardrail: 0,
    ScheduledAt: new Date(AT),
    UpdatedAt: new Date(AT + (seed.afterMs ?? 0)),
    LastProcessedEventId: `event-${generate("test").toString()}`,
    Origin: seed.origin ?? "online",
    Reason: seed.reason ?? null,
    EvaluatorVersion: seed.version === undefined ? 3 : seed.version,
  };
}

const RETRIED = `retried-${suffix}`;
const SEEDS: Seed[] = [
  { traceId: "processed", status: "processed" },
  { traceId: "backfilled", status: "processed", origin: "backfill" },
  { traceId: "own-skip", status: "skipped", reason: "evaluator_skipped" },
  { traceId: "retried", status: "error", evaluationId: RETRIED },
  { traceId: "retried", status: "processed", evaluationId: RETRIED, afterMs: HOUR_MS },
  { traceId: "both-versions", status: "processed", version: 2 },
  { traceId: "both-versions", status: "processed" },
  { traceId: "other-version", status: "processed", version: 2 },
  { traceId: "no-version", status: "processed", version: null },
  // None of these is a good result of the evaluation in the project.
  { traceId: "errored", status: "error" },
  { traceId: "capped", status: "skipped", reason: EVALUATION_DAILY_CAP_SKIP_REASON },
  { traceId: "over-budget", status: "skipped", reason: EVALUATION_BUDGET_SKIP_REASON },
  { traceId: "unconfirmed", status: "skipped", reason: "organization_unconfirmed" },
  { traceId: "not-configured", status: "skipped", reason: "azure_safety_not_configured" },
  { traceId: "tried-in-editor", status: "processed", origin: "evaluate" },
  { traceId: "other-evaluation", status: "processed", evaluatorId: `other-${suffix}` },
  { traceId: "other-project", status: "processed", tenant: otherTenantId },
];
const TRACE_IDS = [...new Set(SEEDS.map((seed) => seed.traceId)), "never-judged"].filter(
  (traceId) => traceId !== "backfilled",
);

let clickHouse: ClickHouseClient;

function repository() {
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
      throw new Error("the read never writes");
    },
    async command() {
      throw new Error("the read never runs a command");
    },
  };
  const client = new ClickHouseQueryClient({ tenantGuard: new TenantGuard(), driver });
  return ClickHouseOnlineEvaluationResultsRepository.create({
    resolveClient: async (tenant) => new ClickHouseEvaluationSession(client, tenant),
    resolveQueryClient: async () => client,
  });
}

describe.skipIf(!clickHouseUrl)("the traces that hold a good result, on ClickHouse", () => {
  beforeAll(async () => {
    clickHouse = await startMigratedClickHouse();
    await clickHouse.insert({
      table: "evaluation_runs",
      values: SEEDS.map(row),
      format: "JSONEachRow",
    });
  }, 180_000);

  afterAll(async () => {
    if (!clickHouse) return;
    await deleteSeededTenantRows({ client: clickHouse, tenantId });
    await deleteSeededTenantRows({ client: clickHouse, tenantId: otherTenantId });
  });

  const read = (evaluatorVersion: number | null) =>
    repository().findJudgedTraces({
      tenantId,
      monitorId: MONITOR,
      traceIds: TRACE_IDS,
      evaluatorVersion,
      startMs: AT - HOUR_MS,
      endMs: AT + HOUR_MS,
    });

  /** @scenario "The results already recorded are read per trace at their latest revision" */
  it("counts a result and the evaluator's own skip, not an error, a skip that kept it from running or another origin", async () => {
    const judged = (await read(3)).toSorted((left, right) =>
      left.traceId.localeCompare(right.traceId),
    );

    expect(judged).toEqual([
      { traceId: "both-versions", atVersion: true, atOtherVersion: true },
      { traceId: "no-version", atVersion: false, atOtherVersion: true },
      { traceId: "other-version", atVersion: false, atOtherVersion: true },
      { traceId: "own-skip", atVersion: true, atOtherVersion: false },
      { traceId: "processed", atVersion: true, atOtherVersion: false },
      { traceId: "retried", atVersion: true, atOtherVersion: false },
    ]);
  });

  it("matches a result without a version when the evaluation names none", async () => {
    const judged = await read(null);

    expect(judged.find((trace) => trace.traceId === "no-version")).toEqual({
      traceId: "no-version",
      atVersion: true,
      atOtherVersion: false,
    });
  });
});
