/**
 * Isolated endpoints for routing tests: native (databases per endpoint) or
 * containers. Schemas persist across runs.
 */
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";

import { type ClickHouseClient, createClient } from "@clickhouse/client";
import { ClickHouseContainer, type StartedClickHouseContainer } from "@testcontainers/clickhouse";
import { dump as dumpYaml, load as loadYaml } from "js-yaml";
import { customAlphabet } from "nanoid";

export {
  type ExplainQuery,
  partsAfterPartitionPruning,
  partsInExplain,
} from "./partitionPruning.ts";
export {
  idIndexedClientDouble,
  readyIdIndexedClientDouble,
  type ScriptedStatements,
} from "./idIndexedClientDouble.ts";
export {
  type VendorStatements,
  vendorQueryClient,
  vendorQueryDriver,
} from "./vendorQueryClient.ts";
export { filledTestRow } from "./filledTestRow.ts";
export { routedTestQueryClient } from "./routedTestQueryClient.ts";
export {
  cloneClickHouseDatabase,
  cloneClickHouseTemplate,
  TEMPLATE_READY_TABLE,
} from "./clickhouse-test-templates.ts";

/**
 * The ClickHouse image every container-backed test starts, here and in
 * globalSetup.ts. One symbol rather than one string per call site, so a version
 * bump cannot leave half the suite on the old image.
 */
export const TEST_CLICKHOUSE_IMAGE = "clickhouse/clickhouse-server:26.8.36.3";

/**
 * The test container's server-wide query cap, the same as haven's (its domain/clickhouse.go).
 * A live suite's app sends up to FALLBACK_POOL_SIZE statements at once, beside the upgrade's own
 * connection.
 */
export const TEST_CLICKHOUSE_MAX_CONCURRENT_QUERIES = 100;

/**
 * Test container tuning: memory cap, caches off, pools for container, as haven applies
 * (tools/thuishaven/domain/clickhouse.go). Every migrated suite of a package shares one server,
 * and at 1 GiB the organization copies ran out of memory in CI.
 */
export const TEST_CLICKHOUSE_TUNING = {
  target: "/etc/clickhouse-server/config.d/zz-langwatch-test-tuning.xml",
  content: `<clickhouse>
    <max_server_memory_usage>2147483648</max_server_memory_usage>
    <mark_cache_size>67108864</mark_cache_size>
    <uncompressed_cache_size>0</uncompressed_cache_size>
    <mmap_cache_size>0</mmap_cache_size>
    <compiled_expression_cache_size>0</compiled_expression_cache_size>
    <max_concurrent_queries>${TEST_CLICKHOUSE_MAX_CONCURRENT_QUERIES}</max_concurrent_queries>
    <background_pool_size>4</background_pool_size>
    <background_common_pool_size>2</background_common_pool_size>
    <background_schedule_pool_size>16</background_schedule_pool_size>
    <background_buffer_flush_schedule_pool_size>2</background_buffer_flush_schedule_pool_size>
    <background_fetches_pool_size>2</background_fetches_pool_size>
    <background_move_pool_size>2</background_move_pool_size>
    <background_message_broker_schedule_pool_size>2</background_message_broker_schedule_pool_size>
    <background_distributed_schedule_pool_size>2</background_distributed_schedule_pool_size>
    <merge_tree>
        <number_of_free_entries_in_pool_to_lower_max_size_of_merge>2</number_of_free_entries_in_pool_to_lower_max_size_of_merge>
        <number_of_free_entries_in_pool_to_execute_mutation>2</number_of_free_entries_in_pool_to_execute_mutation>
        <number_of_free_entries_in_pool_to_execute_optimize_entire_partition>2</number_of_free_entries_in_pool_to_execute_optimize_entire_partition>
    </merge_tree>
    <logger>
        <level>warning</level>
    </logger>
    <text_log remove="1"/>
    <trace_log remove="1"/>
    <metric_log remove="1"/>
    <asynchronous_metric_log remove="1"/>
    <processors_profile_log remove="1"/>
    <query_metric_log remove="1"/>
    <custom_settings_prefixes>SQL_,custom_</custom_settings_prefixes>
</clickhouse>
`,
} as const;

/**
 * The container user's grants as the shipped server gives its admin (haven's clickhouse.go,
 * infra/clickhouse-serverless): LangWatchQL provisioning creates users, row policies and a
 * named collection. `test` is the user @testcontainers/clickhouse signs in as.
 */
