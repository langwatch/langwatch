import { execFile, spawnSync } from "node:child_process";
import * as path from "node:path";

import { type ClickHouseClient, ClickHouseLogLevel, createClient } from "@clickhouse/client";
import { createLogger } from "@langwatch/observability";

import { settingsUnknownToManagedServer } from "./managed-server.settings.ts";
import { mergeTreeEngineOf } from "./merge-tree-engine.ts";

const logger = createLogger("langwatch:clickhouse:migrations");

/**
 * Goose migration wrapper for ClickHouse: pre-flight validates config and
 * connectivity, bootstrap creates the Replicated database, then goose runs
 * migrations. With `CLICKHOUSE_CLUSTER` set, DDL and data replicate across nodes.
 * @see https://github.com/pressly/goose
 */

const MIGRATIONS_DIR = path.join(import.meta.dirname, "../migrations");
const VALID_DB_NAME = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

/**
 * The MergeTree setting that relaxes ClickHouse 26.0's refusal to create an
 * AggregatingMergeTree column outside the sorting key or an aggregate state.
 * Absent before 26.0 (`UNKNOWN_SETTING`), so only applied where it exists.
 */
const AGGREGATING_DIMENSION_SETTING = "allow_dimensions_outside_sorting_key";

/**
 * The last migration that runs with the setting above relaxed (merged
 * history; migration 00088 is where the affected columns gain their rule).
 * From 00087 on, such a column fails loudly instead of silently accepted.
 */
const LAST_MIGRATION_NEEDING_DIMENSION_COMPAT = 86;

/**
 * What a replay of one migration's CREATE TABLE appends so it runs as goose's
 * compat pass would: the relaxed setting through 00086 where the server
 * enforces the check, else nothing.
 */
export function dimensionCompatSettingFor({
  version,
  serverEnforces,
}: {
  version: number;
  serverEnforces: boolean;
}): string {
  return serverEnforces && version <= LAST_MIGRATION_NEEDING_DIMENSION_COMPAT
    ? `, ${AGGREGATING_DIMENSION_SETTING} = 1`
    : "";
}

/** Whether the server knows the setting, the runner's own test for "enforces the check". */
export const DIMENSION_COMPAT_PROBE = {
  query: "SELECT name FROM system.merge_tree_settings WHERE name = {setting:String}",
  params: { setting: AGGREGATING_DIMENSION_SETTING },
} as const;

/**
 * The child-process default is one megabyte and kills a verbose migration run
 * past it, which reads as a failed migration that in fact applied.
 * See specs/clickhouse/migration-output-buffer.feature.
 */
const GOOSE_OUTPUT_MAX_BYTES = 64 * 1024 * 1024;

/**
 * ENOENT means the binary is missing; ENOBUFS means goose printed past
 * {@link GOOSE_OUTPUT_MAX_BYTES} - the message points at the buffer, not
 * the schema, since it says nothing about whether migrations applied.
 */
export function messageForSpawnError(message: string): string {
  if (message.includes("ENOENT")) {
    return "Goose binary not found. Install from https://github.com/pressly/goose";
  }
  if (message.includes("ENOBUFS") || message.includes("maxBuffer")) {
    return `Goose printed more than ${GOOSE_OUTPUT_MAX_BYTES} bytes and was cut off, so this run cannot say whether the migrations applied. Re-run it, and raise GOOSE_OUTPUT_MAX_BYTES if it happens again: ${message}`;
  }
  return message;
}

export interface GooseOptions {
  connectionUrl?: string;
  database?: string; // Optional database override (takes precedence over URL path)
  /** `CLICKHOUSE_CLUSTER`, parsed by the caller; set, every engine is Replicated. */
  clusterName?: string;
  /**
   * The server is a managed service: it creates a Replicated database at a Keeper path of its own
   * and refuses one it is given, so the database is created with no engine.
   */
  managed?: boolean;
  /** The system variables goose inherits (PATH, HOME, USER, SHELL, LANG, LC_ALL, TERM). */
  childEnvironment?: Readonly<Record<string, string | undefined>>;
  migrationsDir?: string;
  verbose?: boolean;
  /** `CLICKHOUSE_MIGRATE_WAIT_SECONDS`, parsed by the caller; unset waits the default. */
  waitSeconds?: number;
  /** Stop at this goose version (`goose up-to`); unset runs `up`. */
  upTo?: number;
  /** Aborting kills goose: the upgrade lease was lost (upgrade-stuck-states-locks.feature). */
  signal?: AbortSignal;
}

export const GOOSE_INHERITED_VARIABLES = [
  "PATH",
  "HOME",
  "USER",
  "SHELL",
  "LANG",
  "LC_ALL",
  "TERM",
] as const;

export interface ClickHouseConfig {
  database: string;
  serverUrl: string; // For bootstrap (no database in path)
  databaseUrl: string; // For bootstrap with database context
  gooseConnectionString: string; // HTTP connection string for goose
  clusterName: string | undefined; // If set, enables replication with this cluster name
  managed: boolean; // If set, the server chooses the database engine's arguments
  /** Set during bootstrap: true if the 'local_primary' storage policy exists. */
  hasLocalPrimaryPolicy?: boolean;
  /**
   * Set during bootstrap: true if the server refuses an AggregatingMergeTree
   * column outside the sorting key.
   */
  requiresDimensionCompat?: boolean;
  /** Set during bootstrap on a cluster: the replicas of a shard that each goose write waits for. */
  clusterReplicas?: number;
}

/**
 * Custom error class for migration failures with phase context
 */
export class MigrationError extends Error {
  constructor(
    message: string,
    public readonly phase: "preflight" | "bootstrap" | "verify" | "migrate",
    public readonly cause?: Error,
  ) {
    super(message);
    this.name = "MigrationError";
  }
}

