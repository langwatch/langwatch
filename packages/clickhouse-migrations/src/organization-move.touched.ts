/**
 * What changed for one organization between two moments, told by the numbers a server gives each
 * insert and each delete. A merge gets no number of its own, so it never counts as a change.
 * Spec: specs/private-dataplane/clickhouse-live-switch.feature
 */
import type { Instant } from "@langwatch/time";

import { eachAtOnce } from "./each-at-once.ts";
import { rowsOf, rowsOfReplicas } from "./organization-copy.replicas.ts";
import { quoted } from "./organization-copy.sql.ts";
import type { ComparedTable } from "./organization-move.contents.ts";
import type { OrganizationMoveServer } from "./organization-move.server.ts";

/** Partitions by table. */
export type PartitionsByTable = ReadonlyMap<string, readonly string[]>;

/** The numbers of the inserts a part holds: the first and the last. */
type Inserts = readonly [from: number, to: number];

interface SeenPartition {
  /** Of every part of any replica. A number in none of them may still be on its way. */
  readonly parts: readonly Inserts[];
  /** Of the newest delete or update a part went through. */
  readonly mutation: number;
}

type SeenPartitions = ReadonlyMap<string, SeenPartition>;

export interface SeenParts {
  readonly tables: ReadonlyMap<string, SeenPartitions>;
  /** Tables where a delete or an update still ran: some of their parts may change later. */
  readonly changing: ReadonlySet<string>;
}

/** A comparison of both servers, for the next one to read only what changed after it. */
export interface Compared {
  /** Every part of the source from before it began. */
  readonly seen: SeenParts;
  readonly tenantIds: readonly string[];
  /** The partitions that differed then, as they were written while it ran. */
  readonly differing: PartitionsByTable;
}

type Server = Pick<OrganizationMoveServer, "client" | "database" | "everywhere" | "named">;

const NO_PARTITIONS: SeenPartitions = new Map();
const NEVER: SeenPartition = { parts: [], mutation: 0 };
const LAST_NUMBER = Number.MAX_SAFE_INTEGER;

/**
 * The parts of now, or those written before `until` alone. It is read before a comparison starts,
 * so whatever that one misses has a number that is not in here.
 */
export async function partsSeenBy({
  server,
  until,
}: {
  server: Server;
  until?: Instant;
}): Promise<SeenParts> {
  const isOlder =
    until === undefined ? "" : " AND p.modification_time < toDateTime({until:UInt32})";
  const params = {
    database: server.database,
    until: Math.floor((until?.epochMilliseconds ?? 0) / 1_000),
  };
  const rows = await rowsOfReplicas<SeenPartition & { table: string; partition: string }>({
    client: server.client,
    query: `SELECT p.table AS table, p.partition_id AS partition,
        groupUniqArray([toFloat64(p.min_block_number), toFloat64(p.max_block_number)]) AS parts,
        max(toFloat64(toUInt64OrZero(splitByChar('_', p.name)[5]))) AS mutation
      FROM ${server.everywhere("system.parts")} AS p
      WHERE p.database = {database:String} AND p.active${isOlder} GROUP BY table, partition`,
    params,
  });
  // Read second: one that ended in between had changed every part before the comparison began.
  const changing = await rowsOfReplicas<{ table: string }>({
    client: server.client,
    query: `SELECT DISTINCT table FROM ${server.everywhere("system.mutations")}
      WHERE database = {database:String} AND NOT is_done AND NOT is_killed`,
    params,
  });
  const tables = new Map<string, Map<string, SeenPartition>>();
  for (const { table, partition, parts, mutation } of rows) {
    const partitions = tables.get(table) ?? new Map<string, SeenPartition>();
    tables.set(table, partitions.set(partition, { parts, mutation }));
  }
  return { tables, changing: new Set(changing.map(({ table }) => table)) };
}

/**
 * The partitions to compare again. Where the parts cannot tell which of them changed, every
 * partition that `changed` names is: those with a part written lately, by a merge or by anyone.
 */
export async function partitionsToCompare({
  server,
  tables,
  changed,
  compared: { seen, tenantIds: before, differing },
  tenantIds,
}: {
  server: Server;
  tables: readonly ComparedTable[];
  changed: PartitionsByTable;
  compared: Compared;
  tenantIds: readonly string[];
}): Promise<PartitionsByTable> {
  // Rows a new tenant had before the comparison were in no part that it read for them.
  if (!tenantIds.every((id) => before.includes(id))) return together(changed, differing);
  // A row that arrives twice on the target counts twice where no version tells the two apart.
  const told = tables.filter(({ table, version }) => version !== null && !seen.changing.has(table));
  const names = new Set(told.map(({ table }) => table));
  const lately = new Map([...changed].filter(([table]) => !names.has(table)));
  const touched = await touchedSince({ server, tables: told, seen, tenantIds });
  return together(touched, lately, differing);
}

