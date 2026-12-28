/** @vitest-environment node */

/**
 * Evaluation run parts written before goose 00032 added `_size_bytes`, against the migrated
 * ClickHouse: the evaluation step stores the size in every part, and its sum stays the same.
 * A native ClickHouse when LANGWATCH_TEST_CLICKHOUSE_URL is set, else a container.
 * @see modules/evaluation/specs/evaluation-stored-size.feature
 */
import { randomUUID } from "node:crypto";

import { type ClickHouseClient, createClient } from "@clickhouse/client";
import { ClickHouseQueryClient, type QueryDriver, TenantGuard } from "@langwatch/clickhouse-client";
import {
  migrateTestClickHouseOnce,
  startTestClickHouseEndpoints,
} from "@langwatch/clickhouse-client/testing";
import { ClickHouseMigrateTask } from "@langwatch/clickhouse-migrations";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { EvaluationStoredSizeService } from "../../../services/evaluation-stored-size.service.ts";
import { ClickHouseEvaluationStoredSizeRepository } from "../clickhouse.evaluation-stored-size.repository.ts";

const tenantId = `${randomUUID()}-stored-size`;
const OLD_AT = Date.now() - 21 * 86_400_000;
const OLDER_AT = Date.now() - 28 * 86_400_000;

/** Goose 00032's statement, applied again after the old part is written, as production saw it. */
const ADD_SIZE_COLUMN = `
  ALTER TABLE evaluation_runs
    ADD COLUMN IF NOT EXISTS \`_size_bytes\` UInt32
      MATERIALIZED byteSize(EvaluatorName, TraceId, Label, Details, Error, ErrorDetails, Inputs)
      CODEC(Delta(4), ZSTD(1))
`;

let ch: ClickHouseClient;
let queries: ClickHouseQueryClient;

function queryClient(client: ClickHouseClient): ClickHouseQueryClient {
  const driver: QueryDriver = {
    async execute(request) {
      const result = await client.query({
        query: request.sql,
        format: "JSONEachRow",
        ...(request.params === undefined ? {} : { query_params: request.params }),
      });
      return { rows: await result.json() };
    },
    async insert(request) {
      await client.insert({ table: request.table, values: request.rows, format: "JSONEachRow" });
    },
    async command(request) {
      await client.command({ query: request.sql });
    },
  };
  return new ClickHouseQueryClient({ tenantGuard: new TenantGuard(), driver });
}

function run({ id, atMs }: { id: string; atMs: number }): Record<string, unknown> {
  const at = new Date(atMs).toISOString();
  return {
    ProjectionId: `${id}-projection`,
    TenantId: tenantId,
    EvaluationId: id,
    Version: "test",
    EvaluatorId: "monitor",
    EvaluatorType: "langevals/exact_match",
    EvaluatorName: "Exact match",
    TraceId: `${id}-trace`,
    Status: "processed",
    Details: "a long explanation of the verdict ".repeat(20),
    Inputs: JSON.stringify({ input: "the question ".repeat(40) }),
    CreatedAt: at,
    UpdatedAt: at,
    ScheduledAt: at,
  };
}

async function partsWithoutStoredSizes(): Promise<number> {
  const partitions = await ClickHouseEvaluationStoredSizeRepository.create({
    clickhouse: queries,
  }).findUnstoredPartitions({});
  return partitions.reduce((sum, partition) => sum + partition.parts, 0);
}

/** Bytes on disk of every evaluation_runs column but the size, which the step must not rewrite. */
async function otherColumnBytes(): Promise<number> {
  const result = await ch.query({
    query: `SELECT toString(sum(column_bytes_on_disk)) AS total FROM system.parts_columns
      WHERE database = currentDatabase() AND table = 'evaluation_runs' AND active
        AND column != '_size_bytes'`,
    format: "JSONEachRow",
  });
  const [row] = await result.json<{ total: string }>();
  return Number(row?.total ?? 0);
}

/** The sum the storage meter reads for the tenant's evaluation runs. */
async function tenantBytes(): Promise<number> {
  const result = await ch.query({
    query:
      "SELECT toString(sum(_size_bytes)) AS total FROM evaluation_runs WHERE TenantId = {tenantId:String}",
    query_params: { tenantId },
    format: "JSONEachRow",
  });
  const [row] = await result.json<{ total: string }>();
  return Number(row?.total ?? 0);
}

beforeAll(async () => {
  const [endpoint] = await startTestClickHouseEndpoints({
    suite: "stored-size",
    names: ["schema"],
    environment: process.env,
  });
  if (!endpoint) throw new Error("No ClickHouse endpoint was provisioned for stored sizes");
  await migrateTestClickHouseOnce({
    url: endpoint.url,
    migrate: async () => {
      const previousCluster = process.env.CLICKHOUSE_CLUSTER;
      delete process.env.CLICKHOUSE_CLUSTER;
      try {
        await ClickHouseMigrateTask.createFromConfig({
          config: { buildTime: false, sharedUrl: endpoint.url, privateEndpoints: [] },
        }).execute();
      } finally {
        if (previousCluster !== undefined) process.env.CLICKHOUSE_CLUSTER = previousCluster;
      }
    },
  });
  ch = createClient({
    url: endpoint.url,
    clickhouse_settings: { date_time_input_format: "best_effort", mutations_sync: "2" },
  });
  queries = queryClient(ch);
  // The part a release before goose 00032 wrote: the size column did not exist yet.
  await ch.command({ query: "ALTER TABLE evaluation_runs DROP COLUMN IF EXISTS `_size_bytes`" });
  await ch.insert({
    table: "evaluation_runs",
    format: "JSONEachRow",
    // Weeks back, in two partitions, so no merge with the newer part stores the column first.
    values: [run({ id: "old-1", atMs: OLD_AT }), run({ id: "old-2", atMs: OLDER_AT })],
  });
  await ch.command({ query: ADD_SIZE_COLUMN });
  await ch.insert({
    table: "evaluation_runs",
    format: "JSONEachRow",
    values: [run({ id: "new-1", atMs: Date.now() })],
  });
}, 180_000);

afterAll(async () => {
  if (!ch) return;
  await ch.command({
    query: "ALTER TABLE evaluation_runs DELETE WHERE TenantId = {tenantId:String}",
    query_params: { tenantId },
  });
  await ch.close();
});

describe("given evaluation_runs parts written before `_size_bytes` existed", () => {
  /** @scenario "Evaluation run parts written before the size column store it after the upgrade" */
  it("stores the size in every part, and the tenant's sum stays the same", async () => {
    const before = await tenantBytes();
    const columnsBefore = await otherColumnBytes();
    expect(await partsWithoutStoredSizes()).toBeGreaterThan(0);

    const report = await EvaluationStoredSizeService.create({
      sizes: ClickHouseEvaluationStoredSizeRepository.create({ clickhouse: queries }),
      pollIntervalMs: 200,
    }).storeEvaluationRunSizes({
      dryRun: false,
      signal: AbortSignal.timeout(120_000),
      onProgress: async () => {},
    });

    expect(report.done).toEqual(["shared"]);
    expect(report.partitionsStored).toBeGreaterThanOrEqual(2);
    expect(await otherColumnBytes()).toBe(columnsBefore);
    expect(await partsWithoutStoredSizes()).toBe(0);
    expect(await tenantBytes()).toBe(before);
    expect(before).toBeGreaterThan(0);
  }, 150_000);
});
