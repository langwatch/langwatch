/**
 * @vitest-environment node
 * The repair on every table the shipped migrations give a retention: ClickHouse takes the update
 * on each. The other cases run on a scratch database, in stored-retention-repair.
 * @see modules/data-retention/specs/stored-retention-repair.feature
 */
import { setTimeout as delay } from "node:timers/promises";

import { type ClickHouseClient, createClient } from "@clickhouse/client";
import { startMigratedTestClickHouse } from "@langwatch/clickhouse-migrations/testing";
import { INDEFINITE_DEFAULT_RETENTION_TABLES } from "@langwatch/data-retention-contract/retention-tables";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  queryClientOver,
  scratchClickHouseUrl,
} from "../../__tests__/support/clickhouse-scratch.fixture.ts";
import { FURTHER_ID_INDEXES } from "../../__tests__/support/declared-id-indexes.fixture.ts";
import { ClickHouseStoredRetentionRepairRepository } from "../../repositories/clickhouse/clickhouse.stored-retention-repair.repository.ts";
import { StoredRetentionRepairService } from "../stored-retention-repair.service.ts";

const GIB = 1024 ** 3;
const PROJECT = "project-every-table";
const SETTING = { traces: 371, scenarios: 371, experiments: 371 };
/** Every row of these is stored as kept forever, so none can be short. */
const KEPT_FOREVER: ReadonlySet<string> = new Set([
  ...INDEFINITE_DEFAULT_RETENTION_TABLES,
  "gateway_spend_id_index",
  "gateway_budget_ledger_events_id_index",
]);

describe.skipIf(!scratchClickHouseUrl)("repairing every migrated table", () => {
  let client: ClickHouseClient;
  let stored: ClickHouseStoredRetentionRepairRepository;

  beforeAll(async () => {
    const { url } = await startMigratedTestClickHouse({
      suite: "retention_repair",
      name: "every_table",
      environment: process.env,
    });
    client = createClient({ url });
    const clickhouse = queryClientOver(client);
    clickhouse.declareIdIndexes({ indexes: FURTHER_ID_INDEXES });
    stored = ClickHouseStoredRetentionRepairRepository.create({ clickhouse });
    // The test machine's own disk may be fuller than the repair accepts.
    stored.findDisks = async () => [{ name: "roomy", freeBytes: 90 * GIB, totalBytes: 100 * GIB }];
    for (const { table, hasDeleteRule } of await stored.findTables()) {
      if (hasDeleteRule) await client.command({ query: `ALTER TABLE ${table} REMOVE TTL` });
      await client.command({ query: `TRUNCATE TABLE ${table}` });
      await client.command({
        query: `INSERT INTO ${table} (TenantId, _retention_days) VALUES ('${PROJECT}', 49)`,
      });
    }
    // A fresh server has no system.part_log until its first flush, and the repair reads it.
    await client.command({ query: "SYSTEM FLUSH LOGS" });
  }, 240_000);

  afterAll(async () => {
    await client?.close();
  });

  /** @scenario "Every table with a retention takes the update" */
  it("raises the short row of each and leaves none short", async () => {
    const migrated = await client.query({
      query: `
        SELECT name FROM system.tables
        WHERE database = currentDatabase() AND engine != 'MaterializedView' AND name IN (
          SELECT table FROM system.columns
          WHERE database = currentDatabase() AND name = '_retention_days'
        )
        ORDER BY name
      `,
      format: "JSONCompactEachRow",
    });
    const names = (await migrated.json<[string]>()).map(([name]) => name);
    const tables = names.filter((name) => !KEPT_FOREVER.has(name));

    const { partitions } = await StoredRetentionRepairService.create({
      stored,
      projects: { getResolvedForProjects: async () => new Map([[PROJECT, SETTING]]) },
      hold: { isSwitchedOn: async () => true },
      sleep: (_ms, signal) => delay(50, undefined, { signal }),
    }).run({ apply: true, signal: new AbortController().signal });

    expect(tables.length).toBeGreaterThan(0);
    expect(partitions.map(({ table, leftRows }) => ({ table, leftRows }))).toEqual(
      tables.map((table) => ({ table, leftRows: 0 })),
    );
  }, 200_000);
});
