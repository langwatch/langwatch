import { createClient } from "@clickhouse/client";
import {
  FINAL_PRUNING_QUERY,
  FINAL_PRUNING_SETTING,
  opensEveryPartition,
  THREAD_CAP_QUERY,
  threadCapOf,
} from "@langwatch/clickhouse-client";
import { type BusyWait, busyRetryingClient } from "@langwatch/clickhouse-migrations";
import { createLogger } from "@langwatch/observability";

import {
  LWQL_PROJECT_KEYS_VIEW,
  LWQL_SCOPED_SCHEMA,
} from "../../features/provisioning/rules/lwql-scoped-view.rules.ts";
import {
  classifyLwqlAccessModelOwner,
  clickHouseErrorCodeFields,
  clickHouseErrorSummary,
  type ConfigStoreLwqlEntity,
  configStoreEntitiesFromRows,
  configStoreInventoryQuery,
  decideConfigStoreTolerance,
  type LwqlAccessModelIdentity,
  type LwqlAccessModelOwner,
  findMissingObjects,
  findStatementTargets,
  postgresEngineCollection,
  statementKind,
} from "../../rules/langwatch-ql-config-store.rules.ts";
import {
  type ClickHouseAdminStatements,
  LangWatchQLProvisioningRepository,
  type LwqlClickHouseInventory,
  type LwqlCollectionState,
  type LwqlKeyMapInsertRow,
  type LwqlPostgresCredentials,
  type LwqlPostgresLoginReading,
  type LwqlPostgresLoginSource,
  type LwqlRowPolicy,
  type ProvisioningFailureLevel,
  type RunClickHouseStatementsResult,
  type SkippedProvisioningStatement,
} from "../langwatch-ql-provisioning.repository.ts";
import { LWQL_KEY_MAP_INSERT_SETTINGS } from "./clickhouse.langwatch-ql-key-map.repository.ts";
import { isClickHousePostgresConnectionLimitError } from "./clickhouse.query-error-translation.mapper.ts";

const logger = createLogger("langwatch:analytics:lwql:clickhouseRunner");

/** A fill mark belongs to no tenant: its row is written with an empty TenantId. */
const FILL_MARK_TENANT_ID = "";

/** At warn the check logs its own alert, so a text-only alert must not match this line too. */
const FAILED_STATEMENT_MESSAGES: Record<ProvisioningFailureLevel, string> = {
  error: "lwql provisioning failed creating ClickHouse objects",
  warn: "lwql reconvergence statement failed",
};

/** Runs each statement, skipping only the config-store failures the inventory explains. */
async function runClickHouseStatements({
  client,
  statements,
  configStoreEntities = [],
  failureLevel = "error",
}: {
  client: ClickHouseAdminStatements;
  statements: readonly string[];
  configStoreEntities?: readonly ConfigStoreLwqlEntity[];
  failureLevel?: ProvisioningFailureLevel;
}): Promise<RunClickHouseStatementsResult> {
  const skipped: SkippedProvisioningStatement[] = [];
  for (const [index, statement] of statements.entries()) {
    const position = `${index + 1}/${statements.length}`;
    try {
      await client.command(statement);
    } catch (error) {
      const kind = statementKind(statement);
      const targets = findStatementTargets(statement);
      const tolerance = decideConfigStoreTolerance({ error, statement, configStoreEntities });
      if (!tolerance.tolerated) {
        logger[failureLevel](
          {
            error: clickHouseErrorSummary(error),
            ...clickHouseErrorCodeFields(error),
            statement: position,
            kind,
            targets,
            missing: findMissingObjects(error),
          },
          FAILED_STATEMENT_MESSAGES[failureLevel],
        );
        throw error;
      }
      const { code } = tolerance;
      skipped.push({ index: index + 1, code, kind });
      logger.warn(
        { code, statement: position, kind, targets },
        "lwql provisioning skipped a statement whose entity is defined in the ClickHouse config store (read-only) and continued",
      );
    }
  }
  return { skipped };
}

