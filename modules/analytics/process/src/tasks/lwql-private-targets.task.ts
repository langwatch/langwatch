/**
 * Provisions LangWatchQL on each organisation's own ClickHouse. The route URL's admin only opens
 * the connection and is never altered; a per-organisation reader owns the profile, grants and row
 * policies, and is what the routed executor signs in as.
 * @see specs/lwql/api.feature
 */
import type { ClickHouseServerKind } from "@langwatch/clickhouse-client";
import { createLogger } from "@langwatch/observability";

import {
  LWQL_PROJECT_KEYS_VIEW,
  lwqlPrivateLoginRole,
} from "../features/provisioning/rules/lwql-scoped-view.rules.ts";
import type { LwqlPushedKeyMapTable } from "../features/provisioning/services/langwatch-ql-key-map-statements.service.ts";
import { LwqlManagedPostgresLoginError } from "../features/provisioning/services/langwatch-ql-managed-postgres-login.service.ts";
import {
  LangWatchQLSelfProvisioningService,
  LwqlPrivateCollectionAbsentError,
} from "../features/provisioning/services/langwatch-ql-self-provisioning.service.ts";
import { ClickHouseLangWatchQLProvisioningRepository } from "../repositories/clickhouse/clickhouse.langwatch-ql-provisioning.repository.ts";
import type {
  LangWatchQLProvisioningRepository,
  LwqlPostgresCredentials,
} from "../repositories/langwatch-ql-provisioning.repository.ts";
import { clickHouseErrorSummary } from "../rules/langwatch-ql-config-store.rules.ts";
import { clickHouseLiteral } from "../rules/langwatch-ql-sql-literal.rules.ts";
import { LWQL_LOCAL_KEY_MAP_TABLE } from "../rules/lwql-local-key-map.rules.ts";
import { privateTenantSettingOf } from "../rules/lwql-managed-server.rules.ts";
import {
  keyMapModeOf,
  LWQL_PRIVATE_KEY_MAP_ENV_PREFIX,
  type LwqlKeyMapMode,
  type LwqlPrivateKeyMapModes,
} from "../rules/lwql-private-key-map-mode.rules.ts";
import { unguardedTables } from "../rules/lwql-private-policies.rules.ts";
import {
  isSentInClear,
  type LwqlPrivatePostgresLoginResult,
  type LwqlPrivatePostgresLogins,
  privatePostgresLoginOf,
  privatePostgresUrlVariableOf,
} from "../rules/lwql-private-postgres-url.rules.ts";
import {
  type LwqlPrivateReader,
  type LwqlPrivateReaderName,
  type LwqlPrivateReaderPasswords,
  type LwqlPrivateReaderResolution,
  resolvePrivateReader,
} from "../rules/lwql-private-reader.rules.ts";
import {
  type LwqlServerAddress,
  readPrivateRoute,
  readServerAddress,
} from "../rules/lwql-private-route.rules.ts";
import type { LangWatchQLNames } from "../services/langwatch-ql-access-model.service.ts";
import { LwqlManagedServerOtherReaderError } from "../services/langwatch-ql-managed-reader.service.ts";
import { LwqlManagedServerUnprovenError } from "../services/langwatch-ql-managed-server-guard.service.ts";
import { LangWatchQLSqlModeClusterGuardService } from "../services/langwatch-ql-sql-mode-cluster-guard.service.ts";
import { LangWatchQLSqlTextService } from "../services/langwatch-ql-sql-text.service.ts";
import type { LwqlConvergencePlan } from "./lwql-provision.task.ts";

const logger = createLogger("langwatch:task:lwql-private-targets");
const selfProvisioning = LangWatchQLSelfProvisioningService.create();
const sqlText = LangWatchQLSqlTextService.create();
const clusterGuard = LangWatchQLSqlModeClusterGuardService.create();

/** The one access store rendered mode owns; a reader held in any other is never updated. */
const RENDERED_ACCESS_STORAGE = "users_xml";

/** A rendered private server still holding the reader an earlier sql-mode upgrade created. */
export class LwqlPrivateStaleSqlReaderError extends Error {
  readonly reader: string;
  readonly storage: string;

