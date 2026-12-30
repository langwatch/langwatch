import { type ClickHouseClient, createClient } from "@clickhouse/client";
import { DEFAULT_CLICKHOUSE_SETTINGS } from "@langwatch/clickhouse-client";
import {
  migrateTestClickHouseOnce,
  startTestClickHouseEndpoints,
} from "@langwatch/clickhouse-client/testing";
import { ClickHouseMigrateTask } from "@langwatch/clickhouse-migrations";

/** The ClickHouse a suite reads and writes, or undefined when none is configured. */
export const logTestClickHouseUrl =
  process.env.LANGWATCH_TEST_CLICKHOUSE_URL ??
  process.env.TEST_CLICKHOUSE_URL ??
  process.env.CI_CLICKHOUSE_URL;

/** A client on a ClickHouse carrying the shipped migrations. */
export async function startMigratedClickHouse(): Promise<ClickHouseClient> {
  const [provisioned] = await startTestClickHouseEndpoints({
    suite: "analytics-migrated",
    names: ["schema"],
    environment: process.env,
  });
  if (!provisioned) throw new Error("No ClickHouse endpoint was provisioned for the schema suite");
  await migrateTestClickHouseOnce({
    url: provisioned.url,
    migrate: async () => {
      const previousCluster = process.env.CLICKHOUSE_CLUSTER;
      delete process.env.CLICKHOUSE_CLUSTER;
      try {
        await ClickHouseMigrateTask.createFromConfig({
          config: { buildTime: false, sharedUrl: provisioned.url, privateEndpoints: [] },
        }).execute();
      } finally {
        if (previousCluster !== undefined) process.env.CLICKHOUSE_CLUSTER = previousCluster;
      }
    },
  });
  return createClient({
    url: provisioned.url,
    clickhouse_settings: { ...DEFAULT_CLICKHOUSE_SETTINGS, date_time_input_format: "best_effort" },
  });
}