/** The named relations, their columns and the named SQL functions present, from `system` tables. */
async function readClickHouseInventory({
  client,
  database,
  relations,
  functions,
}: {
  client: ClickHouseAdminStatements;
  database: string;
  relations: readonly string[];
  functions: readonly string[];
}): Promise<LwqlClickHouseInventory> {
  const present = await client.rows(
    "SELECT name, comment FROM system.tables " +
      "WHERE database = {database:String} AND has({relations:Array(String)}, name)",
    { database, relations: [...relations] },
  );
  const columns =
    present.length === 0
      ? []
      : await client.rows(
          "SELECT table, groupArray(name) AS columns FROM system.columns " +
            "WHERE database = {database:String} AND has({relations:Array(String)}, table) " +
            "GROUP BY table",
          { database, relations: [...relations] },
        );
  const held =
    functions.length === 0
      ? []
      : await client.rows(
          "SELECT name FROM system.functions " +
            "WHERE origin = 'SQLUserDefined' AND has({functions:Array(String)}, name)",
          { functions: [...functions] },
        );
  return {
    relations: present.map((row) => String(row.name)),
    comments: Object.fromEntries(
      present.map((row) => [String(row.name), typeof row.comment === "string" ? row.comment : ""]),
    ),
    columns: Object.fromEntries(
      columns.map((row) => [
        String(row.table),
        Array.isArray(row.columns) ? row.columns.map(String) : [],
      ]),
    ),
    functions: held.map((row) => String(row.name)),
  };
}

/**
 * Two catalog reads; an unreadable one degrades to empty. A failed read drops the known
 * bindings, so each engine table then takes the first collection the server holds.
 */
async function readLwqlCollectionState({
  client,
  database,
  candidates,
}: {
  client: ClickHouseAdminStatements;
  database: string;
  candidates: readonly string[];
}): Promise<LwqlCollectionState> {
  const read = async (sql: string, params: Readonly<Record<string, unknown>>) => {
    try {
      return await client.rows(sql, params);
    } catch (error) {
      logger.warn(
        { error: clickHouseErrorSummary(error) },
        "lwql provisioning could not read the named collections or engine-table bindings; the known bindings are dropped and each engine table takes the first collection the server holds",
      );
      return [];
    }
  };
  const [collections, tables] = await Promise.all([
    read(
      "SELECT name, source FROM system.named_collections WHERE has({names:Array(String)}, name)",
      { names: [...candidates] },
    ),
    read(
      "SELECT name, engine_full FROM system.tables " +
        "WHERE database = {database:String} AND engine = 'PostgreSQL'",
      { database },
    ),
  ]);
  const bound: Record<string, string> = {};
  for (const row of tables) {
    const engineFull = typeof row.engine_full === "string" ? row.engine_full : "";
    const binding = postgresEngineCollection(engineFull);
    if (binding.bound) bound[String(row.name)] = binding.collection;
  }
  return {
    available: collections.map((row) => String(row.name)),
    bound,
    configDefined: collections
      .filter((row) => String(row.source) === "CONFIG")
      .map((row) => String(row.name)),
  };
}

/**
 * Dials PostgreSQL through `postgresql(...)` without reading a row; every value is a query
 * parameter, so no password enters the query text. On a cluster each replica reads with its own
 * collection, and one failing fails the read. Every approved view exposes `TenantId`.
 */
async function readThroughPostgres({
  client,
  source,
  params,
  cluster,
}: {
  client: ClickHouseAdminStatements;
  source: string;
  params: Readonly<Record<string, unknown>>;
  cluster: string | undefined;
}): Promise<void> {
  if (cluster === undefined) {
    await client.rows(`DESCRIBE TABLE postgresql(${source})`, params);
    return;
  }
  await client.rows(
    `SELECT count() FROM clusterAllReplicas({cluster:String}, postgresql(${source})) ` +
      "WHERE TenantId = ''",
    { ...params, cluster },
  );
}

