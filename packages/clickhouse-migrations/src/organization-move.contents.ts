/**
 * Whether two servers hold the same rows of one organization: a count and a sum of hashes of each
 * row's key and version, by partition, on every replica of both.
 * Spec: specs/private-dataplane/clickhouse-live-switch.feature
 */
import type { ClickHouseSettings } from "@clickhouse/client";
import { nowEpochMs } from "@langwatch/time";

import { eachAtOnce } from "./each-at-once.ts";
import { copyCatalogueOf } from "./organization-copy.catalogue.ts";
import { IN_ONE_PARTITION, partitionsWith } from "./organization-copy.parts.ts";
import {
  countsWithFinal,
  planOrganizationCopy,
  type CopyCatalogueTable,
} from "./organization-copy.plan.ts";
import { rowsOf } from "./organization-copy.replicas.ts";
import { quoted } from "./organization-copy.sql.ts";
import type { OrganizationMoveServer } from "./organization-move.server.ts";

/** A table both servers hold, and what tells one version of a row from another. */
export interface ComparedTable {
  readonly table: string;
  readonly tenantColumn: string;
  readonly isFinal: boolean;
  /**
   * The expressions hashed: the sorting key, the version and the retention. Every column where rows
   * are summed or collapse, as no version there says which values a row has.
   */
  readonly columns: readonly string[];
  readonly sortingKey: readonly string[];
  /** The column whose highest value is the row that counts, where the engine names one. */
  readonly version: string | null;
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

/** Types with one value a row that is never null: hashing it as it is takes half the time. */
const HASHED_AS_IS =
  /^(?:LowCardinality\()?(?:String|FixedString|U?Int\d+|Date(?:Time)?(?:32|64)?)\b/;

/** Never null, as a hash with one null in it is null, and a sum of hashes passes over that row. */
function hashedColumnOf({ name, type }: { name: string; type: string }): string {
  const column = quoted({ identifier: name });
  if (HASHED_AS_IS.test(type)) return column;
  const value = type.startsWith("AggregateFunction") ? `finalizeAggregation(${column})` : column;
  return `ifNull(toString(${value}), '\\\\N')`;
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
    const isWhole = /(?:Aggregating|Summing|Collapsing)MergeTree$/.test(table.engine);
    const sortingKey = sortingKeys.get(plan.table) ?? [];
    const engineArguments = engineArgumentsOf(table);
    const [version] = table.engine.endsWith("ReplacingMergeTree") ? engineArguments : [];
    const named = new Set([...sortingKey, ...engineArguments, "_retention_days"]);
    const columns = table.columns
      .filter(({ name, defaultKind }) => (isWhole || named.has(name)) && defaultKind !== "ALIAS")
      .filter(isComparable)
      .map(hashedColumnOf);
    return [
      {
        table: plan.table,
        tenantColumn: plan.tenantColumn,
        isFinal: countsWithFinal({ engine: table.engine }),
        columns,
        sortingKey: sortingKey.map((identifier) => quoted({ identifier })),
        version: version === undefined ? null : quoted({ identifier: version }),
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
      settings: ClickHouseSettings;
      tablesAtOnce: number;
    },
    readonly tables: readonly ComparedTable[],
  ) {}

  static async open(options: {
    source: OrganizationMoveServer;
    target: OrganizationMoveServer;
    /** The read limits of a comparison that runs beside the platform. */
    settings: ClickHouseSettings;
    tablesAtOnce: number;
  }): Promise<OrganizationMoveContents> {
    const { client, database } = options.source;
    const keys = await rowsOf<{ name: string; keys: string[] }>({
      client,
      query:
        "SELECT c.table AS name, groupArray(c.name) AS keys FROM system.columns AS c WHERE c.database = {database:String} AND c.is_in_sorting_key GROUP BY c.table",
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
    tenantIds,
    partitions,
    withLimits,
  }: {
    tenantIds: readonly string[];
    partitions?: ReadonlyMap<string, readonly string[]>;
    withLimits: boolean;
  }): Promise<{ differences: ContentDifference[]; source: SourceContents }> {
    const settings = withLimits ? this.options.settings : {};
    if (partitions === undefined) this.expiryBoundMs = nowEpochMs() + EXPIRY_MARGIN_MS;
    const found = await eachAtOnce({
      items: partitionsOf({
        tables: this.tables,
        partitions: partitions ?? (await this.everyPartition({ tenantIds, settings })),
      }),
      atOnce: this.options.tablesAtOnce,
      run: async ({ table, partition }) => {
        const [source, target] = await Promise.all([
          this.contentOf({ side: "source", tenantIds, table, partition, settings }),
          this.contentOf({ side: "target", tenantIds, table, partition, settings }),
        ]);
        const { replicas: sourceReplicas } = this.options.source;
        const { replicas: targetReplicas } = this.options.target;
        const differences = differencesOf({
          table: table.table,
          source,
          sourceReplicas,
          target,
          targetReplicas,
        });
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
    tenantIds,
    partitions,
  }: {
    tenantIds: readonly string[];
    partitions: ReadonlyMap<string, readonly string[]>;
  }): Promise<SourceContents> {
    const found = await eachAtOnce({
      items: partitionsOf({ tables: this.tables, partitions }),
      atOnce: this.options.tablesAtOnce,
      run: async ({ table, partition }) => {
        const { settings } = this.options;
        const contents = await this.contentOf({
          side: "source",
          tenantIds,
          table,
          partition,
          settings,
          isOne: true,
        });
        return entriesOf({ table: table.table, contents });
      },
    });
    return new Map(found.flat());
  }

  /** Every partition that a replica of either server holds rows of the organization in. */
  private async everyPartition({
    tenantIds,
    settings,
  }: {
    tenantIds: readonly string[];
    settings: ClickHouseSettings;
  }): Promise<ReadonlyMap<string, readonly string[]>> {
    const { source, target } = this.options;
    const held = await eachAtOnce({
      items: this.tables,
      atOnce: this.options.tablesAtOnce,
      run: async ({ table, tenantColumn }): Promise<[string, readonly string[]]> => {
        const reads = [source, target].map((server) =>
          partitionsWith({
            client: server.client,
            from: server.everywhere(server.named(table)),
            where: ofTenants({ tenantColumn }),
            params: { tenants: [...tenantIds] },
            settings,
          }),
        );
        return [table, [...new Set((await Promise.all(reads)).flat())]];
      },
    });
    return new Map(held);
  }

  /** One partition a statement: FINAL opens every part it reads at once. */
  private contentOf({
    side,
    tenantIds,
    table,
    partition,
    settings,
    isOne = false,
  }: {
    side: "source" | "target";
    tenantIds: readonly string[];
    table: ComparedTable;
    partition: string;
    settings: ClickHouseSettings;
    /** Asks the replica that answers alone, and not every one. */
    isOne?: boolean;
  }): Promise<PartitionContent[]> {
    const server = this.options[side];
    const named = server.named(table.table);
    const from = isOne ? named : server.everywhere(named);
    const clauses = [ofTenants(table), IN_ONE_PARTITION];
    if (table.expiresAt !== null) {
      clauses.push(`${table.expiresAt} > toDateTime({expiry:UInt32})`);
    }
    return rowsOf<PartitionContent>({
      client: server.client,
      query: `SELECT concat(hostName(), ':', toString(serverUUID())) AS replica,
          _partition_id AS partition, toUInt32(count()) AS rows,
          toString(sum(cityHash64(${table.columns.join(", ")}))) AS hash
        FROM ${from}${table.isFinal ? " FINAL" : ""} WHERE ${clauses.join(" AND ")}
        GROUP BY replica, partition`,
      params: {
        tenants: [...tenantIds],
        partition,
        expiry: Math.floor(this.expiryBoundMs / 1_000),
      },
      settings,
    });
  }
}

function ofTenants({ tenantColumn }: { tenantColumn: string }): string {
  return `${quoted({ identifier: tenantColumn })} IN {tenants:Array(String)}`;
}

/** The partitions named, one by one, of the tables that are compared. */
function partitionsOf({
  tables,
  partitions,
}: {
  tables: readonly ComparedTable[];
  partitions: ReadonlyMap<string, readonly string[]>;
}): { table: ComparedTable; partition: string }[] {
  return tables.flatMap((table) =>
    (partitions.get(table.table) ?? []).map((partition) => ({ table, partition })),
  );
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

/** The partitions of a table that `contents` holds rows in. */
export function partitionsHeldOf({
  table,
  contents,
}: {
  table: string;
  contents: SourceContents;
}): string[] {
  const start = partitionKey({ table, partition: "" });
  return [...contents.keys()]
    .filter((key) => key.startsWith(start))
    .map((key) => key.slice(start.length));
}

/** Of the partitions `asked` for, those whose rows are not the ones the source held before. */
export function lateRowsOf({
  before,
  after,
  asked,
}: {
  before: SourceContents;
  after: SourceContents;
  asked: ReadonlyMap<string, readonly string[]>;
}): ContentDifference[] {
  return [...asked].flatMap(([table, partitions]) =>
    partitions.flatMap((partition) => {
      const key = partitionKey({ table, partition });
      // One that lost its last row is not in `after` at all.
      const [known, now] = [before.get(key), after.get(key)];
      if (known?.hash === now?.hash) return [];
      const [sourceRows, targetRows] = [now?.rows ?? 0, known?.rows ?? 0];
      return [{ table, partition, sourceRows, targetRows, replica: "the old server" }];
    }),
  );
}

/**
 * Every partition either side holds rows in. One replica of the source is compared with each of the
 * target and each other one of the source: a row that a replica still lacks is a difference too.
 */
export function differencesOf({
  table,
  source,
  sourceReplicas,
  target,
  targetReplicas,
}: {
  table: string;
  source: readonly PartitionContent[];
  sourceReplicas: number;
  target: readonly PartitionContent[];
  targetReplicas: number;
}): ContentDifference[] {
  const [[, expected] = ["", new Map<string, PartitionContent>()], ...others] = byReplicaOf({
    contents: source,
    replicas: sourceReplicas,
  });
  const compared = [...others, ...byReplicaOf({ contents: target, replicas: targetReplicas })];
  return compared.flatMap(([replica, held]) =>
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

/** Each replica's partitions; one with no row sends no line, so it is counted, never left out. */
function byReplicaOf({
  contents,
  replicas,
}: {
  contents: readonly PartitionContent[];
  replicas: number;
}): [string, Map<string, PartitionContent>][] {
  const byReplica = new Map<string, Map<string, PartitionContent>>();
  for (const content of contents) {
    const partitions = byReplica.get(content.replica) ?? new Map<string, PartitionContent>();
    byReplica.set(content.replica, partitions.set(content.partition, content));
  }
  for (let missing = byReplica.size; missing < replicas; missing += 1) {
    byReplica.set(`a replica with no rows (${missing + 1})`, new Map());
  }
  return [...byReplica];
}