export const TEST_CLICKHOUSE_ACCESS_MANAGEMENT = {
  target: "/etc/clickhouse-server/users.d/zz-lwql-access-management.xml",
  content: `<clickhouse>
    <users>
        <test>
            <access_management>1</access_management>
            <named_collection_control>1</named_collection_control>
            <show_named_collections>1</show_named_collections>
        </test>
    </users>
</clickhouse>
`,
} as const;

/** The users.d file the clickhouse-serverless image renders its default-profile pins from. */
const PROFILE_PINS_PATH = new URL(
  "../../../infra/clickhouse-serverless/internal/render/profile-pins.yaml",
  import.meta.url,
);

/**
 * What a test server adds to the pins. No test needs a table to survive a power cut, and the disk
 * sync after each DDL statement is over four fifths of its time.
 */
const TEST_ONLY_SETTINGS = { fsync_metadata: 0 } as const;

/**
 * The image's default-profile pins (25.10 query behaviour on 26.8) for a test container, read
 * from the file the image embeds so the two cannot drift, and a label naming their content so a
 * reused container restarts when they change. {@link TEST_ONLY_SETTINGS} come with them.
 */
export function testClickHouseProfilePins(): {
  file: { content: string; target: string };
  label: Record<string, string>;
} {
  const pins = loadYaml(readFileSync(PROFILE_PINS_PATH, "utf8")) as {
    profiles: { default: Record<string, string | number> };
  };
  const content = dumpYaml({
    profiles: { default: { ...pins.profiles.default, ...TEST_ONLY_SETTINGS } },
  });
  const digest = createHash("sha256").update(content).digest("hex").slice(0, 16);
  return {
    file: { content, target: "/etc/clickhouse-server/users.d/zz-langwatch-profile-pins.yaml" },
    label: { "langwatch.test.clickhouse-profile-pins": digest },
  };
}

/**
 * Label stamped on every tuned test container. `withReuse` matches by hashing
 * create options, but copied file content is applied after create — outside
 * the hash — so bumping this value is what forces new containers when tuning changes.
 */
export const TEST_CLICKHOUSE_TUNING_LABEL = {
  "langwatch.test.clickhouse-tuning": "v4",
};

export interface TestClickHouseEndpoint {
  /** Connection URL, with this endpoint's own database in the path. */
  url: string;
  /** The database this endpoint owns, for statements that qualify a table. */
  database: string;
  /** The image's profile pins, for a client on a native server; a container mounts them itself. */
  settings?: Record<string, string | number>;
}

/**
 * Random org id with alphabet excluding `_` (parser needs exact name match in
 * env var name).
 */
const routableIdSuffix = customAlphabet("0123456789abcdefghijklmnopqrstuvwxyz", 6);

export function privateRouteOrgId(name: string): string {
  if (name.includes("__") || name.startsWith("_")) {
    throw new Error(
      `A private-route org id cannot be named "${name}": "__", or a leading "_" next to the label's, separates the label from the organization in the env var name, so the parser would read back only what follows it.`,
    );
  }
  return `${name}-${routableIdSuffix()}`;
}

/**
 * The always-on local ClickHouse the docker-free test mode runs against, or
 * null to fall back to containers. The single place that decides whether
 * native mode is on — globalSetup.ts reads it too — and never active in CI.
 */
export function nativeClickHouseBaseUrl(
  environment: Readonly<Record<string, string | undefined>>,
): string | null {
  if (environment.CI) return null;
  return environment.LANGWATCH_TEST_CLICKHOUSE_URL ?? null;
}

/** A server a suite provisions its own users, profiles and row policies on. */
export interface TestClickHouseServer {
  url: string;
  username: string;
  password: string;
  /** The image's profile pins as session settings on a native server; empty on a container. */
  settings: Record<string, string | number>;
  /** Drops the suite's databases, users and their profiles and policies; stops a container. */
  release: (owned: { databases: string[]; users: string[] }) => Promise<void>;
}

/**
 * The native server when `LANGWATCH_TEST_CLICKHOUSE_URL` is set outside CI (it already allows the
 * `SQL_` prefix and access management), else a container with the tuning and profile pins.
 */
export async function startTestClickHouseServer({
  name,
  environment,
}: {
  name: string;
  environment: Readonly<Record<string, string | undefined>>;
}): Promise<TestClickHouseServer> {
  const baseUrl = nativeClickHouseBaseUrl(environment);
  return baseUrl ? nativeServer(baseUrl) : containerServer(name);
}