/** The arguments of `postgresql(...)` for one relation: all values are query parameters. */
function postgresSource({
  login,
  relation,
  schema,
}: {
  login: LwqlPostgresLoginSource;
  relation: string;
  schema: string;
}): { source: string; params: Readonly<Record<string, unknown>> } {
  if ("collection" in login) {
    return {
      source: `${login.collection}, table = {relation:String}, schema = {schema:String}`,
      params: { relation, schema },
    };
  }
  const { host, port, database, user, password } = login.credentials;
  return {
    source:
      "{address:String}, {database:String}, {relation:String}, {user:String}, {password:String}, {schema:String}",
    params: { address: `${host}:${port}`, database, relation, user, password, schema },
  };
}

/**
 * `information_schema.applicable_roles` holds a direct membership as grantee and role, which is
 * what the scoped views ask. A login sees its own there, so another login's answer has no row. A
 * login whose name is not known is the holder that is no role of its own: a role between is one.
 */
async function readLoginOnEveryReplica({
  client,
  source: login,
  role,
  member,
  cluster,
}: {
  client: ClickHouseAdminStatements;
  source: LwqlPostgresLoginSource;
  role: string;
  member: string | undefined;
  cluster: string | undefined;
}): Promise<{ replicas: number; members: number }> {
  const from = (source: string) =>
    cluster === undefined
      ? `FROM postgresql(${source})`
      : `FROM clusterAllReplicas({cluster:String}, postgresql(${source}))`;
  const scope = cluster === undefined ? {} : { cluster };
  const keys = postgresSource({
    login,
    relation: LWQL_PROJECT_KEYS_VIEW,
    schema: LWQL_SCOPED_SCHEMA,
  });
  await client.rows(`SELECT count() ${from(keys.source)} WHERE TenantId = ''`, {
    ...keys.params,
    ...scope,
  });
  const roles = postgresSource({
    login,
    relation: "applicable_roles",
    schema: "information_schema",
  });
  const replica = cluster === undefined ? "1" : "_shard_num";
  const isDirect =
    member === undefined
      ? "arrayExists(holder -> NOT has(roles, holder), holders)"
      : "has(holders, {member:String})";
  const [held] = await client.rows(
    `SELECT count() AS n FROM (SELECT ${replica} AS replica, groupUniqArray(role_name) AS roles, ` +
      `groupUniqArrayIf(grantee, role_name = {role:String}) AS holders ` +
      `${from(roles.source)} GROUP BY replica) WHERE ${isDirect}`,
    { ...roles.params, ...scope, role, ...(member === undefined ? {} : { member }) },
  );
  const members = Number(held?.n);
  if (cluster === undefined) return { replicas: 1, members };
  const [reached] = await client.rows(
    "SELECT count() AS n FROM clusterAllReplicas({cluster:String}, system.one)",
    scope,
  );
  return { replicas: Number(reached?.n), members };
}

/** An unreadable inventory degrades to "none owned", so the statements then fail loudly. */
async function inventoryConfigStoreLwqlEntities({
  client,
  names,
}: {
  client: ClickHouseAdminStatements;
  names: LwqlAccessModelIdentity;
}): Promise<ConfigStoreLwqlEntity[]> {
  const query = configStoreInventoryQuery(names);
  try {
    const entities = configStoreEntitiesFromRows(
      (await client.rows(query)).map((row) => ({
        kind: String(row.kind),
        name: String(row.name),
        database: String(row.database),
        table: String(row.table),
      })),
    );
    if (entities.length > 0) {
      logger.warn(
        { entities },
        "lwql provisioning found LangWatchQL access entities defined in the ClickHouse config store (users.xml) — read-only to SQL, so they are skipped and provisioning continues with the rest",
      );
    }
    return entities;
  } catch (error) {
    logger.warn(
      { error: clickHouseErrorSummary(error) },
      "lwql provisioning could not inventory the ClickHouse config store for pre-defined LangWatchQL entities — continuing",
    );
    return [];
  }
}

