/**
 * What is copied and compared while writes wait: the rows written since the last comparison of both
 * servers. A partition is read as a whole only where that is not enough to say it is the same.
 * Spec: specs/private-dataplane/clickhouse-live-switch.feature
 */
import { eachAtOnce } from "./each-at-once.ts";
import type { LaterInserts, LaterRows } from "./organization-copy.later.ts";
import { type ComparedTable, isToldByTime, type RecentRows } from "./organization-move.contents.ts";
import type { OrganizationMoveServer } from "./organization-move.server.ts";
import {
  changedIn,
  laterInsertsOf,
  type LaterPartition,
  laterPartitionsOf,
  type PartitionsByTable,
  partsSeenBy,
  type SeenParts,
  together,
} from "./organization-move.touched.ts";

type Sides = Readonly<Record<"source" | "target", SeenParts>>;

/** A comparison of both servers, for the next one to read only what changed after it. */
export interface Compared {
  /** The source's parts from before the last delta read it, the target's from after it. */
  readonly seen: Sides;
  /** The parts from well before `since`: no row written after that is in one of them. */
  readonly older: Sides;
  /** Rows written from then on are compared again, whatever the comparison said of them. */
  readonly since: string;
  readonly tenantIds: readonly string[];
  /** The partitions that differed in the rows from before `since`, or where that is not known. */
  readonly differing: PartitionsByTable;
  /** The partitions that differed in later rows alone, as they were written while it ran. */
  readonly onlyLately: PartitionsByTable;
}

/** What the last copy reads and what the comparison after it does. */
export interface Choice {
  /** The tables to copy, with the partitions written lately. */
  readonly written: PartitionsByTable;
  /** The rows to copy of a table; every row written lately where it names none. */
  readonly later: ReadonlyMap<string, LaterRows>;
  /** The partitions to compare by the rows written since the comparison before. */
  readonly recent: PartitionsByTable;
  /** The partitions to compare as a whole. */
  readonly full: PartitionsByTable;
  /** The partitions of `full` that are in it for a delete, an update or a lost part. */
  readonly broken: PartitionsByTable;
  /** The source's parts as they are now. */
  readonly now: SeenParts;
}

/** The later partitions of one table, and how each of them is compared. */
interface TableChoice {
  readonly found: readonly LaterPartition[];
  readonly recent: readonly string[];
  readonly full: readonly string[];
}

export async function chooseRows({
  source,
  target,
  tables,
  changed: written,
  compared,
  tenantIds,
}: {
  source: OrganizationMoveServer;
  target: OrganizationMoveServer;
  tables: readonly ComparedTable[];
  /** The partitions with a part written lately, by a merge or by anyone. */
  changed: PartitionsByTable;
  compared: Compared;
  tenantIds: readonly string[];
}): Promise<Choice> {
  const { seen, since, differing, onlyLately } = compared;
  const known = new Set(tables.map(({ table }) => table));
  const changed = new Map([...written].filter(([table]) => known.has(table)));
  const [now, there] = await Promise.all([
    partsSeenBy({ server: source }),
    partsSeenBy({ server: target }),
  ]);
  // Rows a new tenant had before the comparison were in no part that it read for them.
  if (!tenantIds.every((id) => compared.tenantIds.includes(id))) {
    const full = together(changed, differing, onlyLately);
    const none = new Map();
    return { written: changed, later: none, recent: none, full, broken: none, now };
  }
  const told = tables.filter(
    ({ table }) => !seen.source.changing.has(table) && !seen.target.changing.has(table),
  );
  // A row that arrives twice on the target counts twice where no version tells the two apart, so
  // such a table catches up from the base the deltas left.
  const once = new Set(
    told
      .filter(({ version, isRepeatable }) => version === null || !isRepeatable)
      .map(({ table }) => table),
  );
  const broken = brokenSince({ seen, now: { source: now, target: there }, tables });
  const later = laterInsertsOf({ before: seen.source, after: now });
  const chosen = await choicesOf({ source, told, later, broken, compared, tenantIds });
  const names = new Set(chosen.keys());
  const untold = (partitions: PartitionsByTable) => withoutTables({ partitions, tables: names });
  const pick = (of: (choice: TableChoice) => readonly string[]): PartitionsByTable =>
    new Map(
      [...chosen]
        .map(([table, choice]): [string, readonly string[]] => [table, of(choice)])
        .filter(([, partitions]) => partitions.length > 0),
    );
  const found = pick((choice) => choice.found.map(({ partition }) => partition));
  return {
    written: together(untold(changed), found),
    later: new Map(
      [...withoutTables({ partitions: found, tables: once })].map(([table, partitions]) => [
        table,
        { inserts: insertsIn({ inserts: later.get(table) ?? [], partitions }), since },
      ]),
    ),
    recent: pick(({ recent }) => recent),
    full: together(
      untold(changed),
      untold(differing),
      untold(onlyLately),
      pick(({ full }) => full),
      broken,
    ),
    broken,
    now,
  };
}