function nativeServer(baseUrl: string): TestClickHouseServer {
  const parsed = new URL(baseUrl);
  const username = decodeURIComponent(parsed.username) || "default";
  const password = decodeURIComponent(parsed.password);
  parsed.username = "";
  parsed.password = "";
  parsed.pathname = "/";
  const url = parsed.toString().replace(/\/$/, "");
  const settings = profilePinSettings();
  const release: TestClickHouseServer["release"] = async ({ databases, users }) => {
    const admin = createClient({ url, username, password, clickhouse_settings: settings });
    try {
      await dropOwned({ admin, databases, users });
    } finally {
      await admin.close();
    }
  };
  return { url, username, password, settings, release };
}

async function containerServer(name: string): Promise<TestClickHouseServer> {
  const pins = testClickHouseProfilePins();
  const container = await new ClickHouseContainer(TEST_CLICKHOUSE_IMAGE)
    .withName(`${name}-${process.pid}-ch`)
    .withResourcesQuota({ memory: 3 })
    .withEnvironment({ CLICKHOUSE_DEFAULT_ACCESS_MANAGEMENT: "1" })
    .withCopyContentToContainer([TEST_CLICKHOUSE_TUNING, pins.file])
    .withStartupTimeout(120_000)
    .start();
  return {
    url: container.getHttpUrl(),
    username: container.getUsername(),
    password: container.getPassword(),
    settings: {},
    release: async () => {
      await container.stop();
    },
  };
}

/** The image's default-profile pins as settings, for a server that does not mount the file. */
function profilePinSettings(): Record<string, string | number> {
  const parsed = loadYaml(testClickHouseProfilePins().file.content) as {
    profiles: { default: Record<string, string | number> };
  };
  return parsed.profiles.default;
}

/** A shared server outlives the suite: its row policies, profiles, users and databases go. */
async function dropOwned({
  admin,
  databases,
  users,
}: {
  admin: ReturnType<typeof createClient>;
  databases: string[];
  users: string[];
}): Promise<void> {
  const policies = await admin.query({
    query: `SELECT short_name, database, table FROM system.row_policies
      WHERE hasAny(apply_to_list, {users:Array(String)}) OR has({databases:Array(String)}, database)`,
    query_params: { users, databases },
    format: "JSONEachRow",
  });
  for (const policy of await policies.json<{
    short_name: string;
    database: string;
    table: string;
  }>()) {
    await admin.command({
      query: `DROP ROW POLICY IF EXISTS \`${policy.short_name}\` ON \`${policy.database}\`.\`${policy.table}\``,
    });
  }
  const profiles = await admin.query({
    query: `SELECT name FROM system.settings_profiles WHERE hasAny(apply_to_list, {users:Array(String)})`,
    query_params: { users },
    format: "JSONEachRow",
  });
  for (const profile of await profiles.json<{ name: string }>()) {
    await admin.command({ query: `DROP SETTINGS PROFILE IF EXISTS \`${profile.name}\`` });
  }
  for (const user of users) await admin.command({ query: `DROP USER IF EXISTS \`${user}\`` });
  for (const database of databases) {
    await admin.command({ query: `DROP DATABASE IF EXISTS \`${database}\`` });
  }
}

/**
 * URLs whose schema this process has already migrated: goose is blocking
 * and applies the whole set, so without this a shard's files sharing an
 * endpoint would each re-run migration against an already-migrated database.
 */
const migratedUrls = new Set<string>();

/**
 * Runs `migrate` at most once per ClickHouse URL in this process, then `keepRows`, so the
 * suite's rows never age out. A second call for the same URL returns without migrating; a
 * different URL migrates on its own.
 */
export async function migrateTestClickHouseOnce({
  url,
  migrate,
  keepRows = keepExpiredRowsAt,
}: {
  url: string;
  migrate: () => Promise<void>;
  keepRows?: (input: { url: string }) => Promise<void>;
}): Promise<void> {
  if (migratedUrls.has(url)) return;
  await migrate();
  await keepRows({ url });
  migratedUrls.add(url);
}

/** {@link keepExpiredTestRows} for the database a migrated URL names. */
async function keepExpiredRowsAt({ url }: { url: string }): Promise<void> {
  const database = decodeURIComponent(new URL(url).pathname.slice(1)) || "default";
  const client = createClient({ url });
  try {
    await keepExpiredTestRows({ client, database });
  } finally {
    await client.close();
  }
}

/**
 * Provisions one isolated endpoint per entry in `names`. `suite` and the
 * name together form each database name, so two suites asking for a
 * "shared" endpoint get different databases and cannot collide.
 */