/** Throws when ClickHouse is unreachable, so a caller never mistakes an outage for "none". */
async function probeLwqlAccessModelOwner({
  client,
  names,
}: {
  client: ClickHouseAdminStatements;
  names: LwqlAccessModelIdentity;
}): Promise<LwqlAccessModelOwner> {
  await client.rows("SELECT 1");
  const configStoreEntities = await inventoryConfigStoreLwqlEntities({ client, names });
  const rows = await client.rows(
    "SELECT count() AS n FROM system.users WHERE name = {user:String} AND storage != 'users_xml'",
    { user: names.restrictedUser },
  );
  return classifyLwqlAccessModelOwner({
    configStoreEntityCount: configStoreEntities.length,
    sqlStoreUserCount: Number(rows[0]?.n ?? 0),
  });
}

export class ClickHouseLangWatchQLProvisioningRepository extends LangWatchQLProvisioningRepository {
  private constructor(
    private readonly client: ClickHouseAdminStatements,
    private readonly release: () => Promise<void>,
  ) {
    super();
  }

  /** One admin connection's statements and its close, over a URL that carries the login. */
  static openStatements({
    url,
    requestTimeoutMs,
    busy,
  }: {
    url: string | undefined;
    /** Bounds every request, so one unresponsive server cannot hold the caller. */
    requestTimeoutMs?: number;
    /** Resends a statement while the server has no free query slot; absent sends it once. */
    busy?: BusyWait;
  }): { statements: ClickHouseAdminStatements; close: () => Promise<void> } {
    const connection = createClient({
      url,
      ...(requestTimeoutMs === undefined ? {} : { request_timeout: requestTimeoutMs }),
    });
    const client = busy ? busyRetryingClient({ client: connection, ...busy }) : connection;
    return {
      statements: {
        async command(statement) {
          await client.command({ query: statement });
        },
        async rows(sql, params) {
          const result = await client.query({
            query: sql,
            format: "JSONEachRow",
            // In the body: ClickHouse logs a request's URL, query parameters included, at trace.
            ...(params ? { query_params: { ...params }, use_multipart_params: true } : {}),
          });
          return result.json<Record<string, unknown>>();
        },
        async insert({ table, rows, settings }) {
          await client.insert({
            table,
            values: [...rows],
            format: "JSONEachRow",
            ...(settings ? { clickhouse_settings: { ...settings } } : {}),
          });
        },
      },
      close: () => client.close(),
    };
  }

  /** Over the stores' `clickhouseAdmin` statements, which the process owns and closes. */
  static create({
    statements,
  }: {
    statements: ClickHouseAdminStatements;
  }): ClickHouseLangWatchQLProvisioningRepository {
    return new ClickHouseLangWatchQLProvisioningRepository(statements, () => Promise.resolve());
  }

  /**
   * The deploy task's own admin connection, from its resolved `CLICKHOUSE_URL`. The old release
   * still queries the server then, so each statement waits for a query slot.
   */
  static open({
    url,
    requestTimeoutMs,
    busy = {},
  }: {
    url: string | undefined;
    /** Bounds every request, so one unresponsive server cannot hold a deploy. */
    requestTimeoutMs?: number;
    busy?: BusyWait;
  }): ClickHouseLangWatchQLProvisioningRepository {
    const { statements, close } = ClickHouseLangWatchQLProvisioningRepository.openStatements({
      url,
      requestTimeoutMs,
      busy,
    });
    return new ClickHouseLangWatchQLProvisioningRepository(statements, close);
  }