  constructor({ reader, storage }: { reader: string; storage: string }) {
    super(`the reader ${reader} is held in the SQL access store ${storage}`);
    this.name = "LwqlPrivateStaleSqlReaderError";
    this.reader = reader;
    this.storage = storage;
  }
}

/** A rendered private server of several hosts whose plain CREATE would reach one of them. */
export class LwqlPrivateDatabaseNotReplicatedError extends Error {
  readonly database: string;
  readonly engine: string;
  readonly hostCount: number;

  constructor({
    database,
    engine,
    hostCount,
  }: {
    database: string;
    engine: string;
    hostCount: number;
  }) {
    super(`the database ${database} on ${hostCount} hosts uses the ${engine} engine`);
    this.name = "LwqlPrivateDatabaseNotReplicatedError";
    this.database = database;
    this.engine = engine;
    this.hostCount = hostCount;
  }
}

/**
 * A private server whose `system.replicas` reports more replicas than its widest cluster
 * reaches, so no read through that cluster proves the collection on each replica.
 */
export class LwqlPrivateReplicasUnreachableError extends Error {
  readonly replicaCount: number;
  readonly reached: number;

  constructor({ replicaCount, reached }: { replicaCount: number; reached: number }) {
    super(
      `the server reports ${replicaCount} replicas but its widest cluster reaches ${reached} ` +
        "hosts, so the collection cannot be read on each",
    );
    this.name = "LwqlPrivateReplicasUnreachableError";
    this.replicaCount = replicaCount;
    this.reached = reached;
  }
}

type RowReader = Pick<LangWatchQLProvisioningRepository, "queryRows">;

/** Every access store holding the reader, from `system.users`; none while the server lacks it. */
export async function findReaderStorages({
  repository,
  reader,
}: {
  repository: RowReader;
  reader: string;
}): Promise<string[]> {
  const name = sqlText.assertIdentifier(reader, "reader");
  const rows = await repository.queryRows(
    `SELECT storage FROM system.users WHERE name = ${clickHouseLiteral(name)}`,
  );
  // An unreadable storage counts as foreign, so the stale check fails closed.
  return rows.map((row) => (typeof row.storage === "string" ? row.storage : "unknown"));
}
/**
 * Rendered mode writes no access entity and no `ON CLUSTER`: a reader a sql-mode upgrade created
 * is never updated, and a plain CREATE reaches one host unless the database is Replicated. Either
 * leaves the server unconverged, before any statement runs.
 */
export async function assertRenderedPrivateServer({
  repository,
  names,
}: {
  repository: RowReader;
  names: LangWatchQLNames;
}): Promise<void> {
  const reader = names.restrictedUser;
  const foreign = (await findReaderStorages({ repository, reader })).filter(
    (storage) => storage !== RENDERED_ACCESS_STORAGE,
  );
  if (foreign.length > 0) {
    throw new LwqlPrivateStaleSqlReaderError({ reader, storage: foreign.join(", ") });
  }
  const query = (sql: string) => repository.queryRows(sql);
  const hostCount = Math.max(
    await clusterGuard.maxOwnClusterHostCount(query),
    await clusterGuard.maxReplicaHostCount(query),
  );
  if (hostCount <= 1) return;
  const database = sqlText.assertIdentifier(names.database, "database");
  const engine = (await findDatabaseEngine({ repository, database })) ?? "absent";
  if (engine !== "Replicated") {
    throw new LwqlPrivateDatabaseNotReplicatedError({ database, engine, hostCount });
  }
}

/** The database's `system.databases.engine`; undefined where the server has no such database. */
async function findDatabaseEngine({
  repository,
  database,
}: {
  repository: RowReader;
  database: string;
}): Promise<string | undefined> {
  const name = sqlText.assertIdentifier(database, "database");
  const [row] = await repository.queryRows(
    `SELECT engine FROM system.databases WHERE name = ${clickHouseLiteral(name)}`,
  );
  return typeof row?.engine === "string" ? row.engine : undefined;
}