export async function startTestClickHouseEndpoints({
  suite,
  names,
  environment,
  image = TEST_CLICKHOUSE_IMAGE,
}: {
  suite: string;
  names: string[];
  /** The test process's environment, read once by the caller (native server or containers). */
  environment: Readonly<Record<string, string | undefined>>;
  /** The container image when no native server is configured; the shared default otherwise. */
  image?: string;
}): Promise<TestClickHouseEndpoint[]> {
  const baseUrl = nativeClickHouseBaseUrl(environment);
  return baseUrl
    ? startNativeEndpoints({ suite, names, baseUrl })
    : startContainerEndpoints({ suite, names, image });
}

/** The endpoint whose server every suite may use, which has databases of its own there. */
const SHARED_SERVER = { suite: "migrated-schema", names: ["server"] };

/** The one test server that suites share, by the endpoint it was made for. */
export async function startSharedTestServer({
  environment,
}: {
  environment: Readonly<Record<string, string | undefined>>;
}): Promise<TestClickHouseEndpoint> {
  const [server] = await startTestClickHouseEndpoints({ ...SHARED_SERVER, environment });
  if (!server) throw new Error("No shared ClickHouse test server was provisioned");
  return server;
}

/**
 * An empty database of a new name on the server that suites share. An endpoint with a random
 * name would start a container of its own each time, which takes most of a test's time in CI.
 */
export async function startTestDatabase({
  suite,
  environment,
}: {
  suite: string;
  environment: Readonly<Record<string, string | undefined>>;
}): Promise<TestClickHouseEndpoint> {
  const { url } = await startSharedTestServer({ environment });
  const name = randomBytes(8).toString("hex");
  return ensureEndpoint({ baseUrl: url, database: databaseName({ suite, name }) });
}

/**
 * Empty copies of `tables` in a database of a new name beside `url`'s, without its views. For a
 * suite that stops merges: `SYSTEM STOP MERGES` on a table other files use makes ClickHouse cancel
 * the mutation they wait for. Spec: specs/ci/package-suite-integration-lane.feature
 */
export async function startEmptyTableCopies({
  url,
  suite,
  tables,
}: {
  /** A migrated test database, as its own URL names it. */
  url: string;
  suite: string;
  tables: readonly string[];
}): Promise<TestClickHouseEndpoint & { drop: () => Promise<void> }> {
  const source = decodeURIComponent(new URL(url).pathname.slice(1)) || "default";
  const name = randomBytes(8).toString("hex");
  const endpoint = await ensureEndpoint({ baseUrl: url, database: databaseName({ suite, name }) });
  const run = async (statements: readonly string[]): Promise<void> => {
    const root = createClient({ url: rootUrl(url) });
    try {
      for (const query of statements) await root.command({ query });
    } finally {
      await root.close();
    }
  };
  await run(
    tables.map((table) => `CREATE TABLE ${endpoint.database}.${table} AS ${source}.${table}`),
  );
  return { ...endpoint, drop: () => run([`DROP DATABASE IF EXISTS ${endpoint.database} SYNC`]) };
}

/** One database per endpoint on the shared native server. */
async function startNativeEndpoints({
  suite,
  names,
  baseUrl,
}: {
  suite: string;
  names: string[];
  baseUrl: string;
}): Promise<TestClickHouseEndpoint[]> {
  const settings = profilePinSettings();
  const endpoints: TestClickHouseEndpoint[] = [];
  for (const name of names) {
    const endpoint = await ensureEndpoint({ baseUrl, database: databaseName({ suite, name }) });
    endpoints.push({ ...endpoint, settings });
  }
  return endpoints;
}

/**
 * Stops merges in `database` from deleting rows past their table's retention, so a test row with a
 * fixed date stays however old it gets. A test of the deletion itself turns it back on with
 * `SYSTEM START TTL MERGES <table>`. Spec: specs/ci/package-suite-integration-lane.feature
 */
export async function keepExpiredTestRows({
  client,
  database,
}: {
  client: ClickHouseClient;
  database: string;
}): Promise<void> {
  const result = await client.query({
    query:
      "SELECT name FROM system.tables WHERE database = {database:String} AND engine LIKE '%MergeTree'",
    query_params: { database },
    format: "JSONEachRow",
  });
  const tables = await result.json<{ name: string }>();
  await Promise.all(
    tables.map(({ name }) =>
      client.command({ query: `SYSTEM STOP TTL MERGES \`${database}\`.\`${name}\`` }),
    ),
  );
}

const TURN_PORT_BASE = 28_000;
const TURN_PORT_SPAN = 2_000;
const TURN_POLL_MS = 100;
const TURN_WAIT_MS = 180_000;

