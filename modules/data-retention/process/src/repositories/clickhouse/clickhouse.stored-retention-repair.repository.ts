import {
  type ClickHouseQueryClient,
  COUNT_SETTINGS,
  idIndexRetentionDays,
  mutationFailReason,
} from "@langwatch/clickhouse-client";
import { retentionCategories } from "@langwatch/data-retention-contract";
import { RETENTION_MANAGED_TABLES } from "@langwatch/data-retention-contract/retention-tables";
import { EventLogRetention } from "@langwatch/eventing/server";
import { z } from "zod";

import { EVENT_LOG_RETENTION_CLASSIFICATION } from "../../rules/event-log-retention.rules.ts";
import { idIndexCategories } from "../../rules/id-index-categories.rules.ts";
import { isIdIndex } from "../../rules/stored-retention-count.rules.ts";
import { isReadOverLimit } from "../../rules/stored-retention-limit.rules.ts";
import type { ClickHouseTarget } from "../retroactive-retention.repository.ts";
import type {
  PartBlocks,
  RepairDisk,
  RepairPart,
  RepairPartRows,
  RepairRaise,
  RepairTable,
  RepairUpdate,
  RepairUpdateLog,
  StoredRetentionRepairRepository,
} from "../stored-retention-repair.repository.ts";
import { StoredRetentionReadOverLimitError } from "../stored-retention.repository.ts";
import {
  storedClassSql,
  storedDaysSql,
  storedSettingRowsSql,
} from "./clickhouse.stored-retention-columns.mapper.ts";

/** The repair reads one partition at a time beside customer queries. */
const READ_SETTINGS = { ...COUNT_SETTINGS, max_threads: 4 };
/** `currentDatabase()` read on another replica names that session's own database. */
const THIS_DATABASE = "(SELECT currentDatabase())";

const clusterRowsSchema = z.array(z.object({ cluster: z.string(), hosts: z.coerce.number() }));
const replicaRowsSchema = z.array(z.object({ replicas: z.coerce.number() }));
const tableRowsSchema = z.array(
  z.object({ table: z.string(), hosts: z.coerce.number(), rules: z.coerce.number() }),
);
const partitionRowsSchema = z.array(z.object({ partitionId: z.string() }));
const partRowsSchema = z.array(
  z.object({
    projectId: z.string(),
    retentionClass: z.enum([...retentionCategories, "forever", ""]),
    part: z.string(),
    retentionDays: z.coerce.number(),
    rows: z.coerce.number(),
  }),
);
const partsSchema = z.array(
  z.object({
    part: z.string(),
    rewriteBytes: z.coerce.number(),
    rows: z.coerce.number(),
    firstBlock: z.coerce.number(),
    lastBlock: z.coerce.number(),
  }),
);
const partLogRowsSchema = z.array(z.object({ readable: z.coerce.number() }));
const updateVersionSchema = z.array(
  z.object({ version: z.coerce.number(), sentAt: z.coerce.number() }),
);
const updateEntriesSchema = z.array(
  z.object({
    replica: z.string(),
    part: z.string(),
    isMutation: z.coerce.number(),
    source: z.string(),
    readRows: z.coerce.number(),
    rows: z.coerce.number(),
  }),
);
/** `<partition>_<first block>_<last block>_<level>`, and the last update's version if any. */
const PART_NAME = /_(\d+)_(\d+)_\d+(?:_(\d+))?$/;
/** Replicas' clocks may differ by this much. */
const CLOCK_SECONDS = 300;
const diskRowsSchema = z.array(
  z.object({
    host: z.string(),
    disk: z.string(),
    freeBytes: z.coerce.number(),
    totalBytes: z.coerce.number(),
  }),
);
const runningRowsSchema = z.array(z.object({ running: z.coerce.number() }));
const updateRowsSchema = z.array(
  z.object({
    hosts: z.coerce.number(),
    done: z.coerce.number(),
    killed: z.coerce.number(),
    failReason: z.string().transform(mutationFailReason),
  }),
);

type Replicas = Readonly<{ cluster: string | null; count: number }>;
type SqlParams = Record<string, string | number | readonly string[] | readonly number[]>;

