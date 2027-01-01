/**
 * What changed for one organization between two moments, told by the numbers a server gives each
 * insert and each delete. A merge gets no number of its own, so it never counts as a change.
 * Spec: specs/private-dataplane/clickhouse-live-switch.feature
 */
import type { Instant } from "@langwatch/time";

import {
  inPartsOf,
  type LaterInserts,
  type LaterRows,
  writtenSince,
} from "./organization-copy.later.ts";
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
  /** The same ones, replica by replica: each has to keep what it had. */
  readonly byReplica: ReadonlyMap<string, readonly Inserts[]>;
  /** Of the newest delete or update a part went through. */
  readonly mutation: number;
}

type SeenPartitions = ReadonlyMap<string, SeenPartition>;

export interface SeenParts {
  readonly tables: ReadonlyMap<string, SeenPartitions>;
  /** Tables where a delete or an update still ran: some of their parts may change later. */
  readonly changing: ReadonlySet<string>;
}

type Server = Pick<OrganizationMoveServer, "client" | "database" | "everywhere" | "named">;

const NO_PARTITIONS: SeenPartitions = new Map();
const NEVER: SeenPartition = { parts: [], byReplica: new Map(), mutation: 0 };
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
  const rows = await rowsOfReplicas<
    Pick<SeenPartition, "parts" | "mutation"> & Record<"table" | "partition" | "replica", string>
  >({
    client: server.client,
    query: `SELECT p.table AS table, p.partition_id AS partition,
        concat(hostName(), ':', toString(serverUUID())) AS replica,
        groupUniqArray([toFloat64(p.min_block_number), toFloat64(p.max_block_number)]) AS parts,
        max(toFloat64(toUInt64OrZero(splitByChar('_', p.name)[5]))) AS mutation
      FROM ${server.everywhere("system.parts")} AS p
      WHERE p.database = {database:String} AND p.active${isOlder} GROUP BY table, partition, replica`,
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
  for (const { table, partition, replica, parts, mutation } of rows) {
    const partitions = tables.get(table) ?? new Map<string, SeenPartition>();
    const known = partitions.get(partition) ?? NEVER;
    partitions.set(partition, {
      parts: [...known.parts, ...parts],
      byReplica: new Map([...known.byReplica, [replica, parts]]),
      mutation: Math.max(known.mutation, mutation),
    });
    tables.set(table, partitions);
  }
  return { tables, changing: new Set(changing.map(({ table }) => table)) };
}

/** Partitions that a delete or an update went through since, or that lost a part on a replica. */
export function changedIn(looks: { before: SeenParts; after: SeenParts }): PartitionsByTable {
  return partitionsWhere({
    ...looks,
    accepts: ({ before, after }) => after.mutation > before.mutation || isLost({ before, after }),
  });
}

/** Partitions where a replica no longer has inserts it held. */
export function lostIn(looks: { before: SeenParts; after: SeenParts }): PartitionsByTable {
  return partitionsWhere({ ...looks, accepts: isLost });
}

function partitionsWhere({
  before,
  after,
  accepts,
}: {
  before: SeenParts;
  after: SeenParts;
  accepts: (looks: { before: SeenPartition; after: SeenPartition }) => boolean;
}): PartitionsByTable {
  const all = new Map<string, string[]>();
  for (const table of new Set([...before.tables.keys(), ...after.tables.keys()])) {
    const known = before.tables.get(table) ?? NO_PARTITIONS;
    const now = after.tables.get(table) ?? NO_PARTITIONS;
    const named = [...new Set([...known.keys(), ...now.keys()])].filter((partition) =>
      accepts({ before: known.get(partition) ?? NEVER, after: now.get(partition) ?? NEVER }),
    );
    if (named.length > 0) all.set(table, named);
  }
  return all;
}

function isLost({ before, after }: { before: SeenPartition; after: SeenPartition }): boolean {
  return [...before.byReplica].some(([replica, parts]) => {
    const now = after.byReplica.get(replica) ?? [];
    return !parts.every(([from, to]) => now.some(([first, last]) => first <= from && to <= last));
  });
}

/**
 * The numbers of each partition with a part that holds a later insert. An insert that ends after
 * this look has the last ones, which are in it as well.
 */
export function laterInsertsOf({
  before,
  after,
}: {
  before: SeenParts;
  after: SeenParts;
}): Map<string, LaterInserts[]> {
  const later = new Map<string, LaterInserts[]>();
  for (const [table, partitions] of after.tables) {
    const inserts = [...partitions].flatMap(([partition, { parts }]) => {
      const missing = missingFrom(before.tables.get(table)?.get(partition) ?? NEVER);
      const isHeld = (gap: Inserts) => parts.some((part) => isAcross({ part, gap }));
      if (!missing.some(isHeld)) return [];
      return missing
        .filter((gap) => gap[1] === LAST_NUMBER || isHeld(gap))
        .map(([from, to]) => ({ partition, from, to }));
    });
    if (inserts.length > 0) later.set(table, inserts);
  }
  return later;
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

/** A partition where a part with a later insert holds rows of the tenants. */
export interface LaterPartition {
  readonly partition: string;
  /** A merge put later rows beside older ones, so their own time is all that tells them apart. */
  readonly isMixed: boolean;
  /** A later part holds a row that says it was written before `since`. */
  readonly hasOldRow: boolean;
}

/** Of the partitions with later inserts, those where such a part holds rows of the tenants. */
export async function laterPartitionsOf({
  server,
  table: { table, tenantColumn, timeColumn },
  later: { inserts, since },
  tenantIds,
}: {
  server: Server;
  table: ComparedTable;
  later: LaterRows;
  tenantIds: readonly string[];
}): Promise<LaterPartition[]> {
  if (inserts.length === 0) return [];
  const oldRows = timeColumn === null ? "0" : `max(NOT (${writtenSince({ timeColumn, since })}))`;
  // The rows name their own part: one looked up first can be merged away before they are read.
  const rows = await rowsOf<{ partition: string; part: string; hasOldRow: number }>({
    client: server.client,
    query: `SELECT _partition_id AS partition, _part AS part, toUInt8(${oldRows}) AS hasOldRow
      FROM ${server.named(table)}
      WHERE _partition_id IN {partitions:Array(String)} AND indexHint(${inPartsOf({ inserts })})
        AND ${quoted({ identifier: tenantColumn })} IN {tenants:Array(String)}
      GROUP BY partition, part`,
    params: {
      partitions: [...new Set(inserts.map(({ partition }) => partition))],
      tenants: [...tenantIds],
    },
  });
  const found = new Map<string, LaterPartition>();
  for (const { partition, part: name, hasOldRow } of rows) {
    const [first, last] = name.slice(partition.length + 1).split("_");
    const part: Inserts = [Number(first), Number(last)];
    const own = inserts.filter((each) => each.partition === partition);
    // The hint may leave a part in that holds no later insert.
    if (!own.some(({ from, to }) => isAcross({ part, gap: [from, to] }))) continue;
    const isMixed = !own.some(({ from, to }) => from <= part[0] && part[1] <= to);
    const known = found.get(partition);
    found.set(partition, {
      partition,
      isMixed: isMixed || known?.isMixed === true,
      hasOldRow: (!isMixed && hasOldRow === 1) || known?.hasOldRow === true,
    });
  }
  return [...found.values()];
}

/** Every partition that any of them names. */
export function together(...named: readonly PartitionsByTable[]): PartitionsByTable {
  const all = new Map<string, readonly string[]>();
  for (const [table, partitions] of named.flatMap((each) => [...each])) {
    all.set(table, [...new Set([...(all.get(table) ?? []), ...partitions])]);
  }
  return all;
}
