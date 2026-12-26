/**
 * One server of an organization's move: the database of aliases its writes go through, the drop
 * that closes the server for them, and the proof that every replica dropped it.
 * Spec: specs/private-dataplane/clickhouse-live-switch.feature
 */
import type { ClickHouseClient, ClickHouseSettings } from "@clickhouse/client";
import { isMoveFenceRefusal } from "@langwatch/clickhouse-client";
import { type Instant, nowInstant } from "@langwatch/time";

import { eachAtOnce } from "./each-at-once.ts";
import { isServerOwned, TENANT_COLUMNS } from "./organization-copy.plan.ts";
import {
  assertCanRead,
  assertReplicasAnswer,
  everyReplicaOf,
  messageOf,
  pause,
  rowsOf,
  rowsOfReplicas,
  untilEveryReplicaHas,
} from "./organization-copy.replicas.ts";
import { limitedToTenants, literal, markedAsOwn, quoted } from "./organization-copy.sql.ts";

/** Named where the server has it: from 26.8 an alias table needs no permission of its own. */
const ALIAS_SETTING = "allow_experimental_alias_table_engine";
/** Tables the server's own migrations write, which no request or job of an organization does. */
const NOT_ALIASED = new Set(["goose_db_version"]);
const ALIASES_AT_ONCE = 6;
const POLL_MS = 200;
const SETTLE_WITHIN_MS = 3 * 60_000;
/** Deletes and updates of one table repeated as one mutation, which rewrites its parts once. */
const COMMANDS_AT_ONCE = 20;
/** Finished deletes each table remembers while a move leaves an organization's own server. */
const DELETES_REMEMBERED = 1_000;
const TABLES_AT_ONCE = 6;

/** How many finished deletes each table remembers: its own setting, or that of its engine. */
const FINISHED_MUTATIONS_KEPT = `SELECT name AS table, toUInt32(multiIf(
    match(engine_full, 'finished_mutations_to_keep = [0-9]+'),
      extract(engine_full, 'finished_mutations_to_keep = ([0-9]+)'),
    startsWith(engine, 'Replicated'),
      (SELECT value FROM system.replicated_merge_tree_settings WHERE name = 'finished_mutations_to_keep'),
    (SELECT value FROM system.merge_tree_settings WHERE name = 'finished_mutations_to_keep'))) AS kept
  FROM system.tables WHERE database = {database:String} AND engine LIKE '%MergeTree'`;

/** A replica did not say that it closed, so the organization must open again where it was. */
export class MoveServerNotClosedError extends Error {
  readonly code = "move_server_not_closed";

  constructor(reason: string) {
    super(`The old server is not closed: ${reason}`);
    this.name = "MoveServerNotClosedError";
  }
}

export interface MoveMutation {
  readonly table: string;
  readonly id: string;
  readonly command: string;
}

const isMoved = ({ table }: { table: string }) => !isServerOwned({ table });

export class OrganizationMoveServer {
  readonly client: ClickHouseClient;
  readonly database: string;
  readonly cluster: string | undefined;
  /** The replicas that take the organization's writes, each of which must answer. */
  readonly replicas: number;
  private readonly aliasSettings: ClickHouseSettings;

  private constructor(server: {
    client: ClickHouseClient;
    database: string;
    cluster: string | undefined;
    replicas: number;
    aliasSettings: ClickHouseSettings;
  }) {
    this.client = server.client;
    this.database = server.database;
    this.cluster = server.cluster;
    this.replicas = server.replicas;
    this.aliasSettings = server.aliasSettings;
  }

