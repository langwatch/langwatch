/**
 * One migrated ClickHouse schema per test server, copied into each suite's own database, so a
 * suite stops replaying every migration; under containers every suite shares one server.
 * Spec: specs/ci/package-suite-integration-lane.feature
 */
import { createClient } from "@clickhouse/client";
import { ClickHouseSchemaLock } from "@langwatch/clickhouse-client";
import {
  cloneClickHouseTemplate,
  keepExpiredTestRows,
  startTestClickHouseEndpoints,
  type TestClickHouseEndpoint,
} from "@langwatch/clickhouse-client/testing";

import { ClickHouseMigrateTask } from "../clickhouse-migrate.task.ts";
import { shippedMigrationsDigest } from "../migrations-digest.ts";

/** Every version of the template starts with this; building one drops the others. */
const TEMPLATE_PREFIX = "test_migrated_template_";

/** The suite name the shared server is provisioned under, so every caller lands on one. */
const SERVER_SUITE = "migrated-schema";

/** The table a finished copy holds, named by the template it came from. */
const copyReadyTable = (template: string) => `_langwatch_copy_of_${template}`;

/**
 * The database `test_<suite>_<name>` holding the shipped migrations, made once per schema
 * version: a later call finds the finished copy and reuses it, as a migrated endpoint did.
 */
export async function startMigratedTestClickHouse({
  suite,
  name,
  environment,
}: {
  suite: string;
  name: string;
  /** The test process's environment (native server or containers). */
  environment: Readonly<Record<string, string | undefined>>;
}): Promise<TestClickHouseEndpoint> {
  const [endpoint] = await startMigratedTestClickHouses({ suite, names: [name], environment });
  if (!endpoint) throw new Error("No ClickHouse server was provisioned for the migrated schema");
  return endpoint;
}

/**
 * Several migrated databases on one server, from one lookup of it. A suite whose databases read
 * each other by remote() needs this: under containers, two lookups can land on two containers
 * started at once by parallel suites, and remote() on one cannot see the other's databases.
 */
export async function startMigratedTestClickHouses({
  suite,
  names,
  environment,
}: {
  suite: string;
  names: readonly string[];
  /** The test process's environment (native server or containers). */
  environment: Readonly<Record<string, string | undefined>>;
}): Promise<TestClickHouseEndpoint[]> {
  const [server] = await startTestClickHouseEndpoints({
    suite: SERVER_SUITE,
    names: ["server"],
    environment,
  });
  if (!server) throw new Error("No ClickHouse server was provisioned for the migrated schema");
  const endpoints: TestClickHouseEndpoint[] = [];
  for (const name of names) {
    endpoints.push(await migratedDatabaseOn({ server, suite, name, environment }));
  }
  return endpoints;
}

async function migratedDatabaseOn({
  server,
  suite,
  name,
  environment,
}: {
  server: TestClickHouseEndpoint;
  suite: string;
  name: string;
  environment: Readonly<Record<string, string | undefined>>;
}): Promise<TestClickHouseEndpoint> {
  const database = `test_${[suite, name].join("_").replace(/[^a-zA-Z0-9_]/g, "_")}`;
  const template = `${TEMPLATE_PREFIX}${shippedMigrationsDigest()}`;
  const admin = createClient({ url: databaseUrl({ url: server.url, database: "" }) });
  const lock = ClickHouseSchemaLock.create();
  const release = await lock.acquire();
  try {
    if (!(await hasTable({ client: admin, database, table: copyReadyTable(template) }))) {
      await cloneClickHouseTemplate({
        client: admin,
        template,
        supersedes: TEMPLATE_PREFIX,
        target: database,
        lock,
        build: ({ database: building, lock: held }) =>
          migrate({
            url: databaseUrl({ url: server.url, database: building }),
            lock: held,
            environment,
          }),
      });
      await admin.command({
        query: `CREATE TABLE ${database}.${copyReadyTable(template)} (ready UInt8) ENGINE = TinyLog`,
      });
    }
    await keepExpiredTestRows({ client: admin, database });
  } finally {
    release();
    await admin.close();
  }
  return { database, url: databaseUrl({ url: server.url, database }) };
}

/** The shipped migrations into one database, with no cluster: Replicated engines need a Keeper. */
async function migrate({
  url,
  lock,
  environment,
}: {
  url: string;
  lock: ClickHouseSchemaLock;
  environment: Readonly<Record<string, string | undefined>>;
}) {
  await ClickHouseMigrateTask.createFromConfig({
    config: {
      buildTime: false,
      sharedUrl: url,
      privateEndpoints: [],
      settings: {
        coldStorageEnabled: false,
        hotDayOverrides: {},
        childEnvironment: { PATH: environment.PATH, HOME: environment.HOME },
      },
    },
    lock,
  }).execute();
}

async function hasTable({
  client,
  database,
  table,
}: {
  client: ReturnType<typeof createClient>;
  database: string;
  table: string;
}): Promise<boolean> {
  const result = await client.query({
    query:
      "SELECT count() AS n FROM system.tables WHERE database = {database:String} AND name = {table:String}",
    query_params: { database, table },
    format: "JSONEachRow",
  });
  const [row] = await result.json<{ n: string | number }>();
  return Number(row?.n) > 0;
}

function databaseUrl({ url, database }: { url: string; database: string }): string {
  const next = new URL(url);
  next.pathname = `/${database}`;
  return next.toString();
}