/** The partitions compared that a delete or an update changed, or that lost a part. */
function brokenSince({
  seen,
  now,
  tables,
}: {
  seen: Sides;
  now: Sides;
  tables: readonly ComparedTable[];
}): PartitionsByTable {
  const compared = new Set(tables.map(({ table }) => table));
  const changed = together(
    changedIn({ before: seen.source, after: now.source }),
    changedIn({ before: seen.target, after: now.target }),
  );
  return new Map([...changed].filter(([table]) => compared.has(table)));
}

/**
 * What deletes and updates did since a comparison, whoever sent them: the partitions they changed,
 * and the tables where one runs that did not run then. Those parts change once it ends.
 */
export async function deletesSince({
  source,
  target,
  tables,
  compared: { seen },
}: {
  source: OrganizationMoveServer;
  target: OrganizationMoveServer;
  tables: readonly ComparedTable[];
  compared: Compared;
}): Promise<{ broken: PartitionsByTable; running: readonly string[] }> {
  const [now, there] = await Promise.all([
    partsSeenBy({ server: source }),
    partsSeenBy({ server: target }),
  ]);
  const running = tables.filter(
    ({ table }) =>
      (now.changing.has(table) && !seen.source.changing.has(table)) ||
      (there.changing.has(table) && !seen.target.changing.has(table)),
  );
  return {
    broken: brokenSince({ seen, now: { source: now, target: there }, tables }),
    running: running.map(({ table }) => table),
  };
}

/** How each table is compared of which the numbers of its parts tell what is new. */
async function choicesOf({
  source,
  told,
  later,
  broken,
  compared,
  tenantIds,
}: {
  source: OrganizationMoveServer;
  told: readonly ComparedTable[];
  later: ReadonlyMap<string, readonly LaterInserts[]>;
  broken: PartitionsByTable;
  compared: Compared;
  tenantIds: readonly string[];
}): Promise<ReadonlyMap<string, TableChoice>> {
  const choices = await eachAtOnce({
    items: told,
    atOnce: 8,
    run: async (table): Promise<[string, TableChoice]> => {
      const found = await laterPartitionsOf({
        server: source,
        table,
        later: { inserts: later.get(table.table) ?? [], since: compared.since },
        tenantIds,
      });
      return [table.table, choiceOf({ table, found, broken, compared })];
    },
  });
  return new Map(choices);
}

/**
 * The inserts that hold the rows written since the last comparison. Asked once the last copy is on
 * the target, as its own inserts are among them.
 */
export async function insertsSince({
  compared: { older },
  now,
  target,
}: {
  compared: Compared;
  /** The source's parts when its rows were chosen. */
  now: SeenParts;
  target: OrganizationMoveServer;
}): Promise<RecentRows["inserts"]> {
  const there = await partsSeenBy({ server: target });
  return {
    source: laterInsertsOf({ before: older.source, after: now }),
    target: laterInsertsOf({ before: older.target, after: there }),
  };
}

/**
 * Compared by its recent rows is a partition whose older rows were the same, where nothing but
 * inserts happened since and none of them brought a row that says it is older.
 */
function choiceOf({
  table,
  found,
  broken,
  compared: { differing, onlyLately },
}: {
  table: ComparedTable;
  found: readonly LaterPartition[];
  broken: PartitionsByTable;
  compared: Compared;
}): TableChoice {
  const { table: name } = table;
  const doubted = new Set([...(broken.get(name) ?? []), ...(differing.get(name) ?? [])]);
  const recent = found
    .filter(
      ({ partition, hasOldRow }) =>
        isToldByTime(table) && table.isRepeatable && !hasOldRow && !doubted.has(partition),
    )
    .map(({ partition }) => partition);
  const known = new Set(recent);
  const named = [
    ...doubted,
    ...(onlyLately.get(name) ?? []),
    ...found.map(({ partition }) => partition),
  ];
  const full = [...new Set(named)].filter((partition) => !known.has(partition));
  return { found, recent, full };
}

export function withoutTables({
  partitions,
  tables,
}: {
  partitions: PartitionsByTable;
  tables: ReadonlySet<string>;
}): PartitionsByTable {
  return new Map([...partitions].filter(([table]) => !tables.has(table)));
}

function insertsIn({
  inserts,
  partitions,
}: {
  inserts: readonly LaterInserts[];
  partitions: readonly string[];
}): LaterInserts[] {
  const named = new Set(partitions);
  return inserts.filter(({ partition }) => named.has(partition));
}
