/**
 * Whether two servers hold the same rows of one organization: a count and a sum of hashes of each
 * row's key and version, by partition, on every replica of both.
 * Spec: specs/private-dataplane/clickhouse-live-switch.feature
 */
import type { ClickHouseSettings } from "@clickhouse/client";
import { nowEpochMs } from "@langwatch/time";

import { eachAtOnce } from "./each-at-once.ts";
import { copyCatalogueOf } from "./organization-copy.catalogue.ts";
import { hashOf as hashOfKey } from "./organization-copy.lacking.ts";
import {
  inLaterPartsOf,
  inPartsOf,
  type LaterInserts,
  type LaterRows,
  writtenSince,
} from "./organization-copy.later.ts";
import { IN_ONE_PARTITION, partitionsWith } from "./organization-copy.parts.ts";
import {
  countsWithFinal,
  planOrganizationCopy,
  type CopyCatalogueTable,
  writeTimeColumnOf,
} from "./organization-copy.plan.ts";
import { rowsOf } from "./organization-copy.replicas.ts";
import { quoted } from "./organization-copy.sql.ts";
import type { OrganizationMoveServer } from "./organization-move.server.ts";
import {
  isOlderSameButUpdated,
  isRecentSameButNewer,
  type PartitionRead,
} from "./organization-move.updated.ts";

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
  /** The column that says when a row was written, by its own name. */
  readonly timeColumn: string | null;
  /** Whether rows of the last minutes can be copied again beside what is there. */
  readonly isRepeatable: boolean;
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
        timeColumn: writeTimeColumnOf({ table }),
        isRepeatable: plan.repeatable,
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

/** What a full comparison reads of a partition: the rows written before a moment as well. */
interface FullContent extends PartitionContent {
  readonly olderRows: number;
  readonly olderHash: string;
}

/** Whether the rows written lately can be told from the others, and the newest of each key. */
export function isToldByTime({
  version,
  timeColumn,
}: Pick<ComparedTable, "version" | "timeColumn">): boolean {
  return version !== null && timeColumn !== null;
}