async function withClient<T>(
  url: string,
  fn: (client: ClickHouseClient) => Promise<T>,
  { quiet = false }: { quiet?: boolean } = {},
): Promise<T> {
  const client = createClient({
    url,
    // A quiet client leaves reporting to the caller, which logs its own line.
    ...(quiet ? { log: { level: ClickHouseLogLevel.OFF } } : {}),
  });
  try {
    return await fn(client);
  } finally {
    await client.close();
  }
}

function validateIdentifier(name: string, label: string): void {
  if (!VALID_DB_NAME.test(name)) {
    throw new MigrationError(
      `Invalid ${label}: "${name}". Must start with letter/underscore, contain only alphanumeric/underscore.`,
      "preflight",
    );
  }
}

export function parseConnectionUrl({
  connectionUrl: url,
  database: databaseOverride,
  clusterName,
  managed,
}: {
  connectionUrl?: string;
  database?: string;
  clusterName?: string;
  managed?: boolean;
}): ClickHouseConfig {
  if (!url) {
    throw new MigrationError("CLICKHOUSE_URL environment variable is not set", "preflight");
  }

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new MigrationError(`Invalid CLICKHOUSE_URL: "${url}". Must be a valid URL.`, "preflight");
  }

  // Use database override if provided, otherwise extract from URL path
  const database = databaseOverride ?? parsed.pathname.replace(/^\//, "");
  if (!database) {
    throw new MigrationError(
      "Database name must be specified in CLICKHOUSE_URL path (e.g., http://host:8123/langwatch) or via database option",
      "preflight",
    );
  }
  validateIdentifier(database, "database name");

  if (clusterName) {
    validateIdentifier(clusterName, "cluster name");
  }

  // Server URL (no database path) - for bootstrap operations
  const serverParsed = new URL(url);
  serverParsed.pathname = "/";
  const serverUrl = serverParsed.toString();

  // Database URL - for operations on specific database
  const dbParsed = new URL(url);
  dbParsed.pathname = `/${database}`;
  const databaseUrl = dbParsed.toString();

  // Goose connection string - keep HTTP protocol as the NLB only exposes port 8123
  // The clickhouse-go driver supports both http:// and clickhouse:// protocols
  const gooseParsed = new URL(url);
  gooseParsed.pathname = "/";
  gooseParsed.searchParams.set("database", database);

  // If using https, we must explicitly tell the clickhouse-go driver to use TLS
  if (gooseParsed.protocol === "https:") {
    gooseParsed.searchParams.set("secure", "true");
    // If the URL has a skip_verify parameter, pass it to goose as well
    const skipVerify = parsed.searchParams.get("skip_verify");
    if (skipVerify) {
      gooseParsed.searchParams.set("skip_verify", skipVerify);
    }
  }

  const gooseConnectionString = gooseParsed.toString();

  return {
    database,
    serverUrl,
    databaseUrl,
    gooseConnectionString,
    clusterName: clusterName || undefined,
    managed: managed ?? false,
  };
}

/**
 * The absolute goose path, found on this process's PATH. Spawned by path
 * because goose's own environment may carry no PATH, and Linux resolves a
 * bare command against the child's environment, not the parent's.
 */
function locateGoose(): string {
  const result = spawnSync("which", ["goose"], { encoding: "utf-8" });
  const located = result.status === 0 ? result.stdout.trim() : "";
  if (located === "") {
    throw new MigrationError(
      "Goose binary not found. Install from https://github.com/pressly/goose",
      "preflight",
    );
  }
  return located;
}

/** How long a migration run waits for ClickHouse to accept connections by default. */
export const DEFAULT_CLICKHOUSE_WAIT_SECONDS = 180;

const WAIT_RETRY_INTERVAL_MS = 2_000;
const WAIT_PING_TIMEOUT_MS = 5_000;
const WAIT_LOG_INTERVAL_MS = 10_000;

/**
 * Codes for a server not reachable yet, as opposed to one that answered and refused. A
 * chart-managed ClickHouse takes about a minute to boot on a fresh install, and until its
 * Service has a ready endpoint the app and workers see these.
 */
const CONNECTION_ERROR_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ECONNABORTED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ETIMEDOUT",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EPIPE",
]);

/** True when the error says the server could not be reached at all. */
export function isConnectionError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const code = "code" in error ? error.code : undefined;
  if (typeof code === "string" && CONNECTION_ERROR_CODES.has(code)) {
    return true;
  }
  // @clickhouse/client reports its own request timeout as a plain Error.
  if (/timeout error/i.test(error.message)) return true;
  // A host that resolves to several addresses fails with one error per address.
  if (error instanceof AggregateError) {
    return error.errors.some(isConnectionError);
  }
  if (error.cause !== undefined && error.cause !== error) {
    return isConnectionError(error.cause);
  }
  return false;
}

/** Code 202: ClickHouse refused the statement before running it, so a write may be sent again. */
const SERVER_BUSY = {
  codes: new Set(["202"]),
  text: /\bCode: 202\b|TOO_MANY_SIMULTANEOUS_QUERIES/i,
};
/** Also a timeout or a dropped socket: retried only for reads, as a write may still be running. */
const SERVER_TRANSIENT = {
  codes: new Set(["202", "159", "209", "210"]),
  text: /\bCode: (?:202|159|209|210)\b|TOO_MANY_SIMULTANEOUS_QUERIES|TIMEOUT_EXCEEDED|SOCKET_TIMEOUT/i,
};

function matchesServerError(error: unknown, match: typeof SERVER_BUSY): boolean {
  if (!(error instanceof Error)) return false;
  const code = "code" in error ? error.code : undefined;
  if (typeof code === "string" && match.codes.has(code)) return true;
  if (match.text.test(error.message)) return true;
  return (
    error.cause !== undefined && error.cause !== error && matchesServerError(error.cause, match)
  );
}

/** True when ClickHouse refused the statement for load (Code 202) before running it. */
export function isServerBusyError(error: unknown): boolean {
  return matchesServerError(error, SERVER_BUSY);
}

