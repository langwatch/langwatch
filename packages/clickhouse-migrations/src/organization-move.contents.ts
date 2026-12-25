/**
 * Whether two servers hold the same rows of one organization: a count and a sum of row hashes for
 * each partition, on every replica of the server it moves to.
 * Spec: specs/private-dataplane/clickhouse-live-switch.feature
 */
import type { ClickHouseSettings } from "@clickhouse/client";
import { nowEpochMs } from "@langwatch/time";

import { eachAtOnce } from "./each-at-once.ts";
import { copyCatalogueOf } from "./organization-copy.catalogue.ts";
import {
  countsWithFinal,
  planOrganizationCopy,
  type CopyCatalogueTable,
} from "./organization-copy.plan.ts";
import { quoted } from "./organization-copy.sql.ts";
import { type OrganizationMoveServer, rowsOf } from "./organization-move.server.ts";

/** A table both servers hold, and what tells one version of a row from another. */
export interface ComparedTable {
  readonly table: string;
  readonly tenantColumn: string;
  readonly isFinal: boolean;
  /** The columns hashed: the sorting key, the version, the retention, and every whole sum. */
  readonly columns: readonly string[];
  /** When a row expires, or null: a server removes an expired row whenever it next merges. */
  readonly expiresAt: string | null;
}

/** A partition whose rows differ, with the counts that say on which side. */
export interface ContentDifference {
  readonly table: string;
  readonly partition: string;
  readonly sourceRows: number;
  readonly targetRows: number;
  /** The replica that differs, by its host name. */
  readonly replica: string;
}

/** Rows that end within a day of a full comparison are left out of it and of the ones after it. */
const EXPIRY_MARGIN_MS = 24 * 3_600_000;

/** The arguments of a table's engine without the Keeper path and the replica name. */
function engineArgumentsOf({ createQuery }: { createQuery: string }): string[] {
  const text = /ENGINE = \w+MergeTree\(([^)]*)\)/.exec(createQuery)?.[1] ?? "";
  return text
    .split(",")
    .map((part) => part.trim())
    .filter((part) => /^`?\w+`?$/.test(part))
    .map((part) => part.replaceAll("`", ""));
}

/** The expression that ends a row, read from the table's own TTL; moves between disks do not. */
export function expiresAtOf({ createQuery }: { createQuery: string }): string | null {
  const ttl = /\sTTL (.+?)(?:\sSETTINGS\s|$)/s.exec(createQuery)?.[1];
  if (ttl === undefined) return null;
  const ends = topLevelParts({ text: ttl }).filter(
    (part) => !/\sTO (?:DISK|VOLUME)\s|\sRECOMPRESS\s|\sGROUP BY\s|\sWHERE\s/.test(part),
  );
  return ends[0]?.replace(/\sDELETE$/, "").trim() ?? null;
}

function topLevelParts({ text }: { text: string }): string[] {
  const parts: string[] = [];
  let depth = 0;
  let from = 0;
  for (let index = 0; index < text.length; index += 1) {
    const letter = text[index];
    if (letter === "(") depth += 1;
    if (letter === ")") depth -= 1;
    if (letter === "," && depth === 0) {
      parts.push(text.slice(from, index).trim());
      from = index + 1;
    }
  }
  return [...parts, text.slice(from).trim()];
}

