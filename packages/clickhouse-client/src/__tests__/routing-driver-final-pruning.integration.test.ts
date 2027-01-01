/**
 * @vitest-environment node
 * @see specs/clickhouse/id-index-reads.feature
 */
import { createClient } from "@clickhouse/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { startTestClickHouseEndpoints } from "../clickhouse-test-endpoints.ts";
import { ClickHouseConfigService } from "../config.ts";
import { ClickHouseConnection } from "../connection.ts";
import { partsAfterPartitionPruning } from "../partitionPruning.ts";
import { routingDriver } from "../routingDriver.ts";
import { createTenantRouter, parseRoutingTable } from "../tenancy.ts";

let client: ReturnType<typeof createClient>;
let driver: ReturnType<typeof routingDriver>;

const FROM_JUNE = "SELECT k FROM months FINAL WHERE at >= '2026-06-01 00:00:00'";
/** The parts of six months a FINAL read of the last one opens, asked through `rowsOf`. */
const partsOpened = (rowsOf: (sql: string) => Promise<unknown[]>) =>
  partsAfterPartitionPruning({ query: rowsOf, request: { sql: FROM_JUNE } });

beforeAll(async () => {
  const [endpoint] = await startTestClickHouseEndpoints({
    suite: "final-pruning",
    names: ["server"],
    environment: process.env,
  });
  if (!endpoint) throw new Error("No ClickHouse endpoint was provisioned");
  // 26.3's own default, which our image's profile turns off.
  client = createClient({
    url: endpoint.url,
    clickhouse_settings: { defer_partition_pruning_after_final: 1 },
  });
  await client.command({ query: "DROP TABLE IF EXISTS months SYNC" });
  await client.command({
    query:
      "CREATE TABLE months (k String, at DateTime, v UInt32) ENGINE = ReplacingMergeTree(v) " +
      "PARTITION BY toYYYYMM(at) ORDER BY k",
  });
  await client.command({
    query:
      "INSERT INTO months SELECT toString(number), " +
      "toDateTime('2026-01-15 12:00:00') + toIntervalMonth(number), 1 FROM numbers(6)",
  });
  driver = routingDriver(
    ClickHouseConnection.create({
      configuration: ClickHouseConfigService.create().resolve({
        shared: { url: endpoint.url, cluster: "test" },
      }),
      router: createTenantRouter({
        table: parseRoutingTable({}),
        directory: { organizationForTenant: async () => "org_shared" },
      }),
      clientFactory: { create: () => client },
    }),
  );
}, 180_000);

afterAll(async () => {
  await client?.command({ query: "DROP TABLE IF EXISTS months SYNC" });
  await client?.close();
});

describe("given a server that opens every partition for a FINAL read by default", () => {
  describe("when a FINAL read is limited to one of six months", () => {
    /** @scenario "a FINAL read skips other partitions on a server that opens them all by default" */
    it("opens that month alone through the driver, and all six without it", async () => {
      const throughDriver = await partsOpened(
        async (sql) => (await driver.execute({ tenantId: "", sql })).rows,
      );
      const asTheServer = await partsOpened(async (sql) =>
        (await client.query({ query: sql, format: "JSONEachRow" })).json(),
      );

      expect({ throughDriver, asTheServer }).toEqual({ throughDriver: 1, asTheServer: 6 });
    });
  });
});