/** True for a busy server, a server-side timeout or a socket error: safe to retry for a read. */
export function isTransientServerError(error: unknown): boolean {
  return matchesServerError(error, SERVER_TRANSIENT);
}

/**
 * A one-line reason for a failed check. An AggregateError from a refused
 * dual-stack connect has an empty message, so its inner errors speak for it.
 */
function describeError(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  if (error.message) return error.message;
  if (error instanceof AggregateError && error.errors.length > 0) {
    return error.errors.map(describeError).join("; ");
  }
  const code = "code" in error ? error.code : undefined;
  return typeof code === "string" ? code : error.name;
}

/** Reads `CLICKHOUSE_MIGRATE_WAIT_SECONDS`; `0` turns the wait off. */
export function readClickHouseWaitSeconds(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === "") {
    return DEFAULT_CLICKHOUSE_WAIT_SECONDS;
  }
  const seconds = Number(raw);
  if (!Number.isFinite(seconds) || seconds < 0) {
    throw new MigrationError(
      `Invalid CLICKHOUSE_MIGRATE_WAIT_SECONDS: "${raw}". Must be a number of seconds, 0 or more.`,
      "preflight",
    );
  }
  return seconds;
}

const CREDENTIAL_QUERY_PARAMS = new Set(["user", "username", "password"]);

/**
 * The URL with its credentials removed, safe to log. ClickHouse also takes
 * `?user=` and `?password=` query params, so those go too.
 */
export function redactUrl(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.username = "";
    parsed.password = "";
    for (const key of Array.from(parsed.searchParams.keys())) {
      if (CREDENTIAL_QUERY_PARAMS.has(key.toLowerCase())) {
        parsed.searchParams.delete(key);
      }
    }
    return parsed.toString();
  } catch {
    return "<invalid url>";
  }
}

export interface WaitForClickHouseDeps {
  /** One health check. Resolves on success, rejects with the failure. */
  ping: () => Promise<void>;
  /** Where the wait is going, without credentials. */
  displayUrl: string;
  waitSeconds: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  log?: (message: string) => void;
}

/**
 * Pings until ClickHouse answers or `waitSeconds` pass. A failure to connect and
 * a busy server (Code 202 and the like) are retried, the busy one with a growing
 * backoff; any other answer, such as refused credentials, fails at once.
 */
export async function waitForClickHouseReady({
  ping,
  displayUrl,
  waitSeconds,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now = Date.now,
  log = (message) => logger.info(message),
}: WaitForClickHouseDeps): Promise<void> {
  const startedAt = now();
  const deadline = startedAt + waitSeconds * 1000;
  let lastLogAt: number | undefined;
  let busyAttempts = 0;

  for (;;) {
    // A hanging ping is abandoned after one attempt's timeout so the next
    // attempt can reach a server that came up meanwhile, and never runs much
    // past the wait. A zero wait's single attempt keeps the client's own
    // request timeout.
    const failure = await pingFailure(
      ping,
      waitSeconds > 0
        ? Math.min(WAIT_PING_TIMEOUT_MS, Math.max(deadline - now(), WAIT_RETRY_INTERVAL_MS))
        : null,
    );
    if (!failure) return;
    const current = now();
    throwUnlessRetryable({
      error: failure.error,
      isPastDeadline: current >= deadline,
      displayUrl,
      waitSeconds,
    });
    const busy = !isConnectionError(failure.error);
    busyAttempts = busy ? busyAttempts + 1 : 0;
    if (lastLogAt === undefined || current - lastLogAt >= WAIT_LOG_INTERVAL_MS) {
      const elapsed = Math.round((current - startedAt) / 1000);
      const waitingFor = busy ? "to take queries" : "to accept connections";
      log(
        `Waiting for ClickHouse at ${displayUrl} ${waitingFor} (${elapsed}s of ${waitSeconds}s): ${describeError(failure.error)}`,
      );
      lastLogAt = current;
    }
    const interval = busy ? busyBackoffMs(busyAttempts) : WAIT_RETRY_INTERVAL_MS;
    await sleep(Math.min(interval, deadline - current));
  }
}

/**
 * The ping's rejection, or null when it succeeded. Past `timeoutMs` the ping
 * counts as a timed-out connection, which the caller retries or reports.
 */