/** Sums of floats depend on the order rows merged in, so they are never compared. */
function isComparable({ type }: { type: string }): boolean {
  return !(/AggregateFunction\(\s*sum/.test(type) && type.includes("Float"));
}

function hashedColumnOf({ name, type }: { name: string; type: string }): string {
  const column = quoted({ identifier: name });
  return type.startsWith("AggregateFunction") ? `finalizeAggregation(${column})` : column;
}

/**
 * The tables that are copied row by row. One a view refills is left out: its rows outlive the
 * rows they were made from, so the old server can hold more of them than the copy makes.
 */
export function comparedTablesOf({
  tables,
  sortingKeys,
}: {
  tables: readonly CopyCatalogueTable[];
  sortingKeys: ReadonlyMap<string, readonly string[]>;
}): ComparedTable[] {
  const byName = new Map(tables.map((table) => [table.name, table]));
  return planOrganizationCopy({ tables, windowed: false }).flatMap((plan) => {
    const table = byName.get(plan.table);
    if (plan.action !== "copy" || table === undefined) return [];
    const isAggregating = /(?:Aggregating|Summing)MergeTree$/.test(table.engine);
    const named = new Set([
      ...(sortingKeys.get(plan.table) ?? []),
      ...engineArgumentsOf(table),
      "_retention_days",
    ]);
    const columns = table.columns
      .filter(
        ({ name, defaultKind }) => (isAggregating || named.has(name)) && defaultKind !== "ALIAS",
      )
      .filter(isComparable)
      .map(hashedColumnOf);
    return [
      {
        table: plan.table,
        tenantColumn: plan.tenantColumn,
        isFinal: countsWithFinal({ engine: table.engine }),
        columns,
        expiresAt: expiresAtOf(table),
      },
    ];
  });
}

/** The source's rows by table and partition, as `partitionKey` names them. */
export type SourceContents = ReadonlyMap<string, { readonly rows: number; readonly hash: string }>;

function partitionKey({ table, partition }: { table: string; partition: string }): string {
  return `${table} ${partition}`;
}

interface PartitionContent {
  readonly replica: string;
  readonly partition: string;
  readonly rows: number;
  readonly hash: string;
}

export class OrganizationMoveContents {
  /** Fixed by a full comparison, so the ones after it leave out the same rows. */
  private expiryBoundMs = nowEpochMs() + EXPIRY_MARGIN_MS;

  private constructor(
    private readonly options: {
      source: OrganizationMoveServer;
      target: OrganizationMoveServer;
      tenantIds: readonly string[];
      settings: ClickHouseSettings;
      tablesAtOnce: number;
    },
    readonly tables: readonly ComparedTable[],
  ) {}

  static async open(options: {
    source: OrganizationMoveServer;
    target: OrganizationMoveServer;
    tenantIds: readonly string[];
    /** The read limits of a comparison that runs beside the platform. */
    settings: ClickHouseSettings;
    tablesAtOnce: number;
  }): Promise<OrganizationMoveContents> {
    const { client, database } = options.source;
    const keys = await rowsOf<{ name: string; keys: string[] }>({
      client,
      query:
        "SELECT table AS name, groupArray(name) AS keys FROM system.columns WHERE database = {database:String} AND is_in_sorting_key GROUP BY table",
      params: { database },
    });
    const tables = comparedTablesOf({
      tables: await copyCatalogueOf({ client, database }),
      sortingKeys: new Map(keys.map(({ name, keys }) => [name, keys])),
    });
    return new OrganizationMoveContents(options, tables);
  }

  /**
   * Every partition that differs. `partitions` limits it to the ones written lately, by table; a
   * table it does not name is not read. `withLimits` keeps to the read limits.
   */
  async differences({
    partitions,
    withLimits,
  }: {
    partitions?: ReadonlyMap<string, readonly string[]>;
    withLimits: boolean;
  }): Promise<{ differences: ContentDifference[]; source: SourceContents }> {
    const settings = withLimits ? this.options.settings : {};
    if (partitions === undefined) this.expiryBoundMs = nowEpochMs() + EXPIRY_MARGIN_MS;
    const found = await eachAtOnce({
      items: this.tablesIn({ partitions }),
      atOnce: this.options.tablesAtOnce,
      run: async (table) => {
        const only = partitions?.get(table.table);
        const [source, target] = await Promise.all([
          this.contentOf({ side: "source", table, only, settings }),
          this.contentOf({ side: "target", table, only, settings }),
        ]);
        const targetReplicas = this.options.target.replicas;
        const differences = differencesOf({ table: table.table, source, target, targetReplicas });
        return { differences, source: entriesOf({ table: table.table, contents: source }) };
      },
    });
    return {
      differences: found.flatMap(({ differences }) => differences),
      source: new Map(found.flatMap(({ source }) => source)),
    };
  }

  /** What the source holds in the partitions named, by table. */
  async sourceContents({
    partitions,
  }: {
    partitions: ReadonlyMap<string, readonly string[]>;
  }): Promise<SourceContents> {
    const found = await eachAtOnce({
      items: this.tablesIn({ partitions }),
      atOnce: this.options.tablesAtOnce,
      run: async (table) => {
        const only = partitions.get(table.table);
        const { settings } = this.options;
        const contents = await this.contentOf({ side: "source", table, only, settings });
        return entriesOf({ table: table.table, contents });
      },
    });
    return new Map(found.flat());
  }

  private tablesIn({
    partitions,
  }: {
    partitions: ReadonlyMap<string, readonly string[]> | undefined;
  }): readonly ComparedTable[] {
    if (partitions === undefined) return this.tables;
    return this.tables.filter(({ table }) => partitions.has(table));
  }

  private contentOf({
    side,
    table,
    only,
    settings,
  }: {
    side: "source" | "target";
    table: ComparedTable;
    only: readonly string[] | undefined;
    settings: ClickHouseSettings;
  }): Promise<PartitionContent[]> {
    const server = this.options[side];
    // The rows are copied from the replica that answers here, once it holds every row.
    const from =
      side === "source" ? server.named(table.table) : server.everywhere(server.named(table.table));
    const clauses = [`${quoted({ identifier: table.tenantColumn })} IN {tenants:Array(String)}`];
    if (only !== undefined) clauses.push("_partition_id IN {partitions:Array(String)}");
    if (table.expiresAt !== null) {
      clauses.push(`${table.expiresAt} > toDateTime({expiry:UInt32})`);
    }
    return rowsOf<PartitionContent>({
      client: server.client,
      query: `SELECT concat(hostName(), ':', toString(serverUUID())) AS replica,
          _partition_id AS partition, toUInt32(count()) AS rows,
          toString(sum(cityHash64(${table.columns.map((column) => `toString(${column})`).join(", ")}))) AS hash
        FROM ${from}${table.isFinal ? " FINAL" : ""} WHERE ${clauses.join(" AND ")}
        GROUP BY replica, partition`,
      params: {
        tenants: [...this.options.tenantIds],
        partitions: [...(only ?? [])],
        expiry: Math.floor(this.expiryBoundMs / 1_000),
      },
      settings,
    });
  }
}

function entriesOf({
  table,
  contents,
}: {
  table: string;
  contents: readonly PartitionContent[];
}): [string, { rows: number; hash: string }][] {
  return contents.map(({ partition, rows, hash }) => [
    partitionKey({ table, partition }),
    { rows, hash },
  ]);
}

/** Partitions of the source whose rows are not the ones it held before. */
export function lateRowsOf({
  before,
  after,
}: {
  before: SourceContents;
  after: SourceContents;
}): ContentDifference[] {
  return [...after].flatMap(([key, { rows, hash }]) => {
    const known = before.get(key);
    if (known?.hash === hash) return [];
    const [table = "", partition = ""] = key.split(" ");
    const targetRows = known?.rows ?? 0;
    return [{ table, partition, sourceRows: rows, targetRows, replica: "the old server" }];
  });
}

/** Every partition either side holds rows in, against each replica of the target. */
export function differencesOf({
  table,
  source,
  target,
  targetReplicas,
}: {
  table: string;
  source: readonly PartitionContent[];
  target: readonly PartitionContent[];
  targetReplicas: number;
}): ContentDifference[] {
  const expected = new Map(source.map((content) => [content.partition, content]));
  const byReplica = new Map<string, Map<string, PartitionContent>>();
  for (const content of target) {
    const partitions = byReplica.get(content.replica) ?? new Map<string, PartitionContent>();
    byReplica.set(content.replica, partitions.set(content.partition, content));
  }
  // A replica with no row of the organization sends no line, so it is counted, never left out.
  for (let missing = byReplica.size; missing < targetReplicas; missing += 1) {
    byReplica.set(`a replica with no rows (${missing + 1})`, new Map());
  }
  return [...byReplica].flatMap(([replica, held]) =>
    [...new Set([...expected.keys(), ...held.keys()])].flatMap((partition) => {
      const [left, right] = [expected.get(partition), held.get(partition)];
      if (left?.rows === right?.rows && left?.hash === right?.hash) return [];
      return [
        {
          table,
          partition,
          sourceRows: left?.rows ?? 0,
          targetRows: right?.rows ?? 0,
          replica: replica.split(":")[0] ?? replica,
        },
      ];
    }),
  );
}