  /** Reads what the server is; tables with replicas and no cluster to reach them are refused. */
  static async open({
    client,
    database,
    cluster,
  }: {
    client: ClickHouseClient;
    database: string;
    cluster: string | undefined;
  }): Promise<OrganizationMoveServer> {
    const named = cluster?.trim() ? cluster.trim() : undefined;
    const [row] = await rowsOf<{ replicas: number; copies: number; knowsAlias: number }>({
      client,
      query: `SELECT
        toUInt32((SELECT count() FROM system.clusters WHERE cluster = {cluster:String})) AS replicas,
        toUInt32((SELECT max(total_replicas) FROM system.replicas WHERE database = {database:String})) AS copies,
        toUInt32((SELECT count() FROM system.settings WHERE name = {setting:String})) AS knowsAlias`,
      params: { cluster: named ?? "", database, setting: ALIAS_SETTING },
    });
    const { replicas = 0, copies = 0, knowsAlias = 0 } = row ?? {};
    const reached = named === undefined ? 1 : replicas;
    if (reached < Math.max(1, copies)) {
      const by = named === undefined ? "no cluster is configured" : `the cluster "${named}"`;
      throw new Error(
        `The tables of ${database} have ${copies} replicas and ${by}, which reaches ${reached}: a move must reach every one`,
      );
    }
    return new OrganizationMoveServer({
      client,
      database,
      cluster: named,
      replicas: reached,
      aliasSettings: knowsAlias > 0 ? { [ALIAS_SETTING]: 1 } : {},
    });
  }

  /**
   * Has every table remember its finished deletes for a whole move: a managed server keeps the last
   * 10, and one it forgot can neither be repeated nor named. The server is left by the move.
   */
  async rememberDeletes(): Promise<void> {
    const onCluster = await this.onClusterIn({ database: this.database });
    await eachAtOnce({
      items: await this.movedTables(),
      atOnce: TABLES_AT_ONCE,
      run: (table) =>
        this.client.command({
          query: `ALTER TABLE ${this.named(table)}${onCluster} MODIFY SETTING finished_mutations_to_keep = ${DELETES_REMEMBERED}`,
        }),
    });
  }

  /** Every table a write of the organization may name. */
  async tables(): Promise<string[]> {
    const rows = await rowsOf<{ name: string }>({
      client: this.client,
      query: `SELECT name FROM system.tables WHERE database = {database:String}
        AND engine LIKE '%MergeTree' AND NOT startsWith(name, '.') AND NOT startsWith(name, '_')
        ORDER BY name`,
      params: { database: this.database },
    });
    return rows.map(({ name }) => name).filter((name) => !NOT_ALIASED.has(name));
  }

  /** The tables a move copies, compares and waits for. */
  async movedTables(): Promise<string[]> {
    return (await this.tables()).filter((table) => !isServerOwned({ table }));
  }

  /** Runs each read a move makes here, some of them only once writes wait. */
  async assertReadable(): Promise<void> {
    const tables = await this.movedTables();
    const since = nowInstant();
    const mutation = { table: "", id: "", command: "" };
    const reads: Record<string, () => Promise<unknown>> = {
      "system.databases": () => this.databasesStartingWith({ prefix: "" }),
      "system.parts": () => this.changedSince({ since }),
      "system.mutations": () => this.mutationsSince({ since, tenantIds: [] }),
      "the open rows of system.mutations": () => this.pendingOf({ mutations: [mutation] }),
      "system.replicas and system.replication_queue": () =>
        assertReplicasAnswer({ server: this, tables }),
    };
    for (const [what, read] of Object.entries(reads)) await assertCanRead({ what, read });
  }

  /** The databases of earlier runs under a prefix, on any replica that answers. */
  async databasesStartingWith({ prefix }: { prefix: string }): Promise<string[]> {
    const rows = await rowsOfReplicas<{ name: string }>({
      client: this.client,
      query: `SELECT DISTINCT name FROM ${this.everywhere("system.databases")} WHERE startsWith(name, {prefix:String}) ORDER BY name`,
      params: { prefix },
    });
    return rows.map(({ name }) => name);
  }