/** The rows written since a moment, and the inserts of each server that can hold them. */
export interface RecentRows {
  readonly since: string;
  readonly inserts: Readonly<
    Record<"source" | "target", ReadonlyMap<string, readonly LaterInserts[]>>
  >;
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
   * Every partition that differs, of the tables and partitions named. `onlyLately` names those
   * where each row from before `since` is the same on all replicas, or was written again since.
   */
  async differences({
    tenantIds,
    partitions,
    withLimits,
    since,
  }: {
    tenantIds: readonly string[];
    partitions?: ReadonlyMap<string, readonly string[]>;
    withLimits: boolean;
    since?: string;
  }): Promise<{
    differences: ContentDifference[];
    onlyLately: readonly Pick<ContentDifference, "table" | "partition">[];
    source: SourceContents;
  }> {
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
          this.contentOf({ side: "source", tenantIds, table, partition, settings, since }),
          this.contentOf({ side: "target", tenantIds, table, partition, settings, since }),
        ]);
        const differences = this.differencesIn({ table, source, target });
        const isOlderSame = () =>
          this.differencesIn({
            table,
            source: source.flatMap(olderOf),
            target: target.flatMap(olderOf),
          }).length === 0;
        const isUpdated = () =>
          this.isOlderSameButUpdated({ tenantIds, table, partition, settings, since, target });
        const isLate =
          since !== undefined &&
          isToldByTime(table) &&
          differences.length > 0 &&
          (isOlderSame() || (await isUpdated()));
        return {
          differences,
          onlyLately: isLate ? [{ table: table.table, partition }] : [],
          source: entriesOf({ table: table.table, contents: source }),
        };
      },
    });
    return {
      differences: found.flatMap(({ differences }) => differences),
      onlyLately: found.flatMap(({ onlyLately }) => onlyLately),
      source: new Map(found.flatMap(({ source }) => source)),
    };
  }

  private isOlderSameButUpdated({
    since,
    target,
    ...of
  }: {
    tenantIds: readonly string[];
    table: ComparedTable;
    partition: string;
    settings: ClickHouseSettings;
    since: string | undefined;
    target: readonly FullContent[];
  }): Promise<boolean> {
    const { timeColumn } = of.table;
    if (since === undefined || timeColumn === null) return Promise.resolve(false);
    return isOlderSameButUpdated({
      source: this.readOf({ side: "source", ...of }),
      target: this.readOf({ side: "target", ...of }),
      isOlder: `NOT (${writtenSince({ timeColumn, since })})`,
      held: target.map(({ replica, olderRows, olderHash }) => ({
        replica,
        rows: olderRows,
        hash: olderHash,
      })),
      replicas: this.replicas,
    });
  }

  private get replicas(): Readonly<Record<"source" | "target", number>> {
    return { source: this.options.source.replicas, target: this.options.target.replicas };
  }

  /** A partition on every replica of a server, each key once and with its newest row. */
  private readOf({
    side,
    tenantIds,
    table,
    partition,
    settings,
  }: {
    side: "source" | "target";
    tenantIds: readonly string[];
    table: ComparedTable;
    partition: string;
    settings: ClickHouseSettings;
  }): PartitionRead {
    const server = this.options[side];
    if (table.version === null) throw new Error(`${table.table} has no version`);
    return {
      client: server.client,
      from: `${server.everywhere(server.named(table.table))}${table.isFinal ? " FINAL" : ""}`,
      where: clausesOf(table).join(" AND "),
      replica: REPLICA,
      hash: hashOf(table),
      key: hashOfKey(table.sortingKey),
      version: table.version,
      params: this.paramsOf({ tenantIds, partition }),
      settings,
    };
  }

  private differencesIn({
    table: { table },
    source,
    target,
  }: {
    table: ComparedTable;
    source: readonly PartitionContent[];
    target: readonly PartitionContent[];
  }): ContentDifference[] {
    const { replicas: sourceReplicas } = this.options.source;
    const { replicas: targetReplicas } = this.options.target;
    return differencesOf({ table, source, sourceReplicas, target, targetReplicas });
  }

  /**
   * Of these partitions, those where the rows written since a moment differ. It reads the parts
   * with later inserts alone, and needs no FINAL: the newest of the late rows of a key is the same
   * however far a server merged them.
   */
  async recentDifferences({
    tenantIds,
    partitions,
    recent,
  }: {
    tenantIds: readonly string[];
    partitions: ReadonlyMap<string, readonly string[]>;
    recent: RecentRows;
  }): Promise<ContentDifference[]> {
    const found = await eachAtOnce({
      items: partitionsOf({ tables: this.tables, partitions }),
      atOnce: this.options.tablesAtOnce,
      run: async ({ table, partition }) => {
        const [source, target] = await Promise.all([
          this.recentContentOf({ side: "source", tenantIds, table, partition, recent }),
          this.recentContentOf({ side: "target", tenantIds, table, partition, recent }),
        ]);
        return this.differencesIn({ table, source, target });
      },
    });
    return found.flat();
  }

  /**
   * Of these partitions, those whose recent rows differ in a key that the source wrote no row of
   * after `later` began: the others differ only because writes run.
   */
  async recentDifferencesBefore({
    tenantIds,
    partitions,
    recent,
    later,
  }: {
    tenantIds: readonly string[];
    partitions: ReadonlyMap<string, readonly string[]>;
    recent: RecentRows;
    /** The source's inserts since the look, by table, and its time. */
    later: { inserts: ReadonlyMap<string, readonly LaterInserts[]>; since: string };
  }): Promise<Pick<ContentDifference, "table" | "partition">[]> {
    const found = await eachAtOnce({
      items: partitionsOf({ tables: this.tables, partitions }),
      atOnce: this.options.tablesAtOnce,
      run: async ({ table, partition }) => {
        const of = { tenantIds, table, partition, recent };
        const newer = {
          inserts: ofPartition({ inserts: later.inserts.get(table.table), partition }),
          since: later.since,
        };
        const isSame = await isRecentSameButNewer({
          source: this.recentReadOf({ side: "source", ...of }),
          target: this.recentReadOf({ side: "target", ...of }),
          isNewer: isNewerThan({ table, later: newer }),
          replicas: this.replicas,
        });
        return isSame ? [] : [{ table: table.table, partition }];
      },
    });
    return found.flat();
  }

  /** The parts of a partition with later inserts, and of them the rows written lately. */
  private recentReadOf({
    side,
    tenantIds,
    table,
    partition,
    recent: { since, inserts },
  }: {
    side: "source" | "target";
    tenantIds: readonly string[];
    table: ComparedTable;
    partition: string;
    recent: RecentRows;
  }): PartitionRead {
    const { table: name, timeColumn } = table;
    if (timeColumn === null) throw new Error(`Nothing tells which rows of ${name} are recent`);
    const own = ofPartition({ inserts: inserts[side].get(name), partition });
    const read = this.readOf({ side, tenantIds, table, partition, settings: {} });
    const server = this.options[side];
    const isRecent = `${inLaterPartsOf({ inserts: own })} AND ${writtenSince({ timeColumn, since })}`;
    return {
      ...read,
      from: server.everywhere(server.named(name)),
      where: `${read.where} AND ${isRecent}`,
    };
  }

  /**
   * Reads of the source what a comparison reads of it, for the time that takes. Answers how many
   * rows were written since, in the partition of each table with the most of them.
   */
  async readSource({
    tenantIds,
    recent,
    full,
    rows,
  }: {
    tenantIds: readonly string[];
    recent: ReadonlyMap<string, readonly string[]>;
    full: ReadonlyMap<string, readonly string[]>;
    rows: RecentRows;
  }): Promise<ReadonlyMap<string, number>> {
    const of = { side: "source", tenantIds } as const;
    const { since } = rows;
    const { tables } = this;
    const reads = [
      ...partitionsOf({ tables, partitions: recent }).map((each) => async () => {
        const found = await this.recentContentOf({ ...of, ...each, recent: rows });
        return { ...each, counts: found.map((content) => content.rows) };
      }),
      ...partitionsOf({ tables, partitions: full }).map((each) => async () => {
        const found = await this.contentOf({ ...of, ...each, settings: {}, since });
        return { ...each, counts: found.map((content) => content.rows - content.olderRows) };
      }),
    ];
    const { tablesAtOnce } = this.options;
    const most = new Map<string, number>();
    const run = async (read: (typeof reads)[number]) => read();
    for (const { table, counts } of await eachAtOnce({ items: reads, atOnce: tablesAtOnce, run })) {
      if (!isToldByTime(table)) continue;
      most.set(table.table, Math.max(most.get(table.table) ?? 0, ...counts));
    }
    return most;
  }

  private recentContentOf({
    side,
    tenantIds,
    table,
    partition,
    recent: { since, inserts },
  }: {
    side: "source" | "target";
    tenantIds: readonly string[];
    table: ComparedTable;
    partition: string;
    recent: RecentRows;
  }): Promise<PartitionContent[]> {
    const { table: name, version, timeColumn, sortingKey } = table;
    if (version === null || timeColumn === null) {
      throw new Error(`Nothing tells which rows of ${name} are recent`);
    }
    const server = this.options[side];
    const own = ofPartition({ inserts: inserts[side].get(name), partition });
    const clauses = [
      ...clausesOf(table),
      inLaterPartsOf({ inserts: own }),
      writtenSince({ timeColumn, since }),
    ];
    return rowsOf<PartitionContent>({
      client: server.client,
      query: `SELECT replica, {partition:String} AS partition, toUInt32(count()) AS rows,
          toString(sum(newest)) AS hash
        FROM (SELECT ${REPLICA} AS replica, argMax(${hashOf(table)}, ${version}) AS newest
          FROM ${server.everywhere(server.named(name))} WHERE ${clauses.join(" AND ")}
          GROUP BY replica, ${sortingKey.join(", ")})
        GROUP BY replica`,
      params: this.paramsOf({ tenantIds, partition }),
    });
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
    since,
  }: {
    side: "source" | "target";
    tenantIds: readonly string[];
    table: ComparedTable;
    partition: string;
    settings: ClickHouseSettings;
    /** Asks the replica that answers alone, and not every one. */
    isOne?: boolean;
    /** Counts the rows written before it as well. */
    since?: string | undefined;
  }): Promise<FullContent[]> {
    const server = this.options[side];
    const named = server.named(table.table);
    const from = isOne ? named : server.everywhere(named);
    const { timeColumn } = table;
    const isOlder =
      since === undefined || timeColumn === null
        ? "0"
        : `NOT (${writtenSince({ timeColumn, since })})`;
    const hash = hashOf(table);
    return rowsOf<FullContent>({
      client: server.client,
      query: `SELECT ${REPLICA} AS replica, _partition_id AS partition, toUInt32(count()) AS rows,
          toString(sum(${hash})) AS hash, toUInt32(countIf(${isOlder})) AS olderRows,
          toString(sumIf(${hash}, ${isOlder})) AS olderHash
        FROM ${from}${table.isFinal ? " FINAL" : ""} WHERE ${clausesOf(table).join(" AND ")}
        GROUP BY replica, partition`,
      params: this.paramsOf({ tenantIds, partition }),
      settings,
    });
  }

  private paramsOf({ tenantIds, partition }: { tenantIds: readonly string[]; partition: string }) {
    const expiry = Math.floor(this.expiryBoundMs / 1_000);
    return { tenants: [...tenantIds], partition, expiry };
  }
}