/** What a pushed server's key map is built from: its database's engine and the table it holds. */
export async function readPushedKeyMapTable({
  repository,
  names,
}: {
  repository: RowReader;
  names: LangWatchQLNames;
}): Promise<LwqlPushedKeyMapTable> {
  const database = sqlText.assertIdentifier(names.database, "database");
  const table = sqlText.assertIdentifier(names.keyMapTable, "keyMapTable");
  const [row] = await repository.queryRows(
    `SELECT engine FROM system.tables ` +
      `WHERE database = ${clickHouseLiteral(database)} AND name = ${clickHouseLiteral(table)}`,
  );
  return {
    databaseEngine: await findDatabaseEngine({ repository, database }),
    existingEngine: typeof row?.engine === "string" ? row.engine : undefined,
  };
}

/** Bounds each request, not each target, so one unresponsive server cannot hold the deploy. */
const PRIVATE_REQUEST_TIMEOUT_MS = 15_000;
/** A busy private server is asked again this long, so it does not hold the others' upgrade. */
export const PRIVATE_BUSY_WAIT_MS = 5_000;

const SINGLE_NODE_BYPASS = "LWQL_ACCESS_MODEL_SQL_SINGLE_NODE";

/** A route variable's organisation and its admin URL, as the migration task reads them. */
export interface LwqlPrivateEndpoint {
  readonly organizationId?: string;
  readonly url: string;
  /** Absent is a self-run server. */
  readonly serverKind?: ClickHouseServerKind;
}

/** A private server's names: its database, its organisation's reader and the tenant setting. */
export function privateNamesOf({
  database,
  reader,
  tenantSetting,
  keyMapMode = "postgres",
  serverKind = "self-run",
}: {
  database: string;
  reader: LwqlPrivateReaderName;
  tenantSetting: string;
  keyMapMode?: LwqlKeyMapMode;
  serverKind?: ClickHouseServerKind;
}): LangWatchQLNames {
  const isLocal = keyMapMode === "local";
  // Only a managed server can change to `local`, and it is ready for that change in every mode.
  const otherKeyMapTable = isLocal ? LWQL_PROJECT_KEYS_VIEW : LWQL_LOCAL_KEY_MAP_TABLE;
  return {
    database,
    restrictedUser: reader.username,
    settingsProfile: reader.settingsProfile,
    // In postgres mode a PostgreSQL-engine table over the scoped project keys; pushed, one that
    // LangWatch writes; local, a copy with a name of its own beside the PostgreSQL-engine table.
    ...(isLocal
      ? { keyMapTable: LWQL_LOCAL_KEY_MAP_TABLE, isKeyMapVersioned: true }
      : { keyMapTable: LWQL_PROJECT_KEYS_VIEW }),
    ...(serverKind === "managed" ? { otherKeyMapTable } : {}),
    tenantSetting,
  };
}

/**
 * The shared plan, re-aimed at one private server: its database, the organisation's reader and the
 * tenant setting the router sends. The admin URL only opens the repository, and no shared Postgres
 * credential comes along. A managed server mounts no users.d, so it is always in sql mode.
 */
export function privatePlanOf({
  shared,
  endpoint,
  address,
  reader,
  keyMapMode,
  postgresLogin,
}: {
  shared: LwqlConvergencePlan;
  endpoint: LwqlPrivateEndpoint;
  address: LwqlServerAddress;
  reader: LwqlPrivateReader;
  /** The organisation's own `LWQL_PRIVATE_KEY_MAP__` mode, already read as admissible. */
  keyMapMode: LwqlKeyMapMode;
  /** A managed server's own PostgreSQL login, where its variable is set. */
  postgresLogin?: LwqlPostgresCredentials | undefined;
}): LwqlConvergencePlan {
  const { database } = address;
  const { serverKind = "self-run" } = endpoint;
  // A private server is judged by its own access store, never by the shared run's bypass.
  const settings = {
    ...Object.fromEntries(
      Object.entries(shared.settings).filter(([name]) => name !== SINGLE_NODE_BYPASS),
    ),
    ...(serverKind === "managed" ? { LWQL_ACCESS_MODEL_MODE: "sql" } : {}),
  };
  return {
    ...shared,
    request: {
      ...shared.request,
      connection: {
        ...shared.request.connection,
        url: address.origin,
        username: reader.username,
        password: reader.password,
        database,
      },
      postgresReaderPassword: "",
      // The shared Postgres is never named to a customer's server; its login is the config's.
      endpoint: { host: "", port: 0, database: "" },
    },
    names: privateNamesOf({
      database,
      reader,
      tenantSetting: privateTenantSettingOf({ shared: shared.names.tenantSetting, serverKind }),
      keyMapMode,
      serverKind,
    }),
    keyMapMode,
    serverKind,
    ...(postgresLogin === undefined ? {} : { postgresLogin }),
    ...(endpoint.organizationId === undefined
      ? {}
      : { postgresRole: lwqlPrivateLoginRole({ organizationId: endpoint.organizationId }) }),
    settings,
    sourceDatabase: () => database,
    openRepository: () =>
      ClickHouseLangWatchQLProvisioningRepository.open({
        url: endpoint.url,
        requestTimeoutMs: PRIVATE_REQUEST_TIMEOUT_MS,
        busy: { busyWaitMs: PRIVATE_BUSY_WAIT_MS },
      }),
  };
}