  /**
   * Makes the database of aliases and waits until every replica has all of it: one that was away
   * would otherwise make it later, after the drop it is meant to be closed by.
   */
  async openWrites({ name, timeoutMs }: { name: string; timeoutMs: number }): Promise<void> {
    const tables = await this.tables();
    const move = quoted({ identifier: name });
    await this.client.command({ query: `CREATE DATABASE ${move}${this.onCluster()}` });
    const onCluster = await this.onClusterIn({ database: name });
    await eachAtOnce({
      items: tables,
      atOnce: ALIASES_AT_ONCE,
      run: async (table) => {
        const target = `${literal({ value: this.database })}, ${literal({ value: table })}`;
        await this.client.command({
          query: `CREATE TABLE ${move}.${quoted({ identifier: table })}${onCluster} ENGINE = Alias(${target})`,
          clickhouse_settings: this.aliasSettings,
        });
      },
    });
    const deadline = performance.now() + timeoutMs;
    for (;;) {
      const counts = await this.perReplica({
        counted: "database = {name:String}",
        from: "system.tables",
        name,
      });
      if (counts.length === this.replicas && counts.every(({ found }) => found === tables.length)) {
        return;
      }
      if (performance.now() > deadline) {
        throw new Error(
          `The database ${name} is not complete on every replica: ${describe(counts)}, of ${this.replicas} replicas with ${tables.length} tables each`,
        );
      }
      await pause(POLL_MS);
    }
  }

  /**
   * Closes the server for the organization: drops its database, which waits for the inserts that
   * run, and returns only once each replica says it is gone and a write to it was refused.
   */
  async closeWrites({ name, timeoutMs }: { name: string; timeoutMs: number }): Promise<void> {
    const deadline = performance.now() + timeoutMs;
    await this.drop({ name, timeoutMs }).catch((error: unknown) => {
      throw new MoveServerNotClosedError(messageOf(error));
    });
    for (;;) {
      const counts = await this.perReplica({
        counted: "name = {name:String}",
        from: "system.databases",
        name,
      }).catch((error: unknown) => {
        throw new MoveServerNotClosedError(messageOf(error));
      });
      if (counts.length === this.replicas && counts.every(({ found }) => found === 0)) break;
      if (performance.now() > deadline) {
        throw new MoveServerNotClosedError(
          `${name} is on ${describe(counts)}, of ${this.replicas} replicas`,
        );
      }
      await pause(POLL_MS);
    }
    await this.assertRefused({ name });
  }

  /** Drops a database of a move on every replica. */
  async drop({ name, timeoutMs }: { name: string; timeoutMs: number }): Promise<void> {
    await this.client.command({
      query: `DROP DATABASE IF EXISTS ${quoted({ identifier: name })}${this.onCluster()} SYNC`,
      clickhouse_settings:
        this.cluster === undefined
          ? {}
          : {
              distributed_ddl_output_mode: "throw",
              distributed_ddl_task_timeout: String(Math.max(1, Math.ceil(timeoutMs / 1_000))),
            },
    });
  }

  private async assertRefused({ name }: { name: string }): Promise<void> {
    const [table = "event_log"] = await this.tables();
    const target = `${quoted({ identifier: name })}.${quoted({ identifier: table })}`;
    const refusal = await this.client
      .command({ query: `INSERT INTO ${target} SELECT * FROM ${target} WHERE 0` })
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    if (!isMoveFenceRefusal({ error: refusal, name })) {
      throw new MoveServerNotClosedError(`a write to ${name} was not refused`);
    }
  }

  /**
   * Stores what the servers' insert buffers hold, and waits until every replica fetched it. The
   * comparison of each replica's rows is what proves the result.
   */
  async settle({
    tables,
    withinMs = SETTLE_WITHIN_MS,
  }: {
    tables: readonly string[];
    withinMs?: number;
  }): Promise<void> {
    await this.flushInserts();
    await untilEveryReplicaHas({ server: this, tables, withinMs });
  }

  /** Stores what every replica's insert buffer holds. */
  async flushInserts(): Promise<void> {
    await this.client.command({ query: `SYSTEM FLUSH ASYNC INSERT QUEUE${this.onCluster()}` });
  }