const REPLICA = "concat(hostName(), ':', toString(serverUUID()))";

function hashOf({ columns }: ComparedTable): string {
  return `cityHash64(${columns.join(", ")})`;
}

function ofPartition({
  inserts = [],
  partition,
}: {
  inserts: readonly LaterInserts[] | undefined;
  partition: string;
}): LaterInserts[] {
  return inserts.filter((each) => each.partition === partition);
}

/** Whether a row came with one of these inserts, or by its time may have. */
function isNewerThan({
  table: { timeColumn },
  later: { inserts, since },
}: {
  table: ComparedTable;
  later: LaterRows;
}): string {
  const isLate = timeColumn === null ? "1" : writtenSince({ timeColumn, since });
  return `${inPartsOf({ inserts })} AND (${isLate} OR ${inPartsOf({ inserts, isWithin: true })})`;
}

/** The rows of the tenants in one partition, but for those about to expire. */
function clausesOf(table: ComparedTable): string[] {
  const { expiresAt } = table;
  const expiry = expiresAt === null ? [] : [`${expiresAt} > toDateTime({expiry:UInt32})`];
  return [ofTenants(table), IN_ONE_PARTITION, ...expiry];
}

/** The older rows as a content of their own; a replica with none sends no line for them. */
function olderOf({ replica, partition, olderRows, olderHash }: FullContent): PartitionContent[] {
  return olderRows === 0 ? [] : [{ replica, partition, rows: olderRows, hash: olderHash }];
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