async function pingFailure(
  ping: () => Promise<void>,
  timeoutMs: number | null,
): Promise<{ error: unknown } | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const attempt = ping();
    if (timeoutMs === null) {
      await attempt;
    } else {
      // A late rejection from the abandoned ping must not go unhandled.
      attempt.catch(() => undefined);
      await Promise.race([
        attempt,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () =>
              reject(
                Object.assign(new Error(`no answer within ${Math.ceil(timeoutMs / 1000)}s`), {
                  code: "ETIMEDOUT",
                }),
              ),
            timeoutMs,
          );
          timer.unref?.();
        }),
      ]);
    }
    return null;
  } catch (error) {
    return { error };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Throws the preflight failure unless the error is worth another attempt. */
function throwUnlessRetryable({
  error,
  isPastDeadline,
  displayUrl,
  waitSeconds,
}: {
  error: unknown;
  isPastDeadline: boolean;
  displayUrl: string;
  waitSeconds: number;
}): void {
  const reason = describeError(error);
  const cause = error instanceof Error ? error : undefined;
  const busy = !isConnectionError(error) && isTransientServerError(error);
  if (!isConnectionError(error) && !busy) {
    throw new MigrationError(
      `ClickHouse at ${displayUrl} failed the connection check: ${reason}`,
      "preflight",
      cause,
    );
  }
  if (!isPastDeadline) return;
  if (busy) {
    throw new MigrationError(
      `ClickHouse at ${displayUrl} stayed too busy to answer for ${waitSeconds}s (CLICKHOUSE_MIGRATE_WAIT_SECONDS): ${reason}. ${BUSY_NEXT_STEP}`,
      "preflight",
      cause,
    );
  }
  const waited =
    waitSeconds > 0 ? ` after waiting ${waitSeconds}s (CLICKHOUSE_MIGRATE_WAIT_SECONDS)` : "";
  throw new MigrationError(
    `Cannot connect to ClickHouse at ${displayUrl}${waited}: ${reason}`,
    "preflight",
    cause,
  );
}

/**
 * Waits for the server behind `config` to accept connections. The ping runs a SELECT so the
 * credentials are checked too, which bare `/ping` does not; `ping()` reports failure in its
 * result, so that is turned back into a rejection here.
 */
async function waitForServer(config: ClickHouseConfig, waitSeconds: number): Promise<void> {
  await withClient(
    config.serverUrl,
    (client) =>
      waitForClickHouseReady({
        displayUrl: redactUrl(config.serverUrl),
        waitSeconds,
        ping: async () => {
          const result = await client.ping({ select: true });
          if (!result.success) throw result.error;
        },
      }),
    { quiet: true },
  );
  logger.debug("ClickHouse connectivity check passed");
}

/**
 * Waits for the ClickHouse at `connectionUrl` to accept connections. Does
 * nothing when no URL is configured, the same as {@link runMigrations}.
 */
export async function waitForClickHouse(
  options: Pick<GooseOptions, "connectionUrl" | "database" | "waitSeconds">,
): Promise<void> {
  if (!options.connectionUrl) return;
  await waitForServer(
    parseConnectionUrl(options),
    options.waitSeconds ?? DEFAULT_CLICKHOUSE_WAIT_SECONDS,
  );
}

async function preflight(config: ClickHouseConfig, options: GooseOptions): Promise<void> {
  logger.debug("Running pre-flight checks...");

  locateGoose();

  await waitForServer(config, options.waitSeconds ?? DEFAULT_CLICKHOUSE_WAIT_SECONDS);

  logger.debug("Pre-flight checks passed");
}

interface DatabaseInfo {
  engine: string;
}

/** Why a cluster's database is refused for its engine; undefined where the engine is right. */
export function databaseEngineRefusalOf({
  config: { database, clusterName, managed },
  engine,
}: {
  config: Pick<ClickHouseConfig, "database" | "clusterName" | "managed">;
  engine: string;
}): string | undefined {
  if (!clusterName || engine.startsWith("Replicated")) return undefined;
  if (managed) {
    return `The managed ClickHouse gave database "${database}" the engine "${engine}", and LangWatch needs a Replicated one there. Create the database as Replicated through the service, or drop it: DROP DATABASE ${database}`;
  }
  return `Database "${database}" exists with engine "${engine}", but CLICKHOUSE_CLUSTER is set which requires Replicated engine. Manual intervention required: DROP DATABASE ${database}`;
}

async function verifyDatabaseEngine(
  client: ClickHouseClient,
  config: Pick<ClickHouseConfig, "database" | "clusterName" | "managed">,
): Promise<void> {
  const { database, clusterName } = config;
  const result = await client.query({
    query: `SELECT engine FROM system.databases WHERE name = {database:String}`,
    query_params: { database },
    format: "JSONEachRow",
  });

  const rows = (await result.json()) as DatabaseInfo[];

  const firstRow = rows[0];
  if (!firstRow) return;

  const actualEngine = firstRow.engine;

  const refusal = databaseEngineRefusalOf({ config, engine: actualEngine });
  if (refusal !== undefined) throw new MigrationError(refusal, "verify");

  // Warn if DB is replicated but env var not set (works but may be misconfigured)
  if (!clusterName && actualEngine.startsWith("Replicated")) {
    logger.warn(
      { database, actualEngine },
      "Database is Replicated but CLICKHOUSE_CLUSTER is not set",
    );
  }

  logger.debug({ database, engine: actualEngine }, "Database engine verified");
}

async function verifyManagedServerSettings(
  client: ClickHouseClient,
  { managed }: Pick<ClickHouseConfig, "managed">,
): Promise<void> {
  if (!managed) return;
  const unknown = await settingsUnknownToManagedServer({ client });
  if (unknown.length === 0) return;
  throw new MigrationError(
    `The managed ClickHouse does not know ${unknown.join(", ")}, which LangWatch names on every statement there. Upgrade it to ClickHouse 26.3.11 or newer (26.4.3 on the 26.4 line)`,
    "preflight",
  );
}

/** The engine clause a self-run cluster's database is created with; none anywhere else. */
export function databaseEngineClauseOf({
  config,
}: {
  config: Pick<ClickHouseConfig, "database" | "clusterName" | "managed">;
}): string {
  if (!config.clusterName || config.managed) return "";
  return `ENGINE = Replicated('/clickhouse/databases/${config.database}', '{shard}', '{replica}')`;
}

async function executeBootstrapSQL(
  client: ClickHouseClient,
  sql: string,
  verbose?: boolean,
): Promise<void> {
  if (verbose) {
    logger.debug({ sql }, "Executing bootstrap SQL");
  }
  await client.command({ query: sql });
}

/**
 * The settings every write to goose's version table carries. On a cluster it waits for every
 * replica (insert_quorum), so a read through a round-robin balancer on any replica sees it and
 * goose never reruns a migration. Single node: none (replicated-migration-versions.feature).
 */
export function gooseVersionWriteSettings({
  config,
}: {
  config: Pick<ClickHouseConfig, "clusterName" | "clusterReplicas">;
}): { insert_quorum?: string } {
  if (!config.clusterName || config.clusterReplicas === undefined) return {};
  return { insert_quorum: String(config.clusterReplicas) };
}

/** goose's connection string; on a cluster it carries the write settings as driver settings. */
export function gooseConnectionStringFor({ config }: { config: ClickHouseConfig }): string {
  const settings = Object.entries(gooseVersionWriteSettings({ config }));
  if (settings.length === 0) return config.gooseConnectionString;
  const url = new URL(config.gooseConnectionString);
  for (const [name, value] of settings) url.searchParams.set(name, value);
  return url.toString();
}

/**
 * On a cluster, catches every replica up on goose's version table before goose reads it: rows an
 * earlier run wrote without a quorum, or whose quorum timed out. ON CLUSTER runs it on each
 * replica, whichever one the balancer picked; one that cannot catch up fails the run.
 */
export function gooseVersionSyncStatement({
  config,
}: {
  config: Pick<ClickHouseConfig, "clusterName" | "database">;
}): string | null {
  if (!config.clusterName) return null;
  return `SYSTEM SYNC REPLICA ON CLUSTER ${config.clusterName} ${config.database}.goose_db_version LIGHTWEIGHT`;
}

/**
 * The most replicas any shard of the cluster has. A Replicated database also lists a cluster under
 * its own name (rows with database_shard_name set), so a same-named one counted each replica twice;
 * the server's configured rows win, and the database's count only when it is the sole definition.
 */
const CLUSTER_REPLICAS_QUERY = `SELECT toUInt32(if(countIf(database_shard_name = '') > 0,
    countIf(database_shard_name = ''), count())) AS replicas FROM system.clusters
  WHERE cluster = {cluster:String} GROUP BY shard_num ORDER BY replicas DESC LIMIT 1`;

async function readClusterReplicas({
  client,
  clusterName,
}: {
  client: ClickHouseClient;
  clusterName: string;
}): Promise<number> {
  const result = await client.query({
    query: CLUSTER_REPLICAS_QUERY,
    query_params: { cluster: clusterName },
    format: "JSONEachRow",
  });
  const replicas = Number((await result.json<{ replicas: number | string }>())[0]?.replicas ?? 0);
  if (replicas < 1) {
    throw new MigrationError(
      `The ClickHouse cluster is "${clusterName}", but system.clusters defines no replicas for it.`,
      "bootstrap",
    );
  }
  return replicas;
}

export interface RetryWhileReplicasMissingDeps<T> {
  /** One attempt: a goose pass or a write that waits for every replica. */
  run: () => Promise<T>;
  waitSeconds: number;
  /** The phase a failure past `waitSeconds` reports. */
  phase: MigrationError["phase"];
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  log?: (message: string) => void;
  /** Stops the retries: no new attempt starts once it aborts, such as when the lease is lost. */
  signal?: AbortSignal | undefined;
}

const TOO_FEW_REPLICAS =
  /Number of alive replicas \((\d+)\) is less than requested quorum \((\d+)(?:\/(\d+))?\)/;
const REPLICA_RETRY_MAX_MS = 10_000;

const BUSY_NEXT_STEP =
  "Lower the query load on ClickHouse or raise CLICKHOUSE_MIGRATE_WAIT_SECONDS, then run the upgrade again.";

/** Doubling from two seconds, at most ten: the wait before attempt `attempt + 1`. */
function busyBackoffMs(attempt: number): number {
  return Math.min(WAIT_RETRY_INTERVAL_MS * 2 ** (attempt - 1), REPLICA_RETRY_MAX_MS);
}

/** What a TOO_FEW_LIVE_REPLICAS (Code 285) refusal says about the replicas, else null. */
export function describeTooFewReplicas(error: unknown): string | null {
  const message = error instanceof Error ? error.message : String(error);
  const match = TOO_FEW_REPLICAS.exec(message);
  if (match) {
    const [alive, required] = [Number(match[1]), Number(match[2])];
    return `${alive} of ${required} replicas are alive, ${required - alive} missing`;
  }
  return /TOO_FEW_LIVE_REPLICAS|Code: 285\b/.test(message)
    ? "too few replicas are alive (counts unknown)"
    : null;
}

/** The wait before the next attempt, or a throw when `error` is not retried or the wait is up. */
function retryWaitOrThrow({
  error,
  attempt,
  startedAt,
  current,
  waitSeconds,
  phase,
  log,
}: {
  error: unknown;
  attempt: number;
  startedAt: number;
  current: number;
  waitSeconds: number;
  phase: MigrationError["phase"];
  log: (message: string) => void;
}): number {
  const counts = describeTooFewReplicas(error);
  if (counts === null && !isServerBusyError(error)) throw error;
  const deadline = startedAt + waitSeconds * 1000;
  if (current >= deadline) {
    throw new MigrationError(
      counts === null
        ? `ClickHouse stayed too busy to run the migrations for ${waitSeconds}s (CLICKHOUSE_MIGRATE_WAIT_SECONDS): ${describeError(error)}. ${BUSY_NEXT_STEP}`
        : `ClickHouse refused a write that waits for every replica after waiting ${waitSeconds}s (CLICKHOUSE_MIGRATE_WAIT_SECONDS): ${counts}`,
      phase,
      error instanceof Error ? error : undefined,
    );
  }
  const waitMs = Math.min(busyBackoffMs(attempt), deadline - current);
  const elapsed = Math.round((current - startedAt) / 1000);
  const refusal =
    counts === null
      ? "ClickHouse was too busy to run a migration statement"
      : `ClickHouse refused a write that waits for every replica (${counts})`;
  log(`${refusal}; retrying in ${Math.round(waitMs / 1000)}s (${elapsed}s of ${waitSeconds}s)`);
  return waitMs;
}

/**
 * Runs `run` again while ClickHouse refuses a write for a replica still starting or is too busy
 * to take it (Code 202 and the like); goose skips the versions it already applied. Past
 * `waitSeconds` fails naming the refusal; any other failure is thrown.
 */
export async function retryWhileReplicasMissing<T>({
  run,
  waitSeconds,
  phase,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now = Date.now,
  log = (message) => logger.info(message),
  signal,
}: RetryWhileReplicasMissingDeps<T>): Promise<T> {
  const startedAt = now();
  for (let attempt = 1; ; attempt++) {
    signal?.throwIfAborted();
    try {
      return await run();
    } catch (error) {
      const current = now();
      await sleep(
        retryWaitOrThrow({ error, attempt, startedAt, current, waitSeconds, phase, log }),
      );
    }
  }
}

/** On a cluster: counts the replicas goose's writes wait for and catches each one up. */
async function syncClusterVersionTable({
  client,
  config,
  verbose,
}: {
  client: ClickHouseClient;
  config: ClickHouseConfig;
  verbose: boolean | undefined;
}): Promise<void> {
  const sync = gooseVersionSyncStatement({ config });
  if (!config.clusterName || !sync) return;
  config.clusterReplicas = await readClusterReplicas({ client, clusterName: config.clusterName });
  if (verbose) logger.debug({ sql: sync }, "Executing bootstrap SQL");
  // An ON CLUSTER timeout arrives after the 200; waiting for the end puts it in the status.
  await client.command({ query: sync, clickhouse_settings: { wait_end_of_query: 1 } });
}

/**
 * Inserts the version 0 row when the table is empty (atomic, no TOCTOU race): goose needs one row
 * to find its starting version, else it reports "no next version found".
 */
async function insertInitialVersion({
  client,
  config,
  verbose,
}: {
  client: ClickHouseClient;
  config: ClickHouseConfig;
  verbose: boolean | undefined;
}): Promise<void> {
  const sql = `INSERT INTO ${config.database}.goose_db_version (version_id, is_applied)
       SELECT 0, 1
       WHERE NOT EXISTS (SELECT 1 FROM ${config.database}.goose_db_version LIMIT 1)`;
  if (verbose) logger.debug({ sql }, "Executing bootstrap SQL");
  await client.command({ query: sql, clickhouse_settings: gooseVersionWriteSettings({ config }) });
}

// Must run BEFORE goose so goose_db_version is created with correct engine for replication
async function bootstrapDatabase({
  config,
  verbose,
  waitLeftSeconds,
  signal,
}: {
  config: ClickHouseConfig;
  verbose: boolean | undefined;
  /** The wait left on the run's one bootstrap deadline, read when the replica retry starts. */
  waitLeftSeconds: () => number;
  signal: AbortSignal | undefined;
}): Promise<void> {
  logger.debug(
    { database: config.database, clusterName: config.clusterName },
    "Bootstrapping ClickHouse database",
  );

  // Use a single client for all bootstrap operations to ensure we hit the same node
  // (NLB can route each connection to a different node, causing issues with Replicated DBs)
  await withClient(config.serverUrl, async (client) => {
    await verifyManagedServerSettings(client, config);
    await verifyDatabaseEngine(client, config);

    // Create database with appropriate engine
    // For replicated setup, use ON CLUSTER to ensure all nodes register the database
    const databaseEngine = databaseEngineClauseOf({ config });
    const onCluster =
      config.clusterName && !config.managed ? `ON CLUSTER ${config.clusterName}` : "";

    await executeBootstrapSQL(
      client,
      `CREATE DATABASE IF NOT EXISTS ${config.database} ${onCluster} ${databaseEngine}`,
      verbose,
    );

    // Verify database was created (Replicated databases require Keeper)
    const dbResult = await client.query({
      query: `SELECT 1 FROM system.databases WHERE name = {database:String}`,
      query_params: { database: config.database },
      format: "JSONEachRow",
    });
    const dbRows = await dbResult.json();

    if (dbRows.length === 0) {
      throw new MigrationError(
        config.clusterName
          ? `Failed to create Replicated database "${config.database}". ClickHouse Keeper may not be configured. Either configure Keeper or unset CLICKHOUSE_CLUSTER for local development.`
          : `Failed to create database "${config.database}".`,
        "bootstrap",
      );
    }

    // The service chooses the engine itself: a plain one would keep each table on one node.
    if (config.managed) await verifyDatabaseEngine(client, config);

    // Pre-creates goose_db_version to avoid a race when workers start
    // simultaneously; schema must match goose's own table. For Replicated
    // databases, DDL auto-replicates but data replication needs ReplicatedMergeTree.
    const engine = config.clusterName ? "ReplicatedMergeTree()" : "MergeTree()";
    await executeBootstrapSQL(
      client,
      `CREATE TABLE IF NOT EXISTS ${config.database}.goose_db_version (
        version_id Int64,
        is_applied UInt8,
        date Date DEFAULT now(),
        tstamp DateTime DEFAULT now()
      ) ENGINE = ${engine}
      ORDER BY date
      SETTINGS index_granularity = 8192`,
      verbose,
    );

    await syncClusterVersionTable({ client, config, verbose });
    await retryWhileReplicasMissing({
      run: () => insertInitialVersion({ client, config, verbose }),
      waitSeconds: waitLeftSeconds(),
      phase: "bootstrap",
      signal,
    });
  });

  // Check if 'local_primary' storage policy exists on this CH instance.
  // Production CH has it (configured via k8s statefulset XML config).
  // Local dev / bare CH instances don't — migrations use 'default' policy instead.
  await withClient(config.databaseUrl, async (client) => {
    const result = await client.query({
      query: `SELECT policy_name FROM system.storage_policies WHERE policy_name = 'local_primary'`,
      format: "JSONEachRow",
    });
    const rows = await result.json();
    config.hasLocalPrimaryPolicy = rows.length > 0;
    if (!config.hasLocalPrimaryPolicy) {
      logger.debug(
        "Storage policy 'local_primary' not found — migrations will use 'default' policy",
      );
    }
  });

  // Four rollups were created before 00088 with a column outside the sorting
  // key/aggregate state; a new install still replays that merged history. The
  // setting's presence — not a version number — says whether the server enforces this.
  await withClient(config.databaseUrl, async (client) => {
    const result = await client.query({
      query: DIMENSION_COMPAT_PROBE.query,
      query_params: DIMENSION_COMPAT_PROBE.params,
      format: "JSONEachRow",
    });
    config.requiresDimensionCompat = (await result.json()).length > 0;
  });

  logger.debug("Bootstrap completed");
}

function buildMigrationEnvVars({
  config,
  childEnvironment = {},
  allowDimensionsOutsideSortingKey = false,
}: {
  config: ClickHouseConfig;
  childEnvironment?: Readonly<Record<string, string | undefined>>;
  /**
   * Append the compatibility setting to every CREATE TABLE. Only the phase
   * that replays migrations up to LAST_MIGRATION_NEEDING_DIMENSION_COMPAT
   * asks for this, and only when the server enforces the check.
   */
  allowDimensionsOutsideSortingKey?: boolean;
}): NodeJS.ProcessEnv {
  // In Replicated databases, use empty args - the DB handles replication automatically
  const vars: Record<string, string | undefined> = {
    ...Object.fromEntries(GOOSE_INHERITED_VARIABLES.map((name) => [name, childEnvironment[name]])),

    // ClickHouse vars
    CLICKHOUSE_DATABASE: config.database,
    CLICKHOUSE_DATABASE_ENGINE: databaseEngineClauseOf({ config }),
    CLICKHOUSE_ENGINE_MERGETREE: mergeTreeEngineOf({ replicated: Boolean(config.clusterName) }),
    CLICKHOUSE_ENGINE_REPLACING_PREFIX: config.clusterName
      ? "ReplicatedReplacingMergeTree("
      : "ReplacingMergeTree(",
    CLICKHOUSE_ENGINE_AGGREGATING: config.clusterName
      ? "ReplicatedAggregatingMergeTree()"
      : "AggregatingMergeTree()",
    CLICKHOUSE_ENGINE_VERSIONED_COLLAPSING_PREFIX: config.clusterName
      ? "ReplicatedVersionedCollapsingMergeTree("
      : "VersionedCollapsingMergeTree(",
    // "1" when table data must go through Replicated engines to reach every
    // replica. Migrations use this to gate statements that are only correct
    // when a single node holds the complete dataset (e.g. carrying rows over
    // from a plain-engine table, whose content is per-replica when clustered).
    CLICKHOUSE_IS_REPLICATED: config.clusterName ? "1" : "0",

    // Settings appended to every CREATE TABLE, after index_granularity:
    // storage policy ('local_primary' if available, else default), plus the
    // compatibility setting, riding the one substitution common to every CREATE TABLE.
    CLICKHOUSE_STORAGE_POLICY_SETTING: [
      config.hasLocalPrimaryPolicy ? ", storage_policy = 'local_primary'" : "",
      allowDimensionsOutsideSortingKey ? `, ${AGGREGATING_DIMENSION_SETTING} = 1` : "",
    ].join(""),
  };

  // Filter out undefined values
  return Object.fromEntries(
    Object.entries(vars).filter(([, v]) => v !== undefined),
  ) as NodeJS.ProcessEnv;
}

function logConfig(config: ClickHouseConfig): void {
  logger.debug(
    {
      database: config.database,
      clusterName: config.clusterName,
    },
    "ClickHouse migration configuration",
  );
}

/**
 * The migration versions goose reports as applied, read from its own output.
 * It prints one `OK   00042_name.sql` line per migration run and nothing when
 * there's nothing to run, so an empty answer here is a no-op boot, not an error.
 */
export function appliedMigrationVersions(output: string): readonly string[] {
  return [...output.matchAll(/^OK\s+(\d+)[^\n]*$/gm)].map((match) => match[1]!);
}

/** Async, so the upgrade lease heartbeat keeps renewing while goose runs. */
function runGoose({
  args,
  env,
  signal,
}: {
  args: string[];
  env: NodeJS.ProcessEnv;
  signal: AbortSignal | undefined;
}): Promise<{ status: number | null; stdout: string; stderr: string; error?: Error }> {
  return new Promise((resolve) => {
    execFile(
      locateGoose(),
      args,
      { encoding: "utf-8", env, maxBuffer: GOOSE_OUTPUT_MAX_BYTES, signal },
      (error, stdout, stderr) => {
        if (!error) resolve({ status: 0, stdout, stderr });
        else if (typeof error.code === "number") resolve({ status: error.code, stdout, stderr });
        else resolve({ status: null, stdout, stderr, error });
      },
    );
  });
}

async function executeGoose({
  command,
  config,
  options = {},
  allowDimensionsOutsideSortingKey = false,
}: {
  /** The goose command and its arguments, e.g. ["up"] or ["up-to", "86"]. */
  command: string[];
  config: ClickHouseConfig;
  options?: GooseOptions;
  allowDimensionsOutsideSortingKey?: boolean;
}): Promise<string> {
  const migrationsDir = options.migrationsDir ?? MIGRATIONS_DIR;
  const envVars = buildMigrationEnvVars({
    config,
    childEnvironment: options.childEnvironment,
    allowDimensionsOutsideSortingKey,
  });

  if (options.verbose) {
    logConfig(config);
    logger.debug({ migrationsDir }, "Goose migrations directory");
    // Log connection string with password masked
    const maskedConnStr = gooseConnectionStringFor({ config }).replace(/:([^:@]+)@/, ":***@");
    logger.debug({ connectionString: maskedConnStr }, "Goose connection string");
  }

  const args = [
    "-dir",
    migrationsDir,
    "-table",
    `${config.database}.goose_db_version`,
    "clickhouse",
    gooseConnectionStringFor({ config }),
    ...command,
  ];

  if (options.verbose) {
    args.unshift("-v");
  }

  const result = await runGoose({ args, env: envVars, signal: options.signal });

  if (result.error) {
    const message = messageForSpawnError(result.error.message);
    throw new MigrationError(`Goose migration failed: ${message}`, "migrate");
  }

  const output = [result.stderr, result.stdout].filter(Boolean).join("\n");

  // A run that changed the schema is news; the plumbing behind an idle one is
  // not, and printing it on every boot is what buried the line that mattered.
  const applied = appliedMigrationVersions(output);
  if (applied.length > 0) {
    logger.info({ applied: applied.length, versions: applied }, "Applied ClickHouse migrations");
  } else {
    logger.debug({ gooseOutput: output, exitCode: result.status }, "Goose output");
  }

  if (result.status !== 0) {
    // "no next version found" means all migrations are already applied - not an error
    if (output.includes("no next version found")) {
      logger.info("All migrations are already applied");
      return output;
    }
    if (output.includes("no migrations to run")) {
      logger.info("All migrations are already applied");
      return output;
    }

    throw new MigrationError(`Goose migration failed:\n${output || "Unknown error"}`, "migrate");
  }

  return result.stdout ?? "";
}

/**
 * The goose passes `migrateUp` runs: the dimension-compat replay when the
 * server needs it, then the final pass. Without `upTo` that is `up-to 86`
 * and `up`, exactly as before; with it, neither pass goes past `upTo`.
 */
export function goosePasses({
  requiresDimensionCompat,
  upTo,
}: {
  requiresDimensionCompat: boolean;
  upTo: number | undefined;
}): { command: string[]; allowDimensionsOutsideSortingKey: boolean }[] {
  const compatThrough =
    upTo === undefined
      ? LAST_MIGRATION_NEEDING_DIMENSION_COMPAT
      : Math.min(LAST_MIGRATION_NEEDING_DIMENSION_COMPAT, upTo);
  return [
    ...(requiresDimensionCompat
      ? [{ command: ["up-to", String(compatThrough)], allowDimensionsOutsideSortingKey: true }]
      : []),
    {
      command: upTo === undefined ? ["up"] : ["up-to", String(upTo)],
      allowDimensionsOutsideSortingKey: false,
    },
  ];
}

export async function migrateUp(options: GooseOptions = {}): Promise<string> {
  const config = parseConnectionUrl(options);

  logger.debug("Running ClickHouse migrations...");

  // Pre-flight checks
  await preflight(config, options);

  // Bootstrap creates the database and goose_db_version table with correct engines
  const waitSeconds = options.waitSeconds ?? DEFAULT_CLICKHOUSE_WAIT_SECONDS;
  const bootstrapStartedAt = globalThis.performance.now();
  // Each attempt's own replica wait gets only what is left, so one deadline bounds them all.
  const waitLeftSeconds = () =>
    Math.max(0, waitSeconds - (globalThis.performance.now() - bootstrapStartedAt) / 1000);
  await retryWhileReplicasMissing({
    run: () =>
      bootstrapDatabase({
        config,
        verbose: options.verbose,
        waitLeftSeconds,
        signal: options.signal,
      }),
    waitSeconds,
    phase: "bootstrap",
    signal: options.signal,
  });

  // On a server that enforces the AggregatingMergeTree dimension check, the
  // merged history runs first with the compatibility setting relaxed.
  if (config.requiresDimensionCompat) {
    logger.debug(
      { throughVersion: LAST_MIGRATION_NEEDING_DIMENSION_COMPAT },
      `This ClickHouse enforces ${AGGREGATING_DIMENSION_SETTING}; replaying the migrations that predate 00087 with it relaxed`,
    );
  }
  let result = "";
  for (const pass of goosePasses({
    requiresDimensionCompat: config.requiresDimensionCompat === true,
    upTo: options.upTo,
  })) {
    result = await retryWhileReplicasMissing({
      run: () =>
        executeGoose({
          command: pass.command,
          config,
          options,
          allowDimensionsOutsideSortingKey: pass.allowDimensionsOutsideSortingKey,
        }),
      waitSeconds: options.waitSeconds ?? DEFAULT_CLICKHOUSE_WAIT_SECONDS,
      phase: "migrate",
      signal: options.signal,
    });
  }
  logger.info("ClickHouse migrations completed.");
  return result;
}

export async function migrateDown(options: GooseOptions = {}): Promise<string> {
  const config = parseConnectionUrl(options);

  logger.info("Rolling back last ClickHouse migration...");

  // Pre-flight checks (skip bootstrap for down migration)
  await preflight(config, options);

  const result = await executeGoose({ command: ["down"], config, options });
  logger.info("ClickHouse migration rollback completed.");
  return result;
}

export async function migrateReset(options: GooseOptions = {}): Promise<string> {
  const config = parseConnectionUrl(options);

  logger.info("Resetting all ClickHouse migrations...");

  // Pre-flight checks (skip bootstrap for reset)
  await preflight(config, options);

  const result = await executeGoose({ command: ["reset"], config, options });
  logger.info("ClickHouse migrations reset completed.");
  return result;
}

export async function getMigrateVersion(options: GooseOptions = {}): Promise<string> {
  const config = parseConnectionUrl(options);
  return executeGoose({ command: ["version"], config, options });
}

export async function getMigrateStatus(options: GooseOptions = {}): Promise<string> {
  const config = parseConnectionUrl(options);
  return executeGoose({ command: ["status"], config, options });
}

export async function runMigrations(options: GooseOptions = {}): Promise<void> {
  const connectionUrlStr = options.connectionUrl;
  if (!connectionUrlStr) {
    logger.info("CLICKHOUSE_URL not configured, skipping ClickHouse migrations.");
    return;
  }

  try {
    await migrateUp({
      ...options,
      connectionUrl: connectionUrlStr,
    });
  } catch (error) {
    if (error instanceof MigrationError) {
      logger.error(
        { phase: error.phase, cause: error.cause?.message },
        `ClickHouse migration failed in ${error.phase} phase: ${error.message}`,
      );
    } else {
      logger.error({ error }, "Failed to run ClickHouse migrations");
    }
    throw error;
  }
}