  /**
   * Throws where an insert of the last hour was answered before its rows were stored: closing the
   * server refuses them at their flush, when no writer is left to send them again.
   */
  async assertAnswersAfterStoring(): Promise<void> {
    await this.client.command({ query: `SYSTEM FLUSH LOGS${this.onCluster()}` });
    const rows = await rowsOf<{ table: string; inserts: number }>({
      client: this.client,
      query: `SELECT arrayJoin(tables) AS table, toUInt32(count()) AS inserts
        FROM ${this.everywhere("system.query_log")}
        WHERE event_date >= yesterday() AND event_time >= now() - INTERVAL 1 HOUR
          AND type = 'QueryFinish' AND query_kind = 'Insert'
          AND has(databases, {database:String})
          AND Settings['async_insert'] != '0' AND Settings['wait_for_async_insert'] = '0'
        GROUP BY table ORDER BY table`,
      params: { database: this.database },
    });
    if (rows.length > 0) {
      throw new Error(
        `Inserts into ${rows.map(({ table }) => table).join(", ")} are answered before they are stored (wait_for_async_insert = 0), so a move could lose them. Nothing was started`,
      );
    }
  }

  /**
   * The partitions of each table with a part written since `since` on any replica. A merge writes a
   * part too, so this names more than what changed, and never less.
   */
  async changedSince({ since }: { since: Instant }): Promise<Map<string, string[]>> {
    const rows = await rowsOfReplicas<{ table: string; partitions: string[] }>({
      client: this.client,
      query: `SELECT table, groupUniqArray(partition_id) AS partitions
        FROM ${this.everywhere("system.parts")}
        WHERE database = {database:String} AND active
          AND modification_time >= toDateTime({since:UInt32}) GROUP BY table`,
      params: { database: this.database, since: Math.floor(since.epochMilliseconds / 1_000) },
    });
    return new Map(rows.filter(isMoved).map(({ table, partitions }) => [table, partitions]));
  }

  /**
   * The statements that changed or deleted the organization's rows since `since`, oldest first.
   * The server keeps only so many finished ones: `incomplete` names the tables that may lack some.
   */
  async mutationsSince({
    since,
    tenantIds,
  }: {
    since: Instant;
    tenantIds: readonly string[];
  }): Promise<{ mutations: MoveMutation[]; incomplete: string[] }> {
    const params = {
      database: this.database,
      since: Math.floor(since.epochMilliseconds / 1_000),
      tenants: [...tenantIds],
    };
    // A statement reaches each replica in its own time, so every one of them is asked.
    const mutations = await rowsOfReplicas<{ table: string; id: string; command: string }>({
      client: this.client,
      query: `SELECT m.table AS table, m.mutation_id AS id, any(m.command) AS command
        FROM ${this.everywhere("system.mutations")} AS m
        WHERE m.database = {database:String} AND m.create_time >= toDateTime({since:UInt32})
          AND NOT m.is_killed
          AND (arrayExists(tenant -> position(m.command, tenant) > 0, {tenants:Array(String)})
               OR match(m.command, '^\\(?(DELETE|UPDATE)')
                  AND NOT match(m.command, '(TenantId|project_id)'))
        GROUP BY table, id ORDER BY min(m.create_time), id`,
      params,
    });
    const incomplete = await rowsOf<{ table: string }>({
      client: this.client,
      query: `SELECT m.table AS table FROM system.mutations AS m
        INNER JOIN (${FINISHED_MUTATIONS_KEPT}) AS k ON k.table = m.table
        WHERE m.database = {database:String} GROUP BY m.table, k.kept
        HAVING k.kept > 0 AND countIf(m.is_done) >= k.kept
          AND min(m.create_time) >= toDateTime({since:UInt32})`,
      params,
    });
    return {
      mutations: mutations.filter(isMoved),
      incomplete: incomplete.filter(isMoved).map(({ table }) => table),
    };
  }

  /** The tables where some of `mutations` have not ended on every replica. */
  async pendingOf({ mutations }: { mutations: readonly MoveMutation[] }): Promise<string[]> {
    if (mutations.length === 0) return [];
    const rows = await rowsOfReplicas<{ table: string }>({
      client: this.client,
      query: `SELECT DISTINCT table FROM ${this.everywhere("system.mutations")}
        WHERE database = {database:String} AND NOT is_done AND NOT is_killed
          AND has({ids:Array(String)}, concat(table, ' ', mutation_id)) ORDER BY table`,
      params: {
        database: this.database,
        ids: mutations.map(({ table, id }) => `${table} ${id}`),
      },
    });
    return rows.map(({ table }) => table);
  }

