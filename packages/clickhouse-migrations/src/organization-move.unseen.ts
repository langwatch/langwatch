/**
 * What a hold that compared the recent rows alone may not have seen, told after the switch, when
 * no write waits: the numbers of the parts say where every row is to be looked up again.
 * Spec: specs/private-dataplane/clickhouse-live-switch.feature
 */
import { type LaterRows, laterRowsOf } from "./organization-copy.later.ts";
import { literal } from "./organization-copy.sql.ts";
import type { Choice, Compared } from "./organization-move.choice.ts";
import type { ComparedTable, OrganizationMoveContents } from "./organization-move.contents.ts";
import type { OrganizationMoveServer } from "./organization-move.server.ts";
import {
  laterInsertsOf,
  laterPartitionsOf,
  lostIn,
  type PartitionsByTable,
  partsSeenBy,
  together,
} from "./organization-move.touched.ts";

/** How both servers were as the hold ended. */
export interface AtSwitch {
  readonly compared: Compared;
  readonly choice: Choice;
}

export interface Unseen {
  /** Partitions of the old server with an insert since it closed. */
  readonly arrived: PartitionsByTable;
  /**
   * Partitions where every row is looked up: later rows are beside older ones, or say that they
   * are older, and the older ones differ, or the new server lost a part.
   */
  readonly unproven: PartitionsByTable;
  /** The rows of the old server that can be missing on the new one, as a condition, by table. */
  readonly among: ReadonlyMap<string, string>;
}

export async function unseenByTheHold({
  source,
  target,
  contents,
  atSwitch: { compared, choice },
  tenantIds,
}: {
  source: OrganizationMoveServer;
  target: OrganizationMoveServer;
  contents: OrganizationMoveContents;
  atSwitch: AtSwitch;
  tenantIds: readonly string[];
}): Promise<Unseen> {
  const { since, seen } = compared;
  const [now, there] = await Promise.all([
    partsSeenBy({ server: source }),
    partsSeenBy({ server: target }),
  ]);
  // No row of a table without a version is added to a server in use.
  const tables = contents.tables.filter(({ version }) => version !== null);
  const later = laterInsertsOf({ before: seen.source, after: now });
  const latest = laterInsertsOf({ before: choice.now, after: now });
  const [arrived, doubted] = [new Map<string, string[]>(), new Map<string, string[]>()];
  for (const table of tables) {
    const partitionsOf = (inserts: LaterRows["inserts"] = []) =>
      laterPartitionsOf({ server: source, table, later: { inserts, since }, tenantIds });
    const found = await partitionsOf(later.get(table.table));
    const foundLast = await partitionsOf(latest.get(table.table));
    arrived.set(
      table.table,
      foundLast.map(({ partition }) => partition),
    );
    // The replica the hold asked may not have had such a part yet.
    doubted.set(
      table.table,
      found
        .filter(({ isMixed, hasOldRow }) => isMixed || hasOldRow)
        .map(({ partition }) => partition),
    );
  }
  const { differences, onlyLately } = await contents.differences({
    tenantIds,
    partitions: doubted,
    withLimits: true,
    since,
  });
  const isLate = new Set(onlyLately.map(({ table, partition }) => `${table} ${partition}`));
  const differing = differences.filter(
    ({ table, partition }) => !isLate.has(`${table} ${partition}`),
  );
  const names = new Set(tables.map(({ table }) => table));
  const lost = [...lostIn({ before: seen.target, after: there })].filter(([table]) =>
    names.has(table),
  );
  const unproven = together(
    ...differing.map(({ table, partition }) => new Map([[table, [partition]]])),
    new Map(lost),
  );
  return {
    arrived: withoutEmpty(arrived),
    unproven,
    among: new Map(
      tables.map((table) => [
        table.table,
        amongOf({ table, later: { inserts: later.get(table.table) ?? [], since }, unproven }),
      ]),
    ),
  };
}

/** The rows of later inserts, and every one of the partitions that are not proven. */
function amongOf({
  table: { table, timeColumn },
  later,
  unproven,
}: {
  table: ComparedTable;
  later: LaterRows;
  unproven: PartitionsByTable;
}): string {
  const every = [
    `(${laterRowsOf({ later, timeColumn })})`,
    ...(unproven.get(table) ?? []).map(
      (partition) => `_partition_id = ${literal({ value: partition })}`,
    ),
  ];
  return `(${every.join(" OR ")})`;
}

function withoutEmpty(partitions: PartitionsByTable): PartitionsByTable {
  return new Map([...partitions].filter(([, named]) => named.length > 0));
}