/**
 * The source tables and the key map the reader has no sole row policy on (none means guarded), or
 * `unloaded` where a rendered server does not hold the reader yet: its users.d is not mounted.
 */
async function tablesWithoutOwnPolicy({
  plan,
  reader,
}: {
  plan: LwqlConvergencePlan;
  reader: LwqlPrivateReader;
}): Promise<string[] | "unloaded"> {
  const database = sqlText.assertIdentifier(plan.sourceDatabase(), "database");
  const tables = [
    ...selfProvisioning.policedTables({ names: plan.names, sourceDatabase: database }),
    ...[plan.names.keyMapTable, plan.names.otherKeyMapTable]
      .filter((table) => table !== undefined)
      .map((table) => `${database}.${table}`),
  ];
  const isRendered = selfProvisioning.accessModelMode({ source: plan.settings }) === "rendered";
  const repository = plan.openRepository();
  try {
    const storages = isRendered
      ? await findReaderStorages({ repository, reader: reader.username })
      : undefined;
    if (storages?.length === 0) {
      return "unloaded";
    }
    const policies = await repository.findRowPolicies({ tables });
    return unguardedTables({
      policies,
      tables,
      reader: sqlText.assertIdentifier(reader.username, "reader"),
    });
  } finally {
    await repository.close();
  }
}

/** Plain code-point order, so the owner of a database never depends on the locale. */
function compareCodePoints({ left, right }: { left: string; right: string }): number {
  if (left < right) return -1;
  return left > right ? 1 : 0;
}

/** Converges one private server's ClickHouse half; true where every table is then row-policed. */
async function provisionOne({
  plan,
  reader,
  organizationId,
  converge,
}: {
  plan: LwqlConvergencePlan;
  reader: LwqlPrivateReader;
  organizationId: string;
  converge: (plan: LwqlConvergencePlan) => Promise<void>;
}): Promise<boolean> {
  await converge(plan);
  const unguarded = await tablesWithoutOwnPolicy({ plan, reader });
  if (unguarded === "unloaded") {
    logger.warn(
      { organizationId, reader: reader.username },
      "LangWatchQL provisioned a private ClickHouse whose reader is not loaded yet; its queries stay refused until the rendered users.d file is mounted on the server",
    );
    return false;
  }
  if (unguarded.length === 0) return true;
  logger.warn(
    { organizationId, tables: unguarded },
    "LangWatchQL provisioned a private ClickHouse but these tables have no row policy for the organisation's reader, or one that applies to others too; its queries are not isolated until the server is fixed",
  );
  return false;
}