export class ClickHouseStoredRetentionRepairRepository implements StoredRetentionRepairRepository {
  static create({
    clickhouse,
  }: {
    clickhouse: ClickHouseQueryClient;
  }): ClickHouseStoredRetentionRepairRepository {
    return new ClickHouseStoredRetentionRepairRepository(
      clickhouse,
      EventLogRetention.create({
        client: clickhouse,
        classification: EVENT_LOG_RETENTION_CLASSIFICATION,
      }),
    );
  }

  private constructor(
    private readonly clickhouse: ClickHouseQueryClient,
    private readonly eventLogRetention: EventLogRetention,
    /** Empty for the shared servers. */
    private readonly target: ClickHouseTarget = {},
  ) {}

  onServerOf({
    organizationId,
  }: {
    organizationId: string;
  }): ClickHouseStoredRetentionRepairRepository {
    // Without this a statement for an organization with no route would land on the shared servers.
    if (!this.clickhouse.privateRoutes().has(organizationId)) {
      throw new Error(`The organization ${organizationId} has no ClickHouse server of its own`);
    }
    return new ClickHouseStoredRetentionRepairRepository(this.clickhouse, this.eventLogRetention, {
      organizationId,
    });
  }

  async findTables(): Promise<RepairTable[]> {
    const replicas = await this.#findReplicas();
    const rows = tableRowsSchema.parse(
      await this.#read({
        table: "system.tables",
        sql: `
          SELECT name AS table,
            toUInt32(uniqExact(hostName(), tcpPort())) AS hosts,
            toUInt32(countIf(match(engine_full, '\\\\bTTL\\\\b'))) AS rules
          FROM ${everyReplicaOf({ replicas, table: "system.tables" })}
          WHERE database = ${THIS_DATABASE} AND name IN {tables:Array(String)}
          GROUP BY name
          ORDER BY name
        `,
        params: { tables: this.#coveredTables() },
      }),
    );
    const absent = rows.find(({ hosts }) => hosts < replicas.count);
    if (absent) throw new Error(`Not every replica holds the table ${absent.table}`);
    return rows.map(({ table, rules }) => ({
      table,
      hasDeleteRule: rules > 0,
      isEventLogIndex: table === this.eventLogRetention.idIndexTable,
    }));
  }

  async findPartitionIds({ table }: { table: string }): Promise<string[]> {
    const rows = await this.#read({
      table: "system.parts",
      sql: `
        SELECT DISTINCT partition_id AS partitionId
        FROM system.parts
        WHERE database = currentDatabase() AND table = {table:String} AND active
        ORDER BY partitionId
      `,
      params: { table },
    });
    return partitionRowsSchema.parse(rows).map(({ partitionId }) => partitionId);
  }

  async countPartition({
    table,
    partitionId,
    part,
  }: {
    table: string;
    partitionId: string;
    part?: string;
  }): Promise<RepairPartRows[]> {
    const read = this.clickhouse.query<unknown>({
      tenantId: "",
      ...this.target,
      table,
      kind: "read",
      sql: `
        SELECT
          TenantId AS projectId,
          ${storedClassSql({ table, eventLogRetention: this.eventLogRetention })} AS retentionClass,
          _part AS part,
          ${storedDaysSql({ table })} AS retentionDays,
          count() AS rows
        FROM ${table}
        WHERE _partition_id = {partitionId:String}
          ${part === undefined ? "" : "AND _part = {part:String}"}
          ${storedSettingRowsSql({ table, eventLogRetention: this.eventLogRetention })}
        GROUP BY projectId, retentionClass, part, retentionDays
      `,
      params: { partitionId, ...(part === undefined ? {} : { part }) },
      settings: READ_SETTINGS,
      retryOnTimeout: false,
      // Every project's rows of one partition are raised by one update, so they are read together.
      SKIP_TENANT_CHECK: true,
      // The partition is named by its id, which the scan check does not read as a bound.
      SKIP_COLD_SCAN_CHECK: true,
    });
    const { rows } = await read.catch((error: unknown) => {
      throw isReadOverLimit(error)
        ? new StoredRetentionReadOverLimitError({ table, cause: error })
        : error;
    });
    return partRowsSchema.parse(rows).map((row) => ({
      ...row,
      retentionClass: row.retentionClass === "" ? null : row.retentionClass,
    }));
  }

  async findParts({
    table,
    partitionId,
  }: {
    table: string;
    partitionId: string;
  }): Promise<RepairPart[]> {
    const rows = await this.#read({
      table: "system.parts",
      sql: `
        SELECT parts.name AS part,
          if(parts.part_type = 'Wide', days.bytes, parts.bytes_on_disk) AS rewriteBytes,
          parts.rows AS rows,
          parts.min_block_number AS firstBlock, parts.max_block_number AS lastBlock
        FROM system.parts AS parts
        LEFT JOIN (
          SELECT name, any(column_bytes_on_disk) AS bytes
          FROM system.parts_columns
          WHERE database = currentDatabase() AND table = {table:String} AND active
            AND partition_id = {partitionId:String} AND column = '_retention_days'
          GROUP BY name
        ) AS days ON days.name = parts.name
        WHERE parts.database = currentDatabase() AND parts.table = {table:String} AND parts.active
          AND parts.partition_id = {partitionId:String}
      `,
      params: { table, partitionId },
    });
    return partsSchema.parse(rows).map(({ firstBlock, lastBlock, ...part }) => ({
      ...part,
      blocks: { first: firstBlock, last: lastBlock },
    }));
  }

  async findDisks(): Promise<RepairDisk[]> {
    const replicas = await this.#findReplicas();
    const rows = diskRowsSchema.parse(
      await this.#read({
        table: "system.disks",
        sql: `
          SELECT DISTINCT concat(hostName(), ':', toString(tcpPort())) AS host, name AS disk,
            free_space AS freeBytes, total_space AS totalBytes
          FROM ${everyReplicaOf({ replicas, table: "system.disks" })}
          ORDER BY host, disk
        `,
      }),
    );
    const answered = new Set(rows.map(({ host }) => host)).size;
    if (answered < replicas.count) {
      throw new Error(`${answered} of ${replicas.count} replicas answered for their disks`);
    }
    return rows.map(({ host, disk, ...space }) => ({ name: `${host}/${disk}`, ...space }));
  }

  async hasRunningUpdate({ table }: { table: string }): Promise<boolean> {
    const replicas = await this.#findReplicas();
    const rows = await this.#read({
      table: "system.mutations",
      sql: `
        SELECT count() AS running
        FROM ${everyReplicaOf({ replicas, table: "system.mutations" })}
        WHERE database = ${THIS_DATABASE} AND table = {table:String}
          AND NOT is_done AND NOT is_killed
      `,
      params: { table },
    });
    return (runningRowsSchema.parse(rows)[0]?.running ?? 0) > 0;
  }

  async startRaise({
    table,
    partitionId,
    raises,
    updateId,
  }: {
    table: string;
    partitionId: string;
    raises: readonly RepairRaise[];
    updateId: string;
  }): Promise<void> {
    const { days, isNamed, params } = this.#raisedDays({ table, raises });
    // An index's forever is its highest value; elsewhere it is 0, which no comparison finds.
    const isShorter = isIdIndex(table)
      ? `_retention_days < ${days}`
      : `_retention_days != 0 AND (${days} = 0 OR _retention_days < ${days})`;
    await this.clickhouse.command({
      tenantId: "",
      ...this.target,
      table,
      kind: "write",
      sql:
        `ALTER TABLE ${table} UPDATE _retention_days = ${days} IN PARTITION ID {partitionId:String} ` +
        `WHERE (${isNamed}) AND (${isShorter}) ` +
        `${storedSettingRowsSql({ table, eventLogRetention: this.eventLogRetention })} ` +
        `AND length('${updateId}') > 0`,
      params: { ...params, partitionId },
      settings: { mutations_sync: 0 },
      // One update per partition raises every named project, and those span organizations.
      SKIP_TENANT_CHECK: true,
    });
  }

  async startKeepingIndexForever({ updateId }: { updateId: string }): Promise<void> {
    await this.eventLogRetention.keepIndefiniteIndexRows({ ...this.target, mark: updateId });
  }

  async findUpdate({
    table,
    updateId,
  }: {
    table: string;
    updateId: string;
  }): Promise<RepairUpdate> {
    const replicas = await this.#findReplicas();
    const rows = updateRowsSchema.parse(
      await this.#read({
        table: "system.mutations",
        sql: `
          SELECT toUInt32(uniqExact(hostName(), tcpPort())) AS hosts,
            min(is_done) AS done, max(is_killed) AS killed,
            max(latest_fail_reason) AS failReason
          FROM ${everyReplicaOf({ replicas, table: "system.mutations" })}
          WHERE database = ${THIS_DATABASE} AND table = {table:String}
            AND position(command, {updateId:String}) > 0
        `,
        params: { table, updateId },
      }),
    );
    const [found] = rows;
    if (!found) return { isDone: false, failReason: null };
    if (found.killed > 0) return { isDone: false, failReason: "it was cancelled" };
    const isDone = found.hosts >= replicas.count && found.done === 1;
    return { isDone, failReason: isDone || found.failReason === "" ? null : found.failReason };
  }

  async countPartLogs(): Promise<{ replicas: number; readable: number }> {
    const replicas = await this.#findReplicas();
    const rows = await this.#read({
      table: "system.part_log",
      sql: `
        SELECT toUInt32(uniqExact(hostName(), tcpPort())) AS readable
        FROM ${everyReplicaOf({ replicas, table: "system.part_log" })}
        WHERE event_date >= today() - 1
      `,
    });
    const readable = partLogRowsSchema.parse(rows)[0]?.readable ?? 0;
    return { replicas: replicas.count, readable };
  }

  async flushPartLogs(): Promise<void> {
    const replicas = await this.#findReplicas();
    const everywhere = replicas.cluster === null ? "" : `ON CLUSTER ${quoted(replicas.cluster)} `;
    await this.clickhouse.command({
      tenantId: "",
      ...this.target,
      table: "system.part_log",
      kind: "write",
      sql: `SYSTEM FLUSH LOGS ${everywhere}part_log`,
      settings: { distributed_ddl_task_timeout: 30 },
      // It names no table of a tenant.
      SKIP_TENANT_CHECK: true,
    });
  }

  async findUpdateLog({
    table,
    partitionId,
    updateId,
  }: {
    table: string;
    partitionId: string;
    updateId: string;
  }): Promise<RepairUpdateLog> {
    const replicas = await this.#findReplicas();
    // A table without replicas numbers its updates for all partitions at once, under no name.
    const [update] = updateVersionSchema.parse(
      await this.#read({
        table: "system.mutations",
        sql: `
          SELECT max(number) AS version, toUnixTimestamp(min(create_time)) AS sentAt
          FROM ${everyReplicaOf({ replicas, table: "system.mutations" })}
          ARRAY JOIN block_numbers.partition_id AS partitionId, block_numbers.number AS number
          WHERE database = ${THIS_DATABASE} AND table = {table:String}
            AND position(command, {updateId:String}) > 0
            AND partitionId IN ('', {partitionId:String})
        `,
        params: { table, updateId, partitionId },
      }),
    );
    if (!update?.version) return { version: 0, replicas: replicas.count, entries: [] };
    // A cluster may list a server twice, hence DISTINCT.
    const rows = await this.#read({
      table: "system.part_log",
      sql: `
        SELECT DISTINCT concat(hostName(), ':', toString(tcpPort())) AS replica,
          part_name AS part, event_type = 'MutatePart' AS isMutation,
          if(event_type = 'MutatePart', merged_from[1], '') AS source,
          read_rows AS readRows, rows
        FROM ${everyReplicaOf({ replicas, table: "system.part_log" })}
        WHERE event_date >= toDate({since:UInt32}) AND event_time >= toDateTime({since:UInt32})
          AND database = ${THIS_DATABASE} AND table = {table:String}
          AND partition_id = {partitionId:String}
          AND event_type IN ('NewPart', 'MutatePart', 'DownloadPart', 'MergeParts') AND error = 0
      `,
      params: { table, partitionId, since: update.sentAt - CLOCK_SECONDS },
    });
    const entries = updateEntriesSchema.parse(rows).map(({ isMutation, ...entry }) => ({
      ...entry,
      ...partOfName(entry.part),
      isMutation: isMutation === 1,
    }));
    return { version: update.version, replicas: replicas.count, entries };
  }

  /** The days a row is raised to, its own when no raise names it, and which rows one names. */
  #raisedDays({ table, raises }: { table: string; raises: readonly RepairRaise[] }): {
    days: string;
    isNamed: string;
    params: SqlParams;
  } {
    const params: SqlParams = {};
    const classSql = storedClassSql({ table, eventLogRetention: this.eventLogRetention });
    const branches = raises.map(({ retentionClass, daysByProject }, at) => {
      const targets = [...daysByProject.values()];
      params[`projectIds${at}`] = [...daysByProject.keys()];
      params[`days${at}`] = isIdIndex(table) ? targets.map(idIndexRetentionDays) : targets;
      const isProject = `TenantId IN {projectIds${at}:Array(String)}`;
      return {
        isNamed:
          retentionClass === null
            ? isProject
            : `${isProject} AND ${classSql} = '${retentionClass}'`,
        days: `transform(TenantId, {projectIds${at}:Array(String)}, {days${at}:Array(UInt16)}, _retention_days)`,
      };
    });
    return {
      days: `multiIf(${branches.map((each) => `${each.isNamed}, ${each.days}`).join(", ")}, _retention_days)`,
      isNamed: branches.map((each) => `(${each.isNamed})`).join(" OR "),
      params,
    };
  }

  /** The managed tables and the id indexes that copy their retention; the event log's own too. */
  #coveredTables(): string[] {
    const eventLogIndex = this.eventLogRetention.idIndexTable;
    const indexes = idIndexCategories({
      declarations: this.clickhouse.idIndexes().declarations(),
      eventLogIndex,
    });
    return [...RETENTION_MANAGED_TABLES, eventLogIndex, ...indexes.keys()];
  }

  /** The widest cluster this server is in, which must reach every replica of its tables. */
  async #findReplicas(): Promise<Replicas> {
    const [held] = replicaRowsSchema.parse(
      await this.#read({
        table: "system.replicas",
        sql: `
          SELECT toUInt32(greatest(max(total_replicas), 1)) AS replicas
          FROM system.replicas WHERE database = currentDatabase()
        `,
      }),
    );
    const replicas = held?.replicas ?? 1;
    if (replicas === 1) return { cluster: null, count: 1 };
    const [widest] = clusterRowsSchema.parse(
      await this.#read({
        table: "system.clusters",
        sql: `
          SELECT cluster, toUInt32(uniqExact(host_name, port)) AS hosts
          FROM system.clusters GROUP BY cluster HAVING max(is_local) = 1
          ORDER BY hosts DESC, cluster LIMIT 1
        `,
      }),
    );
    if (!widest || widest.hosts < replicas) {
      throw new Error(`No cluster reaches all ${replicas} replicas of this server`);
    }
    return { cluster: widest.cluster, count: replicas };
  }

  async #read({
    table,
    sql,
    params = {},
  }: {
    table: string;
    sql: string;
    params?: SqlParams;
  }): Promise<unknown[]> {
    const { rows } = await this.clickhouse.query<unknown>({
      tenantId: "",
      ...this.target,
      table,
      kind: "read",
      sql,
      params,
      // System tables carry no tenant column: this asks what the servers hold and run.
      SKIP_TENANT_CHECK: true,
    });
    return rows;
  }
}

/** A read of each replica's own answer; one that is away fails it. */
function everyReplicaOf({ replicas, table }: { replicas: Replicas; table: string }): string {
  if (replicas.cluster === null) return table;
  return `clusterAllReplicas(${quoted(replicas.cluster)}, ${table})`;
}

const quoted = (name: string): string =>
  `'${name.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`;

/** A part no update reached yet has no version, which is 0 here. */
function partOfName(name: string): { blocks: PartBlocks; version: number } {
  const [, first, last, version] = PART_NAME.exec(name) ?? [];
  if (first === undefined) throw new Error(`The part name ${name} is not one ClickHouse gives`);
  return { blocks: { first: Number(first), last: Number(last) }, version: Number(version ?? 0) };
}