/**
 * The partitions where rows of these tenants may not be what they were at `seen`: one where a
 * part with a later insert holds a row of theirs, one that anyone deleted from or updated since,
 * and one that lost a part. The server that answers must have the rows of the others.
 */
async function touchedSince({
  server,
  tables,
  seen,
  tenantIds,
}: {
  server: Server;
  tables: readonly ComparedTable[];
  seen: SeenParts;
  tenantIds: readonly string[];
}): Promise<PartitionsByTable> {
  const now = await partsSeenBy({ server });
  const touched = await eachAtOnce({
    items: tables,
    atOnce: 8,
    run: async (table): Promise<[string, string[]]> => {
      const before = seen.tables.get(table.table) ?? NO_PARTITIONS;
      const after = now.tables.get(table.table) ?? NO_PARTITIONS;
      const changed = [...new Set([...before.keys(), ...after.keys()])].filter((partition) =>
        isChanged({ before: before.get(partition), after: after.get(partition) }),
      );
      const later = [...after].flatMap(([partition, { parts }]) => {
        if (changed.includes(partition)) return [];
        const missing = missingFrom(before.get(partition) ?? NEVER);
        const hasLater = parts.some((part) => missing.some((gap) => isAcross({ part, gap })));
        return hasLater ? missing.map(([from, to]) => ({ partition, from, to })) : [];
      });
      return [
        table.table,
        [...changed, ...(await withRowsOf({ server, table, later, tenantIds }))],
      ];
    },
  });
  return new Map(touched.filter(([, partitions]) => partitions.length > 0));
}

/** Whether a delete or an update went through it, or inserts it held are in no part any more. */
function isChanged({
  before = NEVER,
  after = NEVER,
}: {
  before: SeenPartition | undefined;
  after: SeenPartition | undefined;
}): boolean {
  const isKept = ([from, to]: Inserts) =>
    after.parts.some(([first, last]) => first <= from && to <= last);
  return after.mutation > before.mutation || !before.parts.every(isKept);
}

/** The numbers in no part: an insert can get its number before one with a lower number ends. */
function missingFrom({ parts }: SeenPartition): Inserts[] {
  const missing: Inserts[] = [];
  let next = 0;
  for (const [from, to] of parts.toSorted(([left], [right]) => left - right)) {
    if (from > next) missing.push([next, from - 1]);
    next = Math.max(next, to + 1);
  }
  return [...missing, [next, LAST_NUMBER]];
}

function isAcross({ part, gap }: { part: Inserts; gap: Inserts }): boolean {
  return part[0] <= gap[1] && gap[0] <= part[1];
}

/** Of these partitions, those where a part with one of the later inserts holds the tenants. */
async function withRowsOf({
  server,
  table,
  later,
  tenantIds,
}: {
  server: Server;
  table: ComparedTable;
  later: readonly { partition: string; from: number; to: number }[];
  tenantIds: readonly string[];
}): Promise<string[]> {
  if (later.length === 0) return [];
  const isLater = `arrayExists((id, first, last) -> id = _partition_id
      AND toInt64(splitByChar('_', _part)[2]) <= last
      AND first <= toInt64(splitByChar('_', _part)[3]),
    {partitions:Array(String)}, {firsts:Array(Int64)}, {lasts:Array(Int64)})`;
  // The rows name their own part: one looked up first can be merged away before they are read.
  // The hint skips the other parts; the condition is then asked of each part and not of each row,
  // where it takes a copy of every row for each of the later inserts.
  const rows = await rowsOf<{ partition: string }>({
    client: server.client,
    query: `SELECT DISTINCT _partition_id AS partition FROM (
        SELECT _partition_id, _part FROM ${server.named(table.table)}
        WHERE _partition_id IN {partitions:Array(String)} AND indexHint(${isLater})
          AND ${quoted({ identifier: table.tenantColumn })} IN {tenants:Array(String)}
        GROUP BY _partition_id, _part)
      WHERE ${isLater}`,
    settings: { query_plan_filter_push_down: 0 },
    params: {
      partitions: later.map(({ partition }) => partition),
      firsts: later.map(({ from }) => from),
      lasts: later.map(({ to }) => to),
      tenants: [...tenantIds],
    },
  });
  return rows.map(({ partition }) => partition);
}

/** Every partition that any of them names. */
export function together(...named: readonly PartitionsByTable[]): PartitionsByTable {
  const all = new Map<string, readonly string[]>();
  for (const [table, partitions] of named.flatMap((each) => [...each])) {
    all.set(table, [...new Set([...(all.get(table) ?? []), ...partitions])]);
  }
  return all;
}
