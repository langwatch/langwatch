// ClickHouse endpoint with real shipped migrations for experiment suites.
// Schema from ClickHouseMigrateTask (production goose run), not a suite DDL.
import { type ClickHouseClient, createClient } from "@clickhouse/client";
import { DEFAULT_CLICKHOUSE_SETTINGS } from "@langwatch/clickhouse-client";
import {
  migrateTestClickHouseOnce,
  startTestClickHouseEndpoints,
} from "@langwatch/clickhouse-client/testing";
import { ClickHouseMigrateTask } from "@langwatch/clickhouse-migrations";
import { startMigratedTestClickHouse } from "@langwatch/clickhouse-migrations/testing";

/** The one endpoint name every migrated-schema experiment suite asks for. */
const MIGRATED_ENDPOINT_SUITE = "experiment-migrated";

export interface MigratedClickHouse {
  /** Client bound to the migrated database. */
  client: ClickHouseClient;
  /** Connection URL with the migrated database in its path. */
  url: string;
  database: string;
}

let endpoint: MigratedClickHouse | undefined;

/**
 * Starts (or reuses) the migrated endpoint and returns a client bound to it.
 * `CLICKHOUSE_CLUSTER` is unset for the migration: it switches every engine
 * to its `Replicated` form, which needs a Keeper no test server has.
 */
export async function startMigratedClickHouse(): Promise<MigratedClickHouse> {
  if (endpoint) return endpoint;

  const [provisioned] = await startTestClickHouseEndpoints({
    suite: MIGRATED_ENDPOINT_SUITE,
    names: ["schema"],
    environment: process.env,
  });
  if (!provisioned) {
    throw new Error("No ClickHouse endpoint was provisioned for the experiment schema suite");
  }

  await migrateTestClickHouseOnce({
    url: provisioned.url,
    migrate: async () => {
      const previousCluster = process.env.CLICKHOUSE_CLUSTER;
      delete process.env.CLICKHOUSE_CLUSTER;
      try {
        await ClickHouseMigrateTask.createFromConfig({
          config: {
            buildTime: false,
            sharedUrl: provisioned.url,
            privateEndpoints: [],
          },
        }).execute();
      } finally {
        if (previousCluster !== undefined) process.env.CLICKHOUSE_CLUSTER = previousCluster;
      }
    },
  });

  endpoint = {
    client: openClient(provisioned.url),
    url: provisioned.url,
    database: provisioned.database,
  };
  return endpoint;
}

/**
 * A client on a migrated database of the suite's own, for one that stops merges: files of this lane
 * run at the same time, and stopping them on a shared table cancels mutations others wait for.
 */
export async function startOwnClickHouse({ suite }: { suite: string }): Promise<ClickHouseClient> {
  const { url } = await startMigratedTestClickHouse({
    suite,
    name: "schema",
    environment: process.env,
  });
  return openClient(url);
}

function openClient(url: string): ClickHouseClient {
  return createClient({
    url,
    clickhouse_settings: {
      ...DEFAULT_CLICKHOUSE_SETTINGS,
      date_time_input_format: "best_effort",
    },
  });
}

/**
 * Deletes one tenant's rows from the migrated tables. Mutations rather than
 * a dropped database: the endpoint is shared, and suites key their rows on
 * ids unique per run.
 */
export async function deleteMigratedTenantRows({
  client,
  tenantId,
  tables,
}: {
  client: ClickHouseClient;
  tenantId: string;
  tables: readonly string[];
}): Promise<void> {
  for (const table of tables) {
    await client.command({
      query: `ALTER TABLE ${table} DELETE WHERE TenantId = {tenantId:String}`,
      query_params: { tenantId },
    });
  }
}
