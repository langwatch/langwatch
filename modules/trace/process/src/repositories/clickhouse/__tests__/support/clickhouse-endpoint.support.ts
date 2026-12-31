/** The migrated ClickHouse these repository suites read and write. Suites need
 * PRODUCTION schema to assert DDL↔repository contracts. Sources: TEST_CLICKHOUSE_URL
 * (job-supplied), or LANGWATCH_TEST_CLICKHOUSE_URL (always-on local, harness-managed). */
import { createClient, type ClickHouseClient } from "@clickhouse/client";
import {
  migrateTestClickHouseOnce,
  nativeClickHouseBaseUrl,
  startEmptyTableCopies,
  startTestClickHouseEndpoints,
} from "@langwatch/clickhouse-client/testing";
import { ClickHouseMigrateTask } from "@langwatch/clickhouse-migrations";
import { startMigratedTestClickHouse } from "@langwatch/clickhouse-migrations/testing";

/** The endpoint name this package's migrated-schema suites ask the harness for. */
const MIGRATED_ENDPOINT_SUITE = "trace-migrated";

/**
 * `TEST_CLICKHOUSE_URL` names a database of its own and is taken verbatim.
 * `CI_CLICKHOUSE_URL` is the job-wide server, whose test database is
 * `test_langwatch` — the one the job migrates.
 */
function jobSuppliedUrl(): URL | null {
  const configured = process.env.TEST_CLICKHOUSE_URL ?? process.env.CI_CLICKHOUSE_URL;
  if (!configured) return null;
  const url = new URL(configured);
  if (!process.env.TEST_CLICKHOUSE_URL) url.pathname = "/test_langwatch";
  return url;
}

/** Whether any ClickHouse is reachable for these suites, checked at collect time. */
export function testClickHouseConfigured(): boolean {
  return Boolean(jobSuppliedUrl() ?? nativeClickHouseBaseUrl(process.env));
}

let localClient: ClickHouseClient | undefined;
let migratedUrl: string | undefined;

/**
 * A client on a ClickHouse carrying the shipped migrations. Throws when none is
 * configured, so a suite that forgot its `describe.skipIf` fails loudly rather
 * than reading an empty database.
 */
export async function startMigratedTraceClickHouse(): Promise<ClickHouseClient> {
  const supplied = jobSuppliedUrl();
  if (supplied) return clientFor(supplied.toString());
  if (localClient) return localClient;

  const baseUrl = nativeClickHouseBaseUrl(process.env);
  if (!baseUrl) {
    throw new Error(
      "No ClickHouse is configured: set LANGWATCH_TEST_CLICKHOUSE_URL, TEST_CLICKHOUSE_URL or CI_CLICKHOUSE_URL.",
    );
  }

  const [provisioned] = await startTestClickHouseEndpoints({
    suite: MIGRATED_ENDPOINT_SUITE,
    names: ["schema"],
    environment: process.env,
  });
  if (!provisioned) throw new Error("No ClickHouse endpoint was provisioned for the trace suites");

  await migrateTestClickHouseOnce({
    url: provisioned.url,
    migrate: async () => {
      // CLICKHOUSE_CLUSTER switches every engine to its Replicated form, which
      // needs a Keeper no test server has.
      const previousCluster = process.env.CLICKHOUSE_CLUSTER;
      delete process.env.CLICKHOUSE_CLUSTER;
      try {
        await ClickHouseMigrateTask.createFromConfig({
          config: {
            buildTime: false,
            sharedUrl: provisioned.url,
            privateEndpoints: [],
            settings: {
              coldStorageEnabled: false,
              hotDayOverrides: {},
              childEnvironment: { PATH: process.env.PATH, HOME: process.env.HOME },
            },
          },
        }).execute();
      } finally {
        if (previousCluster !== undefined) process.env.CLICKHOUSE_CLUSTER = previousCluster;
      }
    },
  });

  localClient = clientFor(provisioned.url);
  return localClient;
}

/**
 * A client on empty copies of `tables`, for a suite that stops merges: files of this lane run at
 * the same time, and stopping them on a shared table cancels the mutations other files wait for.
 */
export async function startOwnTraceTables({
  tables,
}: {
  tables: readonly string[];
}): Promise<{ client: ClickHouseClient; drop: () => Promise<void> }> {
  await startMigratedTraceClickHouse();
  if (!migratedUrl) throw new Error("The migrated ClickHouse has no URL to copy tables from");
  const copies = await startEmptyTableCopies({ url: migratedUrl, suite: "trace-own", tables });
  const client = openClient(copies.url);
  return {
    client,
    drop: async () => {
      await client.close();
      await copies.drop();
    },
  };
}

/**
 * Clients on a migrated database of the suite's own, for one that stops merges and needs the
 * tables its views fill. `suite` names the database, which a later run reuses.
 */
export async function startOwnTraceClickHouse({
  suite,
}: {
  suite: string;
}): Promise<(options?: { requestTimeoutMs: number }) => ClickHouseClient> {
  const { url } = await startMigratedTestClickHouse({
    suite,
    name: "schema",
    environment: process.env,
  });
  return (options) => openClient(url, options?.requestTimeoutMs);
}

function clientFor(url: string): ClickHouseClient {
  migratedUrl = url;
  return openClient(url);
}

function openClient(url: string, requestTimeoutMs?: number): ClickHouseClient {
  return createClient({
    url,
    ...(requestTimeoutMs === undefined ? {} : { request_timeout: requestTimeoutMs }),
    clickhouse_settings: { date_time_input_format: "best_effort" },
  });
}