/** What to do about each gap; the login itself is never said. */
const POSTGRES_LOGIN_MESSAGES: Record<LwqlManagedPostgresLoginError["gap"], string> = {
  absent:
    "LangWatchQL private provisioning stopped: the organisation's managed ClickHouse holds no working PostgreSQL login and the variable for one is not set; nothing was written and its queries stay refused until it is",
  refused:
    "LangWatchQL private provisioning stopped: the PostgreSQL login in the variable did not work from every replica of the organisation's managed ClickHouse; nothing was written and the login the server holds is unchanged",
  roleless:
    "LangWatchQL private provisioning stopped: the PostgreSQL login of the organisation's managed ClickHouse is no direct member of the named role, so it would read no row; grant it that role and run the upgrade again. Nothing was written and the login the server holds is unchanged",
  unwritten:
    "LangWatchQL private provisioning stopped: the configuration of the organisation's ClickHouse defines the PostgreSQL login itself, so the one in the variable was not written; no table was written on it",
  unproven:
    "LangWatchQL private provisioning stopped: not every replica of the organisation's managed ClickHouse could read PostgreSQL through its login; no table was written on it, run the upgrade again",
};

function warnPostgresLoginGap({
  organizationId,
  error,
}: {
  organizationId: string;
  error: LwqlManagedPostgresLoginError;
}): void {
  logger.warn(
    {
      organizationId,
      variable: privatePostgresUrlVariableOf({ organizationId }),
      collection: error.collection,
      role: error.role,
      cause: clickHouseErrorSummary(error.cause),
    },
    POSTGRES_LOGIN_MESSAGES[error.gap],
  );
}

/** Never carries the route URL: the summary is the server's code and error type only. */
function warnNotProvisioned({
  organizationId,
  error,
}: {
  organizationId: string;
  error: unknown;
}): void {
  if (error instanceof LwqlPrivateCollectionAbsentError) {
    logger.warn(
      { organizationId, cause: clickHouseErrorSummary(error.cause) },
      "LangWatchQL private provisioning stopped: the organisation's ClickHouse could not read through the lwql_postgres named collection (absent, or its Postgres unreachable or refusing the login); its queries stay refused until that read succeeds",
    );
    return;
  }
  if (error instanceof LwqlManagedPostgresLoginError) {
    warnPostgresLoginGap({ organizationId, error });
    return;
  }
  if (error instanceof LwqlPrivateStaleSqlReaderError) {
    logger.warn(
      { organizationId, reader: error.reader, storage: error.storage },
      "LangWatchQL private provisioning stopped: the organisation's ClickHouse holds its reader in a SQL access store, from an earlier sql-mode upgrade, which rendered mode never updates; drop that user so the rendered users.d file takes over. The server is not converged until then",
    );
    return;
  }
  if (error instanceof LwqlPrivateDatabaseNotReplicatedError) {
    const { database, engine, hostCount } = error;
    logger.warn(
      { organizationId, database, engine, hostCount },
      "LangWatchQL private provisioning stopped: the organisation's ClickHouse has more than one host and its database does not use the Replicated engine, so the views would reach one host only. The server is not converged until the database is Replicated",
    );
    return;
  }
  if (error instanceof LwqlPrivateReplicasUnreachableError) {
    const { replicaCount, reached } = error;
    logger.warn(
      { organizationId, replicaCount, reached },
      "LangWatchQL private provisioning stopped: system.replicas reports more replicas than " +
        "any cluster holding this host reaches, so its PostgreSQL login cannot be " +
        "proven on each; define a cluster spanning every replica",
    );
    return;
  }
  if (error instanceof LwqlManagedServerOtherReaderError) {
    const { database, readers } = error;
    logger.warn(
      { organizationId, database, readers },
      "LangWatchQL private provisioning stopped: the database on the organisation's managed ClickHouse already has another reader; drop that user if its organisation has left the server, then run the upgrade again. Nothing was written",
    );
    return;
  }
  if (error instanceof LwqlManagedServerUnprovenError) {
    const { created, seenOn, replicas } = error;
    logger.warn(
      { organizationId, created, seenOn, replicas },
      "LangWatchQL private provisioning stopped: the organisation's managed ClickHouse did not show a new access entity on every replica, so the access model could be partial; its queries stay refused",
    );
    return;
  }
  logger.warn(
    { organizationId, error: clickHouseErrorSummary(error) },
    "LangWatchQL provisioning on this organisation's private ClickHouse could not complete; its queries stay refused until the server is set up",
  );
}