  /**
   * Runs statements the other server ran, in their order, on this copy of the rows, and waits. One
   * that names no tenant there would reach every organization here, so each is limited to these.
   */
  async repeat({
    mutations,
    tenantIds,
    signal,
  }: {
    mutations: readonly MoveMutation[];
    tenantIds: readonly string[];
    /** No statement begins once it is aborted. */
    signal?: AbortSignal | undefined;
  }): Promise<void> {
    const tables = [...new Set(mutations.map((mutation) => mutation.table))];
    const tenantColumns = await this.tenantColumnsOf({ tables });
    for (const table of tables) {
      const tenantColumn = tenantColumns.get(table);
      if (tenantColumn === undefined) {
        throw new Error(`A delete or an update of ${table} cannot be kept to one organization`);
      }
      const statements = mutations.filter((mutation) => mutation.table === table);
      for (let first = 0; first < statements.length; first += COMMANDS_AT_ONCE) {
        const commands = statements.slice(first, first + COMMANDS_AT_ONCE);
        const limited = commands.map(({ command }) =>
          markedAsOwn({ command: limitedToTenants({ command, tenantColumn }) }),
        );
        signal?.throwIfAborted();
        await this.client.command({
          query: `ALTER TABLE ${this.named(table)} ${limited.join(", ")}`,
          query_params: { tenants: [...tenantIds] },
          clickhouse_settings: { mutations_sync: "2" },
        });
      }
    }
  }

  private async tenantColumnsOf({
    tables,
  }: {
    tables: readonly string[];
  }): Promise<Map<string, string>> {
    if (tables.length === 0) return new Map();
    const rows = await rowsOf<{ table: string; names: string[] }>({
      client: this.client,
      query: `SELECT table, groupArray(name) AS names FROM system.columns
        WHERE database = {database:String} AND has({tables:Array(String)}, table)
          AND has({names:Array(String)}, name) GROUP BY table`,
      params: { database: this.database, tables: [...tables], names: [...TENANT_COLUMNS] },
    });
    return new Map(
      rows.flatMap(({ table, names }) =>
        TENANT_COLUMNS.filter((name) => names.includes(name))
          .slice(0, 1)
          .map((name): [string, string] => [table, name]),
      ),
    );
  }

  /** `database.table` for the server itself, or for every replica of it. */
  named(table: string): string {
    return `${quoted({ identifier: this.database })}.${quoted({ identifier: table })}`;
  }

  /** What a statement reads to see each replica's own answer; one that is away fails it. */
  everywhere(table: string): string {
    return everyReplicaOf({ cluster: this.cluster, table });
  }

  /** A Replicated database takes its own DDL to its replicas, and refuses ON CLUSTER beside it. */
  private async onClusterIn({ database }: { database: string }): Promise<string> {
    const [found] = await rowsOf<{ engine: string }>({
      client: this.client,
      query: "SELECT engine FROM system.databases WHERE name = {database:String}",
      params: { database },
    });
    return found?.engine === "Replicated" ? "" : this.onCluster();
  }

  private onCluster(): string {
    return this.cluster === undefined ? "" : ` ON CLUSTER ${quoted({ identifier: this.cluster })}`;
  }

  private perReplica({ counted, from, name }: { counted: string; from: string; name: string }) {
    return this.countPerReplica({ counted, from, params: { name } });
  }

  /** What each replica counts in its own system table; one that is away fails the statement. */
  countPerReplica({
    counted,
    from,
    params,
  }: {
    counted: string;
    from: string;
    params: Record<string, unknown>;
  }): Promise<{ replica: string; found: number }[]> {
    return rowsOfReplicas<{ replica: string; found: number }>({
      client: this.client,
      query: `SELECT concat(hostName(), ':', toString(serverUUID())) AS replica,
          toUInt32(countIf(${counted})) AS found
        FROM ${this.everywhere(from)} GROUP BY replica ORDER BY replica`,
      params,
    });
  }
}

function describe(counts: readonly { replica: string; found: number }[]): string {
  if (counts.length === 0) return "no replica";
  return counts.map(({ replica, found }) => `${replica.split(":")[0]} (${found})`).join(", ");
}