  runStatements(input: {
    statements: readonly string[];
    configStoreEntities?: readonly ConfigStoreLwqlEntity[];
    failureLevel?: ProvisioningFailureLevel;
  }): Promise<RunClickHouseStatementsResult> {
    return runClickHouseStatements({ client: this.client, ...input });
  }

  readInventory(input: {
    database: string;
    relations: readonly string[];
    functions: readonly string[];
  }): Promise<LwqlClickHouseInventory> {
    return readClickHouseInventory({ client: this.client, ...input });
  }

  readCollectionState(input: {
    database: string;
    candidates: readonly string[];
  }): Promise<LwqlCollectionState> {
    return readLwqlCollectionState({ client: this.client, ...input });
  }

  /** @param collection Validated as an identifier by `collectionProbe`. */
  probePostgresCollection({
    collection,
    relation,
    schema,
    cluster,
  }: {
    collection: string;
    relation: string;
    schema: string;
    cluster: string | undefined;
  }): Promise<void> {
    return readThroughPostgres({
      client: this.client,
      ...postgresSource({ login: { collection }, relation, schema }),
      cluster,
    });
  }

  probePostgresCredentials({
    credentials,
    relation,
    schema,
    cluster,
  }: {
    credentials: LwqlPostgresCredentials;
    relation: string;
    schema: string;
    cluster: string | undefined;
  }): Promise<void> {
    return readThroughPostgres({
      client: this.client,
      ...postgresSource({ login: { credentials }, relation, schema }),
      cluster,
    });
  }

  /** @param source A collection's name is an identifier the caller built. */
  async readPostgresLogin(input: {
    source: LwqlPostgresLoginSource;
    role: string;
    member: string | undefined;
    cluster: string | undefined;
  }): Promise<LwqlPostgresLoginReading> {
    try {
      return {
        kind: "read",
        ...(await readLoginOnEveryReplica({ client: this.client, ...input })),
      };
    } catch (cause) {
      if (isClickHousePostgresConnectionLimitError(cause)) return { kind: "busy", cause };
      throw cause;
    }
  }

  inventoryConfigStore({
    names,
  }: {
    names: LwqlAccessModelIdentity;
  }): Promise<ConfigStoreLwqlEntity[]> {
    return inventoryConfigStoreLwqlEntities({ client: this.client, names });
  }

  probeOwner({ names }: { names: LwqlAccessModelIdentity }): Promise<LwqlAccessModelOwner> {
    return probeLwqlAccessModelOwner({ client: this.client, names });
  }

  queryRows(sql: string): Promise<Record<string, unknown>[]> {
    return this.client.rows(sql);
  }

  async getThreadCap({ wanted }: { wanted: number }): Promise<number> {
    const cap = threadCapOf(await this.client.rows(THREAD_CAP_QUERY));
    return Math.min(wanted, cap ?? wanted);
  }

  async holdsFinalPruning({ profile }: { profile: string }): Promise<boolean> {
    const rows = await this.client.rows(
      "SELECT setting_name FROM system.settings_profile_elements " +
        "WHERE profile_name = {profile:String} AND setting_name = {setting:String}",
      { profile, setting: FINAL_PRUNING_SETTING },
    );
    return rows.length > 0;
  }

  async opensEveryPartition({
    cluster,
    hosts,
  }: {
    cluster: string | undefined;
    hosts: number;
  }): Promise<boolean> {
    if (cluster === undefined) {
      return opensEveryPartition(await this.client.rows(FINAL_PRUNING_QUERY));
    }
    const rows = await this.client.rows(
      "SELECT toString(max(value)) AS value, toString(uniqExact(hostName())) AS hosts " +
        "FROM clusterAllReplicas({cluster:String}, system.settings) " +
        "WHERE name = {setting:String} AND readonly = 0",
      { cluster, setting: FINAL_PRUNING_SETTING },
    );
    return opensEveryPartition(rows) && Number(rows[0]?.hosts) >= hosts;
  }