/** Why a route may not be provisioned: unreadable, or on a shared server whatever its database. */
function refusalOf({
  endpoint,
  sharedOrigins,
}: {
  endpoint: LwqlPrivateEndpoint;
  sharedOrigins: readonly string[];
}): { address: LwqlServerAddress } | { reason: string } {
  const read = readPrivateRoute({ url: endpoint.url });
  if ("refusal" in read) return { reason: read.refusal };
  // A private reader's `CREATE OR REPLACE` would take over the shared server's row policies.
  if (sharedOrigins.includes(read.route.origin)) {
    return { reason: "the route names a shared server" };
  }
  return { address: read.route };
}

/** The address this endpoint may provision, or `skipped` once warned about or already owned. */
function claimServer({
  endpoint,
  sharedOrigins,
  owners,
}: {
  endpoint: LwqlPrivateEndpoint;
  sharedOrigins: readonly string[];
  owners: Map<string, string>;
}): { claimed: LwqlServerAddress } | { skipped: true } {
  const { organizationId } = endpoint;
  if (organizationId === undefined) {
    logger.warn("LangWatchQL private provisioning skipped a route that names no organisation");
    return { skipped: true };
  }
  const checked = refusalOf({ endpoint, sharedOrigins });
  if ("reason" in checked) {
    logger.warn(
      { organizationId, reason: checked.reason },
      "LangWatchQL private provisioning refused a route; the organisation stays refused",
    );
    return { skipped: true };
  }
  const server = `${checked.address.origin}/${checked.address.database}`;
  const owner = owners.get(server);
  if (owner === organizationId) return { skipped: true };
  if (owner !== undefined) {
    logger.warn(
      { organizationId, owner },
      "LangWatchQL private provisioning refused an organisation whose route names a server and database another organisation's reader already owns; it stays refused",
    );
    return { skipped: true };
  }
  owners.set(server, organizationId);
  return { claimed: checked.address };
}

/** Warns where an organisation's reader falls back to the pepper or where it has none. */
function warnReaderFallback({
  organizationId,
  resolved,
}: {
  organizationId: string;
  resolved: LwqlPrivateReaderResolution;
}): void {
  switch (resolved.kind) {
    case "own":
      return;
    case "derived":
      logger.warn(
        { organizationId },
        "LangWatchQL private provisioning derived the organisation's reader password from the key pepper, as no LWQL_PRIVATE_READER_PASSWORD__<label>__<organizationId> is set; set one so no platform-derived secret reaches its server",
      );
      return;
    case "refused":
      logger.warn(
        { organizationId, variable: resolved.variable },
        "LangWatchQL private provisioning refused an organisation whose reader password variable is blank, shorter than 32 characters, shared with another organisation or names it twice; it stays refused and nothing is derived in its place",
      );
      return;
    case "absent":
      logger.warn(
        { organizationId },
        "LangWatchQL private provisioning skipped an organisation with no reader password of its own and no key pepper to derive one; it stays refused",
      );
  }
}

/** Variables that change nothing: no organisation named, or a mode with no route. Names only. */
function warnIgnoredKeyMapVariables({
  endpoints,
  keyMapModes,
}: {
  endpoints: readonly LwqlPrivateEndpoint[];
  keyMapModes: LwqlPrivateKeyMapModes;
}): void {
  for (const variable of keyMapModes.ignored) {
    logger.warn(
      { variable },
      "LangWatchQL ignored a key map variable that names no organisation; nothing changes",
    );
  }
  const routed = new Set(endpoints.map((endpoint) => endpoint.organizationId));
  for (const [organizationId, mode] of keyMapModes.modes) {
    if (mode === "postgres" || routed.has(organizationId)) continue;
    logger.warn(
      {
        organizationId,
        variable: `${LWQL_PRIVATE_KEY_MAP_ENV_PREFIX}<label>__${organizationId}`,
      },
      "LangWatchQL ignored a pushed or local key map for an organisation with no private route; nothing changes",
    );
  }
}