/** The turn is a loopback port, so the kernel gives it back when a process dies holding it. */
function takeTurn({ port }: { port: number }): Promise<Server | undefined> {
  return new Promise((resolve, reject) => {
    const server = createServer((socket) => socket.destroy());
    server.once("error", (error: NodeJS.ErrnoException) =>
      error.code === "EADDRINUSE" ? resolve(undefined) : reject(error),
    );
    server.listen({ host: "127.0.0.1", port, exclusive: true }, () => resolve(server));
  });
}

/**
 * Runs `start` when no other test process is starting a container under `key`. Testcontainers
 * only takes turns inside a process: two can both start one reused container, the later start is
 * refused (HTTP 304), and the earlier may run before its config files are in.
 */
export async function startOneAtATime<T>({
  key,
  start,
  waitMs = TURN_WAIT_MS,
}: {
  key: string;
  start: () => Promise<T>;
  waitMs?: number;
}): Promise<T> {
  const port =
    TURN_PORT_BASE + (createHash("sha256").update(key).digest().readUInt32BE(0) % TURN_PORT_SPAN);
  const deadline = performance.now() + waitMs;
  let turn = await takeTurn({ port });
  while (!turn) {
    if (performance.now() > deadline) {
      throw new Error(
        `Port ${port} was still taken after ${waitMs} ms, so the test container ${key} never got its turn to start`,
      );
    }
    await sleep(TURN_POLL_MS);
    turn = await takeTurn({ port });
  }
  const held = turn;
  try {
    return await start();
  } finally {
    await new Promise((resolve) => held.close(resolve));
  }
}

/**
 * One reusable container per endpoint, labelled so `docker ps` and
 * globalSetup.ts's cleanup can find them. Reuse keys on configuration, so
 * the distinct labels are what keep endpoints from collapsing into one.
 */
async function startContainerEndpoints({
  suite,
  names,
  image,
}: {
  suite: string;
  names: string[];
  image: string;
}): Promise<TestClickHouseEndpoint[]> {
  const pins = testClickHouseProfilePins();
  const started = await Promise.all(
    names.map(async (name): Promise<[string, StartedClickHouseContainer]> => [
      name,
      await startOneAtATime({
        key: `${image} ${suite} ${name}`,
        start: () =>
          new ClickHouseContainer(image)
            .withLabels({
              "langwatch.test": "true",
              [`langwatch.test.${suite}`]: name,
              ...TEST_CLICKHOUSE_TUNING_LABEL,
              ...pins.label,
            })
            .withReuse()
            .withCopyContentToContainer([
              TEST_CLICKHOUSE_TUNING,
              TEST_CLICKHOUSE_ACCESS_MANAGEMENT,
              pins.file,
            ])
            .withStartupTimeout(120_000)
            .start(),
      }),
    ]),
  );

  const endpoints: TestClickHouseEndpoint[] = [];
  for (const [name, container] of started) {
    endpoints.push(
      await ensureEndpoint({
        baseUrl: container.getConnectionUrl(),
        database: databaseName({ suite, name }),
      }),
    );
  }
  return endpoints;
}

/**
 * Creates the endpoint's database and returns the URL that selects it.
 * `CREATE DATABASE` goes to the server root, not the endpoint URL — the
 * database doesn't exist yet, so connecting to it first would fail.
 */
async function ensureEndpoint({
  baseUrl,
  database,
}: {
  baseUrl: string;
  database: string;
}): Promise<TestClickHouseEndpoint> {
  const root = createClient({ url: rootUrl(baseUrl) });
  try {
    await root.command({ query: `CREATE DATABASE IF NOT EXISTS ${database}` });
  } finally {
    await root.close();
  }
  return { database, url: endpointUrl(baseUrl, database) };
}

/**
 * ClickHouse identifiers take letters, digits and underscores, while suite and
 * endpoint names read better with dashes. The `test_` prefix marks the database
 * as disposable next to a developer's real `langwatch` one on the same server.
 */
function databaseName({ suite, name }: { suite: string; name: string }): string {
  return `test_${[suite, name].join("_").replace(/[^a-zA-Z0-9_]/g, "_")}`;
}

function rootUrl(baseUrl: string): string {
  const url = new URL(baseUrl);
  url.pathname = "/";
  return url.toString();
}

function endpointUrl(baseUrl: string, database: string): string {
  const url = new URL(baseUrl);
  url.pathname = `/${database}`;
  return url.toString();
}