  /** The servers that know the setting (26.3 on) all know `ADD SETTINGS`. */
  addFinalPruning({ profile }: { profile: string }): Promise<void> {
    return this.client.command(
      `ALTER SETTINGS PROFILE ${profile} ADD SETTINGS ${FINAL_PRUNING_SETTING} = 0 CONST`,
    );
  }

  async findRowPolicies({ tables }: { tables: readonly string[] }): Promise<LwqlRowPolicy[]> {
    const rows = await this.client.rows(
      `SELECT concat(database, '.', table) AS name, apply_to_list, apply_to_all, ` +
        `length(apply_to_except) > 0 AS has_exceptions FROM system.row_policies ` +
        `WHERE concat(database, '.', table) IN {tables:Array(String)}`,
      { tables: [...tables] },
    );
    return rows.map((row) => ({
      table: String(row.name),
      appliesTo: Array.isArray(row.apply_to_list) ? row.apply_to_list.map(String) : [],
      appliesToAll: Number(row.apply_to_all) > 0,
      hasExceptions: Number(row.has_exceptions) > 0,
    }));
  }

  /** A wider grant (whole table, database or server) counts; any partial revoke there does not. */
  async holdsSelectGrant({
    user,
    database,
    table,
    columns,
  }: {
    user: string;
    database: string;
    table: string;
    columns: readonly string[];
  }): Promise<boolean> {
    const [row] = await this.client.rows(
      `SELECT countIf(is_partial_revoke = 1) = 0 AND (countIf(isNull(column)) > 0 OR ` +
        `uniqExactIf(assumeNotNull(column), has({columns:Array(String)}, assumeNotNull(column))) ` +
        `= length({columns:Array(String)})) AS granted FROM system.grants ` +
        `WHERE user_name = {user:String} AND access_type = 'SELECT' ` +
        `AND (isNull(database) OR database = {database:String}) ` +
        `AND (isNull(table) OR table = {table:String})`,
      { user, database, table, columns: [...columns] },
    );
    return Number(row?.granted) > 0;
  }

  async holdsFillMark({
    table,
    column,
    value,
  }: {
    table: string;
    column: string;
    value: string;
  }): Promise<boolean> {
    const [row] = await this.client.rows(
      `SELECT count() > 0 AS marked FROM ${table} ` +
        `WHERE TenantId = {tenantId:String} AND ${column} = {value:String}`,
      { tenantId: FILL_MARK_TENANT_ID, value },
    );
    return Number(row?.marked) > 0;
  }

  async findViewsNaming({
    database,
    views,
    relation,
  }: {
    database: string;
    views: readonly string[];
    relation: string;
  }): Promise<string[]> {
    const rows = await this.client.rows(
      `SELECT name FROM system.tables WHERE database = {database:String} ` +
        `AND has({views:Array(String)}, name) AND position(create_table_query, {relation:String}) > 0`,
      { database, views: [...views], relation },
    );
    return rows.map((row) => String(row.name));
  }

  /** @param table Already qualified and validated by `keyMapTableQualifiedName`. */
  async findKeyMapHashes({
    table,
    tenantId,
  }: {
    table: string;
    tenantId: string;
  }): Promise<string[]> {
    const rows = await this.client.rows(
      `SELECT DISTINCT KeyHash FROM ${table} WHERE TenantId = {tenantId:String}`,
      { tenantId },
    );
    return rows.flatMap((row) => {
      const hash = row.KeyHash;
      return typeof hash === "string" ? [hash] : [];
    });
  }

  insertKeyMapRows({
    table,
    rows,
  }: {
    table: string;
    rows: readonly LwqlKeyMapInsertRow[];
  }): Promise<void> {
    return this.client.insert({
      table,
      rows: rows.map((row) => ({ KeyHash: row.KeyHash, TenantId: row.TenantId })),
      settings: LWQL_KEY_MAP_INSERT_SETTINGS,
    });
  }

  close(): Promise<void> {
    return this.release();
  }
}