/** PostgreSQL logins no managed server reads through: named so a typo shows, never by value. */
function warnIgnoredPostgresLogins({
  endpoints,
  keyMapModes,
  postgresLogins,
}: {
  endpoints: readonly LwqlPrivateEndpoint[];
  keyMapModes: LwqlPrivateKeyMapModes;
  postgresLogins: LwqlPrivatePostgresLogins;
}): void {
  for (const variable of postgresLogins.ignored) {
    logger.warn(
      { variable },
      "LangWatchQL ignored a PostgreSQL login variable that names no organisation; nothing changes",
    );
  }
  const managed = new Set(
    endpoints
      .filter((endpoint) => endpoint.serverKind === "managed")
      .map((endpoint) => endpoint.organizationId),
  );
  for (const [organizationId, found] of postgresLogins.byOrganization) {
    const isPushed = keyMapModes.modes.get(organizationId) === "pushed";
    if (managed.has(organizationId) && !isPushed) continue;
    logger.warn(
      {
        organizationId,
        variables: found.kind === "login" ? [found.variable] : found.variables,
      },
      "LangWatchQL ignored a PostgreSQL login for an organisation with no managed ClickHouse, or with a pushed key map, which reads no PostgreSQL; nothing changes",
    );
  }
}

/** The login a server's plan carries, or `refused` once its unreadable variable is warned about. */
function usablePostgresLogin({
  organizationId,
  url,
  readsLogin,
  found,
}: {
  organizationId: string;
  /** The server the login is sent to. */
  url: string;
  /** Whether this server reads PostgreSQL with a login of its own at all. */
  readsLogin: boolean;
  found: LwqlPrivatePostgresLoginResult;
}): { login: LwqlPostgresCredentials | undefined } | { refused: true } {
  if (!readsLogin || found.kind === "absent") return { login: undefined };
  if (found.kind === "login" && isSentInClear({ url })) {
    logger.warn(
      { organizationId, variable: found.variable },
      "LangWatchQL private provisioning refused an organisation whose PostgreSQL login would reach its ClickHouse unencrypted: the server's URL for the upgrade must be https; nothing runs on its server and it stays refused",
    );
    return { refused: true };
  }
  if (found.kind === "login") return { login: found.login };
  logger.warn(
    { organizationId, variables: found.variables },
    "LangWatchQL private provisioning refused an organisation whose PostgreSQL login variable is not exactly postgresql://user:password@host:port/database, has parameters or is set twice; nothing runs on its server and it stays refused",
  );
  return { refused: true };
}

/** The key map one server's plan carries, or `refused` once its variable is warned about. */
function usableKeyMap({
  organizationId,
  endpoint,
  keyMapModes,
  postgresLogins,
}: {
  organizationId: string;
  endpoint: LwqlPrivateEndpoint;
  keyMapModes: LwqlPrivateKeyMapModes;
  postgresLogins: LwqlPrivatePostgresLogins;
}): { mode: LwqlKeyMapMode; login: LwqlPostgresCredentials | undefined } | { refused: true } {
  const keyMap = keyMapModeOf({ organizationId, parsed: keyMapModes });
  if (keyMap.kind === "refused") {
    logger.warn(
      { organizationId, variables: keyMap.variables },
      "LangWatchQL private provisioning refused an organisation whose key map variable is not exactly pushed, postgres or local, is set twice, or is pushed for a placement of many organisations; nothing runs on its server and it stays refused",
    );
    return { refused: true };
  }
  const isManaged = endpoint.serverKind === "managed";
  if (keyMap.mode === "local" && !isManaged) {
    logger.warn(
      { organizationId, variable: `${LWQL_PRIVATE_KEY_MAP_ENV_PREFIX}<label>__${organizationId}` },
      "LangWatchQL private provisioning refused an organisation whose key map is local on a self-run ClickHouse, which reads it from PostgreSQL or gets it pushed; nothing runs on its server and it stays refused",
    );
    return { refused: true };
  }
  const postgres = usablePostgresLogin({
    organizationId,
    url: endpoint.url,
    readsLogin: isManaged && keyMap.mode !== "pushed",
    found: privatePostgresLoginOf({ organizationId, parsed: postgresLogins }),
  });
  return "refused" in postgres ? postgres : { mode: keyMap.mode, login: postgres.login };
}

/** Each endpoint in turn, claimed then converged as its organisation's reader; none throws. */
async function provisionInOrder({
  ordered,
  sharedOrigins,
  keyPepper,
  readerPasswords,
  keyMapModes,
  postgresLogins,
  shared,
  converge,
}: {
  ordered: readonly LwqlPrivateEndpoint[];
  sharedOrigins: readonly string[];
  keyPepper: string | undefined;
  readerPasswords: LwqlPrivateReaderPasswords;
  keyMapModes: LwqlPrivateKeyMapModes;
  postgresLogins: LwqlPrivatePostgresLogins;
  shared: LwqlConvergencePlan;
  converge: (plan: LwqlConvergencePlan) => Promise<void>;
}): Promise<string[]> {
  const provisioned: string[] = [];
  const owners = new Map<string, string>();
  for (const endpoint of ordered) {
    const claimed = claimServer({ endpoint, sharedOrigins, owners });
    if ("skipped" in claimed) continue;
    const { organizationId } = endpoint;
    if (organizationId === undefined) continue;
    const keyMap = usableKeyMap({ organizationId, endpoint, keyMapModes, postgresLogins });
    if ("refused" in keyMap) continue;
    const resolved = resolvePrivateReader({
      organizationId,
      passwords: readerPasswords,
      keyPepper,
    });
    warnReaderFallback({ organizationId, resolved });
    if (resolved.kind !== "own" && resolved.kind !== "derived") continue;
    const { reader } = resolved;
    try {
      const plan = privatePlanOf({
        shared,
        endpoint,
        address: claimed.claimed,
        reader,
        keyMapMode: keyMap.mode,
        postgresLogin: keyMap.login,
      });
      if (await provisionOne({ plan, reader, organizationId, converge })) {
        provisioned.push(organizationId);
      }
    } catch (error) {
      warnNotProvisioned({ organizationId, error });
    }
  }
  return provisioned;
}

/**
 * Converges each distinct private server, never throws, and returns the organisations whose tables
 * are then all row-policed. A failed target warns with no URL or password, and stays refused. The
 * first organisation in id order owns a server and database; another is refused in this run.
 */
export async function provisionLwqlPrivateTargets({
  endpoints,
  sharedUrl,
  keyPepper,
  readerPasswords,
  keyMapModes,
  postgresLogins,
  shared,
  converge,
}: {
  endpoints: readonly LwqlPrivateEndpoint[];
  sharedUrl: string | undefined;
  keyPepper: string | undefined;
  /** Each organisation's own reader password, which wins over the key pepper's. */
  readerPasswords: LwqlPrivateReaderPasswords;
  /** Each organisation's key map mode; one no variable names is postgres. */
  keyMapModes: LwqlPrivateKeyMapModes;
  /** Each managed server's own PostgreSQL login, for a key map read from PostgreSQL. */
  postgresLogins: LwqlPrivatePostgresLogins;
  shared: LwqlConvergencePlan;
  converge: (plan: LwqlConvergencePlan) => Promise<void>;
}): Promise<string[]> {
  warnIgnoredKeyMapVariables({ endpoints, keyMapModes });
  warnIgnoredPostgresLogins({ endpoints, keyMapModes, postgresLogins });
  if (endpoints.length === 0) return [];
  if (keyPepper === undefined && readerPasswords.passwords.size === 0) {
    logger.warn(
      { organisations: endpoints.length },
      "LangWatchQL private provisioning skipped: no LWQL_PRIVATE_READER_PASSWORD__<label>__<organizationId> is set and no key pepper (API_KEY_PEPPER, CREDENTIALS_SECRET or NEXTAUTH_SECRET) to derive the readers from; those organisations stay refused",
    );
    return [];
  }
  const sharedOrigins = [sharedUrl, shared.request.connection.url].flatMap((url) => {
    const read = url === undefined ? undefined : readServerAddress({ url });
    return read === undefined || "unreadable" in read ? [] : [read.address.origin];
  });
  const ordered = [...endpoints].toSorted((a, b) =>
    compareCodePoints({ left: a.organizationId ?? "", right: b.organizationId ?? "" }),
  );
  return provisionInOrder({
    ordered,
    sharedOrigins,
    keyPepper,
    readerPasswords,
    keyMapModes,
    postgresLogins,
    shared,
    converge,
  });
}
